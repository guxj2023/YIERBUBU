//! 输入上报：平台钩子 → 中继。

use super::*;

/// 本机输入操作：走和 action / anim / touch 完全相同的那条 outbound 通道。
/// 中继收到后广播给对方桌宠、同时记进状态页——两边看到的是同一条消息，没有第二套上报。
/// 帧里只有物理键码（KeyA / Space / Enter）或鼠标动作，不含任何字符内容。
pub fn note_operation(app: &AppHandle, op: &str) {
    let Some(hub) = app.try_state::<Hub>() else {
        return;
    };
    let _ = hub.send_frame(json!({ "t": "op", "op": op }));
}

/// 按键按下 → "按 KeyA"；松开 → "松开 KeyA"。对端按下就一直按着，直到收到松开帧。
pub fn note_key(app: &AppHandle, code: &str) {
    note_operation(app, &format!("按 {}", code));
}

/// 按键松开 → "松开 KeyA"。
pub fn note_key_release(app: &AppHandle, code: &str) {
    note_operation(app, &format!("松开 {}", code));
}

// ---- 输入上报：平台钩子 → 中继 -------------------------------------------------
//
// 纯上报：只依赖 note_operation 和几个原子量。

/// 鼠标移动的上报间隔。这个值同时决定对方看到的手有多顺：
/// 400ms 是 2.5 步/秒，看着像一伸一伸；50ms 是 20 步/秒，连续移动基本顺了。
/// 状态页不怕高频 —— 同项会合并成 ×N 计数。
const MOUSE_OP_INTERVAL_MS: u64 = 50;
/// 滚轮一次能产生几十个事件，不节流会瞬间占满状态页的窗口。
// 节流间隔和鼠标移动的 MOUSE_OP_INTERVAL_MS 对齐：对端收到「滚轮」的间隔必须小于手收回超时
// （350ms），否则网络一抖手就收一半又伸出去。
const SCROLL_OP_THROTTLE_MS: u64 = MOUSE_OP_INTERVAL_MS;
static LAST_MOUSE_OP_MS: AtomicU64 = AtomicU64::new(0);
static LAST_SCROLL_OP_MS: AtomicU64 = AtomicU64::new(0);
/// 两个上报点之间累积的位移。发瞬时增量会丢掉中间的移动 —— 快速划一下，
/// 对方只看到几个零散的小步；发累计量才能还原轨迹。
static PENDING_DX: AtomicI64 = AtomicI64::new(0);
static PENDING_DY: AtomicI64 = AtomicI64::new(0);
/// 前端正在揉头 / 捏脸（鼠标在桌宠身上 drag）。这期间钩子照样会捕到 MouseDragged，
/// 但那个位移已经通过 touch 帧的 x/y 传给对方了，再发一遍「移动鼠标」op 是重复的 ——
/// 本机画面被手势守卫拦住不动，对方却在动，两边不一致。
static GESTURE_ACTIVE: AtomicBool = AtomicBool::new(false);

#[tauri::command]
pub fn set_gesture_active(active: bool) {
    GESTURE_ACTIVE.store(active, Ordering::Relaxed);
    if !active {
        // 收尾：手势期间攒的位移丢掉，别在松手那一刻一股脑发出去。
        let _ = PENDING_DX.swap(0, Ordering::Relaxed);
        let _ = PENDING_DY.swap(0, Ordering::Relaxed);
    }
}

fn unix_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0)
}

pub(crate) fn note_mouse_press(app: &AppHandle, button: &str) {
    note_operation(app, &format!("按下{}", button));
}

pub(crate) fn note_mouse_release(app: &AppHandle, button: &str) {
    note_operation(app, &format!("松开{}", button));
}

pub(crate) fn note_mouse_scroll(app: &AppHandle) {
    let now = unix_ms();
    if now.saturating_sub(LAST_SCROLL_OP_MS.load(Ordering::Relaxed)) < SCROLL_OP_THROTTLE_MS {
        return;
    }
    LAST_SCROLL_OP_MS.store(now, Ordering::Relaxed);
    note_operation(app, "滚轮");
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
    note_operation(app, &format!("移动鼠标 {:+},{:+}", total_dx, total_dy));
}
