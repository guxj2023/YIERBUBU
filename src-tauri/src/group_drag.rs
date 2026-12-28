//! 整组拖拽：按住窗口拖，主窗和所有对端窗口一起平移。
//!
//! 不用系统的模态拖拽（`start_dragging`）—— 它会把消息循环占住，排队的
//! `set_position` 要等松手才执行，看起来就是「主窗动、别人不动」。
//! 这里每 8ms 读一次光标位移，直接搬到每个窗口上。
//!
//! `desktop.rs` 里 `start_pet_dragging` 先试这个；读不到光标位置时退回原来的单窗拖拽。

use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(any(windows, target_os = "macos"))]
use std::sync::atomic::AtomicU64;
#[cfg(any(windows, target_os = "macos"))]
use std::time::Duration;

#[cfg(any(windows, target_os = "macos"))]
use tauri::{Manager, PhysicalPosition, WebviewWindow};

#[cfg(any(windows, target_os = "macos"))]
use crate::{desktop::remember_position, peer_windows::suppress_relayout};

/// 整组拖动进行中：自动排布要让路，否则会把拖着的窗口拽回原位。
static GROUP_DRAGGING: AtomicBool = AtomicBool::new(false);
/// 每按一次加一。用来让上一轮拖拽循环自动退位，而不是靠布尔标记互斥。
#[cfg(any(windows, target_os = "macos"))]
static DRAG_GENERATION: AtomicU64 = AtomicU64::new(0);

/// 自动排布要一致看这个：拖动期间和拖完的 800ms 内都不重排。
pub(crate) fn is_dragging() -> bool {
    GROUP_DRAGGING.load(Ordering::Relaxed)
}

#[cfg(any(windows, target_os = "macos"))]
pub(crate) fn begin_group_drag(dragged: &WebviewWindow) -> bool {
    // 每次按下都领一个新号。旧循环发现号变了就退出，新循环立刻接管 ——
    // 用布尔标记的话，快速"拖一下、松手、马上再拖"会因为有残留循环而被吞掉。
    let generation = DRAG_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    GROUP_DRAGGING.store(true, Ordering::SeqCst);
    let app = dragged.app_handle().clone();
    // 光标是点（macOS）或物理像素（Windows），窗口位置是物理像素。
    // 主屏通常只有一个缩放比例，用它换算位移够了。
    let scale = if cfg!(windows) {
        1.0
    } else {
        dragged.scale_factor().unwrap_or(1.0)
    };
    let Some(origin) = cursor::position() else {
        GROUP_DRAGGING.store(false, Ordering::SeqCst);
        return false;
    };

    let mut frames: Vec<(String, i32, i32)> = Vec::new();
    for window in app.webview_windows().values() {
        let label = window.label().to_owned();
        if label != "main" && !label.starts_with("peer-") {
            continue;
        }
        if let Ok(position) = window.outer_position() {
            frames.push((label, position.x, position.y));
        }
    }
    if frames.is_empty() {
        GROUP_DRAGGING.store(false, Ordering::SeqCst);
        return false;
    }

    std::thread::spawn(move || {
        let current = || DRAG_GENERATION.load(Ordering::SeqCst) == generation;
        let deadline = std::time::Instant::now() + Duration::from_secs(120);
        let mut last = (i32::MIN, i32::MIN);
        let mut first = true;
        while current() {
            // 第一圈无条件走一遍：按下这一刻读按键状态偶尔会读到上一帧的抬起，
            // 真那样就一次都不动了。之后每圈先看键抬起就收工。
            if !first && (!cursor::primary_down() || std::time::Instant::now() > deadline) {
                break;
            }
            first = false;
            std::thread::sleep(Duration::from_millis(8));
            let Some(current_at) = cursor::position() else {
                break;
            };
            let dx = ((current_at.0 - origin.0) * scale).round() as i32;
            let dy = ((current_at.1 - origin.1) * scale).round() as i32;
            if (dx, dy) != last {
                last = (dx, dy);
                for (label, x, y) in &frames {
                    if let Some(window) = app.get_webview_window(label) {
                        let _ = window.set_position(PhysicalPosition::new(x + dx, y + dy));
                    }
                }
            }
        }
        // 已经被新的一次拖拽接管了就不要收尾，否则会把它的抑制时间清掉。
        if !current() {
            return;
        }
        GROUP_DRAGGING.store(false, Ordering::SeqCst);
        // 自己搬窗口也会发 Moved，压 800ms，松手后别被自动排布拽回去。
        suppress_relayout(Duration::from_millis(800));
        if let Some(main) = app.get_webview_window("main") {
            if let Ok(position) = main.outer_position() {
                remember_position(&app, position);
            }
        }
    });
    true
}

#[cfg(any(windows, target_os = "macos"))]
mod cursor {
    #[cfg(target_os = "macos")]
    mod platform {
        use std::ffi::c_void;

        #[repr(C)]
        #[derive(Default)]
        struct CGPoint {
            x: f64,
            y: f64,
        }

        type CGEventRef = *mut c_void;

        #[link(name = "CoreGraphics", kind = "framework")]
        extern "C" {
            fn CGEventCreate(source: *const c_void) -> CGEventRef;
            fn CGEventGetLocation(event: CGEventRef) -> CGPoint;
            fn CGEventSourceButtonState(state: i32, button: u32) -> bool;
        }

        #[link(name = "CoreFoundation", kind = "framework")]
        extern "C" {
            fn CFRelease(value: *const c_void);
        }

        /// kCGEventSourceStateCombinedSessionState
        const COMBINED: i32 = 0;
        /// kCGMouseButtonLeft
        const LEFT: u32 = 0;

        /// 光标全局位置，单位是点，原点在主屏左上角。
        pub fn position() -> Option<(f64, f64)> {
            unsafe {
                let event = CGEventCreate(std::ptr::null());
                if event.is_null() {
                    return None;
                }
                let point = CGEventGetLocation(event);
                CFRelease(event as *const c_void);
                Some((point.x, point.y))
            }
        }

        pub fn primary_down() -> bool {
            unsafe { CGEventSourceButtonState(COMBINED, LEFT) }
        }
    }

    #[cfg(windows)]
    mod platform {
        use windows::Win32::{
            Foundation::POINT,
            UI::{
                Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON},
                WindowsAndMessaging::{GetCursorPos, GetSystemMetrics, SM_SWAPBUTTON},
            },
        };

        pub fn position() -> Option<(f64, f64)> {
            let mut point = POINT::default();
            if unsafe { GetCursorPos(&mut point) }.is_err() {
                return None;
            }
            Some((point.x as f64, point.y as f64))
        }

        pub fn primary_down() -> bool {
            // 和原生拖拽同一口径：左右键互换时看右键，否则换手用户会"拖不动"。
            let button = if unsafe { GetSystemMetrics(SM_SWAPBUTTON) } != 0 {
                VK_RBUTTON
            } else {
                VK_LBUTTON
            };
            unsafe { GetAsyncKeyState(i32::from(button.0)) < 0 }
        }
    }

    pub use platform::{position, primary_down};
}
