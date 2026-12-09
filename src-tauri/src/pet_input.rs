use serde::Serialize;
use tauri::{AppHandle, Emitter, EventTarget};

#[cfg(target_os = "macos")]
pub mod macos;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use self::windows::PetInput;
#[cfg(target_os = "linux")]
pub mod linux;

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum PetAction {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    Key {
        code: String,
        down: bool,
    },
    #[cfg(windows)]
    BackgroundKey {
        code: String,
        down: bool,
    },
    Mouse {
        dx: f64,
        dy: f64,
    },
    Activity,
    Reset,
}

impl PetAction {
    fn emit(&self, app: &AppHandle) {
        // 统计只记计数；在 input_enabled 门控之外，设置页打开时也照常累计。
        #[cfg(target_os = "macos")]
        if let PetAction::Key { code, down: true } = self {
            crate::stats::record_key(app, code);
        }
        #[cfg(windows)]
        if let PetAction::BackgroundKey { code, down: true } = self {
            crate::stats::record_key(app, code);
        }
        // stats 只在 windows/macos 编（见 main.rs 的 mod 声明），这里要跟着。
        #[cfg(any(windows, target_os = "macos"))]
        if let PetAction::Mouse { dx, dy } = self {
            crate::stats::record_mouse(app, *dx, *dy);
        }
        let _ = app.emit_to(EventTarget::window("main"), "pet-input", self);
    }
}
