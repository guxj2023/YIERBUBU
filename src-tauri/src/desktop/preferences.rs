use super::settings::{builtin_hat_from_accessory, set_builtin_hat_accessory, BUILTIN_HAT_ID};
#[cfg(target_os = "macos")]
use crate::pet_input::macos::{self, InputStatus};
use serde::Serialize;
#[cfg(windows)]
use std::sync::atomic::AtomicBool;
use std::sync::{atomic::Ordering, MutexGuard};
#[cfg(windows)]
use tauri::async_runtime;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
#[cfg(not(windows))]
use tauri_plugin_autostart::ManagerExt;

#[cfg(target_os = "macos")]
use super::set_over_fullscreen;
#[cfg(windows)]
use super::windows_topmost;
use super::{
    lock_unpoisoned,
    positioning::{resize_window, SCENE_TOP},
    schedule_settings_save,
    selection::{current_target_selection, dispatch_character_activation},
    settings::{
        accessory_storage_key, effective_saved_selection, Preferences, SettingsFile,
        BUILTIN_AIRPODS_MAX_ID, OPACITY_RANGE, SCALE_RANGE,
    },
    visibility::{current_pass_through_cursor, PassThroughCursor},
    Desktop, PreferenceChange,
};
use crate::character_packs::CharacterSelection;

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutostartState {
    pub enabled: bool,
    #[cfg(windows)]
    pub game_mode: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PetSettings {
    app_version: String,
    scene_top: f64,
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    music_available: bool,
    preferences: Preferences,
    character_selection: CharacterSelection,
    #[serde(skip_serializing_if = "Option::is_none")]
    pending_character_selection: Option<CharacterSelection>,
    selection_version: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    selection_fallback_reason: Option<String>,
    input_enabled: bool,
    autostart: bool,
    #[cfg(windows)]
    autostart_game_mode: bool,
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    pass_through_cursor: Option<PassThroughCursor>,
    #[cfg(windows)]
    game_mode: bool,
    #[cfg(target_os = "macos")]
    low_power_mode: bool,
    #[cfg(target_os = "macos")]
    macos_input: InputStatus,
    #[cfg(target_os = "macos")]
    over_fullscreen: bool,
    #[cfg(target_os = "linux")]
    linux_input: crate::pet_input::linux::InputStatus,
}

#[tauri::command]
pub fn get_pet_settings(
    window: WebviewWindow,
    app: AppHandle,
    desktop: State<'_, Desktop>,
) -> Result<PetSettings, String> {
    if !matches!(window.label(), "main" | "settings") && !window.label().starts_with("peer-") {
        return Err("窗口无权读取桌宠设置".into());
    }
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    let pass_through_cursor = app
        .get_webview_window("main")
        .and_then(|main_win| current_pass_through_cursor(&main_win, &desktop));
    #[cfg(windows)]
    let autostart_state = crate::windows_autostart::current_state();
    #[cfg(target_os = "macos")]
    let macos_input = {
        let paused = lock_unpoisoned(&desktop.file).saved.macos_input_paused;
        macos::sync(&app, paused)
    };
    #[cfg(target_os = "macos")]
    let over_fullscreen = lock_unpoisoned(&desktop.file).saved.macos_over_fullscreen;
    let (preferences, character_selection, selection_version) = {
        let file = lock_unpoisoned(&desktop.file);
        let sel = effective_saved_selection(&file.saved);
        (
            file.saved.preferences.clone(),
            sel,
            desktop.selection_version.load(Ordering::Relaxed),
        )
    };
    let selection_fallback_reason = lock_unpoisoned(&desktop.selection_fallback_reason).clone();
    let pending_character_selection = current_target_selection(&desktop);
    Ok(PetSettings {
        app_version: app.package_info().version.to_string(),
        scene_top: SCENE_TOP,
        #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
        music_available: crate::music::supported(),
        preferences,
        character_selection,
        pending_character_selection,
        selection_version,
        selection_fallback_reason,
        input_enabled: desktop.input_enabled(),
        #[cfg(windows)]
        autostart: autostart_state.enabled,
        #[cfg(not(windows))]
        autostart: app.autolaunch().is_enabled().unwrap_or(false),
        #[cfg(windows)]
        autostart_game_mode: autostart_state.game_mode,
        #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
        pass_through_cursor,
        #[cfg(windows)]
        game_mode: crate::game_mode::is_elevated(),
        #[cfg(target_os = "macos")]
        low_power_mode: crate::dock_menu::low_power_mode(),
        #[cfg(target_os = "macos")]
        macos_input,
        #[cfg(target_os = "macos")]
        over_fullscreen,
        #[cfg(target_os = "linux")]
        linux_input: app
            .try_state::<crate::pet_input::linux::PetInput>()
            .map(|input| input.status())
            .unwrap_or(crate::pet_input::linux::InputStatus::Unavailable),
    })
}

#[tauri::command]
pub async fn set_autostart(
    window: WebviewWindow,
    enabled: bool,
    game_mode: bool,
) -> Result<AutostartState, String> {
    if window.label() != "settings" {
        return Err("请从桌宠设置调整开机自启动。".into());
    }
    #[cfg(windows)]
    {
        static UPDATING: AtomicBool = AtomicBool::new(false);
        if UPDATING.swap(true, Ordering::Relaxed) {
            return Err("正在更新开机自启动设置，请稍候。".into());
        }
        struct ResetGuard;
        impl Drop for ResetGuard {
            fn drop(&mut self) {
                UPDATING.store(false, Ordering::Relaxed);
            }
        }
        let _guard = ResetGuard;
        let owner = window.hwnd().unwrap_or_default().0 as isize;
        let state = async_runtime::spawn_blocking(move || {
            crate::windows_autostart::apply(
                windows::Win32::Foundation::HWND(owner as *mut _),
                enabled,
                game_mode,
            )
        })
        .await
        .map_err(|error| format!("无法更新开机自启动：{error}"))??;
        Ok(AutostartState {
            enabled: state.enabled,
            game_mode: state.game_mode,
        })
    }
    #[cfg(not(windows))]
    {
        let _ = game_mode;
        let manager = window.app_handle().autolaunch();
        let result = if enabled {
            manager.enable()
        } else {
            manager.disable()
        };
        result.map_err(|error| error.to_string())?;
        Ok(AutostartState {
            enabled: manager.is_enabled().unwrap_or(enabled),
        })
    }
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub fn set_macos_input(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    enabled: bool,
) -> Result<InputStatus, String> {
    if window.label() != "settings" {
        return Err("请从桌宠设置调整键鼠同步".into());
    }
    let app = window.app_handle();
    let paused = !enabled;
    {
        let mut file = lock_unpoisoned(&desktop.file);
        let previous = file.saved.macos_input_paused;
        if previous != paused {
            file.saved.macos_input_paused = paused;
            if let Err(error) = file.save() {
                file.saved.macos_input_paused = previous;
                return Err(error.to_string());
            }
            if let Some(task) = file.pending_save.take() {
                task.abort();
            }
        }
    }
    if enabled {
        macos::request_permission();
    }
    Ok(macos::sync(app, paused))
}

fn save_and_emit_preferences(
    app: &AppHandle,
    mut file: MutexGuard<'_, SettingsFile>,
    rollback: impl FnOnce(&mut Preferences),
) -> Result<(), String> {
    if let Err(error) = file.save() {
        rollback(&mut file.saved.preferences);
        return Err(error.to_string());
    }
    if let Some(task) = file.pending_save.take() {
        task.abort();
    }
    let preferences = file.saved.preferences.clone();
    drop(file);
    app.emit("pet-preferences", preferences)
        .map_err(|error| error.to_string())?;
    crate::net::broadcast_state(app);
    Ok(())
}

#[tauri::command]
pub fn set_pet_preference(
    window: WebviewWindow,
    app: AppHandle,
    desktop: State<'_, Desktop>,
    change: PreferenceChange,
) -> Result<(), String> {
    if window.label() != "settings" {
        return Err("窗口无权修改桌宠设置".into());
    }
    apply_preference(app, desktop, change)
}

pub(super) fn apply_preference(
    app: AppHandle,
    desktop: State<'_, Desktop>,
    change: PreferenceChange,
) -> Result<(), String> {
    let main_window = app.get_webview_window("main").ok_or("找不到桌宠窗口")?;
    match change {
        PreferenceChange::Character(value) => {
            return dispatch_character_activation(&app, &desktop, value.to_selection())
                .map(|_| ())
                .map_err(|err| err.message);
        }
        PreferenceChange::Scale(scale) => {
            if !SCALE_RANGE.contains(&scale) {
                return Err("不支持这个尺寸".into());
            }
            if scale == lock_unpoisoned(&desktop.file).saved.preferences.scale {
                return Ok(());
            }
            resize_window(&main_window, desktop.size(scale)).map_err(|error| error.to_string())?;
            // 对方窗口的尺寸也是本机设置：主窗变了，旁边的也要跟着变。
            crate::peer_windows::relayout_peers(&app);
            // 窗口尺寸变更在部分平台上是异步生效的，立刻重排可能还读到旧尺寸，补一次。
            let app_later = app.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(80)).await;
                crate::peer_windows::relayout_peers(&app_later);
            });
        }
        PreferenceChange::AlwaysOnTop(value) => {
            main_window
                .set_always_on_top(value)
                .map_err(|error| error.to_string())?;
            crate::peer_windows::set_peers_always_on_top(&app, value);
            #[cfg(windows)]
            {
                desktop.always_on_top.store(value, Ordering::Relaxed);
                if value {
                    windows_topmost::reset_retry_state();
                } else {
                    windows_topmost::cancel_pending_recheck(&desktop);
                }
                windows_topmost::ensure_tool_window_style(&main_window);
            }
        }
        #[cfg(target_os = "macos")]
        PreferenceChange::OverFullscreen(enabled) => {
            set_over_fullscreen(&app, enabled).map_err(|error| error.to_string())?;
            if let Some(settings) = app.get_webview_window("settings") {
                let _ = settings.set_focus();
            }
        }
        _ => {}
    }
    let mut file = lock_unpoisoned(&desktop.file);
    match change {
        PreferenceChange::Character(_) => unreachable!(),
        PreferenceChange::Scale(value) => file.saved.preferences.scale = value,
        PreferenceChange::Opacity(value) => {
            if !OPACITY_RANGE.contains(&value) {
                return Err("透明度需在 10% 到 100% 之间".into());
            }
            if file.saved.preferences.opacity == value {
                return Ok(());
            }
            file.saved.preferences.opacity = value;
        }
        PreferenceChange::AlwaysOnTop(value) => file.saved.preferences.always_on_top = value,
        PreferenceChange::KeyProjection(value) => file.saved.preferences.key_projection = value,
        #[cfg(windows)]
        PreferenceChange::PowerSaving(value) => {
            let previous = file.saved.preferences.power_saving;
            if value == previous {
                return Ok(());
            }
            file.saved.preferences.power_saving = value;
            return save_and_emit_preferences(&app, file, |prefs| prefs.power_saving = previous);
        }
        PreferenceChange::Accessory(ref update) => {
            let selection = effective_saved_selection(&file.saved);
            let key = accessory_storage_key(&selection, &update.accessory_id);
            let entry = file.saved.preferences.accessories.entry(key).or_default();
            entry.enabled = update.enabled;
            if let Some(model) = update.model.as_ref().filter(|s| !s.is_empty()) {
                entry.model = Some(model.clone());
            }
            if let Some(variant) = update.variant.as_ref().filter(|s| !s.is_empty()) {
                entry.variant = Some(variant.clone());
            }
            let hat = (selection.is_builtin() && update.accessory_id == BUILTIN_HAT_ID)
                .then(|| builtin_hat_from_accessory(entry));
            if selection.is_builtin() && update.accessory_id == BUILTIN_AIRPODS_MAX_ID {
                file.saved.preferences.headphones = update.enabled;
            }
            if let Some(hat) = hat {
                file.saved.preferences.hat = hat;
            }
        }
        PreferenceChange::DevicesFacePet(value) => file.saved.preferences.devices_face_pet = value,
        PreferenceChange::KeyboardLayout(value) => file.saved.preferences.keyboard_layout = value,
        PreferenceChange::UpdateMode(value) => file.saved.preferences.update_mode = value,
        PreferenceChange::Hat(value) => {
            set_builtin_hat_accessory(&mut file.saved.preferences, value);
        }
        PreferenceChange::RestReminder(value) => {
            if value.minutes == 0 {
                return Err("提醒间隔至少为 1 分钟".into());
            }
            let previous = file.saved.preferences.rest_reminder;
            if value == previous {
                return Ok(());
            }
            file.saved.preferences.rest_reminder = value;
            return save_and_emit_preferences(&app, file, |prefs| prefs.rest_reminder = previous);
        }
        #[cfg(target_os = "macos")]
        PreferenceChange::OverFullscreen(value) => file.saved.macos_over_fullscreen = value,
    }
    let preferences = file.saved.preferences.clone();
    let saved = if matches!(
        change,
        PreferenceChange::Scale(_) | PreferenceChange::Opacity(_)
    ) {
        schedule_settings_save(&app, &mut file);
        Ok(())
    } else {
        if let Some(task) = file.pending_save.take() {
            task.abort();
        }
        file.save()
    };
    drop(file);
    if matches!(
        change,
        PreferenceChange::Opacity(_)
            | PreferenceChange::KeyProjection(_)
            | PreferenceChange::Accessory(_)
            | PreferenceChange::DevicesFacePet(_)
            | PreferenceChange::KeyboardLayout(_)
            | PreferenceChange::Hat(_)
    ) {
        let preferences_json = serde_json::to_value(&preferences).unwrap_or_default();
        app.emit("pet-preferences", preferences)
            .map_err(|error| error.to_string())?;
        crate::net::broadcast_peer_prefs(&app, preferences_json);
    }
    let result = saved.map_err(|error| error.to_string());
    // 偏好变化后把最新 state（含 preferences）广播给中继工作台。
    if result.is_ok() {
        crate::net::broadcast_state(&app);
    }
    result
}
