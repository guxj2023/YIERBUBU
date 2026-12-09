use std::sync::atomic::{AtomicU64, Ordering};

use serde::Serialize;
use tauri::{AppHandle, Emitter, EventTarget};

/// 鼠标移动一秒几十次，直接上报会把按键流水刷掉。400ms 记一条带位移的即可。
const MOUSE_OP_THROTTLE_MS: u64 = 400;
/// 滚轮一次能产生几十个事件，不节流会瞬间占满状态页的窗口。250ms 记一条。
const SCROLL_OP_THROTTLE_MS: u64 = 250;
static LAST_MOUSE_OP_MS: AtomicU64 = AtomicU64::new(0);
static LAST_SCROLL_OP_MS: AtomicU64 = AtomicU64::new(0);

fn unix_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0)
}

pub(crate) fn note_mouse_click(app: &AppHandle, button: &str) {
    crate::net::note_operation(app, &format!("{}点击", button));
}

pub(crate) fn note_mouse_scroll(app: &AppHandle) {
    let now = unix_ms();
    if now.saturating_sub(LAST_SCROLL_OP_MS.load(Ordering::Relaxed)) < SCROLL_OP_THROTTLE_MS {
        return;
    }
    LAST_SCROLL_OP_MS.store(now, Ordering::Relaxed);
    crate::net::note_operation(app, "滚轮");
}

pub(crate) fn note_mouse_move(app: &AppHandle, dx: f64, dy: f64) {
    let now = unix_ms();
    if now.saturating_sub(LAST_MOUSE_OP_MS.load(Ordering::Relaxed)) < MOUSE_OP_THROTTLE_MS {
        return;
    }
    LAST_MOUSE_OP_MS.store(now, Ordering::Relaxed);
    crate::net::note_operation(app, &format!("移动鼠标 {:+.0},{:+.0}", dx, dy));
}

#[cfg(target_os = "macos")]
pub mod macos;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use self::windows::PetInput;
#[cfg(target_os = "linux")]
pub mod linux;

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
    Activity,
    Reset,
}

impl PetAction {
    fn emit(&self, app: &AppHandle) {
        // 精确操作：发给中继，它会同时转给对方桌宠和状态页。
        #[cfg(target_os = "macos")]
        if let PetAction::Key { code, down: true } = self {
            crate::net::note_key(app, code);
        }
        #[cfg(windows)]
        if let PetAction::BackgroundKey { code, down: true } = self {
            crate::net::note_key(app, code);
        }
        let _ = app.emit_to(EventTarget::window("main"), "pet-input", self);
    }
}
