//! 对端窗口的创建、排布与销毁。
//!
//! 只依赖主窗的位置/尺寸和 `net` 的对端列表。排布规则：
//! 1. 主窗在左半屏就往右排，在右半屏就往左排；
//! 2. 这一行放不下的换到下一行；
//! 3. 行数超出屏幕高度时整体缩小窗口，保证每个都完整可见。

use std::{
    sync::atomic::{AtomicBool, AtomicU64, Ordering},
    time::Duration,
};

use tauri::{async_runtime, AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewWindowBuilder};

use crate::desktop::Desktop;

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0)
}

/// 一段时间内忽略 Moved 触发的自动排布。
pub(crate) fn suppress_relayout(for_duration: Duration) {
    SUPPRESS_RELAYOUT_UNTIL_MS.store(
        now_ms() + for_duration.as_millis() as u64,
        Ordering::SeqCst,
    );
}

/// 前端从标签还原定向消息的接收者，保留中继允许的完整 ID（relay/src/protocol.js）。
pub fn peer_label(id: &str) -> String {
    let safe: String = id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(64)
        .collect();
    format!("peer-{}", if safe.is_empty() { "unknown".to_owned() } else { safe })
}

/// 把所有对端窗口排开。规则：
/// 1. 主窗在左半屏就往右排，在右半屏就往左排；
/// 2. 这一行放不下的换到下一行；
/// 3. 行数超出屏幕高度时整体缩小窗口（而不是压缩间距），保证每个都完整可见。
pub fn sync_peer_windows(app: &AppHandle, peers: &[crate::net::PeerView]) {
    // 拖拽过程中有人进来也不重排，等松手后再说。
    if crate::group_drag::is_dragging() {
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
/// 定时器到点时标记还在才真正重排一次。
pub fn request_peer_relayout(app: &AppHandle) {
    use std::sync::atomic::Ordering;
    // 正在整组拖动时，位置由拖拽循环负责，别在这里再算一遍。
    if crate::group_drag::is_dragging() {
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
            // 尺寸、置顶、桌宠是否可见：一次取齐，别在主线程里锁两遍设置文件。
            let Some((width, height, always_on_top, visible)) = app_inner
                .try_state::<Desktop>()
                .map(|desktop| desktop.peer_window_setup())
            else {
                return;
            };
            let mut config = config_inner.clone();
            config.label = label_inner.clone();
            config.title = "对方".to_owned();
            config.width = width;
            config.height = height;
            // 置顶跟主窗的本机设置走，两边要一致。
            config.always_on_top = always_on_top;
            let built = WebviewWindowBuilder::from_config(&app_inner, &config)
                .and_then(|builder| builder.visible_on_all_workspaces(true).build());
            match built {
                Ok(window) => {
                    // 桌宠被藏起来时不 show：否则房间里来人，桌宠会突然蹦回屏幕上。
                    // 之后用户点「显示」，set_visible 会把这个窗口一起 show 出来。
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

/// 对方窗口跟着主窗一起显隐（显示时把穿透状态也同步过去）。
pub(crate) fn sync_peer_visibility(app: &AppHandle, visible: bool, click_through: bool) {
    for label in app.webview_windows().into_keys() {
        if !label.starts_with("peer-") {
            continue;
        }
        let Some(target) = app.get_webview_window(&label) else {
            continue;
        };
        if visible {
            let _ = target.show();
            // 无论开还是关都要写一次：之前穿透时显示过、后来关掉穿透，
            // 只写 true 的分支会让窗口永久停在「点不到」的状态。
            let _ = target.set_ignore_cursor_events(click_through);
        } else {
            let _ = target.hide();
        }
    }
}

/// 主窗切换鼠标穿透时，把所有对方窗口一起切过去。
pub(crate) fn set_peers_click_through(app: &AppHandle, click_through: bool) {
    for label in app.webview_windows().into_keys() {
        if !label.starts_with("peer-") {
            continue;
        }
        if let Some(window) = app.get_webview_window(&label) {
            let _ = window.set_ignore_cursor_events(click_through);
        }
    }
}

pub fn close_peer_window(app: &AppHandle, id: &str) {
    let label = peer_label(id);
    if let Some(window) = app.get_webview_window(&label) {
        let _ = window.close();
    }
}

/// 给所有对方窗口设置顶。和主窗保持一致。
pub(crate) fn set_peers_always_on_top(app: &AppHandle, value: bool) {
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

#[cfg(test)]
mod tests {
    use super::peer_label;

    #[test]
    fn peer_windows_have_a_hidden_template_and_event_access() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let app = &config["app"];
        let template = app["windows"].as_array().unwrap().iter()
            .find(|entry| entry["label"] == "peer").expect("missing peer window template");
        assert_eq!(template["create"], false);
        assert_eq!(template["visible"], false);
        assert!(app["security"]["capabilities"].as_array().unwrap().iter().any(|cap| {
            cap["windows"].as_array().unwrap().iter().any(|label| label == "peer-*")
                && cap["permissions"].as_array().unwrap().iter().any(|p| p == "core:event:allow-listen")
        }));
    }

    #[test]
    fn peer_labels_preserve_the_full_relay_id() {
        let prefix = "a".repeat(63);
        let id = format!("{prefix}b");
        assert_eq!(peer_label(&id), format!("peer-{id}"));
        assert_ne!(peer_label(&id), peer_label(&format!("{prefix}c")));
        assert_eq!(peer_label(&format!("{id}more")), peer_label(&id));
        assert_eq!(peer_label("a!b-_12"), "peer-ab-_12");
        assert_eq!(peer_label("!"), "peer-unknown");
    }
}
