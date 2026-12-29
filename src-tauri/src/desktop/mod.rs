#[cfg(test)]
mod companion_tests;
mod pet_menu;
mod positioning;
mod preferences;
mod selection;
mod settings;
#[cfg(test)]
mod tests;
mod tray_menu;
mod visibility;
#[cfg(windows)]
mod windows_topmost;

use self::settings::{effective_saved_selection, headphone_preference, KeyboardLayout};
#[cfg(target_os = "linux")]
use self::tray_menu::rebuild_linux_context_menu;
use crate::action_catalog::{ActionCatalog, PetAction};
use crate::character_packs::CharacterSelection;
use std::{
    sync::{Mutex, MutexGuard},
    time::{Duration, Instant},
};
use tauri::State;

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    OnceLock,
};

#[cfg(windows)]
use tauri::tray::TrayIcon;
use tauri::{
    async_runtime::{self, JoinHandle},
    App, AppHandle, Emitter, LogicalSize, Manager, WebviewWindow, WebviewWindowBuilder,
};

pub use self::preferences::*;
pub use self::selection::*;
use self::tray_menu::{click_through_label, handle_menu_event, setup_tray, TrayItems};
pub use self::tray_menu::{run_menu_action, MenuAction, TouchKind};
#[cfg(target_os = "linux")]
use self::tray_menu::{setup_context_menu, ContextMenu};
use self::visibility::{set_visible, sync_pass_through_hover};
use crate::character_packs::store::CharacterPackStore;
#[cfg(target_os = "macos")]
use crate::pet_input::macos;

pub use self::pet_menu::*;
pub use self::positioning::remember_position;
#[cfg(target_os = "macos")]
pub use self::positioning::screens_changed;
pub use self::settings::{Character, PreferenceChange, UpdateMode};

#[cfg(any(windows, target_os = "macos"))]
use self::pet_menu::PetMenuAnchor;
#[cfg(target_os = "macos")]
use self::positioning::restore_macos_position;
#[cfg(not(target_os = "macos"))]
use self::positioning::{reachable_position, reset_position};
use self::positioning::{SCENE_TOP, STAGE_HEIGHT};
use self::settings::{resolve_saved_selection, SettingsFile};

#[cfg(target_os = "macos")]
const MACOS_SETTINGS_HEIGHT: f64 = 860.0;

fn lock_unpoisoned<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum InputMode {
    Off,
    StatsOnly,
    Interactive,
}

impl InputMode {
    fn resolve(visible: bool, paused: bool, settings_focused: bool) -> Self {
        if !visible || paused {
            Self::Off
        } else if settings_focused {
            Self::StatsOnly
        } else {
            Self::Interactive
        }
    }
}

pub struct Desktop {
    file: Mutex<SettingsFile>,
    pack_store: CharacterPackStore,
    selection_version: AtomicU64,
    request_seq: AtomicU64,
    pending_selection: Mutex<Option<CharacterActivationRequest>>,
    activating_selection: Mutex<Option<(CharacterActivationRequest, Instant)>>,
    selection_fallback_reason: Mutex<Option<String>>,
    /// 对方窗口右键时记下「给谁的」，菜单据此只显示互动项。
    pet_menu_peer: Mutex<Option<String>>,
    exit_notify: std::sync::Arc<tokio::sync::Notify>,
    base_size: LogicalSize<f64>,
    settings_window: Mutex<()>,
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    visible: AtomicBool,
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    paused: AtomicBool,
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    team_active: AtomicBool,
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    partner_present: AtomicBool,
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
    pet_menu_anchor: Mutex<Option<PetMenuAnchor>>,
    #[cfg(any(windows, target_os = "macos"))]
    pet_menu_layout_seq: AtomicU64,
    #[cfg(any(windows, target_os = "macos"))]
    pet_menu_expand_left: AtomicBool,
    #[cfg(any(windows, target_os = "macos"))]
    pet_menu_focused: AtomicBool,
    #[cfg(target_os = "linux")]
    context_menu: Mutex<Option<ContextMenu>>,
    #[cfg(windows)]
    always_on_top: AtomicBool,
    #[cfg(windows)]
    pending_suspend: Mutex<Option<JoinHandle<()>>>,
    #[cfg(windows)]
    pending_topmost_recheck: Mutex<Option<JoinHandle<()>>>,
}

impl Desktop {
    fn size(&self, scale: u16) -> LogicalSize<f64> {
        let factor = f64::from(scale) / 100.0;
        LogicalSize::new(
            self.base_size.width * factor,
            self.base_size.height * factor * (1.0 + SCENE_TOP / STAGE_HEIGHT),
        )
    }

    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    pub(crate) fn input_mode(&self) -> InputMode {
        InputMode::resolve(
            self.visible.load(Ordering::Relaxed),
            self.paused.load(Ordering::Relaxed),
            self.settings_focused.load(Ordering::Relaxed),
        )
    }

    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    pub fn input_enabled(&self) -> bool {
        self.input_mode() == InputMode::Interactive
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
        lock_unpoisoned(&self.file).saved.preferences.update_mode
    }

    pub fn ignored_update_version(&self) -> Option<String> {
        lock_unpoisoned(&self.file)
            .saved
            .ignored_update_version
            .clone()
    }

    pub fn set_ignored_update_version(&self, version: Option<String>) -> Result<(), String> {
        let mut file = lock_unpoisoned(&self.file);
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

    pub fn current_character(&self) -> Character {
        lock_unpoisoned(&self.file).saved.preferences.character
    }

    /// 当前角色选择（可能是外部角色包）。
    pub fn current_selection(&self) -> CharacterSelection {
        let file = lock_unpoisoned(&self.file);
        effective_saved_selection(&file.saved)
    }

    /// 当前键盘配列，转成协议里的字符串（"87" / "98" / "104" / "108"）。
    pub fn keyboard_layout(&self) -> String {
        match lock_unpoisoned(&self.file)
            .saved
            .preferences
            .keyboard_layout
        {
            KeyboardLayout::Layout87 => "87".to_owned(),
            KeyboardLayout::Layout98 => "98".to_owned(),
            KeyboardLayout::Layout104 => "104".to_owned(),
            KeyboardLayout::Layout108 => "108".to_owned(),
        }
    }

    /// 当前帽子 ID，转成协议里的字符串。
    pub fn hat(&self) -> String {
        lock_unpoisoned(&self.file)
            .saved
            .preferences
            .effective_hat()
            .as_str()
            .to_owned()
    }

    /// 客户端偏好快照：随 state 上报给中继工作台展示（中继只做字段白名单裁剪）。
    pub fn preferences_json(&self) -> Option<serde_json::Value> {
        let file = lock_unpoisoned(&self.file);
        serde_json::to_value(&file.saved.preferences).ok()
    }

    /// 当前耳机佩戴偏好（是否戴上 + 配色 + 型号），给陪伴协议当初始值。
    /// 实际可见状态（待机/退场时会先摘下）由主窗耳机状态机通过
    /// `set_companion_headphones` 上报，这里只在前端还没上报时兜底。
    pub fn headphones(&self) -> (bool, String, String) {
        let file = lock_unpoisoned(&self.file);
        headphone_preference(&file.saved.preferences)
    }

    /// 给对方窗口建窗用：宽高（按本机缩放）、置顶、桌宠当前是否可见。
    pub(crate) fn peer_window_setup(&self) -> (f64, f64, bool, bool) {
        let file = lock_unpoisoned(&self.file);
        let prefs = &file.saved.preferences;
        let size = self.size(prefs.scale);
        (
            size.width,
            size.height,
            prefs.always_on_top,
            pet_visible(self),
        )
    }
}

#[tauri::command]
pub fn set_pet_team_active(
    window: WebviewWindow,
    active: bool,
    partner_present: Option<bool>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("窗口无权更新协作状态".into());
    }
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    {
        let present = partner_present.unwrap_or(active) || active;
        let app = window.app_handle();
        let desktop = app.state::<Desktop>();
        let active_changed = desktop.team_active.swap(active, Ordering::Relaxed) != active;
        let present_changed = desktop.partner_present.swap(present, Ordering::Relaxed) != present;
        if active_changed || present_changed {
            #[cfg(target_os = "linux")]
            let _ = tray_menu::rebuild_linux_context_menu(app, &desktop);
            #[cfg(any(windows, target_os = "macos"))]
            let _ = app.emit("pet-team-state", active);
        }
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    let _ = (active, partner_present);
    Ok(())
}

#[tauri::command]
pub fn start_pet_dragging(window: WebviewWindow) -> Result<(), String> {
    // 对方窗口也能拖：整组一起走，拖哪个都一样。
    let label = window.label().to_owned();
    if label != "main" && !label.starts_with("peer-") {
        return Ok(());
    }
    // 陪伴模式先试整组拖拽（主窗 + 对方窗口一起走）。不用系统的模态拖拽：
    // 它会霸占消息循环，对方窗口的 set_position 排队到松手才执行，
    // 看起来就是「主窗动、别人不动」。读不到光标位置时退回下面的单窗拖拽。
    #[cfg(any(windows, target_os = "macos"))]
    if crate::group_drag::begin_group_drag(&window) {
        return Ok(());
    }
    #[cfg(windows)]
    {
        use windows::Win32::{
            Foundation::{HWND, LPARAM, POINT, WPARAM},
            UI::{
                Input::KeyboardAndMouse::{
                    GetAsyncKeyState, ReleaseCapture, VK_LBUTTON, VK_RBUTTON,
                },
                WindowsAndMessaging::{
                    GetCursorPos, GetSystemMetrics, PostMessageW, HTCAPTION, SM_SWAPBUTTON,
                    WM_NCLBUTTONDOWN,
                },
            },
        };
        let hwnd = window.hwnd().map_err(|error| error.to_string())?.0 as isize;
        window
            .run_on_main_thread(move || unsafe {
                let primary_button = if GetSystemMetrics(SM_SWAPBUTTON) != 0 {
                    VK_RBUTTON
                } else {
                    VK_LBUTTON
                };
                if GetAsyncKeyState(i32::from(primary_button.0)) >= 0 {
                    return;
                }
                let mut pos = POINT::default();
                let _ = GetCursorPos(&mut pos);
                let lparam =
                    LPARAM(((pos.x as u16 as usize) | ((pos.y as u16 as usize) << 16)) as isize);
                let _ = ReleaseCapture();
                let _ = PostMessageW(
                    Some(HWND(hwnd as *mut _)),
                    WM_NCLBUTTONDOWN,
                    WPARAM(HTCAPTION as usize),
                    lparam,
                );
            })
            .map_err(|error| error.to_string())
    }
    #[cfg(target_os = "macos")]
    {
        crate::dock_menu::start_drag(&window).map_err(|error| error.to_string())
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        window.start_dragging().map_err(|error| error.to_string())
    }
}

#[tauri::command]
pub async fn open_pet_settings(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    if !matches!(window.label(), "main" | "pet-menu" | "settings") {
        return Err("窗口无权打开设置".into());
    }
    async_runtime::spawn_blocking(move || show_settings(&app))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
}

/** 打开或复用设置窗口。 */
fn show_settings(app: &AppHandle) -> tauri::Result<()> {
    let desktop = app.state::<Desktop>();
    let _opening = lock_unpoisoned(&desktop.settings_window);
    if let Some(window) = app.get_webview_window("settings") {
        #[cfg(target_os = "macos")]
        {
            let over_fullscreen = lock_unpoisoned(&desktop.file).saved.macos_over_fullscreen;
            crate::dock_menu::set_overlay(&window, over_fullscreen)?;
        }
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
        builder.owner_raw(tray_owner(&tray)?)
    };
    let window = builder.build()?;
    #[cfg(target_os = "macos")]
    {
        let over_fullscreen = lock_unpoisoned(&desktop.file).saved.macos_over_fullscreen;
        crate::dock_menu::set_overlay(&window, over_fullscreen)?;
    }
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
    for label in ["main", "pet-menu", "settings"] {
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
    let mut file = SettingsFile::load(app.path().app_config_dir()?.join("desktop.json"));
    let pack_store = CharacterPackStore::new(app.path().app_data_dir()?.join("character-packs"));
    let resolution = resolve_saved_selection(&mut file.saved, &pack_store);
    #[cfg(target_os = "macos")]
    let (version_changed, previous_install) = {
        let version = env!("CARGO_PKG_VERSION");
        let changed = file.saved.last_launch_version.as_deref() != Some(version);
        file.saved.last_launch_version = Some(version.to_owned());
        (changed, file.path.exists())
    };
    #[cfg(not(target_os = "macos"))]
    let version_changed = false;
    if resolution.repaired || version_changed {
        if let Err(err) = file.save() {
            eprintln!("failed to save startup settings: {err}");
        }
    }
    let initial = file.saved.preferences.clone();
    let position = file.saved.position;
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    let click_through = file.saved.click_through;
    #[cfg(target_os = "macos")]
    let macos_input_paused = file.saved.macos_input_paused;
    #[cfg(target_os = "macos")]
    let macos_over_fullscreen = file.saved.macos_over_fullscreen;
    app.manage(Desktop {
        file: Mutex::new(file),
        pack_store,
        selection_version: AtomicU64::new(1),
        request_seq: AtomicU64::new(0),
        pending_selection: Mutex::new(None),
        activating_selection: Mutex::new(None),
        selection_fallback_reason: Mutex::new(resolution.fallback_reason),
        pet_menu_peer: Mutex::new(None),
        exit_notify: std::sync::Arc::new(tokio::sync::Notify::new()),
        base_size: LogicalSize::new(config.width, config.height),
        settings_window: Mutex::new(()),
        #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
        visible: AtomicBool::new(true),
        #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
        paused: AtomicBool::new(false),
        #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
        team_active: AtomicBool::new(false),
        #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
        partner_present: AtomicBool::new(false),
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
        pet_menu_anchor: Mutex::new(None),
        #[cfg(any(windows, target_os = "macos"))]
        pet_menu_layout_seq: AtomicU64::new(0),
        #[cfg(any(windows, target_os = "macos"))]
        pet_menu_expand_left: AtomicBool::new(false),
        #[cfg(any(windows, target_os = "macos"))]
        pet_menu_focused: AtomicBool::new(false),
        #[cfg(target_os = "linux")]
        context_menu: Mutex::new(None),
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
    #[cfg(windows)]
    {
        config.min_width = Some(1.0);
        config.min_height = Some(1.0);
    }
    config.width = size.width;
    config.height = size.height;
    config.always_on_top = initial.always_on_top;
    config.visible = false;
    #[cfg(windows)]
    let tray = app
        .tray_by_id("pet-tray")
        .expect("Windows tray is configured");
    #[cfg(windows)]
    let window = {
        const STAGE: &str = "create main window and WebView2";
        crate::game_mode::log_startup(STAGE, "begin");
        let window = WebviewWindowBuilder::from_config(app, &config)
            .and_then(WebviewWindowBuilder::build)
            .unwrap_or_else(|error| crate::game_mode::fail_startup(STAGE, &error));
        crate::game_mode::log_startup(STAGE, "ok");
        window
    };
    #[cfg(not(windows))]
    let window = {
        let builder = WebviewWindowBuilder::from_config(app, &config)?;
        #[cfg(target_os = "macos")]
        let builder = builder.visible_on_all_workspaces(true);
        builder.build()?
    };
    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::{BinExt, WidgetExt};

        if let Some(content) = window.gtk_window()?.child() {
            content.set_size_request(1, 1);
        }
        crate::linux_presentation::install(&window, !crate::pet_input::linux::is_wayland())?;
    }
    #[cfg(windows)]
    clear_window_border(&window);
    #[cfg(target_os = "macos")]
    let result = restore_macos_position(&window, position, size);
    #[cfg(not(target_os = "macos"))]
    let result = match position.and_then(|p| reachable_position(&window, p, size)) {
        Some(at) => window.set_position(at),
        _ => reset_position(&window, size),
    };
    if let Err(error) = result {
        eprintln!("failed to restore pet position: {error}");
    }
    #[cfg(windows)]
    if let Err(error) = window.set_size(size) {
        eprintln!("failed to apply initial pet size: {error}");
    }
    #[cfg(windows)]
    setup_tray(app, &tray)?;
    #[cfg(target_os = "macos")]
    if let Some(tray) = app.tray_by_id("pet-tray") {
        setup_tray(app, &tray)?;
    }
    #[cfg(target_os = "linux")]
    {
        let tray = app
            .tray_by_id("pet-tray")
            .expect("Linux tray is configured");
        setup_tray(app, &tray)?;
    }
    #[cfg(target_os = "linux")]
    setup_context_menu(app)?;
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    app.on_menu_event(handle_menu_event);
    #[cfg(target_os = "macos")]
    {
        for config in app
            .config()
            .app
            .windows
            .iter()
            .filter(|c| matches!(c.label.as_str(), "settings" | "pet-menu"))
        {
            let builder = WebviewWindowBuilder::from_config(app, config)?
                .visible(false)
                .focused(false);
            if config.label == "settings" {
                builder
                    .inner_size(config.width, MACOS_SETTINGS_HEIGHT)
                    .build()?;
            } else {
                builder.visible_on_all_workspaces(true).build()?;
            }
        }
    }
    #[cfg(target_os = "macos")]
    if macos_over_fullscreen {
        set_over_fullscreen(app.handle(), true)?;
    } else if let Some(settings) = app.get_webview_window("settings") {
        crate::dock_menu::set_overlay(&settings, false)?;
    }
    #[cfg(target_os = "macos")]
    crate::dock_menu::install(app.handle(), &window);
    #[cfg(target_os = "linux")]
    app.manage(crate::pet_input::linux::PetInput::start(
        app.handle().clone(),
    ));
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
    #[cfg(target_os = "macos")]
    {
        let status = macos::sync(app.handle(), macos_input_paused);
        if previous_install
            && version_changed
            && matches!(status, macos::InputStatus::NeedsPermission)
        {
            // An ad-hoc signature can change the TCC identity on upgrade.
            let handle = app.handle().clone();
            async_runtime::spawn_blocking(move || show_settings(&handle));
        }
    }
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

fn schedule_settings_save(app: &AppHandle, file: &mut SettingsFile) {
    if let Some(task) = file.pending_save.take() {
        task.abort();
    }
    let app = app.clone();
    file.pending_save = Some(async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(250)).await;
        if let Some(desktop) = app.try_state::<Desktop>() {
            lock_unpoisoned(&desktop.file).flush_pending();
        }
    }));
}

#[cfg(target_os = "macos")]
pub fn pet_needs_recovery(app: &AppHandle) -> bool {
    app.try_state::<Desktop>().is_some_and(|desktop| {
        !desktop.visible.load(Ordering::Relaxed) || desktop.click_through.load(Ordering::Relaxed)
    })
}

/// 强制更新期间隐藏桌宠主窗（同步 visible 状态、对方窗口与托盘文案）。
/// 更新安装完成后应用重启，主窗按正常启动流程恢复显示。
pub fn hide_pet_for_forced_update(app: &AppHandle) {
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    if let (Some(window), Some(desktop)) =
        (app.get_webview_window("main"), app.try_state::<Desktop>())
    {
        if desktop.visible.load(Ordering::Relaxed) {
            let _ = set_visible(&window, &desktop, false);
        }
    }
}

pub fn focus_existing(app: &AppHandle) {
    if crate::updater::focus_forced_update_window(app) {
        return;
    }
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
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    crate::pet_input::stats::flush(app);
    flush_settings(app);
}

#[cfg(windows)]
pub fn shutdown_windows_topmost(app: &AppHandle) {
    windows_topmost::uninstall(app);
}

pub fn flush_settings(app: &AppHandle) {
    if let Some(desktop) = app.try_state::<Desktop>() {
        #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
        if let Some(task) = lock_unpoisoned(&desktop.pass_through_hover).take() {
            task.abort();
        }
        #[cfg(windows)]
        if let Some(task) = lock_unpoisoned(&desktop.pending_suspend).take() {
            task.abort();
        }
        #[cfg(windows)]
        windows_topmost::cancel_pending_recheck(&desktop);
        lock_unpoisoned(&desktop.file).flush_pending();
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

#[tauri::command]
pub fn register_pet_actions(
    app: AppHandle,
    catalog: State<'_, ActionCatalog>,
    actions: Vec<PetAction>,
) {
    catalog.replace(actions);
    crate::net::publish_actions(&app);
    #[cfg(target_os = "linux")]
    if let Err(err) = rebuild_linux_context_menu(&app, &app.state::<Desktop>()) {
        eprintln!("failed to refresh AI actions: {err}");
    }
}
