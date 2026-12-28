use std::{
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant},
};

use serde::Serialize;
use tauri::{
    async_runtime, AppHandle, Emitter, Manager, PhysicalPosition, State, Url, WebviewWindow,
    WebviewWindowBuilder,
};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::desktop::{self, Desktop, UpdateMode};

fn lock_unpoisoned<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

pub const RELAY_MANIFEST_URL: &str =
    "https://pet-companion-relay.app.workbuddy.host/updater/latest.json?sharecode=VCYXUQH3BT";
pub const GITHUB_MANIFEST_URL: &str =
    "https://github.com/guxj2023/YIERBUBU/releases/latest/download/latest.json";

const CHECK_TIMEOUT: Duration = Duration::from_secs(10);
const AUTO_CHECK_DELAY: Duration = Duration::from_secs(3);
const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(60);
const CHECK_FAILED_MESSAGE: &str = "检查更新失败，请检查网络后重试";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum UpdateSource {
    Relay,
    GitHub,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UpdatePhase {
    Available,
    Downloading,
    Installing,
    Error,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdatePromptState {
    pub current_version: String,
    pub version: String,
    pub notes: String,
    pub allow_ignore_version: bool,
    /// 当前版本低于清单里的 minSupportedVersion：必须完成更新才能继续使用。
    pub forced: bool,
    pub phase: UpdatePhase,
    pub downloaded: u64,
    pub total: Option<u64>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum ManualCheckResult {
    UpToDate,
    Available { version: String },
    Failed { message: String },
}

struct PendingUpdate {
    update: Update,
    source: UpdateSource,
    prompt: UpdatePromptState,
}

#[derive(Default)]
pub struct UpdaterManager {
    pending: Mutex<Option<PendingUpdate>>,
    window_lock: Mutex<()>,
    check_lock: tokio::sync::Mutex<()>,
}

impl UpdaterManager {
    fn prompt_snapshot(&self) -> Option<UpdatePromptState> {
        lock_unpoisoned(&self.pending)
            .as_ref()
            .map(|entry| entry.prompt.clone())
    }

    fn is_busy(&self) -> bool {
        lock_unpoisoned(&self.pending).as_ref().is_some_and(|entry| {
            matches!(
                entry.prompt.phase,
                UpdatePhase::Downloading | UpdatePhase::Installing
            )
        })
    }

    fn forced_pending(&self) -> bool {
        lock_unpoisoned(&self.pending)
            .as_ref()
            .is_some_and(|entry| entry.prompt.forced)
    }
}

pub fn normalize_version(version: &str) -> &str {
    let trimmed = version.trim();
    trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed)
}

/// 解析 SemVer 的 主.次.修订 三段数字；预发布/构建后缀忽略，解析失败返回 None。
fn parse_semver_core(version: &str) -> Option<(u64, u64, u64)> {
    let core = normalize_version(version)
        .split(['-', '+'])
        .next()
        .unwrap_or("");
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next()?.parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch))
}

/// 清单顶层可带 `minSupportedVersion`：当前版本低于它时客户端必须更新。
/// 字段缺省或格式不合法时不强制，避免手滑写错清单把所有人锁在更新窗口里。
fn requires_forced_update(current_version: &str, raw_json: &serde_json::Value) -> bool {
    let Some(min_supported) = raw_json
        .get("minSupportedVersion")
        .and_then(|value| value.as_str())
    else {
        return false;
    };
    let (Some(current), Some(minimum)) = (
        parse_semver_core(current_version),
        parse_semver_core(min_supported),
    ) else {
        return false;
    };
    current < minimum
}

fn should_skip_auto_update(target_version: &str, ignored_version: Option<&str>) -> bool {
    ignored_version.is_some_and(|ignored| {
        normalize_version(ignored).eq_ignore_ascii_case(normalize_version(target_version))
    })
}

fn build_endpoint_updater(
    app: &AppHandle,
    endpoint: &str,
) -> Result<tauri_plugin_updater::Updater, String> {
    let url = Url::parse(endpoint).map_err(|error| format!("invalid update URL: {error}"))?;
    #[allow(unused_mut)]
    let mut builder = app
        .updater_builder()
        .endpoints(vec![url])
        .map_err(|error| error.to_string())?
        .timeout(CHECK_TIMEOUT);

    #[cfg(windows)]
    {
        let app_handle = app.clone();
        builder = builder.on_before_exit(move || {
            desktop::prepare_for_update_exit(&app_handle);
            app_handle.cleanup_before_exit();
        });
    }

    builder.build().map_err(|error| error.to_string())
}

/// 检查更新失败的分类：
/// - `NoManifest`：源正常响应了，但返回的不是可用清单（Tauri 插件把任何非 2xx 状态都归成
///   `ReleaseNotFound`）。仓库还没发过 Release 时 GitHub 返回 404，这种情况应算「暂无更新」；
/// - `Failed`：网络错误、超时、清单解析失败等真正需要提示用户重试的情况。
#[derive(Debug, PartialEq, Eq)]
enum CheckFailure {
    NoManifest(String),
    Failed(String),
}

impl CheckFailure {
    fn message(&self) -> &str {
        match self {
            Self::NoManifest(message) | Self::Failed(message) => message,
        }
    }
}

fn classify_check_error(source: UpdateSource, error: tauri_plugin_updater::Error) -> CheckFailure {
    match error {
        tauri_plugin_updater::Error::ReleaseNotFound => {
            CheckFailure::NoManifest(format!("{source:?} update check returned no manifest"))
        }
        other => CheckFailure::Failed(format!("{source:?} update check failed: {other}")),
    }
}

async fn check_single_source(
    app: &AppHandle,
    source: UpdateSource,
    endpoint: &str,
) -> Result<Option<Update>, CheckFailure> {
    let updater = build_endpoint_updater(app, endpoint).map_err(|error| {
        CheckFailure::Failed(format!("{source:?} update check failed: {error}"))
    })?;
    match tokio::time::timeout(CHECK_TIMEOUT, updater.check()).await {
        Ok(result) => platform_update(source, result),
        Err(_) => Err(CheckFailure::Failed(format!(
            "{source:?} update check timed out"
        ))),
    }
}

// 分平台发布时，其他平台可能先更新。只有明确缺少本机目标时才视为暂无更新。
fn platform_update(
    source: UpdateSource,
    result: Result<Option<Update>, tauri_plugin_updater::Error>,
) -> Result<Option<Update>, CheckFailure> {
    use tauri_plugin_updater::Error::{TargetNotFound, TargetsNotFound};
    match result {
        Err(TargetNotFound(_) | TargetsNotFound(_)) => Ok(None),
        other => other.map_err(|error| classify_check_error(source, error)),
    }
}

async fn check_with_fallback(app: &AppHandle) -> Result<Option<(UpdateSource, Update)>, String> {
    match check_single_source(app, UpdateSource::Relay, RELAY_MANIFEST_URL).await {
        Ok(Some(update)) => Ok(Some((UpdateSource::Relay, update))),
        Ok(None) => Ok(None),
        Err(relay_error) => {
            eprintln!("{}; falling back to GitHub", relay_error.message());
            match check_single_source(app, UpdateSource::GitHub, GITHUB_MANIFEST_URL).await {
                Ok(Some(update)) => Ok(Some((UpdateSource::GitHub, update))),
                Ok(None) => Ok(None),
                // GitHub 也返回非成功状态（仓库还没发过 Release 时是 404）：确实没有可用更新。
                Err(CheckFailure::NoManifest(message)) => {
                    eprintln!("{message}; treating as no update available");
                    Ok(None)
                }
                Err(CheckFailure::Failed(github_error)) => {
                    eprintln!("{github_error}");
                    Err(CHECK_FAILED_MESSAGE.into())
                }
            }
        }
    }
}

fn emit_update_state(app: &AppHandle, state: &UpdatePromptState) {
    if let Some(window) = app.get_webview_window("update") {
        let _ = window.emit("update-state", state);
    }
}

/// 更新提示在屏幕上的落点（物理像素）。普通提醒像通知一样贴主屏工作区右下角（留 16 逻辑像素边距）；
/// 强制更新是必须处理的弹窗，仍然居中。`area` = (x, y, width, height)。
fn prompt_position(
    area: (i32, i32, u32, u32),
    window_size: (u32, u32),
    scale: f64,
    bottom_right: bool,
) -> PhysicalPosition<i32> {
    let (area_x, area_y, area_width, area_height) = area;
    let (width, height) = (window_size.0 as i32, window_size.1 as i32);
    let (x, y) = if bottom_right {
        let margin = (16.0 * scale).round() as i32;
        (
            area_x + (area_width as i32 - width - margin).max(0),
            area_y + (area_height as i32 - height - margin).max(0),
        )
    } else {
        (
            area_x + ((area_width as i32 - width) / 2).max(0),
            area_y + ((area_height as i32 - height) / 2).max(0),
        )
    };
    PhysicalPosition::new(x, y)
}

/// 把更新窗放进主屏工作区：普通更新右下角，强制更新居中。按实际外框尺寸算，标题栏也留在屏幕内。
fn place_update_window(window: &WebviewWindow, bottom_right: bool) -> tauri::Result<()> {
    let monitor = window
        .primary_monitor()?
        .or_else(|| window.current_monitor().ok().flatten());
    let Some(monitor) = monitor else {
        return Ok(());
    };
    let area = monitor.work_area();
    let size = window.outer_size()?;
    let target = prompt_position(
        (
            area.position.x,
            area.position.y,
            area.size.width,
            area.size.height,
        ),
        (size.width, size.height),
        monitor.scale_factor(),
        bottom_right,
    );
    #[cfg(target_os = "macos")]
    let target = target.to_logical::<f64>(monitor.scale_factor());
    window.set_position(target)
}

fn show_update_window(app: &AppHandle) -> tauri::Result<()> {
    let manager = app.state::<UpdaterManager>();
    let forced = manager.forced_pending();
    if forced {
        // 强制更新期间把桌宠主窗收起来，避免更新窗口后面还能继续用旧版。
        desktop::hide_pet_for_forced_update(app);
    }
    let _opening = lock_unpoisoned(&manager.window_lock);
    if let Some(window) = app.get_webview_window("update") {
        window.set_always_on_top(forced)?;
        window.unminimize()?;
        let _ = place_update_window(&window, !forced);
        window.show()?;
        return window.set_focus();
    }

    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "update")
        .expect("desktop update window is configured");
    let window = WebviewWindowBuilder::from_config(app, config)?
        .always_on_top(forced)
        .build()?;
    let _ = place_update_window(&window, !forced);
    window.show()?;
    window.set_focus()
}

fn close_update_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("update") {
        let _ = window.close();
    }
}

/// 候选版本是否比当前版本新（SemVer 核心比较；解析失败时退化为字符串不等）。
fn version_is_newer(candidate: &str, current: &str) -> bool {
    match (parse_semver_core(candidate), parse_semver_core(current)) {
        (Some(candidate), Some(current)) => candidate > current,
        _ => !normalize_version(candidate).eq_ignore_ascii_case(normalize_version(current)),
    }
}

async fn present_update(app: &AppHandle, source: UpdateSource, update: Update, forced: bool) {
    let prompt = UpdatePromptState {
        current_version: update.current_version.clone(),
        version: update.version.clone(),
        notes: update.body.clone().unwrap_or_default(),
        allow_ignore_version: !forced,
        forced,
        phase: UpdatePhase::Available,
        downloaded: 0,
        total: None,
        error: None,
    };
    {
        let manager = app.state::<UpdaterManager>();
        let mut pending = lock_unpoisoned(&manager.pending);
        *pending = Some(PendingUpdate {
            update,
            source,
            prompt: prompt.clone(),
        });
    }
    emit_update_state(app, &prompt);
    let handle = app.clone();
    let _ = async_runtime::spawn_blocking(move || show_update_window(&handle)).await;
}

#[cfg(windows)]
const ELEVATED_WARNING: &str = "请退出管理员模式后再检查或安装更新。";

pub fn schedule_startup_check(app: &AppHandle) {
    #[cfg(windows)]
    if crate::game_mode::is_elevated() {
        return;
    }
    let Some(desktop) = app.try_state::<Desktop>() else {
        return;
    };
    // 强制更新对自动 / 手动两种更新模式都生效：手动模式只跳过普通提示，不跳过强制检查。
    let _ = desktop;

    let app = app.clone();
    async_runtime::spawn(async move {
        tokio::time::sleep(AUTO_CHECK_DELAY).await;
        let Some(desktop) = app.try_state::<Desktop>() else {
            return;
        };
        let manager = app.state::<UpdaterManager>();
        let Ok(_guard) = manager.check_lock.try_lock() else {
            return;
        };
        if manager.is_busy() {
            return;
        }
        let Ok(Some((source, update))) = check_with_fallback(&app).await else {
            return;
        };

        let forced = requires_forced_update(&update.current_version, &update.raw_json);
        if !forced {
            if desktop.update_mode() != UpdateMode::Auto {
                return;
            }
            let ignored = desktop.ignored_update_version();
            if should_skip_auto_update(&update.version, ignored.as_deref()) {
                return;
            }
        }

        present_update(&app, source, update, forced).await;
    });
}

/// 中继手动推送的新版本：自动/手动更新模式都会提示；非强制版本仍尊重「忽略此版本」。
/// 推送帧只负责通知，真正的清单/下载/签名校验仍走 check_with_fallback 与更新流程。
pub fn handle_pushed_update(app: &AppHandle, version: &str) {
    #[cfg(windows)]
    if crate::game_mode::is_elevated() {
        return;
    }
    let current = app.package_info().version.to_string();
    if !version_is_newer(version, &current) {
        return;
    }
    let app = app.clone();
    async_runtime::spawn(async move {
        let Some(desktop) = app.try_state::<Desktop>() else {
            return;
        };
        let manager = app.state::<UpdaterManager>();
        let Ok(_guard) = manager.check_lock.try_lock() else {
            return;
        };
        if manager.is_busy() {
            return;
        }
        let Ok(Some((source, update))) = check_with_fallback(&app).await else {
            return;
        };
        if !version_is_newer(&update.version, &update.current_version) {
            return;
        }
        if manager.prompt_snapshot().is_some_and(|prompt| {
            normalize_version(&prompt.version)
                .eq_ignore_ascii_case(normalize_version(&update.version))
        }) {
            return;
        }
        let forced = requires_forced_update(&update.current_version, &update.raw_json);
        if !forced {
            let ignored = desktop.ignored_update_version();
            if should_skip_auto_update(&update.version, ignored.as_deref()) {
                return;
            }
        }
        present_update(&app, source, update, forced).await;
    });
}

#[tauri::command]
pub async fn check_for_updates(window: WebviewWindow, app: AppHandle) -> ManualCheckResult {
    #[cfg(windows)]
    if crate::game_mode::is_elevated() {
        return ManualCheckResult::Failed { message: ELEVATED_WARNING.into() };
    }
    if window.label() != "settings" {
        return ManualCheckResult::Failed {
            message: "请从桌宠设置检查更新".into(),
        };
    }
    let manager = app.state::<UpdaterManager>();
    let _guard = manager.check_lock.lock().await;

    if let Some(existing) = manager.prompt_snapshot() {
        if matches!(
            existing.phase,
            UpdatePhase::Downloading | UpdatePhase::Installing
        ) {
            let handle = app.clone();
            let _ = async_runtime::spawn_blocking(move || show_update_window(&handle)).await;
            return ManualCheckResult::Available {
                version: existing.version,
            };
        }
    }

    match check_with_fallback(&app).await {
        Ok(Some((source, update))) => {
            let version = update.version.clone();
            let forced = requires_forced_update(&update.current_version, &update.raw_json);
            let prompt = UpdatePromptState {
                current_version: update.current_version.clone(),
                version: version.clone(),
                notes: update.body.clone().unwrap_or_default(),
                allow_ignore_version: false,
                forced,
                phase: UpdatePhase::Available,
                downloaded: 0,
                total: None,
                error: None,
            };
            {
                let mut pending = lock_unpoisoned(&manager.pending);
                *pending = Some(PendingUpdate {
                    update,
                    source,
                    prompt: prompt.clone(),
                });
            }
            emit_update_state(&app, &prompt);
            let handle = app.clone();
            if let Err(error) = async_runtime::spawn_blocking(move || show_update_window(&handle))
                .await
                .map_err(|error| error.to_string())
                .and_then(|result| result.map_err(|error| error.to_string()))
            {
                eprintln!("failed to open update window: {error}");
            }
            ManualCheckResult::Available { version }
        }
        Ok(None) => ManualCheckResult::UpToDate,
        Err(message) => ManualCheckResult::Failed { message },
    }
}

#[tauri::command]
pub fn get_update_state(
    window: WebviewWindow,
    manager: State<'_, UpdaterManager>,
) -> Result<Option<UpdatePromptState>, String> {
    if window.label() != "update" {
        return Err("窗口无权读取更新状态".into());
    }
    Ok(manager.prompt_snapshot())
}

#[tauri::command]
pub fn dismiss_update(
    window: WebviewWindow,
    app: AppHandle,
    manager: State<'_, UpdaterManager>,
) -> Result<(), String> {
    if window.label() != "update" {
        return Err("请从更新窗口操作".into());
    }
    if manager.is_busy() {
        return Err("正在安装更新，请稍候".into());
    }
    if manager.forced_pending() {
        return Err("当前版本需要更新后才能继续使用".into());
    }
    *lock_unpoisoned(&manager.pending) = None;
    close_update_window(&app);
    Ok(())
}

#[tauri::command]
pub fn ignore_current_update_version(
    window: WebviewWindow,
    app: AppHandle,
    desktop: State<'_, Desktop>,
    manager: State<'_, UpdaterManager>,
) -> Result<(), String> {
    if window.label() != "update" {
        return Err("请从更新窗口操作".into());
    }
    if manager.is_busy() {
        return Err("正在安装更新，请稍候".into());
    }
    if manager.forced_pending() {
        return Err("当前版本需要更新后才能继续使用".into());
    }
    let version = {
        let pending = lock_unpoisoned(&manager.pending);
        let Some(entry) = pending.as_ref() else {
            close_update_window(&app);
            return Ok(());
        };
        if !entry.prompt.allow_ignore_version {
            return Err("当前弹窗不支持忽略版本".into());
        }
        normalize_version(&entry.prompt.version).to_string()
    };
    desktop.set_ignored_update_version(Some(version))?;
    *lock_unpoisoned(&manager.pending) = None;
    close_update_window(&app);
    Ok(())
}

async fn download_update_bytes(app: &AppHandle, update: &Update) -> Result<Vec<u8>, String> {
    let app_handle = app.clone();
    let downloaded = Arc::new(Mutex::new(0u64));
    let last_emit = Arc::new(Mutex::new(Instant::now() - PROGRESS_EMIT_INTERVAL));
    let downloaded_for_chunk = Arc::clone(&downloaded);
    let last_emit_for_chunk = Arc::clone(&last_emit);

    update
        .download(
            move |chunk_len, content_length| {
                let total_downloaded = {
                    let mut guard = lock_unpoisoned(&downloaded_for_chunk);
                    *guard = guard.saturating_add(chunk_len as u64);
                    *guard
                };
                let should_emit = {
                    let mut last = lock_unpoisoned(&last_emit_for_chunk);
                    let finished = content_length.is_some_and(|total| total_downloaded >= total);
                    if finished || last.elapsed() >= PROGRESS_EMIT_INTERVAL {
                        *last = Instant::now();
                        true
                    } else {
                        false
                    }
                };
                if should_emit {
                    let manager = app_handle.state::<UpdaterManager>();
                    let snapshot = {
                        let mut pending = lock_unpoisoned(&manager.pending);
                        if let Some(entry) = pending.as_mut() {
                            entry.prompt.phase = UpdatePhase::Downloading;
                            entry.prompt.downloaded = total_downloaded;
                            entry.prompt.total = content_length;
                            entry.prompt.error = None;
                            Some(entry.prompt.clone())
                        } else {
                            None
                        }
                    };
                    if let Some(state) = snapshot {
                        emit_update_state(&app_handle, &state);
                    }
                }
            },
            || {},
        )
        .await
        .map_err(|error| error.to_string())
}

fn update_prompt_phase(
    app: &AppHandle,
    phase: UpdatePhase,
    downloaded: Option<u64>,
    total: Option<Option<u64>>,
    error: Option<String>,
) {
    let manager = app.state::<UpdaterManager>();
    let snapshot = {
        let mut pending = lock_unpoisoned(&manager.pending);
        if let Some(entry) = pending.as_mut() {
            entry.prompt.phase = phase;
            if let Some(value) = downloaded {
                entry.prompt.downloaded = value;
            }
            if let Some(value) = total {
                entry.prompt.total = value;
            }
            entry.prompt.error = error;
            Some(entry.prompt.clone())
        } else {
            None
        }
    };
    if let Some(state) = snapshot {
        emit_update_state(app, &state);
    }
}

async fn download_with_fallback(
    app: &AppHandle,
    mut update: Update,
    source: UpdateSource,
    target_version: &str,
) -> Result<(Update, Vec<u8>), String> {
    match download_update_bytes(app, &update).await {
        Ok(bytes) => Ok((update, bytes)),
        Err(primary_error) if source == UpdateSource::Relay => {
            eprintln!("Relay download failed ({primary_error}); falling back to GitHub");
            update_prompt_phase(app, UpdatePhase::Downloading, Some(0), Some(None), None);
            let Some(github_update) =
                check_single_source(app, UpdateSource::GitHub, GITHUB_MANIFEST_URL)
                    .await
                    .map_err(|error| error.message().to_string())?
            else {
                return Err("GitHub fallback returned no update".into());
            };
            if !normalize_version(&github_update.version)
                .eq_ignore_ascii_case(normalize_version(target_version))
            {
                return Err(format!(
                    "GitHub fallback version {} does not match {}",
                    github_update.version, target_version
                ));
            }
            update = github_update;
            {
                let manager = app.state::<UpdaterManager>();
                let mut pending = lock_unpoisoned(&manager.pending);
                if let Some(entry) = pending.as_mut() {
                    entry.update = update.clone();
                    entry.source = UpdateSource::GitHub;
                }
            }
            let bytes = download_update_bytes(app, &update).await?;
            Ok((update, bytes))
        }
        Err(error) => Err(error),
    }
}

#[tauri::command]
pub async fn install_pending_update(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    #[cfg(windows)]
    if crate::game_mode::is_elevated() {
        return Err(ELEVATED_WARNING.into());
    }
    if window.label() != "update" {
        return Err("请从更新窗口安装更新".into());
    }
    let (update, source, target_version) = {
        let manager = app.state::<UpdaterManager>();
        let mut pending = lock_unpoisoned(&manager.pending);
        let Some(entry) = pending.as_mut() else {
            return Err("没有可安装的更新".into());
        };
        if matches!(
            entry.prompt.phase,
            UpdatePhase::Downloading | UpdatePhase::Installing
        ) {
            return Ok(());
        }
        entry.prompt.phase = UpdatePhase::Downloading;
        entry.prompt.downloaded = 0;
        entry.prompt.total = None;
        entry.prompt.error = None;
        let state = entry.prompt.clone();
        emit_update_state(&app, &state);
        (
            entry.update.clone(),
            entry.source,
            entry.prompt.version.clone(),
        )
    };

    let (update, bytes) = match download_with_fallback(&app, update, source, &target_version).await
    {
        Ok(result) => result,
        Err(error) => {
            eprintln!("Update download failed: {error}");
            let message = "下载更新失败，请检查网络后重试。".to_string();
            update_prompt_phase(&app, UpdatePhase::Error, None, None, Some(message.clone()));
            return Err(message);
        }
    };

    update_prompt_phase(&app, UpdatePhase::Installing, None, None, None);
    desktop::flush_settings(&app);

    let install_result = async_runtime::spawn_blocking(move || update.install(bytes))
        .await
        .map_err(|error| error.to_string())
        .and_then(|result| result.map_err(|error| error.to_string()));

    match install_result {
        Ok(()) => {
            desktop::prepare_for_update_exit(&app);
            app.restart();
        }
        Err(error) => {
            eprintln!("Update installation failed: {error}");
            update_prompt_phase(
                &app,
                UpdatePhase::Error,
                None,
                None,
                Some("安装更新失败，请重试。".into()),
            );
            Err("安装更新失败，请重试。".into())
        }
    }
}

/// 更新窗口是否不允许被关掉：正在下载/安装，或当前是强制更新。
pub fn blocks_close(app: &AppHandle) -> bool {
    app.try_state::<UpdaterManager>()
        .is_some_and(|manager| manager.is_busy() || manager.forced_pending())
}

/// 强制更新待完成时把焦点拉回更新窗口并返回 true；用于拦截「重新显示桌宠」。
pub fn focus_forced_update_window(app: &AppHandle) -> bool {
    let Some(manager) = app.try_state::<UpdaterManager>() else {
        return false;
    };
    if !manager.forced_pending() {
        return false;
    }
    let handle = app.clone();
    let _ = async_runtime::spawn_blocking(move || {
        let _ = show_update_window(&handle);
    });
    true
}

/// 强制更新窗口里的「退出应用」。
#[tauri::command]
pub fn quit_app(app: AppHandle) {
    let _ = desktop::run_menu_action(&app, desktop::MenuAction::Quit);
}

pub fn on_update_window_destroyed(app: &AppHandle) {
    if let Some(manager) = app.try_state::<UpdaterManager>() {
        if manager.is_busy() || manager.forced_pending() {
            return;
        }
        *lock_unpoisoned(&manager.pending) = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn places_update_prompt_bottom_right_or_center() {
        let area = (0, 0, 1440, 900);
        let size = (440, 380);
        assert_eq!(
            prompt_position(area, size, 1.0, true),
            PhysicalPosition::new(984, 504)
        );
        assert_eq!(
            prompt_position(area, size, 2.0, true),
            PhysicalPosition::new(968, 488)
        );
        assert_eq!(
            prompt_position(area, size, 1.0, false),
            PhysicalPosition::new(500, 260)
        );
        // 副屏原点不在 (0,0) 也一样按工作区偏移；窗口比工作区大时不出现负坐标。
        assert_eq!(
            prompt_position((1920, 30, 1440, 900), size, 1.0, true),
            PhysicalPosition::new(2904, 534)
        );
        assert_eq!(
            prompt_position(area, (2000, 1200), 1.0, true),
            PhysicalPosition::new(0, 0)
        );
    }

    #[test]
    fn normalizes_version_prefix() {
        assert_eq!(normalize_version("v0.2.0"), "0.2.0");
        assert_eq!(normalize_version("V1.2.3"), "1.2.3");
        assert_eq!(normalize_version(" 0.2.0 "), "0.2.0");
    }

    #[test]
    fn skips_auto_update_only_for_exact_ignored_version() {
        assert!(should_skip_auto_update("0.2.0", Some("0.2.0")));
        assert!(should_skip_auto_update("v0.2.0", Some("0.2.0")));
        assert!(should_skip_auto_update("0.2.0", Some("v0.2.0")));
        assert!(!should_skip_auto_update("0.2.1", Some("0.2.0")));
        assert!(!should_skip_auto_update("0.2.0", None));
    }

    #[test]
    fn parses_semver_core() {
        assert_eq!(parse_semver_core("0.3.0"), Some((0, 3, 0)));
        assert_eq!(parse_semver_core("v1.2.3"), Some((1, 2, 3)));
        assert_eq!(parse_semver_core("1.2.3-beta.1+build.5"), Some((1, 2, 3)));
        assert_eq!(parse_semver_core("0.3"), None);
        assert_eq!(parse_semver_core("0.3.0.1"), None);
        assert_eq!(parse_semver_core("abc"), None);
    }

    #[test]
    fn compares_versions_for_pushed_update() {
        assert!(version_is_newer("0.4.2", "0.4.1"));
        assert!(version_is_newer("v0.5.0", "0.4.9"));
        assert!(version_is_newer("1.0.0", "0.9.9"));
        assert!(!version_is_newer("0.4.1", "0.4.1"));
        assert!(!version_is_newer("0.4.0", "0.4.1"));
        assert!(!version_is_newer("0.4.1-beta", "0.4.1"));
        assert!(version_is_newer("next", "0.4.1"));
        assert!(!version_is_newer("next", "next"));
    }

    #[test]
    fn forces_update_only_below_min_supported_version() {
        let manifest = json!({ "version": "0.4.0", "minSupportedVersion": "0.4.0" });
        assert!(requires_forced_update("0.3.0", &manifest));
        assert!(requires_forced_update("0.3.9", &manifest));
        assert!(!requires_forced_update("0.4.0", &manifest));
        assert!(!requires_forced_update("0.4.1", &manifest));
        assert!(!requires_forced_update("1.0.0", &manifest));
    }

    #[test]
    fn missing_or_invalid_min_supported_never_forces() {
        assert!(!requires_forced_update(
            "0.3.0",
            &json!({ "version": "0.4.0" })
        ));
        assert!(!requires_forced_update(
            "0.3.0",
            &json!({ "minSupportedVersion": null })
        ));
        assert!(!requires_forced_update(
            "0.3.0",
            &json!({ "minSupportedVersion": "0.4" })
        ));
        assert!(!requires_forced_update(
            "0.3.0",
            &json!({ "minSupportedVersion": 4 })
        ));
    }

    #[test]
    fn partial_release_does_not_report_a_network_error() {
        use tauri_plugin_updater::Error::*;
        for source in [UpdateSource::Relay, UpdateSource::GitHub] {
            for error in [
                TargetNotFound("darwin-aarch64".into()),
                TargetsNotFound(vec!["darwin-x86_64".into()]),
            ] {
                assert!(matches!(platform_update(source, Err(error)), Ok(None)));
            }
            assert!(matches!(
                platform_update(source, Err(EmptyEndpoints)),
                Err(CheckFailure::Failed(_))
            ));
        }
    }

    #[test]
    fn missing_manifest_is_distinct_from_check_failure() {
        assert_eq!(
            classify_check_error(
                UpdateSource::GitHub,
                tauri_plugin_updater::Error::ReleaseNotFound
            ),
            CheckFailure::NoManifest("GitHub update check returned no manifest".into())
        );
        assert!(matches!(
            classify_check_error(
                UpdateSource::Relay,
                tauri_plugin_updater::Error::EmptyEndpoints
            ),
            CheckFailure::Failed(_)
        ));
    }
}
