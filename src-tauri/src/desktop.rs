use std::{fs, io, path::PathBuf, sync::Mutex, time::Duration};

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    OnceLock,
};

use serde::{Deserialize, Serialize};
use tauri::{
    async_runtime::{self, JoinHandle},
    App, AppHandle, Emitter, LogicalSize, Manager, Monitor, PhysicalPosition, PhysicalSize, State,
    WebviewWindow,
    WebviewWindowBuilder,
};
#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
use tauri::{
    menu::{MenuBuilder, MenuItem},
    tray::TrayIcon,
};
#[cfg(target_os = "linux")]
use tauri::menu::SubmenuBuilder;
#[cfg(not(windows))]
use tauri_plugin_autostart::ManagerExt;

#[cfg(target_os = "macos")]
use crate::pet_input::macos::{self, InputStatus};

const SCALE_RANGE: std::ops::RangeInclusive<u16> = 25..=150;
const OPACITY_RANGE: std::ops::RangeInclusive<u16> = 10..=100;
#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
const PASS_THROUGH_POLL_INTERVAL: Duration = Duration::from_millis(50);
#[cfg(any(windows, target_os = "macos"))]
const PET_MENU_ROOT_WIDTH: f64 = 180.0;
#[cfg(windows)]
const WEBVIEW_SUSPEND_DELAY: Duration = Duration::from_millis(80);
#[cfg(target_os = "macos")]
const MACOS_SETTINGS_HEIGHT: f64 = 860.0;

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
pub enum Character {
    #[default]
    一二,
    布布,
}

impl Character {
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    fn other(self) -> Self {
        match self {
            Self::一二 => Self::布布,
            Self::布布 => Self::一二,
        }
    }
}

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
pub enum KeyboardLayout {
    #[default]
    #[serde(rename = "87")]
    Layout87,
    #[serde(rename = "98")]
    Layout98,
    #[serde(rename = "104")]
    Layout104,
    #[serde(rename = "108")]
    Layout108,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UpdateMode {
    #[default]
    Manual,
    Auto,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum RestReminderCondition {
    #[default]
    NoFishing,
    Interval,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RestReminder {
    enabled: bool,
    minutes: u16,
    condition: RestReminderCondition,
}

impl Default for RestReminder {
    fn default() -> Self {
        Self {
            enabled: false,
            minutes: 30,
            condition: RestReminderCondition::NoFishing,
        }
    }
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct Preferences {
    character: Character,
    scale: u16,
    opacity: u16,
    always_on_top: bool,
    key_projection: bool,
    devices_face_pet: bool,
    keyboard_layout: KeyboardLayout,
    update_mode: UpdateMode,
    rest_reminder: RestReminder,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            character: Character::一二,
            scale: 100,
            opacity: 100,
            always_on_top: true,
            key_projection: false,
            devices_face_pet: false,
            keyboard_layout: KeyboardLayout::default(),
            update_mode: UpdateMode::Manual,
            rest_reminder: RestReminder::default(),
        }
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(tag = "kind", content = "value", rename_all = "camelCase")]
pub enum PreferenceChange {
    Character(Character),
    Scale(u16),
    Opacity(u16),
    AlwaysOnTop(bool),
    KeyProjection(bool),
    DevicesFacePet(bool),
    KeyboardLayout(KeyboardLayout),
    UpdateMode(UpdateMode),
    RestReminder(RestReminder),
    #[cfg(target_os = "macos")]
    OverFullscreen(bool),
}

#[derive(Clone, Copy, Deserialize, PartialEq, Serialize)]
struct Position {
    x: i32,
    y: i32,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
struct SavedSettings {
    preferences: Preferences,
    position: Option<Position>,
    click_through: bool,
    ignored_update_version: Option<String>,
    #[cfg(target_os = "macos")]
    macos_input_paused: bool,
    #[cfg(target_os = "macos")]
    macos_over_fullscreen: bool,
}

struct SettingsFile {
    path: PathBuf,
    saved: SavedSettings,
    pending_save: Option<JoinHandle<()>>,
}

impl SettingsFile {
    fn load(path: PathBuf) -> Self {
        let mut saved = match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|error| {
                eprintln!("failed to read pet settings: {error}");
                SavedSettings::default()
            }),
            Err(error) => {
                if error.kind() != io::ErrorKind::NotFound {
                    eprintln!("failed to open pet settings: {error}");
                }
                SavedSettings::default()
            }
        };
        if !SCALE_RANGE.contains(&saved.preferences.scale) {
            saved.preferences.scale = 100;
        }
        if !OPACITY_RANGE.contains(&saved.preferences.opacity) {
            saved.preferences.opacity = 100;
        }
        if saved.preferences.rest_reminder.minutes == 0 {
            saved.preferences.rest_reminder.minutes = RestReminder::default().minutes;
        }
        Self {
            path,
            saved,
            pending_save: None,
        }
    }

    fn save(&self) -> io::Result<()> {
        if let Some(directory) = self.path.parent() {
            fs::create_dir_all(directory)?;
        }
        let temp = self
            .path
            .with_extension(format!("{}.tmp", std::process::id()));
        fs::write(&temp, serde_json::to_vec(&self.saved)?)?;
        fs::rename(&temp, &self.path)
    }
}

pub struct Desktop {
    file: Mutex<SettingsFile>,
    base_size: LogicalSize<f64>,
    settings_window: Mutex<()>,
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    visible: AtomicBool,
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    paused: AtomicBool,
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    click_through: AtomicBool,
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    pass_through_hover: Mutex<Option<JoinHandle<()>>>,
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    settings_focused: AtomicBool,
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    tray_items: OnceLock<TrayItems>,
    #[cfg(any(windows, target_os = "macos"))]
    pet_menu_window: Mutex<()>,
    #[cfg(any(windows, target_os = "macos"))]
    pet_menu_expand_left: AtomicBool,
    #[cfg(any(windows, target_os = "macos"))]
    pet_menu_focused: AtomicBool,
    /// 对方窗口右键时记下「给谁的」，菜单据此只显示互动项。
    pet_menu_peer: Mutex<Option<String>>,
    #[cfg(target_os = "linux")]
    context_menu: OnceLock<ContextMenu>,
    #[cfg(windows)]
    always_on_top: AtomicBool,
    #[cfg(windows)]
    pending_suspend: Mutex<Option<JoinHandle<()>>>,
    #[cfg(windows)]
    pending_topmost_recheck: Mutex<Option<JoinHandle<()>>>,
}

impl Desktop {
    pub fn current_character(&self) -> Character {
        self.file.lock().unwrap().saved.preferences.character
    }

    /// 当前键盘配列，转成协议里的字符串（"87" / "98" / "104" / "108"）。
    /// 对端窗口要用**对方的**配列画键盘，否则按下的键在对端画面上对不上位置。
    pub fn keyboard_layout(&self) -> String {
        match self.file.lock().unwrap().saved.preferences.keyboard_layout {
            KeyboardLayout::Layout87 => "87".to_owned(),
            KeyboardLayout::Layout98 => "98".to_owned(),
            KeyboardLayout::Layout104 => "104".to_owned(),
            KeyboardLayout::Layout108 => "108".to_owned(),
        }
    }

    fn size(&self, scale: u16) -> LogicalSize<f64> {
        let factor = f64::from(scale) / 100.0;
        LogicalSize::new(
            self.base_size.width * factor,
            self.base_size.height * factor,
        )
    }

    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    pub fn input_enabled(&self) -> bool {
        self.visible.load(Ordering::Relaxed)
            && !self.paused.load(Ordering::Relaxed)
            && !self.settings_focused.load(Ordering::Relaxed)
    }

    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    fn pass_through_active(&self) -> bool {
        self.click_through.load(Ordering::Relaxed) && self.visible.load(Ordering::Relaxed)
    }

    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    fn input_enabled(&self) -> bool {
        true
    }

    pub fn update_mode(&self) -> UpdateMode {
        self.file.lock().unwrap().saved.preferences.update_mode
    }

    pub fn ignored_update_version(&self) -> Option<String> {
        self.file.lock().unwrap().saved.ignored_update_version.clone()
    }

    pub fn set_ignored_update_version(&self, version: Option<String>) -> Result<(), String> {
        let mut file = self.file.lock().unwrap();
        let previous = file.saved.ignored_update_version.clone();
        if previous == version {
            return Ok(());
        }
        file.saved.ignored_update_version = version;
        if let Some(task) = file.pending_save.take() {
            task.abort();
        }
        if let Err(error) = file.save() {
            file.saved.ignored_update_version = previous;
            return Err(error.to_string());
        }
        Ok(())
    }
}

#[cfg(target_os = "linux")]
fn switch_character_label(character: Character) -> &'static str {
    match character {
        Character::一二 => "让布布交班",
        Character::布布 => "让一二交班",
    }
}

#[cfg(target_os = "linux")]
fn exclusive_interact_label(character: Character) -> &'static str {
    match character {
        Character::一二 => "补妆",
        Character::布布 => "抠鼻屎",
    }
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
fn click_through_label(enabled: bool) -> &'static str {
    if enabled {
        "关闭鼠标穿透"
    } else {
        "开启鼠标穿透"
    }
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct PassThroughCursor {
    x: f64,
    y: f64,
}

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
    preferences: Preferences,
    input_enabled: bool,
    autostart: bool,
    #[cfg(windows)]
    autostart_game_mode: bool,
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    pass_through_cursor: Option<PassThroughCursor>,
    #[cfg(windows)]
    game_mode: bool,
    #[cfg(target_os = "macos")]
    macos_input: InputStatus,
    #[cfg(target_os = "macos")]
    over_fullscreen: bool,
    #[cfg(target_os = "linux")]
    linux_input: crate::pet_input::linux::InputStatus,
}

#[tauri::command]
pub fn get_pet_settings(app: AppHandle, desktop: State<'_, Desktop>) -> PetSettings {
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    let pass_through_cursor = app
        .get_webview_window("main")
        .and_then(|window| current_pass_through_cursor(&window, &desktop));
    #[cfg(windows)]
    let autostart_state = crate::windows_autostart::current_state();
    #[cfg(target_os = "macos")]
    let macos_input = {
        let paused = desktop.file.lock().unwrap().saved.macos_input_paused;
        macos::sync(&app, paused)
    };
    #[cfg(target_os = "macos")]
    let over_fullscreen = desktop.file.lock().unwrap().saved.macos_over_fullscreen;
    PetSettings {
        app_version: app.package_info().version.to_string(),
        preferences: desktop.file.lock().unwrap().saved.preferences,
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
        macos_input,
        #[cfg(target_os = "macos")]
        over_fullscreen,
        #[cfg(target_os = "linux")]
        linux_input: app
            .try_state::<crate::pet_input::linux::PetInput>()
            .map(|input| input.status())
            .unwrap_or(crate::pet_input::linux::InputStatus::Unavailable),
    }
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
        let mut file = desktop.file.lock().unwrap();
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

#[tauri::command]
pub fn set_pet_preference(
    app: AppHandle,
    desktop: State<'_, Desktop>,
    change: PreferenceChange,
) -> Result<(), String> {
    let window = app.get_webview_window("main").ok_or("找不到桌宠窗口")?;
    match change {
        PreferenceChange::Scale(scale) => {
            if !SCALE_RANGE.contains(&scale) {
                return Err("不支持这个尺寸".into());
            }
            if scale == desktop.file.lock().unwrap().saved.preferences.scale {
                return Ok(());
            }
            resize_window(&window, desktop.size(scale)).map_err(|error| error.to_string())?;
            // 对方窗口的尺寸也是本机设置：主窗变了，旁边的也要跟着变。
            relayout_peers(&app);
        }
        PreferenceChange::AlwaysOnTop(value) => {
            window
                .set_always_on_top(value)
                .map_err(|error| error.to_string())?;
            #[cfg(windows)]
            {
                desktop.always_on_top.store(value, Ordering::Relaxed);
                if value {
                    windows_topmost::reset_retry_state();
                } else {
                    windows_topmost::cancel_pending_recheck(&desktop);
                }
                windows_topmost::ensure_tool_window_style(&window);
            }
            set_peers_always_on_top(&app, value);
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
    let mut file = desktop.file.lock().unwrap();
    match change {
        PreferenceChange::Character(value) => file.saved.preferences.character = value,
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
        PreferenceChange::DevicesFacePet(value) => file.saved.preferences.devices_face_pet = value,
        PreferenceChange::KeyboardLayout(value) => file.saved.preferences.keyboard_layout = value,
        PreferenceChange::UpdateMode(value) => file.saved.preferences.update_mode = value,
        PreferenceChange::RestReminder(value) => {
            if value.minutes == 0 {
                return Err("提醒间隔至少为 1 分钟".into());
            }
            let previous = file.saved.preferences.rest_reminder;
            if value == previous {
                return Ok(());
            }
            file.saved.preferences.rest_reminder = value;
            if let Err(error) = file.save() {
                file.saved.preferences.rest_reminder = previous;
                return Err(error.to_string());
            }
            if let Some(task) = file.pending_save.take() {
                task.abort();
            }
            let preferences = file.saved.preferences;
            drop(file);
            return app
                .emit("pet-preferences", preferences)
                .map_err(|error| error.to_string());
        }
        #[cfg(target_os = "macos")]
        PreferenceChange::OverFullscreen(value) => file.saved.macos_over_fullscreen = value,
    }
    let preferences = file.saved.preferences;
    let saved = if matches!(change, PreferenceChange::Scale(_) | PreferenceChange::Opacity(_)) {
        schedule_settings_save(&app, &mut file);
        Ok(())
    } else {
        if let Some(task) = file.pending_save.take() {
            task.abort();
        }
        file.save()
    };
    drop(file);
    // 角色和配列决定对端窗口怎么画，改完立刻广播。读设置要拿同一把锁，
    // 所以必须放在 drop 之后。
    if matches!(
        change,
        PreferenceChange::Character(_) | PreferenceChange::KeyboardLayout(_)
    ) {
        crate::net::broadcast_state(&app);
    }
    #[cfg(target_os = "linux")]
    if let PreferenceChange::Character(value) = change {
        if let Some(context_menu) = desktop.context_menu.get() {
            let _ = context_menu
                .switch_character
                .set_text(switch_character_label(value));
            let _ = context_menu
                .exclusive_interact
                .set_text(exclusive_interact_label(value));
        }
    }
    if matches!(
        change,
        PreferenceChange::Character(_)
            | PreferenceChange::Opacity(_)
            | PreferenceChange::KeyProjection(_)
            | PreferenceChange::DevicesFacePet(_)
            | PreferenceChange::KeyboardLayout(_)
    ) {
        app.emit("pet-preferences", preferences)
            .map_err(|error| error.to_string())?;
    }
    saved.map_err(|error| error.to_string())
}

#[tauri::command]
pub fn start_pet_dragging(window: WebviewWindow) -> Result<(), String> {
    let label = window.label().to_owned();
    if label != "main" && !label.starts_with("peer-") {
        return Ok(());
    }
    #[cfg(any(windows, target_os = "macos"))]
    {
        // 不用系统的模态拖拽：它会霸占消息循环，对方窗口的 set_position
        // 排队到松手才执行，看起来就是"主窗动、别人不动"。
        // 自己按光标位移搬整组窗口，主窗和对方窗口才能同步。
        begin_group_drag(window);
        Ok(())
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        window.start_dragging().map_err(|error| error.to_string())
    }
}

/// 拖任意一个窗口，整组一起平移。
///
/// 起点记下每个窗口的位置，之后每 8ms 读一次光标，把位移同时加到所有窗口上。
/// 松手（主键抬起）时结束，并把主窗位置记进配置。
#[cfg(any(windows, target_os = "macos"))]
fn begin_group_drag(dragged: WebviewWindow) {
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
        let _ = dragged.start_dragging();
        return;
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
        return;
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
                Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON},
                WindowsAndMessaging::GetCursorPos,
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
            unsafe { GetAsyncKeyState(i32::from(VK_LBUTTON.0)) < 0 }
        }
    }

    pub use platform::{position, primary_down};
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0)
}

/// 一段时间内忽略 Moved 触发的自动排布。
fn suppress_relayout(for_duration: Duration) {
    SUPPRESS_RELAYOUT_UNTIL_MS.store(
        now_ms() + for_duration.as_millis() as u64,
        Ordering::SeqCst,
    );
}

#[tauri::command]
pub async fn open_pet_settings(app: AppHandle) -> Result<(), String> {
    async_runtime::spawn_blocking(move || show_settings(&app))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
}

fn show_settings(app: &AppHandle) -> tauri::Result<()> {
    let desktop = app.state::<Desktop>();
    let _opening = desktop.settings_window.lock().unwrap();
    if let Some(window) = app.get_webview_window("settings") {
        window.unminimize()?;
        window.show()?;
        return window.set_focus();
    }

    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "settings")
        .expect("desktop settings window is configured");
    let builder = WebviewWindowBuilder::from_config(app, config)?;
    #[cfg(target_os = "macos")]
    let builder = builder.inner_size(config.width, MACOS_SETTINGS_HEIGHT);
    #[cfg(windows)]
    let builder = {
        let tray = app
            .tray_by_id("pet-tray")
            .expect("Windows tray is configured");
        // Set the owner at creation so the shell never sees an independent taskbar window.
        builder.owner_raw(tray_owner(&tray)?)
    };
    let window = builder.build()?;
    window.show()?;
    window.set_focus()
}

#[cfg(windows)]
fn clear_window_border(window: &WebviewWindow) {
    if let Ok(hwnd) = window.hwnd() {
        use windows::Win32::Graphics::Dwm::{
            DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE,
        };
        let color = DWMWA_COLOR_NONE;
        // Windows 11 can draw a DWM border even on an undecorated window.
        // Older versions ignore this attribute.
        let _ = unsafe {
            DwmSetWindowAttribute(
                hwnd,
                DWMWA_BORDER_COLOR,
                std::ptr::from_ref(&color).cast(),
                std::mem::size_of_val(&color) as u32,
            )
        };
    }
}

#[cfg(windows)]
fn tray_owner(tray: &TrayIcon) -> tauri::Result<windows::Win32::Foundation::HWND> {
    let owner = tray.with_inner_tray_icon(|icon| icon.window_handle() as usize)?;
    Ok(windows::Win32::Foundation::HWND(owner as *mut _))
}

#[cfg(target_os = "macos")]
fn set_over_fullscreen(app: &AppHandle, enabled: bool) -> tauri::Result<()> {
    app.set_activation_policy(if enabled {
        tauri::ActivationPolicy::Accessory
    } else {
        tauri::ActivationPolicy::Regular
    })?;
    for label in ["main", "pet-menu"] {
        if let Some(window) = app.get_webview_window(label) {
            crate::dock_menu::set_overlay(&window, enabled)?;
        }
    }
    Ok(())
}

#[cfg(target_os = "macos")]
pub fn with_launch_policy(mut app: App) -> App {
    let over_fullscreen = app.path().app_config_dir().is_ok_and(|directory| {
        SettingsFile::load(directory.join("desktop.json"))
            .saved
            .macos_over_fullscreen
    });
    if over_fullscreen {
        app.set_activation_policy(tauri::ActivationPolicy::Accessory);
    }
    app
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
pub fn set_settings_focus(app: &AppHandle, focused: bool) {
    let desktop = app.state::<Desktop>();
    if desktop.settings_focused.swap(focused, Ordering::Relaxed) != focused {
        let _ = app.emit_to("main", "pet-input-enabled", desktop.input_enabled());
    }
}

pub fn setup(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    let mut config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "main")
        .expect("desktop pet window is configured")
        .clone();
    let file = SettingsFile::load(app.path().app_config_dir()?.join("desktop.json"));
    let initial = file.saved.preferences;
    let position = file.saved.position;
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    let click_through = file.saved.click_through;
    #[cfg(target_os = "macos")]
    let macos_input_paused = file.saved.macos_input_paused;
    #[cfg(target_os = "macos")]
    let macos_over_fullscreen = file.saved.macos_over_fullscreen;
    app.manage(Desktop {
        file: Mutex::new(file),
        base_size: LogicalSize::new(config.width, config.height),
        settings_window: Mutex::new(()),
        #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
        visible: AtomicBool::new(true),
        #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
        paused: AtomicBool::new(false),
        #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
        click_through: AtomicBool::new(click_through),
        #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
        pass_through_hover: Mutex::new(None),
        #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
        settings_focused: AtomicBool::new(false),
        #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
        tray_items: OnceLock::new(),
        #[cfg(any(windows, target_os = "macos"))]
        pet_menu_window: Mutex::new(()),
        #[cfg(any(windows, target_os = "macos"))]
        pet_menu_expand_left: AtomicBool::new(false),
        #[cfg(any(windows, target_os = "macos"))]
        pet_menu_focused: AtomicBool::new(false),
        pet_menu_peer: Mutex::new(None),
        #[cfg(target_os = "linux")]
        context_menu: OnceLock::new(),
        #[cfg(windows)]
        always_on_top: AtomicBool::new(initial.always_on_top),
        #[cfg(windows)]
        pending_suspend: Mutex::new(None),
        #[cfg(windows)]
        pending_topmost_recheck: Mutex::new(None),
    });

    let size = app.state::<Desktop>().size(initial.scale);
    #[cfg(target_os = "linux")]
    {
        config.skip_taskbar = true;
    }
    config.width = size.width;
    config.height = size.height;
    config.always_on_top = initial.always_on_top;
    config.visible = false;
    let builder = WebviewWindowBuilder::from_config(app, &config)?;
    #[cfg(target_os = "macos")]
    let builder = builder.visible_on_all_workspaces(true);
    #[cfg(windows)]
    let tray = app
        .tray_by_id("pet-tray")
        .expect("Windows tray is configured");
    let window = builder.build()?;
    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::{BinExt, WidgetExt};

        // GTK falls back to 200×200 if the window's child requests no size.
        if let Some(content) = window.gtk_window()?.child() {
            content.set_size_request(1, 1);
        }
        if !crate::pet_input::linux::is_wayland() {
            crate::linux_presentation::install(&window)?;
        }
    }
    #[cfg(windows)]
    clear_window_border(&window);
    let result = match position {
        Some(position) if position_is_reachable(&window, position, size) => {
            window.set_position(PhysicalPosition::new(position.x, position.y))
        }
        _ => reset_position(&window, size),
    };
    if let Err(error) = result {
        eprintln!("failed to restore pet position: {error}");
    }
    #[cfg(windows)]
    setup_tray(app, &tray)?;
    #[cfg(target_os = "macos")]
    if let Some(tray) = app.tray_by_id("pet-tray") {
        setup_tray(app, &tray)?;
    }
    #[cfg(target_os = "linux")]
    {
        let tray = app.tray_by_id("pet-tray").expect("Linux tray is configured");
        setup_tray(app, &tray)?;
    }
    #[cfg(target_os = "linux")]
    setup_context_menu(app)?;
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    app.on_menu_event(handle_menu_event);
    #[cfg(target_os = "macos")]
    if macos_over_fullscreen {
        set_over_fullscreen(app.handle(), true)?;
    }
    #[cfg(target_os = "macos")]
    crate::dock_menu::install(app.handle());
    #[cfg(target_os = "linux")]
    app.manage(crate::pet_input::linux::PetInput::start(app.handle().clone()));
    window.show()?;
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    if click_through {
        if let Err(error) = window.set_ignore_cursor_events(true) {
            eprintln!("failed to restore click-through: {error}");
            let desktop = app.state::<Desktop>();
            desktop.click_through.store(false, Ordering::Relaxed);
            if let Some(items) = desktop.tray_items.get() {
                let _ = items.click_through.set_text(click_through_label(false));
            }
        } else {
            sync_pass_through_hover(app.handle());
        }
    }
    #[cfg(windows)]
    {
        // Both showing the window and restoring click-through can replace its extended style.
        windows_topmost::ensure_tool_window_style(&window);
        if initial.always_on_top {
            windows_topmost::reassert_topmost(&window);
        }
        windows_topmost::install(app.handle().clone());
    }
    #[cfg(windows)]
    match crate::pet_input::PetInput::start(app.handle().clone()) {
        Ok(input) => {
            app.manage(input);
        }
        Err(error) => eprintln!("failed to start Windows background input: {error}"),
    }
    #[cfg(windows)]
    crate::windows_autostart::sync_elevated_task_path_if_needed();
    #[cfg(target_os = "macos")]
    macos::sync(app.handle(), macos_input_paused);
    if let Ok(position) = window.outer_position() {
        remember_position(app.handle(), position);
    }
    // 陪伴模式要在 Desktop 状态建好之后才能起（net::setup 会读当前角色）。
    if let Err(error) = crate::net::setup(app.handle()) {
        eprintln!("failed to start companion mode: {error}");
    }
    crate::updater::schedule_startup_check(app.handle());
    Ok(())
}

fn position_is_reachable(
    window: &WebviewWindow,
    position: Position,
    size: LogicalSize<f64>,
) -> bool {
    window.available_monitors().is_ok_and(|monitors| {
        monitors.iter().any(|monitor| {
            let area = monitor.work_area();
            let size = size.to_physical::<i32>(monitor.scale_factor());
            let margin = (50.0 * monitor.scale_factor()).round() as i32;
            let visible_width = position
                .x
                .saturating_add(size.width)
                .min(area.position.x + area.size.width as i32)
                .saturating_sub(position.x.max(area.position.x));
            let visible_height = position
                .y
                .saturating_add(size.height)
                .min(area.position.y + area.size.height as i32)
                .saturating_sub(position.y.max(area.position.y));
            visible_width >= margin && visible_height >= margin
        })
    })
}

fn reset_position(window: &WebviewWindow, size: LogicalSize<f64>) -> tauri::Result<()> {
    let monitor = window
        .primary_monitor()?
        .or_else(|| window.current_monitor().ok().flatten());
    if let Some(monitor) = monitor {
        window.set_position(bottom_right(&monitor, size))?;
    }
    Ok(())
}

fn resize_window(window: &WebviewWindow, size: LogicalSize<f64>) -> tauri::Result<()> {
    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::GtkWindowExt;

        let handle = window.clone();
        window.run_on_main_thread(move || match handle.gtk_window() {
            Ok(native) => {
                // GTK uses the default size as a floor for non-resizable windows.
                let width = size.width.round() as i32;
                let height = size.height.round() as i32;
                native.set_default_size(width, height);
                native.resize(width, height);
            }
            Err(error) => eprintln!("failed to resize the GTK pet window: {error}"),
        })?;
    }
    #[cfg(not(target_os = "linux"))]
    window.set_size(size)?;
    if let (Ok(Some(monitor)), Ok(position)) = (window.current_monitor(), window.outer_position()) {
        let area = monitor.work_area();
        let size = size.to_physical::<i32>(monitor.scale_factor());
        let target = PhysicalPosition::new(
            position.x.clamp(
                area.position.x,
                area.position.x + (area.size.width as i32 - size.width).max(0),
            ),
            position.y.clamp(
                area.position.y,
                area.position.y + (area.size.height as i32 - size.height).max(0),
            ),
        );
        if target != position {
            if let Err(error) = window.set_position(target) {
                eprintln!("failed to keep resized pet on screen: {error}");
            }
        }
    }
    Ok(())
}

fn bottom_right(monitor: &Monitor, size: LogicalSize<f64>) -> PhysicalPosition<i32> {
    let area = monitor.work_area();
    let size = size.to_physical::<i32>(monitor.scale_factor());
    let margin = (16.0 * monitor.scale_factor()).round() as i32;
    PhysicalPosition::new(
        area.position.x + (area.size.width as i32 - size.width - margin).max(0),
        area.position.y + (area.size.height as i32 - size.height - margin).max(0),
    )
}

pub fn remember_position(app: &AppHandle, at: PhysicalPosition<i32>) {
    let Some(desktop) = app.try_state::<Desktop>() else {
        return;
    };
    let mut file = desktop.file.lock().unwrap();
    let position = Position { x: at.x, y: at.y };
    if file.saved.position == Some(position) {
        return;
    }
    file.saved.position = Some(position);
    schedule_settings_save(app, &mut file);
}

fn schedule_settings_save(app: &AppHandle, file: &mut SettingsFile) {
    if let Some(task) = file.pending_save.take() {
        task.abort();
    }
    let app = app.clone();
    file.pending_save = Some(async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(250)).await;
        flush_settings(&app);
    }));
}

#[cfg(target_os = "macos")]
pub fn pet_needs_recovery(app: &AppHandle) -> bool {
    app.try_state::<Desktop>().is_some_and(|desktop| {
        !desktop.visible.load(Ordering::Relaxed) || desktop.click_through.load(Ordering::Relaxed)
    })
}

pub fn focus_existing(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    if let Some(desktop) = app.try_state::<Desktop>() {
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        if desktop.click_through.load(Ordering::Relaxed) {
            if let Err(error) = run_menu_action(app, MenuAction::DisablePassThrough) {
                eprintln!("恢复桌宠点击失败: {error}");
            }
        }
        let _ = set_visible(&window, &desktop, true);
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
}

pub fn prepare_for_update_exit(app: &AppHandle) {
    #[cfg(windows)]
    shutdown_windows_topmost(app);
    #[cfg(windows)]
    if let Some(input) = app.try_state::<crate::pet_input::PetInput>() {
        input.stop();
    }
    #[cfg(target_os = "macos")]
    crate::pet_input::macos::stop();
    #[cfg(target_os = "linux")]
    if let Some(input) = app.try_state::<crate::pet_input::linux::PetInput>() {
        input.stop();
    }
    flush_settings(app);
}

#[cfg(windows)]
pub fn shutdown_windows_topmost(app: &AppHandle) {
    windows_topmost::uninstall(app);
}

pub fn flush_settings(app: &AppHandle) {
    if let Some(desktop) = app.try_state::<Desktop>() {
        #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
        if let Some(task) = desktop.pass_through_hover.lock().unwrap().take() {
            task.abort();
        }
        #[cfg(windows)]
        if let Some(task) = desktop.pending_suspend.lock().unwrap().take() {
            task.abort();
        }
        #[cfg(windows)]
        windows_topmost::cancel_pending_recheck(&desktop);
        let mut file = desktop.file.lock().unwrap();
        if file.pending_save.take().is_some() {
            if let Err(error) = file.save() {
                eprintln!("failed to save pet settings: {error}");
            }
        }
    }
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
struct TrayItems {
    visibility: MenuItem<tauri::Wry>,
    pause: MenuItem<tauri::Wry>,
    click_through: MenuItem<tauri::Wry>,
}

#[cfg(target_os = "linux")]
struct ContextMenu {
    menu: tauri::menu::Menu<tauri::Wry>,
    switch_character: MenuItem<tauri::Wry>,
    exclusive_interact: MenuItem<tauri::Wry>,
    pause: MenuItem<tauri::Wry>,
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
fn setup_tray(app: &App, tray: &TrayIcon) -> tauri::Result<()> {
    let desktop = app.state::<Desktop>();
    let click_through = desktop.click_through.load(Ordering::Relaxed);
    let item = |id: &str, label: &str| MenuItem::with_id(app, id, label, true, None::<&str>);
    let items = TrayItems {
        visibility: item("visibility", "隐藏桌宠")?,
        pause: item("pause-input", "暂停键鼠响应")?,
        click_through: item("click-through", click_through_label(click_through))?,
    };
    let menu = MenuBuilder::new(app)
        .text("settings", "设置…")
        .separator()
        .items(&[&items.visibility, &items.pause, &items.click_through])
        .text("reset-position", "重置位置")
        .separator()
        .text("quit", "退出")
        .build()?;
    tray.set_menu(Some(menu))?;
    let _ = desktop.tray_items.set(items);
    Ok(())
}

#[cfg(target_os = "linux")]
fn setup_context_menu(app: &App) -> tauri::Result<()> {
    let desktop = app.state::<Desktop>();
    let item = |id: &str, label: &str| MenuItem::with_id(app, id, label, true, None::<&str>);
    let character = desktop.file.lock().unwrap().saved.preferences.character;
    let switch_character = item("switch-character", switch_character_label(character))?;
    let exclusive_interact = item("interact-exclusive", exclusive_interact_label(character))?;
    let eat_menu = SubmenuBuilder::new(app, "吃点啥")
        .text("interact-noodle", "吃泡面")
        .text("interact-drumstick", "吃鸡腿")
        .build()?;
    let drink_menu = SubmenuBuilder::new(app, "喝点啥")
        .text("interact-tea", "喝热茶")
        .text("interact-boba", "喝珍珠奶茶")
        .build()?;
    let do_menu = SubmenuBuilder::new(app, "做点啥")
        .text("interact-cheek-rub", "揉脸")
        .text("interact-stretch", "伸懒腰")
        .text("interact-whistle", "吹口哨")
        .items(&[&exclusive_interact])
        .text("interact-fishing", "摸会儿鱼")
        .text("interact-phone", "玩会儿手机")
        .text("interact-sleep", "趴着睡会儿")
        .build()?;
    let interact_menu = SubmenuBuilder::new(app, "互动")
        .items(&[&eat_menu, &drink_menu, &do_menu])
        .build()?;
    let pause = item("pause-input", "暂停键鼠响应")?;
    let context_menu = MenuBuilder::new(app)
        .text("settings", "设置…")
        .separator()
        .items(&[&switch_character, &interact_menu])
        .text("visibility", "隐藏桌宠")
        .items(&[&pause])
        .text("click-through", "开启鼠标穿透")
        .separator()
        .text("quit", "退出")
        .build()?;
    let _ = desktop.context_menu.set(ContextMenu {
        menu: context_menu,
        switch_character,
        exclusive_interact,
        pause,
    });
    Ok(())
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
fn menu_action_for_id(
    id: &str,
    visible: bool,
    paused: bool,
    click_through: bool,
    character: Character,
) -> Option<MenuAction> {
    Some(match id {
        "settings" => MenuAction::Settings,
        "switch-character" => MenuAction::SwitchCharacter,
        "interact-noodle" => MenuAction::Interact(PetInteraction::Noodle),
        "interact-drumstick" => MenuAction::Interact(PetInteraction::Drumstick),
        "interact-fishing" => MenuAction::Interact(PetInteraction::Fishing),
        "interact-phone" => MenuAction::Interact(PetInteraction::Phone),
        "interact-sleep" => MenuAction::Interact(PetInteraction::Sleep),
        "interact-tea" => MenuAction::Interact(PetInteraction::Tea),
        "interact-boba" => MenuAction::Interact(PetInteraction::Boba),
        "interact-cheek-rub" => MenuAction::Interact(PetInteraction::CheekRub),
        "interact-stretch" => MenuAction::Interact(PetInteraction::Stretch),
        "interact-whistle" => MenuAction::Interact(PetInteraction::Whistle),
        "interact-exclusive" => match character {
            Character::一二 => MenuAction::Interact(PetInteraction::Makeup),
            Character::布布 => MenuAction::Interact(PetInteraction::NosePick),
        },
        "visibility" if visible => MenuAction::Hide,
        "visibility" => MenuAction::Show,
        "pause-input" if paused => MenuAction::Resume,
        "pause-input" => MenuAction::Pause,
        "click-through" if click_through => MenuAction::DisablePassThrough,
        "click-through" => MenuAction::EnablePassThrough,
        "reset-position" => MenuAction::Reset,
        "quit" => MenuAction::Quit,
        _ => return None,
    })
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
fn handle_menu_event(app: &AppHandle, event: tauri::menu::MenuEvent) {
    let desktop = app.state::<Desktop>();
    let id = event.id().as_ref();
    let character = if id == "interact-exclusive" {
        desktop.file.lock().unwrap().saved.preferences.character
    } else {
        Character::default()
    };
    let Some(action) = menu_action_for_id(
        id,
        desktop.visible.load(Ordering::Relaxed),
        desktop.paused.load(Ordering::Relaxed),
        desktop.click_through.load(Ordering::Relaxed),
        character,
    ) else {
        return;
    };
    if let Err(error) = run_menu_action(app, action) {
        eprintln!("failed to apply menu action: {error}");
    }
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
                    let handler = TrySuspendCompletedHandler::create(Box::new(
                        move |_hr, succeeded| {
                            if succeeded
                                && app_on_done
                                    .try_state::<Desktop>()
                                    .is_some_and(|desktop| desktop.visible.load(Ordering::Relaxed))
                            {
                                let _ = webview3_on_done.Resume();
                                let _ = controller_on_done.SetIsVisible(true);
                            }
                            Ok(())
                        },
                    ));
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
fn set_visible(window: &WebviewWindow, desktop: &Desktop, visible: bool) -> tauri::Result<()> {
    #[cfg(windows)]
    if let Some(task) = desktop.pending_suspend.lock().unwrap().take() {
        task.abort();
    }
    desktop.visible.store(visible, Ordering::Relaxed);
    // 对方窗口跟着主窗一起显隐，否则隐藏桌宠后它们还挂在桌面上。
    for label in window.app_handle().webview_windows().into_keys() {
        if !label.starts_with("peer-") {
            continue;
        }
        let Some(target) = window.app_handle().get_webview_window(&label) else {
            continue;
        };
        if visible {
            let _ = target.show();
            if desktop.click_through.load(Ordering::Relaxed) {
                let _ = target.set_ignore_cursor_events(true);
            }
        } else {
            let _ = target.hide();
        }
    }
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
            *desktop.pending_suspend.lock().unwrap() = Some(handle);
        }
    }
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

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PetInteraction {
    Noodle,
    Drumstick,
    Tea,
    Boba,
    CheekRub,
    Stretch,
    Whistle,
    Makeup,
    NosePick,
    Fishing,
    Phone,
    Sleep,
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MenuAction {
    Settings,
    SwitchCharacter,
    Interact(PetInteraction),
    Hide,
    Show,
    Pause,
    Resume,
    EnablePassThrough,
    DisablePassThrough,
    Reset,
    Quit,
    /// 对方窗口右键：揉他的头 / 捏他的脸。发给对方，让他在主窗感觉到。
    /// peer_id 前端不知道，close_pet_menu 从打开时记的那份补；default 让它不传也能过。
    TouchPeer {
        kind: TouchKind,
        #[serde(default)]
        peer_id: String,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TouchKind {
    Rub,
    Pinch,
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
pub fn run_menu_action(app: &AppHandle, action: MenuAction) -> Result<(), String> {
    let desktop = app.state::<Desktop>();
    if matches!(action, MenuAction::Quit) {
        static EXITING: AtomicBool = AtomicBool::new(false);
        if !EXITING.swap(true, Ordering::Relaxed) {
            #[cfg(any(windows, target_os = "macos"))]
            {
                let menu_app = app.clone();
                async_runtime::spawn_blocking(move || destroy_pet_menu(&menu_app));
            }
            if let Some(window) = app.get_webview_window("main") {
                if !desktop.visible.load(Ordering::Relaxed) {
                    let _ = set_visible(&window, &desktop, true);
                } else {
                    let _ = window.show();
                }
                let _ = window.emit("pet-exit", ());
            }
            let handle = app.clone();
            async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(2850)).await;
                handle.exit(0);
            });
        }
        return Ok(());
    }
    // 对方窗口右键：不需要主窗，提前处理。
    if let MenuAction::TouchPeer { kind, peer_id } = action {
        let hub = app.state::<crate::net::Hub>();
        let kind = match kind {
            TouchKind::Rub => "rub",
            TouchKind::Pinch => "pinch",
        };
        // 这一下要两边都看得见：
        //   target=peer → 投给对方主窗，他看到自己被揉
        //   onTouch(target=self) → 投给本地的对方窗口，我这边那只也要动
        // 之前只发前者，右键的人自己屏幕上毫无反馈，看起来就是「点了没反应」。
        hub.send_touch("peer", kind, 0.0, 0.0, true, Some(&peer_id))?;
        let local = serde_json::json!({
            "id": peer_id,
            "target": "self",
            "kind": kind,
            "x": 0.0,
            "y": 0.0,
            "on": true,
        });
        crate::net::call_peer(app, &peer_id, "onTouch", local);
        // 按下 → 400ms 后松开。对方主窗的 remoteRub / remotePinch 靠 TTL，
        // 不发 off 的话他的手会一直举着。
        let app = app.clone();
        let peer_for_local = peer_id.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(400)).await;
            if let Some(hub) = app.try_state::<crate::net::Hub>() {
                let _ = hub.send_touch("peer", kind, 0.0, 0.0, false, Some(&peer_for_local));
            }
            let local = serde_json::json!({
                "id": peer_for_local,
                "target": "self",
                "kind": kind,
                "x": 0.0,
                "y": 0.0,
                "on": false,
            });
            crate::net::call_peer(&app, &peer_for_local, "onTouch", local);
        });
        return Ok(());
    }
    if matches!(action, MenuAction::SwitchCharacter) {
        let next = desktop
            .file
            .lock()
            .unwrap()
            .saved
            .preferences
            .character
            .other();
        return set_pet_preference(app.clone(), desktop, PreferenceChange::Character(next));
    }
    let window = app.get_webview_window("main").ok_or("找不到桌宠窗口")?;
    let apply = || -> tauri::Result<()> {
        match action {
            MenuAction::Settings => {
                let app = app.clone();
                async_runtime::spawn(async move {
                    if let Err(error) = open_pet_settings(app).await {
                        eprintln!("打开设置失败: {error}");
                    }
                });
            }
            MenuAction::SwitchCharacter => unreachable!(),
            MenuAction::Interact(interaction) => {
                window.emit("pet-interact", interaction)?;
            }
            // 上面提前 return 了，到不了这里。
            MenuAction::TouchPeer { .. } => {}

            MenuAction::Hide | MenuAction::Show => {
                set_visible(&window, &desktop, matches!(action, MenuAction::Show))?;
            }
            MenuAction::Pause | MenuAction::Resume => {
                let paused = matches!(action, MenuAction::Pause);
                let label = if paused {
                    "恢复键鼠响应"
                } else {
                    "暂停键鼠响应"
                };
                desktop.paused.store(paused, Ordering::Relaxed);
                let _ = window.emit("pet-input-enabled", desktop.input_enabled());
                if let Some(items) = desktop.tray_items.get() {
                    items.pause.set_text(label)?;
                }
                #[cfg(target_os = "linux")]
                if let Some(context_menu) = desktop.context_menu.get() {
                    context_menu.pause.set_text(label)?;
                }
            }
            MenuAction::EnablePassThrough | MenuAction::DisablePassThrough => {
                let enabled = matches!(action, MenuAction::EnablePassThrough);
                window.set_ignore_cursor_events(enabled)?;
                #[cfg(windows)]
                {
                    windows_topmost::ensure_tool_window_style(&window);
                    if desktop.always_on_top.load(Ordering::Relaxed)
                        && desktop.visible.load(Ordering::Relaxed)
                    {
                        windows_topmost::reassert_topmost(&window);
                    }
                }
                desktop.click_through.store(enabled, Ordering::Relaxed);
                if let Some(items) = desktop.tray_items.get() {
                    items.click_through.set_text(click_through_label(enabled))?;
                }
                sync_pass_through_hover(app);
                let mut file = desktop.file.lock().unwrap();
                let previous = file.saved.click_through;
                if previous != enabled {
                    file.saved.click_through = enabled;
                    if let Err(error) = file.save() {
                        file.saved.click_through = previous;
                        return Err(error.into());
                    }
                    if let Some(task) = file.pending_save.take() {
                        task.abort();
                    }
                }
            }
            MenuAction::Reset => {
                let scale = desktop.file.lock().unwrap().saved.preferences.scale;
                reset_position(&window, desktop.size(scale))?;
                set_visible(&window, &desktop, true)?;
            }
            MenuAction::Quit => unreachable!(),
        }
        Ok(())
    };
    apply().map_err(|e| e.to_string())
}

#[cfg(any(windows, target_os = "macos"))]
#[tauri::command]
pub async fn open_pet_menu(window: WebviewWindow, x: f64, y: f64) -> Result<(), String> {
    // 对方窗口右键：记下「给谁的」，菜单只显示互动项。主窗照旧。
    let label = window.label().to_owned();
    let peer_id = label.strip_prefix("peer-").map(str::to_owned);
    if label != "main" && peer_id.is_none() {
        return Err("请从桌宠打开菜单".into());
    }
    *window.app_handle().state::<Desktop>().pet_menu_peer.lock().unwrap() = peer_id;
    async_runtime::spawn_blocking(move || show_pet_menu(&window, x, y))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
}

#[cfg(any(windows, target_os = "macos"))]
fn show_pet_menu(window: &WebviewWindow, x: f64, y: f64) -> tauri::Result<()> {
    use tauri::LogicalPosition;

    let app = window.app_handle();
    let desktop = app.state::<Desktop>();
    let _guard = desktop.pet_menu_window.lock().unwrap();

    let scale = window.scale_factor()?;
    let origin = window.inner_position()?.to_logical::<f64>(scale);
    let anchor = LogicalPosition::new(origin.x + x, origin.y + y);

    // Windows locates monitors in physical pixels; CoreGraphics uses screen points.
    #[cfg(windows)]
    let point = anchor.to_physical::<f64>(scale);
    #[cfg(target_os = "macos")]
    let point = anchor;

    let mut config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "pet-menu")
        .expect("pet menu config")
        .clone();
    // 对方窗口的菜单只有两项，窗口按内容缩小，否则下面一大块空白。
    if desktop.pet_menu_peer.lock().unwrap().is_some() {
        config.width = 180.0;
        config.height = 76.0;
    }

    let mut left = point.x;
    let mut top = point.y;
    let mut expand_left = false;
    if let Some(monitor) = window
        .monitor_from_point(left, top)?
        .or(window.current_monitor()?)
    {
        let area = monitor.work_area();
        let dpi = monitor.scale_factor();
        #[cfg(windows)]
        let (start, span, size, root_width) = (
            area.position.cast::<f64>(),
            area.size.cast::<f64>(),
            LogicalSize::new(config.width, config.height).to_physical::<f64>(dpi),
            PET_MENU_ROOT_WIDTH * dpi,
        );
        #[cfg(target_os = "macos")]
        let (start, span, size, root_width) = (
            area.position.to_logical::<f64>(dpi),
            area.size.to_logical::<f64>(dpi),
            LogicalSize::new(config.width, config.height),
            PET_MENU_ROOT_WIDTH,
        );
        (left, expand_left) =
            place_menu_horizontal(left, size.width, root_width, start.x, span.width);
        top = fit_menu_axis(top, size.height, start.y, span.height);
    }

    desktop
        .pet_menu_expand_left
        .store(expand_left, Ordering::Relaxed);
    desktop.pet_menu_focused.store(false, Ordering::Relaxed);

    let menu = if let Some(existing) = app.get_webview_window("pet-menu") {
        let _ = existing.emit("pet-menu-layout", expand_left);
        existing
    } else {
        let builder = WebviewWindowBuilder::from_config(app, &config)?;
        #[cfg(windows)]
        let builder = builder.owner(window)?;
        #[cfg(target_os = "macos")]
        let builder = builder.visible_on_all_workspaces(true);
        let created = builder.build()?;
        #[cfg(windows)]
        clear_window_border(&created);
        #[cfg(target_os = "macos")]
        if desktop.file.lock().unwrap().saved.macos_over_fullscreen {
            let _ = crate::dock_menu::set_overlay(&created, true);
        }
        created
    };

    #[cfg(windows)]
    menu.set_position(PhysicalPosition::new(
        left.round() as i32,
        top.round() as i32,
    ))?;
    #[cfg(target_os = "macos")]
    menu.set_position(LogicalPosition::new(left, top))?;
    menu.show()?;
    menu.set_focus()
}

#[cfg(any(windows, target_os = "macos"))]
pub fn note_pet_menu_focus(app: &AppHandle) {
    if let Some(desktop) = app.try_state::<Desktop>() {
        desktop.pet_menu_focused.store(true, Ordering::Relaxed);
    }
}

#[cfg(any(windows, target_os = "macos"))]
pub fn should_destroy_pet_menu_on_blur(app: &AppHandle) -> bool {
    app.try_state::<Desktop>()
        .is_some_and(|desktop| desktop.pet_menu_focused.swap(false, Ordering::Relaxed))
}

#[cfg(any(windows, target_os = "macos"))]
pub fn destroy_pet_menu(app: &AppHandle) {
    let Some(desktop) = app.try_state::<Desktop>() else {
        return;
    };
    let _guard = desktop.pet_menu_window.lock().unwrap();
    desktop.pet_menu_focused.store(false, Ordering::Relaxed);
    if let Some(menu) = app.get_webview_window("pet-menu") {
        let _ = menu.hide();
        let _ = menu.destroy();
    }
    #[cfg(windows)]
    windows_topmost::reassert_if_topmost_lost(app);
}

#[cfg(any(windows, target_os = "macos"))]
fn place_menu_horizontal(
    anchor: f64,
    total_width: f64,
    root_width: f64,
    start: f64,
    span: f64,
) -> (f64, bool) {
    let end = start + span;
    if anchor + total_width <= end {
        let left = anchor.clamp(start, (end - total_width).max(start));
        return (left, false);
    }
    let preferred = if anchor + root_width <= end {
        anchor + root_width - total_width
    } else {
        anchor - total_width
    };
    let left = preferred.clamp(start, (end - total_width).max(start));
    (left, true)
}

#[cfg(any(windows, target_os = "macos"))]
fn fit_menu_axis(anchor: f64, size: f64, start: f64, span: f64) -> f64 {
    let end = start + span;
    let origin = if anchor + size > end {
        anchor - size
    } else {
        anchor
    };
    origin.clamp(start, (end - size).max(start))
}

#[cfg(any(windows, target_os = "macos"))]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PetMenuState {
    paused: bool,
    character: Character,
    expand_left: bool,
    /// 非空 = 这次是从对方窗口打开的，只显示揉头 / 捏脸。
    peer_id: Option<String>,
    /// 那个对端的角色。菜单主题跟它走 —— 右键布布看到布布色，右键一二看到一二色。
    peer_character: Option<String>,
}

#[cfg(any(windows, target_os = "macos"))]
#[tauri::command]
pub fn pet_menu_state(app: AppHandle, desktop: State<'_, Desktop>) -> PetMenuState {
    // 一次拿锁，算完两个字段。同一个 std::sync::Mutex 在一个表达式里 lock 两次会死锁 ——
    // 第一个临时 guard 活到语句结束，第二次 lock 永远等下去。右键菜单就是这么卡死的。
    let (peer_id, peer_character) = {
        let guard = desktop.pet_menu_peer.lock().unwrap();
        let id = guard.clone();
        let character = id
            .as_deref()
            .and_then(|id| app.try_state::<crate::net::Hub>().and_then(|hub| hub.peer_character(id)));
        (id, character)
    };
    PetMenuState {
        paused: desktop.paused.load(Ordering::Relaxed),
        character: desktop.file.lock().unwrap().saved.preferences.character,
        expand_left: desktop.pet_menu_expand_left.load(Ordering::Relaxed),
        peer_id,
        peer_character,
    }
}

#[cfg(any(windows, target_os = "macos"))]
#[tauri::command]
pub fn close_pet_menu(window: WebviewWindow, action: Option<MenuAction>) -> Result<(), String> {
    if window.label() != "pet-menu" {
        return Err("请从桌宠菜单操作".into());
    }
    let app = window.app_handle().clone();
    if let Some(desktop) = app.try_state::<Desktop>() {
        desktop.pet_menu_focused.store(false, Ordering::Relaxed);
    }
    let _ = window.hide();
    let result = if let Some(mut action) = action {
        // 对方窗口菜单的点击不带 peer_id（前端不知道），从打开时记的那份补上。
        if let MenuAction::TouchPeer { peer_id, .. } = &mut action {
            *peer_id = app
                .state::<Desktop>()
                .pet_menu_peer
                .lock()
                .unwrap()
                .clone()
                .unwrap_or_default();
        }
        run_menu_action(&app, action)
    } else {
        Ok(())
    };
    // Destroy the on-demand WebView2/WKWebView window after dismissing so no hidden webview lingers in memory.
    async_runtime::spawn_blocking(move || destroy_pet_menu(&app));
    result
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
#[tauri::command]
pub async fn open_pet_menu(app: AppHandle) -> Result<(), String> {
    open_pet_settings(app).await
}

#[cfg(target_os = "linux")]
#[tauri::command]
pub async fn open_pet_menu(window: WebviewWindow, x: f64, y: f64) -> Result<(), String> {
    if window.label() != "main" {
        return Err("请从桌宠打开菜单".into());
    }
    let menu = window
        .state::<Desktop>()
        .context_menu
        .get()
        .ok_or("找不到桌宠菜单")?
        .menu
        .clone();
    async_runtime::spawn_blocking(move || {
        window.popup_menu_at(&menu, tauri::LogicalPosition::new(x, y))
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
fn normalize_pass_through_cursor(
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
fn current_pass_through_cursor(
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
    let cursor = window.cursor_position().ok()?;
    let origin = window.inner_position().ok()?;
    let size = window.inner_size().ok()?;
    #[cfg(target_os = "macos")]
    let (cursor_x, cursor_y, origin_x, origin_y, width, height) = {
        let window_scale = window.scale_factor().ok()?;
        let cursor_scale = window
            .primary_monitor()
            .ok()
            .flatten()
            .map(|monitor| monitor.scale_factor())
            .unwrap_or(window_scale);
        let cursor = cursor.to_logical::<f64>(cursor_scale);
        let origin = origin.to_logical::<f64>(window_scale);
        let size = size.to_logical::<f64>(window_scale);
        (cursor.x, cursor.y, origin.x, origin.y, size.width, size.height)
    };
    #[cfg(not(target_os = "macos"))]
    let (cursor_x, cursor_y, origin_x, origin_y, width, height) = (
        cursor.x,
        cursor.y,
        f64::from(origin.x),
        f64::from(origin.y),
        f64::from(size.width),
        f64::from(size.height),
    );
    normalize_pass_through_cursor(cursor_x, cursor_y, origin_x, origin_y, width, height)
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
fn sync_pass_through_hover(app: &AppHandle) {
    let Some(desktop) = app.try_state::<Desktop>() else {
        return;
    };
    let mut watcher = desktop.pass_through_hover.lock().unwrap();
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
        loop {
            let Some(desktop) = handle.try_state::<Desktop>() else {
                break;
            };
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

#[cfg(windows)]
mod windows_topmost {
    use std::{
        sync::{
            atomic::{AtomicBool, Ordering},
            Mutex, OnceLock,
        },
        time::{Duration, Instant},
    };

    use tauri::{async_runtime, AppHandle, Manager, WebviewWindow};
    use windows::Win32::{
        Foundation::{GetLastError, SetLastError, ERROR_SUCCESS, HWND, RECT},
        UI::{
            Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK},
            WindowsAndMessaging::{
                GetClassNameW, GetForegroundWindow, GetTopWindow, GetWindow, GetWindowRect,
                GetWindowThreadProcessId, IsIconic, IsWindowVisible, SetWindowPos,
                EVENT_SYSTEM_FOREGROUND, GWL_EXSTYLE, GW_HWNDNEXT, HWND_TOPMOST, SWP_FRAMECHANGED,
                SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, WINEVENT_OUTOFCONTEXT,
                WINEVENT_SKIPOWNPROCESS, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
            },
        },
    };

    use super::Desktop;

    pub(super) const MAX_REASSERT_ATTEMPTS: u8 = 2;
    pub(super) const REASSERT_COOLDOWN: Duration = Duration::from_millis(120);
    const FOREGROUND_RECHECK_DELAY: Duration = Duration::from_millis(180);
    const MAX_Z_ORDER_WALK: usize = 4096;

    static ACTIVE: AtomicBool = AtomicBool::new(false);
    static APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();
    static FOREGROUND_HOOK: Mutex<Option<isize>> = Mutex::new(None);
    static RETRY_GUARD: Mutex<TopmostRetryGuard> = Mutex::new(TopmostRetryGuard::new());

    #[derive(Debug)]
    pub(super) struct TopmostRetryGuard {
        last_fg: isize,
        attempts: u8,
        last_attempt: Option<Instant>,
    }

    impl TopmostRetryGuard {
        pub(super) const fn new() -> Self {
            Self {
                last_fg: 0,
                attempts: 0,
                last_attempt: None,
            }
        }

        pub(super) fn reset(&mut self) {
            self.last_fg = 0;
            self.attempts = 0;
            self.last_attempt = None;
        }

        pub(super) fn should_reassert(
            &mut self,
            fg_hwnd: isize,
            lost_topmost: bool,
            now: Instant,
        ) -> bool {
            if self.last_fg != fg_hwnd {
                self.last_fg = fg_hwnd;
                self.attempts = 0;
                self.last_attempt = None;
            }
            if self.attempts >= MAX_REASSERT_ATTEMPTS {
                return false;
            }
            if !lost_topmost
                && self
                    .last_attempt
                    .is_some_and(|last| now.saturating_duration_since(last) < REASSERT_COOLDOWN)
            {
                return false;
            }
            self.attempts = self.attempts.saturating_add(1);
            self.last_attempt = Some(now);
            true
        }
    }

    pub(super) fn is_system_shell_window(class_name: &str) -> bool {
        matches!(
            class_name,
            "Shell_TrayWnd"
                | "Shell_SecondaryTrayWnd"
                | "Progman"
                | "WorkerW"
                | "Windows.UI.Core.CoreWindow"
                | "XamlExplorerHostIslandWindow"
                | "ControlCenterWindow"
                | "TopLevelWindowForOverflowXamlIsland"
                | "NotifyIconOverflowWindow"
                | "MultitaskingViewFrame"
                | "TaskListThumbnailWnd"
                | "PopupHost"
        )
    }

    #[cfg(target_pointer_width = "64")]
    unsafe fn get_ex_style(hwnd: HWND) -> isize {
        windows::Win32::UI::WindowsAndMessaging::GetWindowLongPtrW(hwnd, GWL_EXSTYLE)
    }

    #[cfg(target_pointer_width = "32")]
    unsafe fn get_ex_style(hwnd: HWND) -> isize {
        windows::Win32::UI::WindowsAndMessaging::GetWindowLongW(hwnd, GWL_EXSTYLE) as isize
    }

    #[cfg(target_pointer_width = "64")]
    unsafe fn set_ex_style(hwnd: HWND, value: isize) -> isize {
        windows::Win32::UI::WindowsAndMessaging::SetWindowLongPtrW(hwnd, GWL_EXSTYLE, value)
    }

    #[cfg(target_pointer_width = "32")]
    unsafe fn set_ex_style(hwnd: HWND, value: isize) -> isize {
        windows::Win32::UI::WindowsAndMessaging::SetWindowLongW(hwnd, GWL_EXSTYLE, value as i32)
            as isize
    }

    fn apply_tool_window_style(hwnd: HWND) {
        unsafe {
            SetLastError(ERROR_SUCCESS);
            let ex = get_ex_style(hwnd);
            if ex == 0 {
                if let Err(error) = GetLastError().ok() {
                    eprintln!("failed to read pet window extended style: {error}");
                    return;
                }
            }
            let desired = (ex | (WS_EX_TOOLWINDOW.0 as isize)) & !(WS_EX_APPWINDOW.0 as isize);
            if desired == ex {
                return;
            }

            SetLastError(ERROR_SUCCESS);
            if set_ex_style(hwnd, desired) == 0 {
                if let Err(error) = GetLastError().ok() {
                    eprintln!("failed to set pet window extended style: {error}");
                    return;
                }
            }
            if let Err(error) = SetWindowPos(
                hwnd,
                None,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            ) {
                eprintln!("failed to refresh pet window frame: {error}");
            }
        }
    }

    fn apply_topmost_no_activate(hwnd: HWND) {
        unsafe {
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
    }

    fn has_topmost_style(hwnd: HWND) -> bool {
        unsafe { (get_ex_style(hwnd) & (WS_EX_TOPMOST.0 as isize)) != 0 }
    }

    fn window_pid(hwnd: HWND) -> u32 {
        let mut pid = 0u32;
        unsafe {
            let _ = GetWindowThreadProcessId(hwnd, Some(&mut pid));
        }
        pid
    }

    fn window_class_name(hwnd: HWND) -> String {
        let mut buf = [0u16; 96];
        let len = unsafe { GetClassNameW(hwnd, &mut buf) };
        if len <= 0 {
            return String::new();
        }
        String::from_utf16_lossy(&buf[..len as usize])
    }

    fn rects_overlap(a: HWND, b: HWND) -> bool {
        let mut ra = RECT::default();
        let mut rb = RECT::default();
        unsafe {
            if GetWindowRect(a, &mut ra).is_err() || GetWindowRect(b, &mut rb).is_err() {
                return false;
            }
        }
        ra.left < rb.right && ra.right > rb.left && ra.top < rb.bottom && ra.bottom > rb.top
    }

    fn is_window_above(candidate: HWND, target: HWND) -> bool {
        if candidate.0.is_null() || target.0.is_null() || candidate == target {
            return false;
        }
        let Ok(mut current) = (unsafe { GetTopWindow(None) }) else {
            return false;
        };
        for _ in 0..MAX_Z_ORDER_WALK {
            if current.0.is_null() {
                break;
            }
            if current == candidate {
                return true;
            }
            if current == target {
                return false;
            }
            match unsafe { GetWindow(current, GW_HWNDNEXT) } {
                Ok(next) => current = next,
                Err(_) => break,
            }
        }
        false
    }

    fn run_on_window_thread(window: &WebviewWindow, action: impl FnOnce(HWND) + Send + 'static) {
        let target = window.clone();
        let _ = window.run_on_main_thread(move || {
            if let Ok(hwnd) = target.hwnd() {
                action(hwnd);
            }
        });
    }

    pub fn ensure_tool_window_style(window: &WebviewWindow) {
        run_on_window_thread(window, apply_tool_window_style);
    }

    pub fn reassert_topmost(window: &WebviewWindow) {
        run_on_window_thread(window, |hwnd| unsafe {
            if IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool() {
                apply_topmost_no_activate(hwnd);
            }
        });
    }

    fn is_topmost_active(app: &AppHandle) -> bool {
        ACTIVE.load(Ordering::Acquire)
            && app.try_state::<Desktop>().is_some_and(|desktop| {
                desktop.always_on_top.load(Ordering::Relaxed)
                    && desktop.visible.load(Ordering::Relaxed)
            })
    }

    fn try_reassert_with_guard(main_hwnd: HWND, fg: HWND, lost_topmost: bool) {
        let allowed = RETRY_GUARD
            .try_lock()
            .map(|mut guard| guard.should_reassert(fg.0 as isize, lost_topmost, Instant::now()))
            .unwrap_or(false);
        if allowed {
            apply_topmost_no_activate(main_hwnd);
        }
    }

    pub fn reassert_if_topmost_lost(app: &AppHandle) {
        if !is_topmost_active(app) {
            return;
        }
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            if !is_topmost_active(&handle) {
                return;
            }
            let Some(window) = handle.get_webview_window("main") else {
                return;
            };
            let Ok(hwnd) = window.hwnd() else {
                return;
            };
            unsafe {
                if IsWindowVisible(hwnd).as_bool()
                    && !IsIconic(hwnd).as_bool()
                    && !has_topmost_style(hwnd)
                {
                    apply_topmost_no_activate(hwnd);
                }
            }
        });
    }

    pub fn reset_retry_state() {
        if let Ok(mut guard) = RETRY_GUARD.try_lock() {
            guard.reset();
        }
    }

    pub fn cancel_pending_recheck(desktop: &Desktop) {
        if let Ok(mut slot) = desktop.pending_topmost_recheck.lock() {
            if let Some(task) = slot.take() {
                task.abort();
            }
        }
    }

    pub fn install(app: AppHandle) {
        let _ = APP_HANDLE.set(app);
        ACTIVE.store(true, Ordering::Release);
        let Ok(mut slot) = FOREGROUND_HOOK.lock() else {
            return;
        };
        if slot.is_some() {
            return;
        }
        let hook = unsafe {
            SetWinEventHook(
                EVENT_SYSTEM_FOREGROUND,
                EVENT_SYSTEM_FOREGROUND,
                None,
                Some(foreground_event_proc),
                0,
                0,
                WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
            )
        };
        if !hook.is_invalid() {
            *slot = Some(hook.0 as isize);
        }
    }

    pub fn uninstall(app: &AppHandle) {
        ACTIVE.store(false, Ordering::Release);
        if let Some(desktop) = app.try_state::<Desktop>() {
            cancel_pending_recheck(&desktop);
        }
        let hook = FOREGROUND_HOOK
            .lock()
            .ok()
            .and_then(|mut slot| slot.take());
        if let Some(raw) = hook {
            let _ = app.run_on_main_thread(move || {
                let _ = unsafe { UnhookWinEvent(HWINEVENTHOOK(raw as *mut _)) };
            });
        }
    }

    fn schedule_recheck(app: &AppHandle, desktop: &Desktop) {
        let Ok(mut slot) = desktop.pending_topmost_recheck.try_lock() else {
            return;
        };
        if let Some(previous) = slot.take() {
            previous.abort();
        }
        let handle = app.clone();
        *slot = Some(async_runtime::spawn(async move {
            tokio::time::sleep(FOREGROUND_RECHECK_DELAY).await;
            if !ACTIVE.load(Ordering::Acquire) {
                return;
            }
            let app_for_main = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                evaluate_and_reassert(&app_for_main, None, false);
            });
        }));
    }

    fn evaluate_and_reassert(
        app: &AppHandle,
        hinted_fg: Option<HWND>,
        allow_schedule_recheck: bool,
    ) {
        if !is_topmost_active(app) {
            return;
        }
        let Some(desktop) = app.try_state::<Desktop>() else {
            return;
        };
        if let Some(menu) = app.get_webview_window("pet-menu") {
            if menu.is_visible().unwrap_or(true) {
                return;
            }
        }
        let Some(window) = app.get_webview_window("main") else {
            return;
        };
        let Ok(main_hwnd) = window.hwnd() else {
            return;
        };
        if unsafe { !IsWindowVisible(main_hwnd).as_bool() || IsIconic(main_hwnd).as_bool() } {
            return;
        }

        let live_fg = unsafe { GetForegroundWindow() };
        let fg = if !live_fg.0.is_null() {
            live_fg
        } else if let Some(hint) = hinted_fg.filter(|h| !h.0.is_null()) {
            hint
        } else {
            return;
        };
        if fg == main_hwnd || window_pid(fg) == std::process::id() {
            return;
        }

        let fg_class = window_class_name(fg);
        if is_system_shell_window(&fg_class) {
            return;
        }

        let fg_visible = unsafe { IsWindowVisible(fg).as_bool() && !IsIconic(fg).as_bool() };
        let lost_topmost = !has_topmost_style(main_hwnd);
        if has_topmost_style(fg) {
            if lost_topmost && (!fg_visible || !rects_overlap(fg, main_hwnd)) {
                try_reassert_with_guard(main_hwnd, fg, true);
            }
            return;
        }

        let occluded = fg_visible && rects_overlap(fg, main_hwnd) && is_window_above(fg, main_hwnd);
        if lost_topmost || occluded {
            try_reassert_with_guard(main_hwnd, fg, lost_topmost);
        }
        if allow_schedule_recheck && fg_visible {
            schedule_recheck(app, &desktop);
        }
    }

    unsafe extern "system" fn foreground_event_proc(
        _hook: HWINEVENTHOOK,
        event: u32,
        hwnd: HWND,
        _id_object: i32,
        _id_child: i32,
        _event_thread: u32,
        _event_time: u32,
    ) {
        if event != EVENT_SYSTEM_FOREGROUND || !ACTIVE.load(Ordering::Acquire) {
            return;
        }
        let Some(app) = APP_HANDLE.get() else {
            return;
        };
        evaluate_and_reassert(app, Some(hwnd), true);
    }
}


pub fn peer_label(id: &str) -> String {
    let safe: String = id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(40)
        .collect();
    format!("peer-{}", if safe.is_empty() { "unknown".to_owned() } else { safe })
}

/// 把所有对端窗口排开。规则：
/// 1. 主窗在左半屏就往右排，在右半屏就往左排；
/// 2. 这一行放不下的换到下一行；
/// 3. 行数超出屏幕高度时整体缩小窗口（而不是压缩间距），保证每个都完整可见。
pub fn sync_peer_windows(app: &AppHandle, peers: &[crate::net::PeerView]) {
    // 拖拽过程中有人进来也不重排，等松手后再说。
    if GROUP_DRAGGING.load(Ordering::Relaxed) {
        return;
    }
    let Some(main) = app.get_webview_window("main") else {
        return;
    };
    let (Ok(size), Ok(position)) = (main.outer_size(), main.outer_position()) else {
        return;
    };
    let (mut area_x, mut area_y, mut area_w, mut area_h) = (i32::MIN, i32::MIN, i32::MAX, i32::MAX);
    if let Ok(Some(monitor)) = main.current_monitor() {
        area_x = monitor.position().x;
        area_y = monitor.position().y;
        area_w = monitor.size().width as i32;
        area_h = monitor.size().height as i32;
    }
    let count = peers.len() as i32;
    if count == 0 {
        return;
    }

    // 主窗在左半边就往右排，在右半边就往左排，避免一出屏幕就挤成一团。
    let center = area_x + area_w / 2;
    let to_right = position.x + size.width as i32 / 2 <= center;

    // 目标：全尺寸摆放。先按全尺寸算需要几行，行数放得下就用全尺寸。
    let full_width = size.width as i32;
    let full_height = size.height as i32;
    let gap = 4;
    let room = if to_right {
        area_x + area_w - (position.x + full_width)
    } else {
        position.x - area_x
    };
    let per_row_full = ((room + gap) / (full_width + gap)).max(1);
    let rows_full = (count + per_row_full - 1) / per_row_full;
    // 主窗自己占的高度要扣掉：贴着屏幕底边时这块是 0 或负数，夹到 0。
    let available_h = (area_y + area_h - position.y - full_height).max(0);
    // 第一行和主窗同一行，只有第 2 行起才占额外高度。
    let fits_full = (rows_full - 1) * (full_height + gap) <= available_h;

    // 放不下就按比例缩小：先按宽度算出每行能放几个，再按高度算出能放几行。
    let (mut scale, mut per_row) = (1.0f64, per_row_full);
    if !fits_full {
        // 二分找最大的缩放比例，使得 rows * (h*scale+gap) 能塞进 available_h。
        // 下界 0.25：再小就看不清了。available_h 为 0 时（主窗贴屏幕底边）
        // 任何比例都放不下，二分会一路走到下界，那就用下界，至少不重叠。
        let mut lo = 0.25f64;
        let mut hi = 1.0f64;
        // per_row 必须和 scale 配对记录：一次都没放进过的话，两者要一起
        // 停在下界对应的值上，否则会「缩到 0.25 却按全尺寸的列数排」。
        let mut best = lo;
        let mut best_row = ((room + gap) / ((full_width as f64 * lo) as i32 + gap)).max(1);
        for _ in 0..24 {
            let mid = (lo + hi) / 2.0;
            let w = (full_width as f64 * mid) as i32;
            let h = (full_height as f64 * mid) as i32;
            let pr = ((room + gap) / (w + gap)).max(1);
            let rs = (count + pr - 1) / pr;
            // 第一行和主窗同一行，不占额外高度；只有第 2 行起才算。
            // 缩放会让每行装得更多，行数可能回到 1，那时不需要任何额外空间。
            let need = (rs - 1) * (h + gap);
            if need <= available_h {
                lo = mid; // 放得下，试试更大
                best = mid;
                best_row = pr;
            } else {
                hi = mid;
            }
        }
        scale = best;
        per_row = best_row;
    }

    let w = (full_width as f64 * scale) as i32;
    let h = (full_height as f64 * scale) as i32;
    let row_step = h + gap;

    for (index, peer) in peers.iter().enumerate() {
        let label = peer_label(&peer.id);
        let Some(window) = app.get_webview_window(&label) else {
            continue;
        };
        let row = index as i32 / per_row;
        let col = index as i32 % per_row;
        let offset = (w + gap) * (col + 1);
        let mut x = if to_right { position.x + offset } else { position.x - offset };
        x = x.clamp(area_x, (area_x + area_w - w).max(area_x));
        // 主窗下面放不下时往上排：第一行贴着屏幕底边，往上叠。
        let below = area_y + area_h - position.y - h;
        let y = if below >= row_step * row {
            position.y + row_step * row
        } else {
            (area_y + area_h - h - row_step * row).max(area_y)
        };
        let _ = window.set_size(PhysicalSize::new(w as u32, h as u32));
        let _ = window.set_position(PhysicalPosition::new(x, y));
    }
}

/// 主窗被拖动后调用：所有对方窗口跟着重排。
/// 拖动主窗时 Moved 每像素来一次，不能每次都重排。这里用一个原子标记 +
/// 16ms 定时器合并：第一次请求时起一个定时器，期间的请求只置标记，
/// 定器到点时标记还在才真正重排一次。
pub fn request_peer_relayout(app: &AppHandle) {
    use std::sync::atomic::Ordering;
    // 正在整组拖动时，位置由拖拽循环负责，别在这里再算一遍。
    if GROUP_DRAGGING.load(Ordering::Relaxed) {
        return;
    }
    if now_ms() < SUPPRESS_RELAYOUT_UNTIL_MS.load(Ordering::Relaxed) {
        return;
    }
    if !RELAYOUT_PENDING.swap(true, Ordering::Relaxed) {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(16)).await;
            if RELAYOUT_PENDING.swap(false, Ordering::Relaxed) {
                relayout_peers(&app);
            }
        });
    }
}

static RELAYOUT_PENDING: AtomicBool = AtomicBool::new(false);
/// 整组拖动进行中：自动排布要让路，否则会把拖着的窗口拽回原位。
static GROUP_DRAGGING: AtomicBool = AtomicBool::new(false);
/// 每按一次加一。用来让上一轮拖拽循环自动退位，而不是靠布尔标记互斥。
static DRAG_GENERATION: AtomicU64 = AtomicU64::new(0);
/// 这个时间点之前不自动排布。拖拽结束后的尾巴用得上。
static SUPPRESS_RELAYOUT_UNTIL_MS: AtomicU64 = AtomicU64::new(0);

pub fn relayout_peers(app: &AppHandle) {
    let peers = app
        .try_state::<crate::net::Hub>()
        .map(|hub| hub.peers_snapshot())
        .unwrap_or_default();
    sync_peer_windows(app, &peers);
}

/// 收到对端后调用。第一次见这个人就建窗口，之后只挪位置。
pub fn show_peer_window(app: &AppHandle, peers: &[crate::net::PeerView]) {
    let Some(config) = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "peer")
        .cloned()
    else {
        return;
    };
    for peer in peers {
        let label = peer_label(&peer.id);
        if app.get_webview_window(&label).is_some() {
            continue;
        }
        let app_inner = app.clone();
        let config_inner = config.clone();
        let label_inner = label.clone();
        let _ = app.run_on_main_thread(move || {
            let built = {
                let Some(desktop) = app_inner.try_state::<Desktop>() else {
                    return;
                };
                let size = desktop.size(desktop.file.lock().unwrap().saved.preferences.scale);
                let mut config = config_inner.clone();
                config.label = label_inner.clone();
                config.title = "对方".to_owned();
                config.width = size.width;
                config.height = size.height;
                // 置顶跟主窗的本机设置走，两边要一致。
                config.always_on_top = desktop.file.lock().unwrap().saved.preferences.always_on_top;
                WebviewWindowBuilder::from_config(&app_inner, &config)
                    .and_then(|builder| builder.visible_on_all_workspaces(true).build())
            };
            match built {
                Ok(window) => {
                    // 桌宠被藏起来时不 show：否则房间里来人，桌宠会突然蹦回屏幕上。
                    // 之后用户点「显示」，set_visible 会把这个窗口一起 show 出来。
                    let visible = app_inner
                        .try_state::<Desktop>()
                        .map(|desktop| pet_visible(&desktop))
                        .unwrap_or(true);
                    if visible {
                        let _ = window.show();
                    }
                    // 不能在这里直接排：sync_peer_windows 会读主窗尺寸，
                    // 而此刻还在主线程里，Tao 的窗口操作要回主线程，会死锁。
                    // 丢到异步任务里，等这个闭包跑完再排。
                    let app_later = app_inner.clone();
                    async_runtime::spawn(async move {
                        tokio::time::sleep(Duration::from_millis(30)).await;
                        relayout_peers(&app_later);
                    });
                }
                Err(error) => eprintln!("创建对方窗口失败: {error}"),
            }
        });
    }
    // 窗口是异步建的，这里排一次未必都到位；建好后的那次由
    // main.rs 里的窗口事件再补一次。
    sync_peer_windows(app, peers);
}

pub fn close_peer_window(app: &AppHandle, id: &str) {
    let label = peer_label(id);
    if let Some(window) = app.get_webview_window(&label) {
        let _ = window.close();
    }
}

/// 给所有对方窗口设置顶。和主窗保持一致。
fn set_peers_always_on_top(app: &AppHandle, value: bool) {
    for label in app.webview_windows().into_keys() {
        if !label.starts_with("peer-") {
            continue;
        }
        if let Some(window) = app.get_webview_window(&label) {
            let _ = window.set_always_on_top(value);
        }
    }
}

pub fn close_all_peer_windows(app: &AppHandle) {
    let labels: Vec<String> = app
        .webview_windows()
        .into_keys()
        .filter(|label| label.starts_with("peer-"))
        .collect();
    for label in labels {
        if let Some(window) = app.get_webview_window(&label) {
            let _ = window.close();
        }
    }
}


#[cfg(target_os = "linux")]
fn pet_visible(_desktop: &Desktop) -> bool {
    true
}

#[cfg(not(target_os = "linux"))]
fn pet_visible(desktop: &Desktop) -> bool {
    desktop.visible.load(Ordering::Relaxed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saved_settings_defaults_and_round_trips_click_through() {
        let legacy: SavedSettings = serde_json::from_str("{}").unwrap();
        assert!(!legacy.click_through);
        assert_eq!(legacy.preferences.update_mode, UpdateMode::Manual);
        assert_eq!(legacy.preferences.rest_reminder, RestReminder::default());
        assert_eq!(legacy.ignored_update_version, None);

        let rest_reminder = RestReminder {
            enabled: true,
            minutes: 45,
            condition: RestReminderCondition::Interval,
        };
        let saved = SavedSettings {
            preferences: Preferences {
                update_mode: UpdateMode::Auto,
                rest_reminder,
                ..Default::default()
            },
            click_through: true,
            ignored_update_version: Some("0.2.0".into()),
            ..Default::default()
        };
        let encoded = serde_json::to_vec(&saved).unwrap();
        let decoded: SavedSettings = serde_json::from_slice(&encoded).unwrap();
        assert!(decoded.click_through);
        assert_eq!(decoded.preferences.update_mode, UpdateMode::Auto);
        assert_eq!(decoded.preferences.rest_reminder, rest_reminder);
        assert_eq!(decoded.ignored_update_version.as_deref(), Some("0.2.0"));
    }

    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    #[test]
    fn normalizes_pass_through_cursor_within_window_bounds() {
        assert_eq!(
            normalize_pass_through_cursor(150.0, 250.0, 100.0, 200.0, 200.0, 100.0),
            Some(PassThroughCursor { x: 0.25, y: 0.5 })
        );
        assert_eq!(
            normalize_pass_through_cursor(99.9, 250.0, 100.0, 200.0, 200.0, 100.0),
            None
        );
        assert_eq!(
            normalize_pass_through_cursor(300.0, 250.0, 100.0, 200.0, 200.0, 100.0),
            None
        );
        assert_eq!(
            normalize_pass_through_cursor(150.0, 250.0, 100.0, 200.0, 0.0, 100.0),
            None
        );
    }

    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    #[test]
    fn switches_character_and_round_trips_menu_action() {
        assert_eq!(Character::一二.other(), Character::布布);
        assert_eq!(Character::布布.other(), Character::一二);
        let action: MenuAction = serde_json::from_str("\"switchCharacter\"").unwrap();
        assert_eq!(action, MenuAction::SwitchCharacter);
        let interact: MenuAction = serde_json::from_str("{\"interact\":\"nosePick\"}").unwrap();
        assert_eq!(interact, MenuAction::Interact(PetInteraction::NosePick));
        let noodle: MenuAction = serde_json::from_str("{\"interact\":\"noodle\"}").unwrap();
        assert_eq!(noodle, MenuAction::Interact(PetInteraction::Noodle));
        let drumstick: MenuAction = serde_json::from_str("{\"interact\":\"drumstick\"}").unwrap();
        assert_eq!(drumstick, MenuAction::Interact(PetInteraction::Drumstick));
        let cheek_rub: MenuAction = serde_json::from_str("{\"interact\":\"cheekRub\"}").unwrap();
        assert_eq!(cheek_rub, MenuAction::Interact(PetInteraction::CheekRub));
        assert_eq!(
            serde_json::to_string(&PetInteraction::CheekRub).unwrap(),
            "\"cheekRub\""
        );
        assert_eq!(
            serde_json::to_string(&PetInteraction::Makeup).unwrap(),
            "\"makeup\""
        );
    }

    #[cfg(any(windows, target_os = "macos"))]
    #[test]
    fn places_cascading_menu_within_horizontal_bounds() {
        assert_eq!(
            place_menu_horizontal(200.0, 426.0, 180.0, 0.0, 1920.0),
            (200.0, false)
        );
        assert_eq!(
            place_menu_horizontal(1650.0, 426.0, 180.0, 0.0, 1920.0),
            (1404.0, true)
        );
        assert_eq!(
            place_menu_horizontal(1880.0, 426.0, 180.0, 0.0, 1920.0),
            (1454.0, true)
        );
        assert_eq!(
            place_menu_horizontal(-100.0, 426.0, 180.0, -1920.0, 1920.0),
            (-526.0, true)
        );
        assert_eq!(fit_menu_axis(900.0, 234.0, 0.0, 1080.0), 666.0);
        assert_eq!(fit_menu_axis(200.0, 234.0, 0.0, 1080.0), 200.0);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn formats_linux_context_menu_labels() {
        assert_eq!(switch_character_label(Character::一二), "让布布交班");
        assert_eq!(switch_character_label(Character::布布), "让一二交班");
        assert_eq!(exclusive_interact_label(Character::一二), "补妆");
        assert_eq!(exclusive_interact_label(Character::布布), "抠鼻屎");
    }

    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    #[test]
    fn formats_tray_click_through_labels() {
        assert_eq!(click_through_label(false), "开启鼠标穿透");
        assert_eq!(click_through_label(true), "关闭鼠标穿透");
    }

    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    #[test]
    fn maps_all_native_menu_ids_to_expected_actions() {
        assert_eq!(
            menu_action_for_id("settings", true, false, false, Character::一二),
            Some(MenuAction::Settings)
        );
        assert_eq!(
            menu_action_for_id("switch-character", true, false, false, Character::一二),
            Some(MenuAction::SwitchCharacter)
        );
        assert_eq!(
            menu_action_for_id("interact-noodle", true, false, false, Character::一二),
            Some(MenuAction::Interact(PetInteraction::Noodle))
        );
        assert_eq!(
            menu_action_for_id("interact-drumstick", true, false, false, Character::一二),
            Some(MenuAction::Interact(PetInteraction::Drumstick))
        );
        assert_eq!(
            menu_action_for_id("interact-tea", true, false, false, Character::一二),
            Some(MenuAction::Interact(PetInteraction::Tea))
        );
        assert_eq!(
            menu_action_for_id("interact-boba", true, false, false, Character::一二),
            Some(MenuAction::Interact(PetInteraction::Boba))
        );
        assert_eq!(
            menu_action_for_id("interact-cheek-rub", true, false, false, Character::一二),
            Some(MenuAction::Interact(PetInteraction::CheekRub))
        );
        assert_eq!(
            menu_action_for_id("interact-stretch", true, false, false, Character::一二),
            Some(MenuAction::Interact(PetInteraction::Stretch))
        );
        assert_eq!(
            menu_action_for_id("interact-whistle", true, false, false, Character::一二),
            Some(MenuAction::Interact(PetInteraction::Whistle))
        );
        assert_eq!(
            menu_action_for_id("interact-exclusive", true, false, false, Character::一二),
            Some(MenuAction::Interact(PetInteraction::Makeup))
        );
        assert_eq!(
            menu_action_for_id("interact-exclusive", true, false, false, Character::布布),
            Some(MenuAction::Interact(PetInteraction::NosePick))
        );
        assert_eq!(
            menu_action_for_id("visibility", true, false, false, Character::一二),
            Some(MenuAction::Hide)
        );
        assert_eq!(
            menu_action_for_id("visibility", false, false, false, Character::一二),
            Some(MenuAction::Show)
        );
        assert_eq!(
            menu_action_for_id("pause-input", true, false, false, Character::一二),
            Some(MenuAction::Pause)
        );
        assert_eq!(
            menu_action_for_id("pause-input", true, true, false, Character::一二),
            Some(MenuAction::Resume)
        );
        assert_eq!(
            menu_action_for_id("click-through", true, false, false, Character::一二),
            Some(MenuAction::EnablePassThrough)
        );
        assert_eq!(
            menu_action_for_id("click-through", true, false, true, Character::一二),
            Some(MenuAction::DisablePassThrough)
        );
        assert_eq!(
            menu_action_for_id("reset-position", true, false, false, Character::一二),
            Some(MenuAction::Reset)
        );
        assert_eq!(
            menu_action_for_id("quit", true, false, false, Character::一二),
            Some(MenuAction::Quit)
        );
        assert_eq!(
            menu_action_for_id("unknown-id", true, false, false, Character::一二),
            None
        );
    }

    #[cfg(windows)]
    #[test]
    fn recognizes_system_shell_windows_for_topmost_yield() {
        assert!(windows_topmost::is_system_shell_window("Shell_TrayWnd"));
        assert!(windows_topmost::is_system_shell_window(
            "ControlCenterWindow"
        ));
        assert!(windows_topmost::is_system_shell_window(
            "NotifyIconOverflowWindow"
        ));
        assert!(!windows_topmost::is_system_shell_window("Chrome_WidgetWin_1"));
        assert!(!windows_topmost::is_system_shell_window(""));
    }

    #[cfg(windows)]
    #[test]
    fn topmost_retry_guard_caps_retries_and_resets_per_foreground() {
        let mut guard = windows_topmost::TopmostRetryGuard::new();
        let t0 = std::time::Instant::now();
        let fg_a = 0x1001;
        let fg_b = 0x2002;

        // First attempt succeeds immediately.
        assert!(guard.should_reassert(fg_a, false, t0));
        // Cooldown blocks immediate second attempt unless WS_EX_TOPMOST was stripped.
        assert!(!guard.should_reassert(fg_a, false, t0 + Duration::from_millis(50)));
        // After cooldown, second attempt is allowed.
        assert!(guard.should_reassert(
            fg_a,
            false,
            t0 + windows_topmost::REASSERT_COOLDOWN + Duration::from_millis(10)
        ));
        // Further attempts for the same foreground window are capped to prevent Z-order fighting.
        assert!(!guard.should_reassert(fg_a, true, t0 + Duration::from_secs(1)));

        // Switching to a different foreground window resets the retry budget.
        assert!(guard.should_reassert(fg_b, false, t0 + Duration::from_secs(1)));
        // Explicit reset restores budget for the same window.
        guard.reset();
        assert!(guard.should_reassert(fg_b, false, t0 + Duration::from_secs(1)));
    }
}
