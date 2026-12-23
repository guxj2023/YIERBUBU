//! 本机键鼠统计。按事件发生时的本地日期聚合，不保存输入序列、文本或坐标。
use super::{MouseButton, PetAction};
use chrono::{Days, Local, NaiveDate, NaiveDateTime, Timelike};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, fs, io, path::PathBuf, sync::Mutex, time::Duration};
use tauri::{async_runtime, AppHandle, Manager, WebviewWindow};

const FLUSH_INTERVAL: Duration = Duration::from_secs(60);
const KEEP_DAYS: usize = 400;

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct DayStats {
    keys: u64,
    left_clicks: u64,
    right_clicks: u64,
    other_clicks: u64,
    scrolls: u64,
    mouse_px: f64,
    per_key: BTreeMap<String, u64>,
    keys_by_hour: [u64; 24],
}

/// 设置页和中继只接收同一份当日汇总，明细不离开本机。
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InputStats {
    date: String,
    keys: u64,
    clicks: u64,
    scrolls: u64,
    mouse_px: f64,
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct StatsFile {
    days: BTreeMap<String, DayStats>,
}

pub(super) enum Sample<'a> {
    Key(&'a str),
    Click(MouseButton),
    Scroll,
    Motion(f64),
}

fn sample(action: &PetAction) -> Option<Sample<'_>> {
    match action {
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        PetAction::Key { code, down: true } => Some(Sample::Key(code)),
        #[cfg(windows)]
        PetAction::BackgroundKey { code, down: true } => Some(Sample::Key(code)),
        PetAction::MouseButton { button, down: true } => Some(Sample::Click(*button)),
        PetAction::Scroll => Some(Sample::Scroll),
        PetAction::Mouse { dx, dy } => {
            let distance = dx.hypot(*dy);
            (distance.is_finite() && distance > 0.0).then_some(Sample::Motion(distance))
        }
        _ => None,
    }
}

impl StatsFile {
    fn add(&mut self, now: NaiveDateTime, input: Sample<'_>) {
        let day = self.days.entry(now.date().to_string()).or_default();
        match input {
            Sample::Key(code) => {
                day.keys += 1;
                *day.per_key.entry(code.to_owned()).or_default() += 1;
                day.keys_by_hour[now.hour() as usize] += 1;
            }
            Sample::Click(MouseButton::Left) => day.left_clicks += 1,
            Sample::Click(MouseButton::Right) => day.right_clicks += 1,
            Sample::Click(MouseButton::Middle) => day.other_clicks += 1,
            Sample::Scroll => day.scrolls += 1,
            Sample::Motion(px) => day.mouse_px += px,
        }
        while self.days.len() > KEEP_DAYS {
            self.days.pop_first();
        }
    }

    fn summary(&self, date: NaiveDate) -> InputStats {
        let date = date.to_string();
        let Some(day) = self.days.get(&date) else {
            return InputStats {
                date,
                ..InputStats::default()
            };
        };
        InputStats {
            date,
            keys: day.keys,
            clicks: day.left_clicks + day.right_clicks + day.other_clicks,
            scrolls: day.scrolls,
            mouse_px: day.mouse_px,
        }
    }

    // 旧版 Windows 用 UTC 起算的天数作键。历史汇总没有逐次时间，只能还原原日历日。
    fn restore_dates(&mut self) {
        let epoch = NaiveDate::from_ymd_opt(1970, 1, 1).unwrap();
        let legacy: Vec<_> = self
            .days
            .keys()
            .filter_map(|key| {
                let days = key.strip_prefix("1970+")?.parse().ok()?;
                let date = epoch.checked_add_days(Days::new(days))?;
                Some((key.clone(), date.to_string()))
            })
            .collect();
        for (key, date) in legacy {
            if !self.days.contains_key(&date) {
                let day = self.days.remove(&key).unwrap();
                self.days.insert(date, day);
            }
        }
    }
}

#[derive(Default)]
struct Totals {
    file: StatsFile,
    scheduled: bool,
    dirty: bool,
    last_report_day: Option<NaiveDate>,
}

impl Totals {
    fn reports(&mut self, date: NaiveDate) -> Vec<InputStats> {
        // 连续运行跨过午夜时，先补齐上次采样后到零点前的输入。
        // 这个标记只在内存里，首次连接不会扫描或发送历史日期。
        let mut reports = Vec::with_capacity(2);
        if let Some(previous) = self.last_report_day.replace(date) {
            if previous.succ_opt() == Some(date) {
                reports.push(self.file.summary(previous));
            }
        }
        reports.push(self.file.summary(date));
        reports
    }
}

struct Stats {
    path: PathBuf,
    totals: Mutex<Totals>,
    writer: Mutex<()>,
}

impl Stats {
    fn load(path: PathBuf) -> io::Result<Self> {
        let mut file: StatsFile = match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes)?,
            Err(error) if error.kind() == io::ErrorKind::NotFound => StatsFile::default(),
            Err(error) => return Err(error),
        };
        file.restore_dates();
        Ok(Self {
            path,
            totals: Mutex::new(Totals {
                file,
                ..Totals::default()
            }),
            writer: Mutex::new(()),
        })
    }

    /// 首次变动安排一次写入，之后的输入合并到同一批。
    fn record(&self, now: NaiveDateTime, input: Sample<'_>) -> bool {
        let mut totals = self.totals.lock().unwrap();
        totals.file.add(now, input);
        totals.dirty = true;
        !std::mem::replace(&mut totals.scheduled, true)
    }

    fn flush(&self) -> io::Result<()> {
        // 退出和定时写盘可能重叠。磁盘 I/O 期间不占用输入回调的锁。
        let _writer = self.writer.lock().unwrap();
        let snapshot = {
            let mut totals = self.totals.lock().unwrap();
            totals.scheduled = false;
            if !totals.dirty {
                return Ok(());
            }
            totals.dirty = false;
            totals.file.clone()
        };
        let result = self.save(&snapshot);
        if result.is_err() {
            self.totals.lock().unwrap().dirty = true;
        }
        result
    }

    fn save(&self, snapshot: &StatsFile) -> io::Result<()> {
        if let Some(dir) = self.path.parent() {
            fs::create_dir_all(dir)?;
        }
        let temp = self
            .path
            .with_extension(format!("{}.tmp", std::process::id()));
        let bytes = serde_json::to_vec(snapshot)?;
        if let Err(error) = fs::write(&temp, bytes).and_then(|_| fs::rename(&temp, &self.path)) {
            let _ = fs::remove_file(temp);
            return Err(error);
        }
        Ok(())
    }
}

pub(crate) fn setup(app: &AppHandle) {
    let Ok(dir) = app.path().app_config_dir() else {
        return;
    };
    match Stats::load(dir.join("stats.json")) {
        Ok(stats) => {
            app.manage(stats);
        }
        Err(error) => eprintln!("failed to read input stats: {error}"),
    }
}

pub(super) fn record_action(app: &AppHandle, action: &PetAction) {
    if let Some(input) = sample(action) {
        record(app, input);
    }
}

pub(super) fn record(app: &AppHandle, input: Sample<'_>) {
    let Some(stats) = app.try_state::<Stats>() else {
        return;
    };
    if stats.record(Local::now().naive_local(), input) {
        let app = app.clone();
        async_runtime::spawn(async move {
            tokio::time::sleep(FLUSH_INTERVAL).await;
            async_runtime::spawn_blocking(move || flush(&app));
        });
    }
}

pub(crate) fn flush(app: &AppHandle) {
    if let Some(stats) = app.try_state::<Stats>() {
        if let Err(error) = stats.flush() {
            eprintln!("failed to write input stats: {error}");
        }
    }
}

pub(crate) fn reports(app: &AppHandle) -> Vec<InputStats> {
    let Some(stats) = app.try_state::<Stats>() else {
        return Vec::new();
    };
    let mut totals = stats.totals.lock().unwrap();
    totals.reports(Local::now().date_naive())
}

fn today(app: &AppHandle) -> Option<InputStats> {
    let stats = app.try_state::<Stats>()?;
    let totals = stats.totals.lock().unwrap();
    Some(totals.file.summary(Local::now().date_naive()))
}

#[tauri::command]
pub(crate) fn get_input_stats(window: WebviewWindow) -> Result<InputStats, &'static str> {
    if window.label() != "settings" {
        return Err("请在设置中查看使用统计");
    }
    today(window.app_handle()).ok_or("无法读取本机统计文件")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn time(s: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M").unwrap()
    }

    #[test]
    fn counts_down_only_and_skips_empty_motion() {
        #[cfg(windows)]
        let key = |down| PetAction::BackgroundKey {
            code: "KeyA".into(),
            down,
        };
        #[cfg(not(windows))]
        let key = |down| PetAction::Key {
            code: "KeyA".into(),
            down,
        };
        assert!(matches!(sample(&key(true)), Some(Sample::Key("KeyA"))));
        assert!(sample(&key(false)).is_none());
        assert!(sample(&PetAction::Reset).is_none());
        assert!(sample(&PetAction::Activity).is_none());
        let click = |down| PetAction::MouseButton {
            button: MouseButton::Left,
            down,
        };
        assert!(sample(&click(false)).is_none());
        assert!(matches!(
            sample(&click(true)),
            Some(Sample::Click(MouseButton::Left))
        ));
        assert!(matches!(sample(&PetAction::Scroll), Some(Sample::Scroll)));
        assert!(sample(&PetAction::Mouse { dx: 0., dy: 0. }).is_none());
        assert!(sample(&PetAction::Mouse {
            dx: f64::NAN,
            dy: 1.
        })
        .is_none());
        assert!(matches!(
            sample(&PetAction::Mouse { dx: 3., dy: -4. }),
            Some(Sample::Motion(5.))
        ));
    }

    #[test]
    fn midnight_splits_live_totals_before_flush_and_restart() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("stats.json");
        let stats = Stats::load(path.clone()).unwrap();
        let night = time("2026-12-31 23:59");
        let morning = time("2027-01-01 00:00");
        assert!(stats.record(night, Sample::Key("KeyA")));
        for button in [MouseButton::Left, MouseButton::Right, MouseButton::Middle] {
            assert!(!stats.record(night, Sample::Click(button)));
        }
        assert!(!stats.record(night, Sample::Motion(5.)));
        assert!(!stats.record(morning, Sample::Key("Space")));
        assert!(!stats.record(morning, Sample::Scroll));
        let live = stats.totals.lock().unwrap().file.clone();
        assert!(!path.exists());
        assert_eq!(
            serde_json::to_value(live.summary(night.date())).unwrap(),
            serde_json::json!({"date":"2026-12-31","keys":1,"clicks":3,"scrolls":0,"mousePx":5.0})
        );
        assert_eq!(
            serde_json::to_value(live.summary(morning.date())).unwrap(),
            serde_json::json!({"date":"2027-01-01","keys":1,"clicks":0,"scrolls":1,"mousePx":0.0})
        );
        let yesterday = &live.days["2026-12-31"];
        let today = &live.days["2027-01-01"];
        assert_eq!(
            (
                yesterday.keys,
                yesterday.keys_by_hour[23],
                yesterday.per_key["KeyA"]
            ),
            (1, 1, 1)
        );
        assert_eq!(
            (
                yesterday.left_clicks,
                yesterday.right_clicks,
                yesterday.other_clicks
            ),
            (1, 1, 1)
        );
        assert_eq!((yesterday.mouse_px, yesterday.scrolls), (5., 0));
        assert_eq!(
            (today.keys, today.keys_by_hour[0], today.scrolls),
            (1, 1, 1)
        );
        stats.flush().unwrap();
        stats.flush().unwrap();
        let saved = Stats::load(path).unwrap().totals.into_inner().unwrap().file;
        let data = serde_json::to_value(saved).unwrap();
        assert_eq!(data, serde_json::to_value(live).unwrap());
        assert_eq!(data["days"]["2027-01-01"]["perKey"]["Space"], 1);
        assert_eq!(data["days"]["2026-12-31"]["keysByHour"][23], 1);
    }

    #[test]
    fn rollover_sends_the_last_partial_interval_once_and_never_backfills_history() {
        let mut totals = Totals::default();
        let night = time("2026-12-31 23:59");
        let morning = time("2027-01-01 00:00");
        totals.file.add(night, Sample::Scroll);
        assert_eq!(totals.reports(night.date()).len(), 1);
        totals.file.add(night, Sample::Scroll);
        totals.file.add(morning, Sample::Click(MouseButton::Right));
        let reports = totals.reports(morning.date());
        assert_eq!(reports.len(), 2);
        assert_eq!(reports[0].date, "2026-12-31");
        assert_eq!(reports[0].scrolls, 2);
        assert_eq!(reports[1].date, "2027-01-01");
        assert_eq!(reports[1].clicks, 1);
        assert_eq!(totals.reports(morning.date()).len(), 1);
        assert_eq!(totals.reports(morning.date() + Days::new(2)).len(), 1);
        totals.last_report_day = None;
        assert_eq!(totals.reports(morning.date()).len(), 1);
    }

    #[test]
    fn failed_save_can_retry_without_losing_or_replaying_input() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("stats.json");
        let stats = Stats::load(path.clone()).unwrap();
        let now = time("2026-12-23 14:00");
        stats.record(now, Sample::Key("KeyA"));
        fs::create_dir(&path).unwrap();
        assert!(stats.flush().is_err());
        fs::remove_dir(&path).unwrap();
        assert!(stats.record(now, Sample::Key("KeyB")));
        stats.flush().unwrap();
        let saved = Stats::load(path).unwrap().totals.into_inner().unwrap().file;
        assert_eq!(saved.days["2026-12-23"].keys, 2);
    }

    #[test]
    fn reads_legacy_windows_dates_and_keeps_corrupt_files_intact() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("stats.json");
        fs::write(
            &path,
            br#"{"days":{"1970+1":{"keys":4,"perKey":{"Tab":4}}}}"#,
        )
        .unwrap();
        let stats = Stats::load(path.clone()).unwrap();
        let file = stats.totals.into_inner().unwrap().file;
        assert_eq!(file.days["1970-01-02"].per_key["Tab"], 4);
        fs::write(&path, b"{").unwrap();
        assert!(Stats::load(path.clone()).is_err());
        assert_eq!(fs::read(path).unwrap(), b"{");
    }

    #[test]
    fn preserves_details_but_returns_only_the_selected_day() {
        let mut file = StatsFile::default();
        let start = time("2025-01-01 12:00");
        for d in 0..=KEEP_DAYS as u64 {
            file.add(start + Days::new(d), Sample::Scroll);
        }
        assert_eq!(file.days.len(), KEEP_DAYS);
        assert!(!file.days.contains_key("2025-01-01"));
        let today = start.date() + Days::new(KEEP_DAYS as u64);
        assert_eq!(file.summary(today).scrolls, 1);
        assert_eq!(file.summary(today + Days::new(1)).scrolls, 0);
    }
}
