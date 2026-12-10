#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::Manager;

mod desktop;
#[cfg(target_os = "linux")]
mod linux_presentation;
#[cfg(target_os = "macos")]
mod dock_menu;
#[cfg(windows)]
mod game_mode;
#[cfg(windows)]
mod windows_autostart;
#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
mod pet_input;
// 陪伴模式的传输层是纯网络逻辑，三个平台都能编译。
// 以前只在 windows/macos 编，Linux 上 desktop.rs 引用它就直接编不过 ——
// 这就是 CI 一直挂在 cargo test 的原因。
mod net;
mod updater;

fn main() {
    #[cfg(windows)]
    if let Err(error) = game_mode::prepare_startup() {
        eprintln!("failed to start Windows game mode: {error}");
        std::process::exit(1);
    }

    let builder = tauri::Builder::default()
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
    #[cfg(windows)]
    let builder = builder.device_event_filter(tauri::DeviceEventFilter::Always);

    let app = builder
        .setup(desktop::setup)
        .invoke_handler(tauri::generate_handler![
            desktop::get_pet_settings,
            desktop::set_pet_preference,
            desktop::set_autostart,
            desktop::open_pet_settings,
            #[cfg(any(windows, target_os = "macos"))]
            desktop::open_pet_menu,
            desktop::start_pet_dragging,
            updater::check_for_updates,
            updater::get_update_state,
            updater::install_pending_update,
            updater::dismiss_update,
            updater::ignore_current_update_version,
            #[cfg(target_os = "linux")]
            linux_presentation::present_pet_frame,
            #[cfg(windows)]
            game_mode::restart_in_game_mode,
            #[cfg(any(windows, target_os = "macos"))]
            net::get_companion,
            pet_input::set_gesture_active,
            #[cfg(any(windows, target_os = "macos"))]
            net::set_companion,
            #[cfg(any(windows, target_os = "macos"))]
            net::send_companion_touch,
            #[cfg(any(windows, target_os = "macos"))]
            net::send_companion_anim,
            #[cfg(any(windows, target_os = "macos"))]
            desktop::pet_menu_state,
            #[cfg(any(windows, target_os = "macos"))]
            desktop::close_pet_menu,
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
                    tauri::WindowEvent::Focused(false) => {
                        if desktop::should_destroy_pet_menu_on_blur(window.app_handle()) {
                            let app = window.app_handle().clone();
                            tauri::async_runtime::spawn_blocking(move || {
                                desktop::destroy_pet_menu(&app);
                            });
                        }
                    }
                    _ => {}
                }
            }
            if window.label() == "main" {
                match event {
                    tauri::WindowEvent::Moved(position) => {
                        desktop::remember_position(window.app_handle(), *position);
                        // Moved 在拖动中每像素触发一次，每次都重排对方窗口会卡成幻灯片。
                        // 记下"要重排"，真正做的事交给一个 16ms 的合并定时器。
                        desktop::request_peer_relayout(window.app_handle());
                    }
                    tauri::WindowEvent::CloseRequested { .. } => window.app_handle().exit(0),
                    _ => {}
                }
            }
            #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
            if window.label() == "settings" {
                match event {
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
                        if updater::is_busy(window.app_handle()) {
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
        .build(tauri::generate_context!())
        .expect("failed to build YIERBUBU");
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
            desktop::flush_settings(app);
        }
    });
}
