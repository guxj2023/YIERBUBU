use crate::desktop::{Desktop, InputMode};
use serde::Serialize;
use tauri::{AppHandle, Emitter, EventTarget, Manager};

#[cfg(target_os = "macos")]
pub mod macos;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use self::windows::PetInput;
#[cfg(target_os = "linux")]
pub mod linux;
pub(crate) mod stats;

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
enum MouseButton {
    Left,
    Right,
    Middle,
}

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
    MouseButton {
        button: MouseButton,
        down: bool,
    },
    /// 滚轮。独立语义：手放到鼠标上握着，不位移（不能借 Mouse{0,0} 走 moveMouse：
    /// 零位移本机不伸手、对端却会走 scrollWheel 伸手，两边不一致）。
    Scroll,
    Activity,
    Reset,
}

impl PetAction {
    fn emit(&self, app: &AppHandle) {
        // Reset 必须始终送达，避免切换焦点后桌宠保留按下状态。
        if !matches!(self, Self::Reset) {
            let mode = app.state::<Desktop>().input_mode();
            if mode == InputMode::Off {
                return;
            }
            stats::record_action(app, self);
            if mode == InputMode::StatsOnly {
                return;
            }
        }
        // 精确操作：发给中继，它会同时转给对方桌宠和状态页。
        match self {
            #[cfg(target_os = "macos")]
            PetAction::Key { code, down } => {
                if *down {
                    crate::net::note_key(app, code);
                } else {
                    crate::net::note_key_release(app, code);
                }
            }
            #[cfg(windows)]
            PetAction::BackgroundKey { code, down } => {
                if *down {
                    crate::net::note_key(app, code);
                } else {
                    crate::net::note_key_release(app, code);
                }
            }
            PetAction::Scroll => crate::net::note_mouse_scroll(app),
            PetAction::MouseButton { button, down } => {
                let name = match button {
                    MouseButton::Left => "左键",
                    MouseButton::Right => "右键",
                    MouseButton::Middle => "中键",
                };
                if *down {
                    crate::net::note_mouse_press(app, name);
                } else {
                    crate::net::note_mouse_release(app, name);
                }
            }
            _ => {}
        }
        let _ = app.emit_to(EventTarget::window("main"), "pet-input", self);
    }
}
