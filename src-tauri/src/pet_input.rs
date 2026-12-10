use std::sync::atomic::{AtomicU64, Ordering};

use serde::Serialize;
use tauri::{AppHandle, Emitter, EventTarget};

/// 鼠标移动的上报间隔。这个值同时决定对方看到的手有多顺：
/// 400ms 是 2.5 步/秒，看着像一伸一伸；50ms 是 20 步/秒，连续移动基本顺了。
/// 状态页不怕高频 —— 同项会合并成 ×N 计数。
const MOUSE_OP_INTERVAL_MS: u64 = 50;
/// 滚轮一次能产生几十个事件，不节流会瞬间占满状态页的窗口。250ms 记一条。
// 和鼠标移动的 MOUSE_OP_INTERVAL_MS 对齐。之前是 250：对端收到「滚轮」的间隔
// 250~300ms，而手收回超时是 350ms，网络一抖手就收一半又伸出去。
// 对齐后两边信息密度一样，对端可以用回本机的 350ms 超时，收手时间也一致。
const SCROLL_OP_THROTTLE_MS: u64 = MOUSE_OP_INTERVAL_MS;
static LAST_MOUSE_OP_MS: AtomicU64 = AtomicU64::new(0);
static LAST_SCROLL_OP_MS: AtomicU64 = AtomicU64::new(0);
/// 两个上报点之间累积的位移。发瞬时增量会丢掉中间的移动 —— 快速划一下，
/// 对方只看到几个零散的小步；发累计量才能还原轨迹。
static PENDING_DX: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(0);
/// 前端正在揉头 / 捏脸（鼠标在桌宠身上 drag）。这期间钩子照样会捕到 MouseDragged，
/// 但那个位移已经通过 touch 帧的 x/y 传给对方了，再发一遍「移动鼠标」op 是重复的 ——
/// 本机画面被手势守卫拦住不动，对方却在动，两边不一致。
static GESTURE_ACTIVE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[tauri::command]
pub fn set_gesture_active(active: bool) {
    GESTURE_ACTIVE.store(active, Ordering::Relaxed);
    if !active {
        // 收尾：手势期间攒的位移丢掉，别在松手那一刻一股脑发出去。
        let _ = PENDING_DX.swap(0, Ordering::Relaxed);
        let _ = PENDING_DY.swap(0, Ordering::Relaxed);
    }
}
static PENDING_DY: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(0);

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
    if GESTURE_ACTIVE.load(Ordering::Relaxed) {
        return;
    }
    // 位移先累加（定点数，原子加法没有 f64 版本），到点一起发。
    PENDING_DX.fetch_add(dx.round() as i64, Ordering::Relaxed);
    PENDING_DY.fetch_add(dy.round() as i64, Ordering::Relaxed);
    let now = unix_ms();
    if now.saturating_sub(LAST_MOUSE_OP_MS.load(Ordering::Relaxed)) < MOUSE_OP_INTERVAL_MS {
        return;
    }
    LAST_MOUSE_OP_MS.store(now, Ordering::Relaxed);
    let total_dx = PENDING_DX.swap(0, Ordering::Relaxed);
    let total_dy = PENDING_DY.swap(0, Ordering::Relaxed);
    if total_dx == 0 && total_dy == 0 {
        return;
    }
    crate::net::note_operation(
        app,
        &format!("移动鼠标 {:+},{:+}", total_dx, total_dy),
    );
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
    /// 滚轮。独立语义：手放到鼠标上握着，不位移。之前借 Mouse{0,0} 走 moveMouse，
    /// 结果本机看不到（零位移不伸手），对端却走 scrollWheel 伸手 —— 两边不一致。
    Scroll,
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
