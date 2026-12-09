//! 键鼠使用统计。只记录计数，不记录按键序列或时间戳。
//!
//! 数据按天聚合，写到 `<config_dir>/stats.json`。写入由事件触发并节流：
//! 首次事件后 `FLUSH_INTERVAL` 内合并，到点写一次；退出时 `flush` 兜底。

use std::{
    collections::BTreeMap,
    fs,
    path::PathBuf,
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use tauri::{async_runtime, AppHandle, Manager, State};

const FLUSH_INTERVAL: Duration = Duration::from_secs(60);
const KEEP_DAYS: usize = 400;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DayStats {
    pub keys: u64,
    pub left_clicks: u64,
    pub right_clicks: u64,
    pub other_clicks: u64,
    pub scrolls: u64,
    /// 鼠标移动累计距离（点）。
    pub mouse_px: f64,
    pub per_key: BTreeMap<String, u64>,
    /// 0–23 点的按键数，用于 24 小时热力图。
    pub keys_by_hour: [u64; 24],
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct StatsFile {
    pub days: BTreeMap<String, DayStats>,
}

/// 进程内累加器。所有字段都是 Atomic，热路径不拿 Mutex。
struct Live {
    keys: AtomicU64,
    left_clicks: AtomicU64,
    right_clicks: AtomicU64,
    other_clicks: AtomicU64,
    scrolls: AtomicU64,
    mouse_px_bits: AtomicU64,
}

impl Live {
    fn new() -> Self {
        Self {
            keys: AtomicU64::new(0),
            left_clicks: AtomicU64::new(0),
            right_clicks: AtomicU64::new(0),
            other_clicks: AtomicU64::new(0),
            scrolls: AtomicU64::new(0),
            mouse_px_bits: AtomicU64::new(0f64.to_bits()),
        }
    }
}

pub struct Stats {
    live: Live,
    file: Mutex<StatsFile>,
    path: PathBuf,
    /// 当天（按本地日期 key）首次事件时的 per_key / keys_by_hour / first_event 直接写进 file。
    pending_flush: Mutex<Option<async_runtime::JoinHandle<()>>>,
}

impl Stats {
    pub fn load(path: PathBuf) -> Self {
        let file = match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|error| {
                eprintln!("failed to read input stats: {error}");
                StatsFile::default()
            }),
            Err(error) => {
                if error.kind() != std::io::ErrorKind::NotFound {
                    eprintln!("failed to open input stats: {error}");
                }
                StatsFile::default()
            }
        };
        Self {
            live: Live::new(),
            file: Mutex::new(file),
            path,
            pending_flush: Mutex::new(None),
        }
    }

    pub fn flush(&self) {
        let mut file = self.file.lock().unwrap();
        let today = local_date_key(unix_now());
        let day = file.days.entry(today).or_default();
        // 先把增量累加进内存里的汇总，写盘失败也不用回滚：
        // 汇总还在，下次 flush 会连着这次的一起写出去。
        // 反过来（先 swap 走再写盘）的话，写失败这一轮的计数就永久丢了。
        let keys = self.live.keys.swap(0, Ordering::Relaxed);
        let left = self.live.left_clicks.swap(0, Ordering::Relaxed);
        let right = self.live.right_clicks.swap(0, Ordering::Relaxed);
        let other = self.live.other_clicks.swap(0, Ordering::Relaxed);
        let scrolls = self.live.scrolls.swap(0, Ordering::Relaxed);
        let mouse_px = f64::from_bits(self.live.mouse_px_bits.swap(0, Ordering::Relaxed));
        day.keys += keys;
        day.left_clicks += left;
        day.right_clicks += right;
        day.other_clicks += other;
        day.scrolls += scrolls;
        day.mouse_px += mouse_px;

        while file.days.len() > KEEP_DAYS {
            let oldest = file.days.keys().next().cloned();
            match oldest {
                Some(k) => {
                    file.days.remove(&k);
                }
                None => break,
            }
        }

        if let Some(dir) = self.path.parent() {
            let _ = fs::create_dir_all(dir);
        }
        let temp = self.path.with_extension(format!("{}.tmp", std::process::id()));
        match serde_json::to_vec(&*file) {
            Ok(bytes) => {
                if let Err(error) = fs::write(&temp, bytes).and_then(|_| fs::rename(&temp, &self.path)) {
                    eprintln!("failed to save input stats: {error}");
                }
            }
            Err(error) => eprintln!("failed to serialize input stats: {error}"),
        }
        *self.pending_flush.lock().unwrap() = None;
    }

    fn schedule_flush(&self, app: &AppHandle) {
        let mut pending = self.pending_flush.lock().unwrap();
        if pending.is_some() {
            return;
        }
        let app = app.clone();
        *pending = Some(async_runtime::spawn(async move {
            tokio::time::sleep(FLUSH_INTERVAL).await;
            if let Some(stats) = app.try_state::<Stats>() {
                stats.flush();
            }
        }));
    }

    fn record_key(&self, code: &str) {
        self.live.keys.fetch_add(1, Ordering::Relaxed);
        let now = unix_now();
        let mut file = self.file.lock().unwrap();
        let day = file.days.entry(local_date_key(now)).or_default();
        *day.per_key.entry(code.to_owned()).or_insert(0) += 1;
        let hour = local_hour(now);
        day.keys_by_hour[hour] += 1;
    }

    fn record_click(&self, left: bool, right: bool) {
        if left {
            self.live.left_clicks.fetch_add(1, Ordering::Relaxed);
        } else if right {
            self.live.right_clicks.fetch_add(1, Ordering::Relaxed);
        } else {
            self.live.other_clicks.fetch_add(1, Ordering::Relaxed);
        }
    }

    fn record_scroll(&self) {
        self.live.scrolls.fetch_add(1, Ordering::Relaxed);
    }

    fn record_mouse(&self, dx: f64, dy: f64) {
        let dist = (dx * dx + dy * dy).sqrt();
        let mut prev = self.live.mouse_px_bits.load(Ordering::Relaxed);
        loop {
            let next = (f64::from_bits(prev) + dist).to_bits();
            match self.live.mouse_px_bits.compare_exchange(
                prev,
                next,
                Ordering::Relaxed,
                Ordering::Relaxed,
            ) {
                Ok(_) => break,
                Err(actual) => prev = actual,
            }
        }
    }

    /// 给前端的快照：已落盘的天 + 当日 live 增量合并。
    pub fn snapshot(&self) -> StatsFile {
        let file = self.file.lock().unwrap();
        let mut out = StatsFile { days: file.days.clone() };
        let today = local_date_key(unix_now());
        let day = out.days.entry(today).or_default();
        day.keys += self.live.keys.load(Ordering::Relaxed);
        day.left_clicks += self.live.left_clicks.load(Ordering::Relaxed);
        day.right_clicks += self.live.right_clicks.load(Ordering::Relaxed);
        day.other_clicks += self.live.other_clicks.load(Ordering::Relaxed);
        day.scrolls += self.live.scrolls.load(Ordering::Relaxed);
        day.mouse_px += f64::from_bits(self.live.mouse_px_bits.load(Ordering::Relaxed));
        out
    }
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

#[cfg(unix)]
fn local_tm(secs: u64) -> libc::tm {
    let t = secs as i64;
    // SAFETY: tm 是纯 C 结构体，zeroed 是合法初值；localtime_r 填充它。
    unsafe {
        let mut tm: libc::tm = std::mem::zeroed();
        libc::localtime_r(&t, &mut tm);
        tm
    }
}

#[cfg(unix)]
fn local_date_key(secs: u64) -> String {
    let tm = local_tm(secs);
    format!(
        "{:04}-{:02}-{:02}",
        tm.tm_year + 1900,
        tm.tm_mon + 1,
        tm.tm_mday
    )
}

#[cfg(unix)]
fn local_hour(secs: u64) -> usize {
    local_tm(secs).tm_hour.clamp(0, 23) as usize
}

#[cfg(not(unix))]
fn local_date_key(secs: u64) -> String {
    let days = secs / 86_400;
    format!("1970+{days}")
}

#[cfg(not(unix))]
fn local_hour(secs: u64) -> usize {
    ((secs % 86_400) / 3_600) as usize
}

// ── 对外接口 ───────────────────────────────────────────────────────────────

/// pet_input 每产出一个 PetAction 就调一次。
pub fn record_key(app: &AppHandle, code: &str) {
    if let Some(stats) = app.try_state::<Stats>() {
        stats.record_key(code);
        stats.schedule_flush(app);
    }
}

pub fn record_mouse(app: &AppHandle, dx: f64, dy: f64) {
    if let Some(stats) = app.try_state::<Stats>() {
        stats.record_mouse(dx, dy);
        stats.schedule_flush(app);
    }
}

pub fn record_click(app: &AppHandle, left: bool, right: bool) {
    if let Some(stats) = app.try_state::<Stats>() {
        stats.record_click(left, right);
        stats.schedule_flush(app);
    }
}

pub fn record_scroll(app: &AppHandle) {
    if let Some(stats) = app.try_state::<Stats>() {
        stats.record_scroll();
        stats.schedule_flush(app);
    }
}

pub fn setup(app: &AppHandle) {
    let path = app
        .path()
        .app_config_dir()
        .map(|d| d.join("stats.json"))
        .unwrap_or_else(|_| PathBuf::from("stats.json"));
    app.manage(Stats::load(path));
}

pub fn flush_on_exit(app: &AppHandle) {
    if let Some(stats) = app.try_state::<Stats>() {
        stats.flush();
    }
}

#[tauri::command]
pub fn get_input_stats(stats: State<'_, Stats>) -> StatsFile {
    stats.snapshot()
}
