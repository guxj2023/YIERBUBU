#[cfg(any(windows, target_os = "macos"))]
use super::destroy_pet_menu;
#[cfg(windows)]
use super::windows_topmost;
use super::{lock_unpoisoned, selection::resume_pending_activation, Desktop};
use serde::Serialize;
use std::{
    sync::atomic::Ordering,
    time::Duration,
};
use tauri::{async_runtime, AppHandle, Emitter, Manager, WebviewWindow};

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
const PASS_THROUGH_POLL_INTERVAL: Duration = Duration::from_millis(50);
#[cfg(windows)]
const WEBVIEW_SUSPEND_DELAY: Duration = Duration::from_millis(80);

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct PassThroughCursor {
    pub(super) x: f64,
    pub(super) y: f64,
}

#[cfg(windows)]
fn set_webview_suspended(window: &WebviewWindow, suspended: bool) {
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::ICoreWebView2_3, TrySuspendCompletedHandler,
    };
    use windows::core::Interface;

    let app = window.app_handle().clone();
    if let Err(error) = window.with_webview(move |webview| unsafe {
        if suspended
            && app
                .try_state::<Desktop>()
                .is_none_or(|desktop| desktop.visible.load(Ordering::Relaxed))
        {
            return;
        }
        let controller = webview.controller();
        if suspended {
            let _ = controller.SetIsVisible(false);
            if let Ok(core) = controller.CoreWebView2() {
                if let Ok(webview3) = core.cast::<ICoreWebView2_3>() {
                    let controller_on_done = controller.clone();
                    let webview3_on_done = webview3.clone();
                    let app_on_done = app.clone();
                    let handler =
                        TrySuspendCompletedHandler::create(Box::new(move |_hr, succeeded| {
                            if succeeded
                                && app_on_done
                                    .try_state::<Desktop>()
                                    .is_some_and(|desktop| desktop.visible.load(Ordering::Relaxed))
                            {
                                let _ = webview3_on_done.Resume();
                                let _ = controller_on_done.SetIsVisible(true);
                            }
                            Ok(())
                        }));
                    let _ = webview3.TrySuspend(&handler);
                }
            }
        } else {
            if let Ok(core) = controller.CoreWebView2() {
                if let Ok(webview3) = core.cast::<ICoreWebView2_3>() {
                    let _ = webview3.Resume();
                }
            }
            let _ = controller.SetIsVisible(true);
        }
    }) {
        eprintln!("failed to toggle WebView2 suspend state: {error}");
    }
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
pub(super) fn set_visible(
    window: &WebviewWindow,
    desktop: &Desktop,
    visible: bool,
) -> tauri::Result<()> {
    #[cfg(windows)]
    if let Some(task) = lock_unpoisoned(&desktop.pending_suspend).take() {
        task.abort();
    }
    desktop.visible.store(visible, Ordering::Relaxed);
    if visible {
        #[cfg(windows)]
        set_webview_suspended(window, false);
        window.show()?;
        if desktop.click_through.load(Ordering::Relaxed) {
            let _ = window.set_ignore_cursor_events(true);
        }
        #[cfg(windows)]
        {
            windows_topmost::ensure_tool_window_style(window);
            if desktop.always_on_top.load(Ordering::Relaxed) {
                windows_topmost::reset_retry_state();
                windows_topmost::reassert_topmost(window);
            }
        }
        let _ = window.emit("pet-visible", true);
        let pending = {
            let mut pending_slot = lock_unpoisoned(&desktop.pending_selection);
            let mut activating_slot = lock_unpoisoned(&desktop.activating_selection);
            resume_pending_activation(&mut pending_slot, &mut activating_slot)
        };
        if let Some(request) = pending {
            let _ = window.emit("pet-activate-selection", request);
        }
    } else {
        #[cfg(windows)]
        windows_topmost::cancel_pending_recheck(desktop);
        #[cfg(any(windows, target_os = "macos"))]
        {
            let app = window.app_handle().clone();
            async_runtime::spawn_blocking(move || destroy_pet_menu(&app));
        }
        let _ = window.emit("pet-visible", false);
        window.hide()?;
        #[cfg(windows)]
        {
            let app = window.app_handle().clone();
            let handle = async_runtime::spawn(async move {
                tokio::time::sleep(WEBVIEW_SUSPEND_DELAY).await;
                if let Some(desktop) = app.try_state::<Desktop>() {
                    if !desktop.visible.load(Ordering::Relaxed) {
                        if let Some(main_window) = app.get_webview_window("main") {
                            set_webview_suspended(&main_window, true);
                        }
                    }
                }
            });
            *lock_unpoisoned(&desktop.pending_suspend) = Some(handle);
        }
    }
    // 对方窗口跟着主窗一起显隐，否则隐藏桌宠后它们还挂在桌面上。
    crate::peer_windows::sync_peer_visibility(
        window.app_handle(),
        visible,
        desktop.click_through.load(Ordering::Relaxed),
    );
    sync_pass_through_hover(window.app_handle());
    let _ = window.emit("pet-input-enabled", desktop.input_enabled());
    if let Some(items) = desktop.tray_items.get() {
        items.visibility.set_text(if visible {
            "隐藏桌宠"
        } else {
            "显示桌宠"
        })?;
    }
    Ok(())
}

#[cfg(any(windows, target_os = "linux", test))]
pub(super) fn normalize_pass_through_cursor(
    cursor_x: f64,
    cursor_y: f64,
    origin_x: f64,
    origin_y: f64,
    width: f64,
    height: f64,
) -> Option<PassThroughCursor> {
    if width <= 0.0 || height <= 0.0 {
        return None;
    }
    let x = (cursor_x - origin_x) / width;
    let y = (cursor_y - origin_y) / height;
    ((0.0..1.0).contains(&x) && (0.0..1.0).contains(&y)).then_some(PassThroughCursor { x, y })
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
pub(super) fn current_pass_through_cursor(
    window: &WebviewWindow,
    desktop: &Desktop,
) -> Option<PassThroughCursor> {
    if !desktop.pass_through_active() {
        return None;
    }
    #[cfg(target_os = "linux")]
    if crate::pet_input::linux::is_wayland() {
        return None;
    }
    #[cfg(target_os = "macos")]
    {
        let (x, y) = crate::dock_menu::cursor_in_window(window)?;
        return Some(PassThroughCursor { x, y });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let cursor = window.cursor_position().ok()?;
        let origin = window.inner_position().ok()?;
        let size = window.inner_size().ok()?;
        normalize_pass_through_cursor(
            cursor.x,
            cursor.y,
            f64::from(origin.x),
            f64::from(origin.y),
            f64::from(size.width),
            f64::from(size.height),
        )
    }
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
pub(super) fn sync_pass_through_hover(app: &AppHandle) {
    let Some(desktop) = app.try_state::<Desktop>() else {
        return;
    };
    let mut watcher = lock_unpoisoned(&desktop.pass_through_hover);
    if !desktop.pass_through_active() {
        if let Some(task) = watcher.take() {
            task.abort();
        }
        drop(watcher);
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.emit("pet-pass-through-cursor", Option::<PassThroughCursor>::None);
        }
        return;
    }
    if watcher.is_some() {
        return;
    }
    let handle = app.clone();
    *watcher = Some(async_runtime::spawn(async move {
        let mut last = None;
        while let Some(desktop) = handle.try_state::<Desktop>() {
            let Some(window) = handle.get_webview_window("main") else {
                break;
            };
            let next = current_pass_through_cursor(&window, &desktop);
            if next != last {
                last = next;
                let _ = window.emit("pet-pass-through-cursor", next);
            }
            tokio::time::sleep(PASS_THROUGH_POLL_INTERVAL).await;
        }
    }));
}
