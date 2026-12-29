#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::Manager;

mod action_catalog;
mod ai;
mod atomic_file;
mod character_packs;
mod desktop;
#[cfg(target_os = "linux")]
mod linux_presentation;
#[cfg(target_os = "macos")]
mod dock_menu;
#[cfg(windows)]
mod game_mode;
#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
mod music;
#[cfg(windows)]
mod windows_autostart;
#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
mod pet_input;
// 陪伴模式的传输层是纯网络逻辑，三个平台都能编译。
mod net;
// 对端窗口的建/排/关，和整组拖拽。
mod peer_windows;
mod hat;
mod group_drag;
mod share;
mod updater;

fn main() {
    #[cfg(target_os = "linux")]
    {
        // Virtual GPUs can corrupt paths and controls with Skia's GPU rasterizer.
        if std::env::var_os("WEBKIT_SKIA_ENABLE_CPU_RENDERING").is_none() {
            std::env::set_var("WEBKIT_SKIA_ENABLE_CPU_RENDERING", "1");
        }
        // X11 presents frames through GTK/Cairo. Select this mode before any WebView
        // is created, as changing the compositing policy mid-load can kill WebKit.
        if !pet_input::linux::is_wayland()
            && std::env::var_os("WEBKIT_DISABLE_COMPOSITING_MODE").is_none()
        {
            std::env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1");
        }
    }

    #[cfg(windows)]
    {
        let panic_hook = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            game_mode::log_startup("panic", info);
            game_mode::request_startup_retry();
            panic_hook(info);
        }));
        if let Err(error) = game_mode::prepare_startup() {
            game_mode::fail_startup("prepare game mode", &error);
        }
        game_mode::log_startup("Tauri build", "begin");
    }

    let builder = tauri::Builder::default()
        .manage(ai::Monitor::default())
        .manage(updater::UpdaterManager::default())
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            desktop::focus_existing(app);
        }))
        .plugin(tauri_plugin_updater::Builder::new().build());
    #[cfg(not(windows))]
    let builder = builder.plugin(tauri_plugin_autostart::init(
        tauri_plugin_autostart::MacosLauncher::LaunchAgent,
        None,
    ));
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    let builder = builder.manage(music::MusicMonitor::default());
    // Showing the pet must not move typing away from the active editor.
    // The settings and menu windows can still explicitly request focus.
    #[cfg(target_os = "macos")]
    let builder = builder.activate_ignoring_other_apps(false);
    #[cfg(windows)]
    let builder = builder.device_event_filter(tauri::DeviceEventFilter::Always);

    let build = builder
        .manage(action_catalog::ActionCatalog::default())
        .setup(|app| {
            #[cfg(windows)]
            game_mode::log_startup("desktop setup", "begin");
            #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
            pet_input::stats::setup(app.handle());
            let result = desktop::setup(app);
            #[cfg(windows)]
            {
                if let Err(error) = &result {
                    game_mode::fail_startup("desktop setup", error.as_ref());
                }
                game_mode::finish_startup();
                game_mode::log_startup("desktop setup", "ok");
            }
            result
        })
        .invoke_handler(tauri::generate_handler![
            ai::ai_status,
            ai::set_ai_preferences,
            ai::clear_ai_sessions,
            desktop::get_pet_settings,
            desktop::set_pet_preference,
            desktop::request_character_selection,
            desktop::set_character_selection,
            desktop::cancel_character_activation,
            desktop::confirm_pet_exit,
            desktop::pick_character_pack_file,
            desktop::list_character_packs,
            desktop::install_character_pack,
            desktop::uninstall_character_pack,
            desktop::load_character_pack,
            desktop::set_autostart,
            desktop::open_pet_settings,
            desktop::open_pet_menu,
            desktop::set_pet_team_active,
            desktop::start_pet_dragging,
            updater::check_for_updates,
            updater::get_update_state,
            updater::install_pending_update,
            updater::dismiss_update,
            updater::ignore_current_update_version,
            updater::quit_app,
            #[cfg(target_os = "linux")]
            linux_presentation::present_pet_frame,
            #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
            music::set_music_monitor,
            #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
            pet_input::stats::get_input_stats,
            #[cfg(windows)]
            game_mode::restart_in_game_mode,
            // 陪伴模式的命令是纯网络逻辑，三个平台都注册 —— net::setup 本来也
            // 所有平台都会起，设置页「房间」区块在 Linux 上同样能用到。
            net::commands::get_companion,
            net::input_report::set_gesture_active,
            net::commands::join_companion,
            net::commands::leave_companion,
            net::commands::set_companion_auto_join,
            net::commands::save_companion_draft,
            net::commands::send_companion_touch,
            net::commands::send_companion_anim,
            net::commands::set_companion_idle,
            net::commands::set_companion_headphones,
            net::commands::set_companion_music,
            desktop::register_pet_actions,
            share::copy_text,
            share::open_download_page,
            #[cfg(any(windows, target_os = "macos"))]
            desktop::pet_menu_state,
            #[cfg(any(windows, target_os = "macos"))]
            desktop::fit_pet_menu,
            #[cfg(any(windows, target_os = "macos"))]
            desktop::close_pet_menu,
            #[cfg(any(windows, target_os = "macos"))]
            desktop::apply_pet_menu_action,
            #[cfg(target_os = "macos")]
            desktop::set_macos_input,
        ])
        .on_window_event(|window, event| {
            #[cfg(any(windows, target_os = "macos"))]
            if window.label() == "pet-menu" {
                match event {
                    tauri::WindowEvent::Focused(true) => {
                        desktop::note_pet_menu_focus(window.app_handle());
                    }
                    tauri::WindowEvent::Focused(false)
                        if desktop::should_destroy_pet_menu_on_blur(window.app_handle()) =>
                    {
                        let app = window.app_handle().clone();
                        tauri::async_runtime::spawn_blocking(move || {
                            desktop::destroy_pet_menu(&app);
                        });
                    }
                    _ => {}
                }
            }
            if window.label() == "main" {
                match event {
                    #[cfg(target_os = "macos")]
                    tauri::WindowEvent::ScaleFactorChanged { .. } => {
                        // A backing-scale change need not include a move in screen points.
                        if let Ok(at) = window.outer_position() {
                            desktop::remember_position(window.app_handle(), at);
                        }
                    }
                    tauri::WindowEvent::Moved(position) => {
                        desktop::remember_position(window.app_handle(), *position);
                        // Moved 在拖动中每像素触发一次，每次都重排对方窗口会卡成幻灯片。
                        // 记下"要重排"，真正做的事交给一个 16ms 的合并定时器。
                        peer_windows::request_peer_relayout(window.app_handle());
                    }
                    tauri::WindowEvent::CloseRequested { .. } => window.app_handle().exit(0),
                    _ => {}
                }
            }
            #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
            if window.label() == "settings" {
                match event {
                    #[cfg(target_os = "macos")]
                    tauri::WindowEvent::CloseRequested { api, .. } => {
                        // 保留原生窗口供下次显示，隐藏后恢复桌宠键鼠响应。
                        api.prevent_close();
                        let _ = window.hide();
                        desktop::set_settings_focus(window.app_handle(), false);
                    }
                    tauri::WindowEvent::Focused(focused) => {
                        desktop::set_settings_focus(window.app_handle(), *focused);
                    }
                    tauri::WindowEvent::Destroyed => {
                        desktop::set_settings_focus(window.app_handle(), false);
                    }
                    _ => {}
                }
            }
            if window.label() == "update" {
                match event {
                    tauri::WindowEvent::CloseRequested { api, .. } => {
                        if updater::blocks_close(window.app_handle()) {
                            api.prevent_close();
                        }
                    }
                    tauri::WindowEvent::Destroyed => {
                        updater::on_update_window_destroyed(window.app_handle());
                    }
                    _ => {}
                }
            }
        })
        .build(tauri::generate_context!());
    #[cfg(windows)]
    let app = build.unwrap_or_else(|error| game_mode::fail_startup("Tauri build", &error));
    #[cfg(windows)]
    game_mode::log_startup("Tauri build", "ok");
    #[cfg(not(windows))]
    let app = build.expect("failed to build YIERBUBU");
    #[cfg(target_os = "macos")]
    let app = desktop::with_launch_policy(app);
    app.run(|app, event| {
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen {
            has_visible_windows,
            ..
        } = &event
        {
            if !has_visible_windows || desktop::pet_needs_recovery(app) {
                desktop::focus_existing(app);
            }
        }
        if matches!(event, tauri::RunEvent::Exit) {
            app.state::<ai::Monitor>().stop();
            #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
            app.state::<music::MusicMonitor>().stop();
            #[cfg(windows)]
            desktop::shutdown_windows_topmost(app);
            #[cfg(windows)]
            if let Some(input) = app.try_state::<pet_input::PetInput>() {
                input.stop();
            }
            #[cfg(target_os = "macos")]
            pet_input::macos::stop();
            #[cfg(target_os = "linux")]
            if let Some(input) = app.try_state::<pet_input::linux::PetInput>() {
                input.stop();
            }
            #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
            pet_input::stats::flush(app);
            desktop::flush_settings(app);
        }
    });
}
