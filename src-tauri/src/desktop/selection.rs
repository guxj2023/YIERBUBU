use crate::character_packs::{
    picker,
    store::CharacterPackStore,
    validator::{is_valid_member_id, is_valid_pack_id},
    CharacterSelection, MenuActionSummary, PackError, PackSummary, ValidatedPackPayload,
};
use serde::Serialize;
use std::{
    sync::atomic::Ordering,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

#[cfg(target_os = "linux")]
use super::tray_menu::rebuild_linux_context_menu;
use super::{
    lock_unpoisoned,
    settings::{effective_saved_selection, RawSelectionField},
    Character, Desktop,
};

const ACTIVATING_SELECTION_LEASE: Duration = Duration::from_secs(30);

fn expired_activation_for_pack(request: &CharacterActivationRequest, elapsed: Duration, pack_id: &str) -> bool {
    request.selection.pack_id == pack_id && elapsed >= ACTIVATING_SELECTION_LEASE
}

pub(super) fn current_target_selection(desktop: &Desktop) -> Option<CharacterSelection> {
    lock_unpoisoned(&desktop.pending_selection)
        .as_ref()
        .map(|r| r.selection.clone())
        .or_else(|| {
            lock_unpoisoned(&desktop.activating_selection)
                .as_ref()
                .map(|(r, _)| r.selection.clone())
        })
}

fn notify_selection_target_changed(app: &AppHandle, desktop: &Desktop) {
    #[cfg(target_os = "linux")]
    let _ = rebuild_linux_context_menu(app, desktop);
    let _ = app.emit("pet-selection-target-changed", current_target_selection(desktop));
}

pub(super) fn resume_pending_activation(
    pending: &mut Option<CharacterActivationRequest>,
    activating: &mut Option<(CharacterActivationRequest, Instant)>,
) -> Option<CharacterActivationRequest> {
    let req = pending.take();
    if let Some(ref request) = req {
        *activating = Some((request.clone(), Instant::now()));
    }
    req
}

pub(super) fn can_commit_activation(
    current_seq: u64,
    slot: &Option<(CharacterActivationRequest, Instant)>,
    selection: &CharacterSelection,
    request_seq: u64,
) -> bool {
    request_seq == current_seq
        && slot
            .as_ref()
            .is_some_and(|(req, _)| req.request_seq == request_seq && req.selection == *selection)
}

pub(super) fn uninstall_pack_locked(
    store: &CharacterPackStore,
    active: &CharacterSelection,
    pending: &mut Option<CharacterActivationRequest>,
    activating: &mut Option<(CharacterActivationRequest, Instant)>,
    pack_id: &str,
) -> Result<bool, PackError> {
    let mut cleared_activating = false;
    if activating
        .as_ref()
        .is_some_and(|(req, started)| expired_activation_for_pack(req, started.elapsed(), pack_id))
    {
        *activating = None;
        cleared_activating = true;
    }

    let mut in_use = vec![active.pack_id.as_str()];
    if let Some(act_pack) = activating
        .as_ref()
        .map(|(req, _)| req.selection.pack_id.as_str())
    {
        in_use.push(act_pack);
    }
    store.uninstall_pack_checked(pack_id, &in_use)?;
    let mut cleared_pending = false;
    if pending
        .as_ref()
        .is_some_and(|req| req.selection.pack_id == pack_id)
    {
        *pending = None;
        cleared_pending = true;
    }
    Ok(cleared_activating || cleared_pending)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CharacterSelectionSnapshot {
    pub request_seq: u64,
    pub selection: CharacterSelection,
    pub version: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CharacterActivationRequest {
    pub selection: CharacterSelection,
    pub request_seq: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CharacterActivationResponse {
    pub status: &'static str,
    pub selection: CharacterSelection,
    pub request_seq: u64,
}

#[derive(Clone, Debug)]
pub(super) struct ActiveMenuMetadata {
    pub(super) selection: CharacterSelection,
    pub(super) selection_version: u64,
    pub(super) is_builtin: bool,
    pub(super) theme: &'static str,
    pub(super) partner_selection: CharacterSelection,
    pub(super) switch_label: String,
    pub(super) menu_actions: Vec<MenuActionSummary>,
}

pub(super) fn current_active_selection(desktop: &Desktop) -> CharacterSelection {
    let file = lock_unpoisoned(&desktop.file);
    effective_saved_selection(&file.saved)
}

pub(super) fn exit_animation_timeout_ms(
    selection: &CharacterSelection,
    store: &CharacterPackStore,
) -> Option<u64> {
    if selection.is_builtin() {
        return Some(2850 + 3650);
    }
    if !selection_has_exit_animation(selection, store) {
        return None;
    }
    let loaded = store.load_pack_data(&selection.pack_id).ok()?;
    let members = loaded.manifest.get("members")?.as_array()?;
    let member = members.iter().find(|m| {
        m.get("id").and_then(serde_json::Value::as_str) == Some(selection.member_id.as_str())
    })?;
    let actions = member.get("actions")?.as_array()?;
    let exit_action = actions.iter().find(|a| {
        a.get("triggers")
            .and_then(serde_json::Value::as_array)
            .map(|ts| {
                ts.iter()
                    .any(|t| t.get("type").and_then(serde_json::Value::as_str) == Some("exit"))
            })
            .unwrap_or(false)
    })?;
    let behavior = exit_action.get("behavior")?;
    let mut dur_ms = behavior
        .get("durationMs")
        .and_then(serde_json::Value::as_f64)
        .unwrap_or(0.0);
    if let Some(tracks) = behavior.get("tracks").and_then(serde_json::Value::as_array) {
        for tr in tracks {
            if let Some(kfs) = tr.get("keyframes").and_then(serde_json::Value::as_array) {
                if let Some(last_t) = kfs
                    .last()
                    .and_then(|k| k.as_array())
                    .and_then(|p| p.first())
                    .and_then(serde_json::Value::as_f64)
                {
                    if last_t > dur_ms {
                        dur_ms = last_t;
                    }
                }
            }
        }
    } else if let Some(kfs) = behavior
        .get("keyframes")
        .and_then(serde_json::Value::as_array)
    {
        if let Some(last_t) = kfs
            .last()
            .and_then(|k| k.as_array())
            .and_then(|p| p.first())
            .and_then(serde_json::Value::as_f64)
        {
            if last_t > dur_ms {
                dur_ms = last_t;
            }
        }
    }
    let total = if dur_ms > 0.0 {
        (dur_ms.ceil() as u64)
            .saturating_add(150)
            .clamp(300, 10_150)
    } else {
        2850
    };
    Some(total)
}

pub(super) fn selection_has_exit_animation(
    selection: &CharacterSelection,
    store: &CharacterPackStore,
) -> bool {
    if selection.is_builtin() {
        return true;
    }
    store
        .list_summaries()
        .ok()
        .and_then(|packs| packs.into_iter().find(|p| p.id == selection.pack_id))
        .and_then(|pack| {
            pack.members
                .into_iter()
                .find(|m| m.id == selection.member_id)
        })
        .map(|m| m.supported_triggers.iter().any(|t| t == "exit"))
        .unwrap_or(false)
}

pub(super) fn switch_character_label(character: Character) -> &'static str {
    match character {
        Character::一二 => "让布布交班",
        Character::布布 => "让一二交班",
    }
}

pub(super) fn resolve_active_menu_metadata(desktop: &Desktop) -> ActiveMenuMetadata {
    let mut meta = saved_menu_metadata(desktop);
    if let Some(target) = current_target_selection(desktop) {
        let partner = if let Some(character) = Character::from_selection(&target) {
            Some((character.other().to_selection(), switch_character_label(character).to_owned()))
        } else {
            desktop.pack_store.list_summaries().ok().and_then(|packs| {
                let pack = packs.into_iter().find(|p| p.id == target.pack_id)?;
                let member = pack.members.iter().find(|m| m.id != target.member_id)?;
                Some((CharacterSelection { pack_id: pack.id.clone(), member_id: member.id.clone() }, format!("让{}交班", member.name)))
            })
        };
        if let Some((selection, label)) = partner {
            meta.partner_selection = selection;
            meta.switch_label = label;
        }
    }
    meta
}

fn saved_menu_metadata(desktop: &Desktop) -> ActiveMenuMetadata {
    let (selection, selection_version) = {
        let file = lock_unpoisoned(&desktop.file);
        (
            effective_saved_selection(&file.saved),
            desktop.selection_version.load(Ordering::Relaxed),
        )
    };
    if let Some(legacy) = Character::from_selection(&selection) {
        let partner = legacy.other();
        let action = |id: &str, label: &str| MenuActionSummary {
            id: id.into(),
            label: label.into(),
        };
        let (paired, exclusive) = match legacy {
            Character::一二 => (action("cheekKiss", "亲亲"), action("makeup", "补妆")),
            Character::布布 => (action("nuzzle", "贴贴"), action("nosePick", "抠鼻屎")),
        };
        return ActiveMenuMetadata {
            selection,
            selection_version,
            is_builtin: true,
            theme: if legacy == Character::布布 {
                "cool"
            } else {
                "warm"
            },
            partner_selection: partner.to_selection(),
            switch_label: switch_character_label(legacy).into(),
            menu_actions: vec![
                action("noodle", "吃泡面"),
                action("drumstick", "吃鸡腿"),
                action("cookie", "吃饼干"),
                action("tea", "喝热茶"),
                action("boba", "喝珍珠奶茶"),
                action("cola", "喝可乐"),
                action("headStack", "叠叠乐"),
                paired,
                action("cheekRub", "揉脸"),
                action("stretch", "伸懒腰"),
                action("whistle", "吹口哨"),
                exclusive,
            ],
        };
    }

    if let Ok(packs) = desktop.pack_store.list_summaries() {
        if let Some(pack) = packs.into_iter().find(|p| p.id == selection.pack_id) {
            let [first, second] = pack.members;
            let (active, partner, idx) = if first.id == selection.member_id {
                (first, second, 0)
            } else {
                (second, first, 1)
            };
            return ActiveMenuMetadata {
                selection: CharacterSelection {
                    pack_id: pack.id.clone(),
                    member_id: active.id,
                },
                selection_version,
                is_builtin: false,
                theme: if idx == 1 { "cool" } else { "warm" },
                partner_selection: CharacterSelection {
                    pack_id: pack.id,
                    member_id: partner.id,
                },
                switch_label: format!("让{}交班", partner.name),
                menu_actions: active.menu_actions,
            };
        }
    }

    ActiveMenuMetadata {
        selection: CharacterSelection::builtin_yier(),
        selection_version,
        is_builtin: true,
        theme: "warm",
        partner_selection: CharacterSelection::builtin_bubu(),
        switch_label: "让布布交班".into(),
        menu_actions: Vec::new(),
    }
}

pub(super) fn dispatch_character_activation(
    app: &AppHandle,
    desktop: &Desktop,
    selection: CharacterSelection,
) -> Result<CharacterActivationResponse, PackError> {
    // Serialize issuance with the final stale check, settings write, and pack uninstall guard.
    let guard = lock_unpoisoned(&desktop.file);
    validate_selection_target(&desktop.pack_store, &selection)?;
    let mut pending = lock_unpoisoned(&desktop.pending_selection);
    let mut activating = lock_unpoisoned(&desktop.activating_selection);
    let request_seq = desktop.request_seq.fetch_add(1, Ordering::Relaxed) + 1;
    let payload = CharacterActivationRequest {
        selection: selection.clone(),
        request_seq,
    };
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    let is_visible = desktop.visible.load(Ordering::Relaxed);
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    let is_visible = true;

    if !is_visible {
        *pending = Some(payload);
        *activating = None;
        drop(activating);
        drop(pending);
        drop(guard);
        notify_selection_target_changed(app, desktop);
        return Ok(CharacterActivationResponse {
            status: "deferred",
            selection,
            request_seq,
        });
    }

    *pending = None;
    *activating = Some((payload.clone(), Instant::now()));
    drop(activating);
    drop(pending);
    drop(guard);
    notify_selection_target_changed(app, desktop);
    let sent = app.get_webview_window("main")
        .is_some_and(|window| window.emit("pet-activate-selection", payload).is_ok());
    if !sent {
        release_activation(desktop, request_seq);
        notify_selection_target_changed(app, desktop);
        return Err(PackError::single("ERR_ACTIVATION_FAILED", "selection", "无法通知桌宠切换角色"));
    }
    Ok(CharacterActivationResponse {
        status: "requested",
        selection,
        request_seq,
    })
}

#[tauri::command]
pub fn request_character_selection(
    app: AppHandle,
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    selection: CharacterSelection,
) -> Result<CharacterActivationResponse, PackError> {
    require_window_label(&window, &["settings", "main", "pet-menu"])?;
    dispatch_character_activation(&app, &desktop, selection)
}

#[tauri::command]
pub fn confirm_pet_exit(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
) -> Result<(), PackError> {
    require_window_label(&window, &["main"])?;
    desktop.exit_notify.notify_waiters();
    Ok(())
}

fn require_window_label(window: &WebviewWindow, allowed: &[&str]) -> Result<(), PackError> {
    if allowed.contains(&window.label()) {
        Ok(())
    } else {
        Err(PackError::single(
            "ERR_UNAUTHORIZED_WINDOW",
            "window",
            format!(
                "Window \"{}\" is not permitted to invoke this command",
                window.label()
            ),
        ))
    }
}

fn validate_selection_target(
    store: &CharacterPackStore,
    selection: &CharacterSelection,
) -> Result<(), PackError> {
    if !is_valid_pack_id(&selection.pack_id) {
        return Err(PackError::single(
            "ERR_INVALID_PACK_ID",
            "packId",
            "Invalid packId",
        ));
    }
    if !is_valid_member_id(&selection.member_id) {
        return Err(PackError::single(
            "ERR_INVALID_MEMBER_ID",
            "memberId",
            "Invalid memberId",
        ));
    }
    if selection.is_builtin() {
        if Character::from_selection(selection).is_some() {
            return Ok(());
        }
        return Err(PackError::single(
            "ERR_MEMBER_NOT_FOUND",
            "memberId",
            format!("Unknown builtin member \"{}\"", selection.member_id),
        ));
    }
    let payload = store.load_pack_data(&selection.pack_id)?;
    if payload
        .summary
        .members
        .iter()
        .any(|m| m.id == selection.member_id)
    {
        Ok(())
    } else {
        Err(PackError::single(
            "ERR_MEMBER_NOT_FOUND",
            "memberId",
            format!(
                "Member \"{}\" does not exist in pack \"{}\"",
                selection.member_id, selection.pack_id
            ),
        ))
    }
}

#[tauri::command]
pub async fn pick_character_pack_file(window: WebviewWindow) -> Result<Option<String>, PackError> {
    require_window_label(&window, &["settings"])?;
    picker::pick_ybpack_file(window)
        .await
        .map(|opt| opt.map(|p| p.to_string_lossy().into_owned()))
        .map_err(|msg| PackError::single("ERR_PICKER_FAILED", "dialog", msg))
}

#[tauri::command]
pub fn list_character_packs(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
) -> Result<Vec<PackSummary>, PackError> {
    require_window_label(&window, &["settings", "main", "pet-menu"])?;
    desktop.pack_store.list_summaries()
}

#[tauri::command]
pub fn install_character_pack(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    path: String,
) -> Result<PackSummary, PackError> {
    require_window_label(&window, &["settings"])?;
    desktop
        .pack_store
        .install_from_archive(std::path::Path::new(&path))
}

#[tauri::command]
pub fn uninstall_character_pack(
    app: AppHandle,
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    pack_id: String,
) -> Result<(), PackError> {
    require_window_label(&window, &["settings"])?;
    // Hold file + pending + activating locks in canonical order so no concurrent
    // activation or commit can race against directory removal (eliminates TOCTOU).
    let file = lock_unpoisoned(&desktop.file);
    let mut pending = lock_unpoisoned(&desktop.pending_selection);
    let mut activating = lock_unpoisoned(&desktop.activating_selection);
    let active = effective_saved_selection(&file.saved);
    let target_changed = uninstall_pack_locked(
        &desktop.pack_store,
        &active,
        &mut pending,
        &mut activating,
        &pack_id,
    )?;
    drop(activating);
    drop(pending);
    drop(file);
    if target_changed {
        notify_selection_target_changed(&app, &desktop);
    }
    Ok(())
}

#[tauri::command]
pub fn load_character_pack(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    pack_id: String,
) -> Result<ValidatedPackPayload, PackError> {
    // 对方窗口也要能加载角色包来显示对端的自定义角色。
    let label = window.label();
    if label != "main" && !label.starts_with("peer-") {
        return Err(PackError::single(
            "ERR_UNAUTHORIZED_WINDOW",
            "window",
            format!("Window \"{label}\" is not permitted to invoke this command"),
        ));
    }
    desktop.pack_store.load_pack_data(&pack_id)
}

fn release_activation(desktop: &Desktop, request_seq: u64) {
    let mut slot = lock_unpoisoned(&desktop.activating_selection);
    if slot.as_ref().is_some_and(|(req, _)| req.request_seq == request_seq) {
        *slot = None;
    }
}

#[tauri::command]
pub fn cancel_character_activation(
    app: AppHandle,
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    request_seq: u64,
) -> Result<(), PackError> {
    require_window_label(&window, &["main"])?;
    release_activation(&desktop, request_seq);
    notify_selection_target_changed(&app, &desktop);
    Ok(())
}

#[tauri::command]
pub fn set_character_selection(
    app: AppHandle,
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    selection: CharacterSelection,
    request_seq: u64,
) -> Result<CharacterSelectionSnapshot, PackError> {
    require_window_label(&window, &["main"])?;

    let mut file = lock_unpoisoned(&desktop.file);
    let mut slot = lock_unpoisoned(&desktop.activating_selection);
    if !can_commit_activation(
        desktop.request_seq.load(Ordering::Relaxed),
        &slot,
        &selection,
        request_seq,
    ) {
        return Err(PackError::single(
            "ERR_STALE_REQUEST",
            "requestSeq",
            "Selection superseded",
        ));
    }
    // Consume the ticket exactly once. The file lock keeps uninstall and
    // subsequent requests out until validation and persistence finish.
    *slot = None;
    drop(slot);
    // Revalidate under the same lock used by uninstall before committing.
    if let Err(err) = validate_selection_target(&desktop.pack_store, &selection) {
        drop(file);
        notify_selection_target_changed(&app, &desktop);
        return Err(err);
    }
    let prev_legacy = file.saved.preferences.character;
    let prev_selection = file.saved.character_selection.clone();

    if let Some(legacy) = Character::from_selection(&selection) {
        file.saved.preferences.character = legacy;
    }
    file.saved.character_selection = RawSelectionField::Valid(selection.clone());
    if let Some(task) = file.pending_save.take() {
        task.abort();
    }
    if let Err(err) = file.save() {
        file.saved.preferences.character = prev_legacy;
        file.saved.character_selection = prev_selection;
        drop(file);
        notify_selection_target_changed(&app, &desktop);
        return Err(PackError::single(
            "ERR_SETTINGS_SAVE_FAILED",
            "desktop.json",
            err.to_string(),
        ));
    }
    let version = desktop.selection_version.fetch_add(1, Ordering::Relaxed) + 1;
    drop(file);
    *lock_unpoisoned(&desktop.selection_fallback_reason) = None;
    #[cfg(target_os = "linux")]
    let _ = rebuild_linux_context_menu(&app, &desktop);
    let snapshot = CharacterSelectionSnapshot {
        selection,
        version,
        request_seq,
    };
    let _ = app.emit("pet-character-selection", snapshot.clone());
    // 换角色（包括外部角色包）要立刻广播给房间里的对端。
    crate::net::broadcast_state(&app);
    Ok(snapshot)
}

#[cfg(test)]
mod activation_lease_tests {
    use super::*;

    #[test]
    fn expiry_only_applies_to_the_pack_being_uninstalled() {
        let request = CharacterActivationRequest {
            selection: CharacterSelection { pack_id: "example.sprouts".into(), member_id: "leaf".into() },
            request_seq: 7,
        };
        assert!(!expired_activation_for_pack(&request, Duration::from_secs(60), "example.other"));
        assert!(!expired_activation_for_pack(&request, Duration::from_secs(29), "example.sprouts"));
        assert!(expired_activation_for_pack(&request, Duration::from_secs(30), "example.sprouts"));
    }
}
