use super::settings::{
    headphone_preference, AccessoryPreferenceChange, PreferenceChange, Preferences,
    AIRPODS_MAX_COLOR_IDS, BEIHAI_BEAR_COLOR_IDS, BEIHAI_BEAR_MODEL_ID, BUILTIN_AIRPODS_MAX_ID,
    EARPODS_MODEL_ID, HEADPHONE_MODELS,
};
#[cfg(target_os = "linux")]
use super::settings::{MENU_OPACITY_PRESETS, MENU_SCALE_PRESETS};
#[cfg(target_os = "linux")]
use crate::action_catalog::ActionCatalog;
use crate::hat::HatId;
use serde::{Deserialize, Serialize};
use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
#[cfg(target_os = "linux")]
use tauri::menu::SubmenuBuilder;
use tauri::{
    async_runtime,
    menu::{MenuBuilder, MenuItem},
    tray::TrayIcon,
    App, AppHandle, Emitter, Manager,
};

#[cfg(any(windows, target_os = "macos"))]
use super::destroy_pet_menu;
#[cfg(windows)]
use super::windows_topmost;
use super::{
    flush_settings, lock_unpoisoned,
    positioning::reset_position,
    selection::{
        current_active_selection, dispatch_character_activation, exit_animation_timeout_ms,
        resolve_active_menu_metadata,
    },
    show_settings,
    visibility::{set_visible, sync_pass_through_hover},
    Character, Desktop,
};

#[cfg(target_os = "linux")]
pub(super) fn exclusive_interact_label(character: Character) -> &'static str {
    match character {
        Character::一二 => "补妆",
        Character::布布 => "抠鼻屎",
    }
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
pub(super) fn partner_help_label(character: Character, team_active: bool) -> &'static str {
    match (character, team_active) {
        (Character::一二, false) => "让布布帮忙",
        (Character::一二, true) => "让布布先撤",
        (Character::布布, false) => "让一二帮忙",
        (Character::布布, true) => "让一二先撤",
    }
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
pub(super) fn click_through_label(enabled: bool) -> &'static str {
    if enabled {
        "关闭鼠标穿透"
    } else {
        "开启鼠标穿透"
    }
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
pub(super) struct TrayItems {
    pub(super) visibility: MenuItem<tauri::Wry>,
    pause: MenuItem<tauri::Wry>,
    pub(super) click_through: MenuItem<tauri::Wry>,
}

#[cfg(target_os = "linux")]
pub(super) struct ContextMenu {
    pub(super) menu: tauri::menu::Menu<tauri::Wry>,
    pub(super) pause: MenuItem<tauri::Wry>,
    pub(super) click_through: MenuItem<tauri::Wry>,
}

#[cfg(target_os = "linux")]
pub(super) fn rebuild_linux_context_menu(app: &AppHandle, desktop: &Desktop) -> tauri::Result<()> {
    let meta = resolve_active_menu_metadata(desktop);
    let paused = desktop.paused.load(Ordering::Relaxed);
    let click_through_enabled = desktop.click_through.load(Ordering::Relaxed);
    let item = |id: &str, label: &str| MenuItem::with_id(app, id, label, true, None::<&str>);
    let switch_character = item("switch-character", &meta.switch_label)?;
    let pause = item(
        "pause-input",
        if paused {
            "恢复键鼠响应"
        } else {
            "暂停键鼠响应"
        },
    )?;
    let click_through = item("click-through", click_through_label(click_through_enabled))?;

    let mut builder = MenuBuilder::new(app)
        .text("settings", "设置…")
        .separator()
        .items(&[&switch_character]);

    if meta.is_builtin {
        let character = Character::from_selection(&meta.selection).unwrap_or_default();
        let team_active = desktop.team_active.load(Ordering::Relaxed);
        let partner_present = desktop.partner_present.load(Ordering::Relaxed);
        let partner_help = item(
            if team_active {
                "partner-leave"
            } else {
                "partner-help"
            },
            partner_help_label(character, team_active),
        )?;
        let exclusive_interact = item("interact-exclusive", exclusive_interact_label(character))?;
        let eat_menu = SubmenuBuilder::new(app, "吃点啥")
            .text("interact-noodle", "吃泡面")
            .text("interact-drumstick", "吃鸡腿")
            .text("interact-cookie", "吃饼干")
            .build()?;
        let drink_menu = SubmenuBuilder::new(app, "喝点啥")
            .text("interact-tea", "喝热茶")
            .text("interact-boba", "喝珍珠奶茶")
            .text("interact-cola", "喝可乐")
            .build()?;
        let head_stack = MenuItem::with_id(
            app,
            "interact-head-stack",
            "叠叠乐",
            !partner_present,
            None::<&str>,
        )?;
        let partner_action = match character {
            Character::布布 => MenuItem::with_id(
                app,
                "interact-nuzzle",
                "贴贴",
                !partner_present,
                None::<&str>,
            )?,
            Character::一二 => MenuItem::with_id(
                app,
                "interact-cheek-kiss",
                "亲亲",
                !partner_present,
                None::<&str>,
            )?,
        };
        let do_menu = SubmenuBuilder::new(app, "做点啥")
            .items(&[&head_stack, &partner_action])
            .text("interact-cheek-rub", "揉脸")
            .text("interact-stretch", "伸懒腰")
            .text("interact-whistle", "吹口哨")
            .items(&[&exclusive_interact])
            .text("interact-fishing", "摸会儿鱼")
            .text("interact-phone", "玩会儿手机")
            .build()?;
        let mut interact =
            SubmenuBuilder::new(app, "互动").items(&[&eat_menu, &drink_menu, &do_menu]);
        let ai_actions = app.state::<ActionCatalog>().ai_menu();
        if !ai_actions.is_empty() {
            let mut ai = SubmenuBuilder::new(app, "工作态");
            for action in ai_actions {
                ai = ai.text(
                    format!("act:{}:{}", meta.selection_version, action.id),
                    &action.label,
                );
            }
            interact = interact.item(&ai.build()?);
        }
        let interact_menu = interact.build()?;
        let hat_menu = SubmenuBuilder::new(app, "帽子")
            .text("hat-none", "不戴")
            .text("hat-huangdi", "皇上帽")
            .text("hat-mian", "帝王帽")
            .text("hat-beanie", "毛线帽")
            .text("hat-crown", "皇冠")
            .text("hat-graduation", "学士帽")
            .text("hat-santa", "圣诞帽")
            .text("hat-wizard", "魔法帽")
            .text("hat-magician", "魔术帽")
            .build()?;
        let headphone_menu = SubmenuBuilder::new(app, "耳机")
            .text("hp-off", "不戴耳机")
            .text("hp-on", "戴上耳机")
            .separator()
            .text("hp-model-airpodsMax", "BearPods Max")
            .text("hp-model-earPods", "BearPods")
            .text("hp-model-beihaiBear", "北海巨熊")
            .separator()
            .text("hp-color-silver", "银白色")
            .text("hp-color-midnight", "午夜黑")
            .text("hp-color-starlight", "星光色")
            .text("hp-color-blue", "蓝色")
            .text("hp-color-purple", "紫色")
            .text("hp-color-orange", "橙色")
            .separator()
            .text("hp-color-bear-black", "黑色")
            .text("hp-color-bear-pink", "粉色")
            .text("hp-color-bear-cat-black", "萌猫版黑色")
            .text("hp-color-bear-cat-pink", "萌猫版粉色")
            .build()?;
        let scale_menu = {
            let mut menu = SubmenuBuilder::new(app, "尺寸");
            for preset in MENU_SCALE_PRESETS {
                let id = format!("scale-{preset}");
                let label = format!("{preset}%");
                menu = menu.text(id.as_str(), &label);
            }
            menu.build()?
        };
        let opacity_menu = {
            let mut menu = SubmenuBuilder::new(app, "透明度");
            for preset in MENU_OPACITY_PRESETS {
                let id = format!("opacity-{preset}");
                let label = format!("{preset}%");
                menu = menu.text(id.as_str(), &label);
            }
            menu.build()?
        };
        let room_menu = SubmenuBuilder::new(app, "房间")
            .text("room-leave", "退出房间")
            .build()?;
        let away_menu = SubmenuBuilder::new(app, "离开一会儿")
            .text("interact-cell-experiment", "做实验去了")
            .text("interact-sleep", "趴着睡会儿")
            .build()?;
        builder = builder.items(&[
            &partner_help,
            &hat_menu,
            &headphone_menu,
            &room_menu,
            &interact_menu,
            &away_menu,
            &scale_menu,
            &opacity_menu,
        ]);
    } else if !meta.menu_actions.is_empty() {
        let mut sub = SubmenuBuilder::new(app, "互动");
        for action in &meta.menu_actions {
            let item_id = format!("act:{}:{}", meta.selection_version, action.id);
            sub = sub.text(item_id, &action.label);
        }
        let interact_menu = sub.build()?;
        builder = builder.items(&[&interact_menu]);
    }

    let context_menu = builder
        .text("visibility", "隐藏桌宠")
        .items(&[&pause, &click_through])
        .separator()
        .text("quit", "退出")
        .build()?;
    *lock_unpoisoned(&desktop.context_menu) = Some(ContextMenu {
        menu: context_menu,
        pause,
        click_through,
    });
    Ok(())
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
pub(super) fn setup_tray(app: &App, tray: &TrayIcon) -> tauri::Result<()> {
    let desktop = app.state::<Desktop>();
    let click_through = desktop.click_through.load(Ordering::Relaxed);
    let item = |id: &str, label: &str| MenuItem::with_id(app, id, label, true, None::<&str>);
    let items = TrayItems {
        visibility: item("visibility", "隐藏桌宠")?,
        pause: item("pause-input", "暂停键鼠响应")?,
        click_through: item("click-through", click_through_label(click_through))?,
    };
    let menu = MenuBuilder::new(app)
        .text("settings", "设置…")
        .separator()
        .items(&[&items.visibility, &items.pause, &items.click_through])
        .text("reset-position", "重置位置")
        .separator()
        .text("quit", "退出")
        .build()?;
    tray.set_menu(Some(menu))?;
    let _ = desktop.tray_items.set(items);
    Ok(())
}

#[cfg(target_os = "linux")]
pub(super) fn setup_context_menu(app: &App) -> tauri::Result<()> {
    let desktop = app.state::<Desktop>();
    rebuild_linux_context_menu(app.handle(), &desktop)
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
fn parse_dynamic_menu_action_id(id: &str) -> Option<(u64, String)> {
    let rest = id.strip_prefix("act:")?;
    let (ver_str, action_id) = rest.split_once(':')?;
    let version = ver_str.parse::<u64>().ok()?;
    if action_id.is_empty() {
        return None;
    }
    Some((version, action_id.to_string()))
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
pub(super) fn menu_action_for_id(
    id: &str,
    visible: bool,
    paused: bool,
    click_through: bool,
    character: Character,
) -> Option<MenuAction> {
    if let Some((selection_version, action_id)) = parse_dynamic_menu_action_id(id) {
        return Some(MenuAction::InteractAction {
            action_id,
            selection_version,
        });
    }
    if let Some(model) = id.strip_prefix("hp-model-") {
        return Some(MenuAction::HeadphoneModel(model.to_string()));
    }
    if let Some(color) = id.strip_prefix("hp-color-") {
        return Some(MenuAction::HeadphoneColor(color.to_string()));
    }
    if let Some(scale) = id
        .strip_prefix("scale-")
        .and_then(|raw| raw.parse::<u16>().ok())
    {
        return Some(MenuAction::Scale(scale));
    }
    if let Some(opacity) = id
        .strip_prefix("opacity-")
        .and_then(|raw| raw.parse::<u16>().ok())
    {
        return Some(MenuAction::Opacity(opacity));
    }
    Some(match id {
        "settings" => MenuAction::Settings,
        "switch-character" => MenuAction::SwitchCharacter,
        "partner-help" => MenuAction::PartnerHelp,
        "partner-leave" => MenuAction::PartnerLeave,
        "interact-noodle" => MenuAction::Interact(PetInteraction::Noodle),
        "interact-drumstick" => MenuAction::Interact(PetInteraction::Drumstick),
        "interact-cookie" => MenuAction::Interact(PetInteraction::Cookie),
        "interact-tea" => MenuAction::Interact(PetInteraction::Tea),
        "interact-boba" => MenuAction::Interact(PetInteraction::Boba),
        "interact-cola" => MenuAction::Interact(PetInteraction::Cola),
        "interact-cheek-rub" => MenuAction::Interact(PetInteraction::CheekRub),
        "interact-stretch" => MenuAction::Interact(PetInteraction::Stretch),
        "interact-whistle" => MenuAction::Interact(PetInteraction::Whistle),
        "interact-ai-think" => MenuAction::Interact(PetInteraction::AiThink),
        "interact-ai-type" => MenuAction::Interact(PetInteraction::AiType),
        "interact-ai-raise" => MenuAction::Interact(PetInteraction::AiRaise),
        "interact-ai-celebrate" => MenuAction::Interact(PetInteraction::AiCelebrate),
        "interact-ai-crazy" => MenuAction::Interact(PetInteraction::AiCrazy),
        "interact-head-stack" => MenuAction::Interact(PetInteraction::HeadStack),
        "interact-cheek-kiss" if character == Character::一二 => {
            MenuAction::Interact(PetInteraction::CheekKiss)
        }
        "interact-nuzzle" if character == Character::布布 => {
            MenuAction::Interact(PetInteraction::Nuzzle)
        }
        "interact-exclusive" => match character {
            Character::一二 => MenuAction::Interact(PetInteraction::Makeup),
            Character::布布 => MenuAction::Interact(PetInteraction::NosePick),
        },
        "interact-cell-experiment" => MenuAction::Interact(PetInteraction::CellExperiment),
        "interact-fishing" => MenuAction::Interact(PetInteraction::Fishing),
        "interact-phone" => MenuAction::Interact(PetInteraction::Phone),
        "interact-sleep" => MenuAction::Interact(PetInteraction::Sleep),
        "hat-none" => MenuAction::Hat(HatId::None),
        "hat-huangdi" => MenuAction::Hat(HatId::Huangdi),
        "hat-mian" => MenuAction::Hat(HatId::Mian),
        "hat-beanie" => MenuAction::Hat(HatId::Beanie),
        "hat-crown" => MenuAction::Hat(HatId::Crown),
        "hat-graduation" => MenuAction::Hat(HatId::Graduation),
        "hat-santa" => MenuAction::Hat(HatId::Santa),
        "hat-wizard" => MenuAction::Hat(HatId::Wizard),
        "hat-magician" => MenuAction::Hat(HatId::Magician),
        "hp-off" => MenuAction::Headphones(false),
        "hp-on" => MenuAction::Headphones(true),
        "room-leave" => MenuAction::LeaveRoom,
        "visibility" if visible => MenuAction::Hide,
        "visibility" => MenuAction::Show,
        "pause-input" if paused => MenuAction::Resume,
        "pause-input" => MenuAction::Pause,
        "click-through" if click_through => MenuAction::DisablePassThrough,
        "click-through" => MenuAction::EnablePassThrough,
        "reset-position" => MenuAction::Reset,
        "quit" => MenuAction::Quit,
        _ => return None,
    })
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
pub(super) fn handle_menu_event(app: &AppHandle, event: tauri::menu::MenuEvent) {
    let desktop = app.state::<Desktop>();
    let id = event.id().as_ref();
    let character = if matches!(
        id,
        "interact-exclusive" | "interact-nuzzle" | "interact-cheek-kiss"
    ) {
        lock_unpoisoned(&desktop.file).saved.preferences.character
    } else {
        Character::default()
    };
    let Some(action) = menu_action_for_id(
        id,
        desktop.visible.load(Ordering::Relaxed),
        desktop.paused.load(Ordering::Relaxed),
        desktop.click_through.load(Ordering::Relaxed),
        character,
    ) else {
        return;
    };
    if let Err(error) = run_menu_action(app, action) {
        eprintln!("failed to apply menu action: {error}");
    }
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PetInteraction {
    Noodle,
    Drumstick,
    Cookie,
    Tea,
    Boba,
    Cola,
    CheekRub,
    Stretch,
    Whistle,
    AiThink,
    AiType,
    AiRaise,
    AiCelebrate,
    AiCrazy,
    HeadStack,
    Nuzzle,
    CheekKiss,
    Makeup,
    NosePick,
    CellExperiment,
    Fishing,
    Phone,
    Sleep,
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MenuAction {
    Settings,
    SwitchCharacter,
    PartnerHelp,
    PartnerLeave,
    Interact(PetInteraction),
    InteractAction {
        #[serde(rename = "actionId")]
        action_id: String,
        #[serde(rename = "selectionVersion")]
        selection_version: u64,
    },
    /// 换帽子（右键菜单「帽子」子菜单）。帽子是个人设置，改完照常持久化并广播给对端。
    Hat(HatId),
    /// 右键菜单「耳机」子菜单：戴 / 不戴。
    Headphones(bool),
    /// 右键菜单「耳机 → 型号」：换型号（保留当前佩戴开关）。
    HeadphoneModel(String),
    /// 右键菜单「耳机 → 颜色」：按当前型号换配色。
    HeadphoneColor(String),
    /// 右键菜单「尺寸」子菜单：百分比。
    Scale(u16),
    /// 右键菜单「透明度」子菜单：百分比。
    Opacity(u16),
    /// 右键菜单「房间 → 退出房间」：退出当前房间（不断线）。
    LeaveRoom,
    /// 对方窗口右键：揉他的头 / 捏他的脸。发给对方，让他在主窗感觉到。
    /// peer_id 前端不知道，close_pet_menu 从打开时记的那份补；default 让它不传也能过。
    TouchPeer {
        kind: TouchKind,
        #[serde(default)]
        peer_id: String,
    },
    Hide,
    Show,
    Pause,
    Resume,
    EnablePassThrough,
    DisablePassThrough,
    Reset,
    Quit,
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TouchKind {
    Rub,
    Pinch,
    HeadStack,
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PetInteractPayload {
    action_id: String,
    version: u64,
}

/// 右键菜单里直接改偏好的动作 → PreferenceChange（复用设置页同一套校验、持久化与广播）。
/// 返回 None 表示这个动作不归偏好设置管（由 run_menu_action 自己处理）。
#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
pub(super) fn menu_preference_change(
    prefs: &Preferences,
    action: &MenuAction,
) -> Result<Option<PreferenceChange>, String> {
    let change = match action {
        MenuAction::Hat(hat) => PreferenceChange::Hat(*hat),
        MenuAction::Headphones(on) => PreferenceChange::Accessory(AccessoryPreferenceChange {
            accessory_id: BUILTIN_AIRPODS_MAX_ID.to_string(),
            enabled: *on,
            model: None,
            variant: None,
        }),
        MenuAction::HeadphoneModel(model) => {
            if !HEADPHONE_MODELS.contains(&model.as_str()) {
                return Err("不支持的耳机型号".into());
            }
            // 选型号就是戴上（与帽子点款式一致）；没戴时选型号也会打开耳机。
            PreferenceChange::Accessory(AccessoryPreferenceChange {
                accessory_id: BUILTIN_AIRPODS_MAX_ID.to_string(),
                enabled: true,
                model: Some(model.clone()),
                variant: None,
            })
        }
        MenuAction::HeadphoneColor(color) => {
            let (_, _, model) = headphone_preference(prefs);
            if model == BEIHAI_BEAR_MODEL_ID {
                if !BEIHAI_BEAR_COLOR_IDS.contains(&color.as_str()) {
                    return Err("不支持的耳机配色".into());
                }
                PreferenceChange::Accessory(AccessoryPreferenceChange {
                    accessory_id: BEIHAI_BEAR_MODEL_ID.to_string(),
                    enabled: true,
                    model: None,
                    variant: Some(color.clone()),
                })
            } else if model == EARPODS_MODEL_ID {
                return Err("这个型号没有配色".into());
            } else {
                if !AIRPODS_MAX_COLOR_IDS.contains(&color.as_str()) {
                    return Err("不支持的耳机配色".into());
                }
                // 选配色同样直接戴上（没戴时点配色也会打开耳机），和选型号 / 选帽子款式一致。
                PreferenceChange::Accessory(AccessoryPreferenceChange {
                    accessory_id: BUILTIN_AIRPODS_MAX_ID.to_string(),
                    enabled: true,
                    model: Some(BUILTIN_AIRPODS_MAX_ID.to_string()),
                    variant: Some(color.clone()),
                })
            }
        }
        MenuAction::Scale(scale) => PreferenceChange::Scale(*scale),
        MenuAction::Opacity(opacity) => PreferenceChange::Opacity(*opacity),
        _ => return Ok(None),
    };
    Ok(Some(change))
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
pub fn run_menu_action(app: &AppHandle, action: MenuAction) -> Result<(), String> {
    let desktop = app.state::<Desktop>();
    if matches!(action, MenuAction::Quit) {
        static EXITING: AtomicBool = AtomicBool::new(false);
        if !EXITING.swap(true, Ordering::Relaxed) {
            desktop.request_seq.fetch_add(1, Ordering::Relaxed);
            *lock_unpoisoned(&desktop.pending_selection) = None;
            *lock_unpoisoned(&desktop.activating_selection) = None;
            #[cfg(any(windows, target_os = "macos"))]
            {
                let menu_app = app.clone();
                async_runtime::spawn_blocking(move || destroy_pet_menu(&menu_app));
            }
            let active_selection = current_active_selection(&desktop);
            let Some(exit_timeout_ms) =
                exit_animation_timeout_ms(&active_selection, &desktop.pack_store)
            else {
                if desktop.visible.load(Ordering::Relaxed) {
                    if let Some(window) = app.get_webview_window("main") {
                        let _ = window.emit("pet-exit", ());
                    }
                }
                flush_settings(app);
                app.exit(0);
                return Ok(());
            };
            if let Some(window) = app.get_webview_window("main") {
                if !desktop.visible.load(Ordering::Relaxed) {
                    let _ = set_visible(&window, &desktop, true);
                } else {
                    let _ = window.show();
                }
                let _ = window.emit("pet-exit", ());
            }
            let handle = app.clone();
            let notify = desktop.exit_notify.clone();
            async_runtime::spawn(async move {
                let _ =
                    tokio::time::timeout(Duration::from_millis(exit_timeout_ms), notify.notified())
                        .await;
                flush_settings(&handle);
                handle.exit(0);
            });
        }
        return Ok(());
    }
    if matches!(action, MenuAction::SwitchCharacter) {
        let meta = resolve_active_menu_metadata(&desktop);
        dispatch_character_activation(app, &desktop, meta.partner_selection)
            .map_err(|err| err.message)?;
        return Ok(());
    }
    // 对方窗口右键：不需要主窗，提前处理。
    if let MenuAction::TouchPeer { kind, peer_id } = action {
        crate::net::play_touch_from_menu(app, kind, &peer_id);
        return Ok(());
    }
    let menu_change = {
        let prefs = lock_unpoisoned(&desktop.file).saved.preferences.clone();
        menu_preference_change(&prefs, &action)?
    };
    if let Some(change) = menu_change {
        return super::preferences::apply_preference(app.clone(), desktop, change);
    }
    if matches!(action, MenuAction::LeaveRoom) {
        if let Some(hub) = app.try_state::<crate::net::Hub>() {
            crate::net::commands::leave_companion(app.clone(), hub)?;
        }
        return Ok(());
    }
    let window = app.get_webview_window("main").ok_or("找不到桌宠窗口")?;
    let apply = || -> tauri::Result<()> {
        match action {
            MenuAction::Settings => {
                let app = app.clone();
                async_runtime::spawn(async move {
                    let opened = async_runtime::spawn_blocking(move || show_settings(&app))
                        .await
                        .map_err(|error| error.to_string())
                        .and_then(|res| res.map_err(|error| error.to_string()));
                    if let Err(error) = opened {
                        eprintln!("打开设置失败: {error}");
                    }
                });
            }
            MenuAction::SwitchCharacter => unreachable!(),
            MenuAction::PartnerHelp => {
                window.emit("pet-partner-help", true)?;
            }
            MenuAction::PartnerLeave => {
                window.emit("pet-partner-help", false)?;
            }
            MenuAction::Hat(_)
            | MenuAction::Headphones(_)
            | MenuAction::HeadphoneModel(_)
            | MenuAction::HeadphoneColor(_)
            | MenuAction::Scale(_)
            | MenuAction::Opacity(_)
            | MenuAction::LeaveRoom => unreachable!(),
            // 上面提前 return 了，到不了这里。
            MenuAction::TouchPeer { .. } => {}
            MenuAction::Interact(interaction) => {
                if desktop.partner_present.load(Ordering::Relaxed)
                    && matches!(
                        interaction,
                        PetInteraction::HeadStack
                            | PetInteraction::CheekKiss
                            | PetInteraction::Nuzzle
                    )
                {
                    return Ok(());
                }
                window.emit("pet-interact", interaction)?;
            }
            MenuAction::InteractAction {
                action_id,
                selection_version,
            } => {
                let current_version = desktop.selection_version.load(Ordering::Relaxed);
                if selection_version == current_version {
                    window.emit(
                        "pet-interact",
                        PetInteractPayload {
                            action_id,
                            version: current_version,
                        },
                    )?;
                }
            }
            MenuAction::Hide | MenuAction::Show => {
                if matches!(action, MenuAction::Show)
                    && crate::updater::focus_forced_update_window(app)
                {
                    // 强制更新未完成，不允许重新显示桌宠，把更新窗口拉到前面。
                } else {
                    set_visible(&window, &desktop, matches!(action, MenuAction::Show))?;
                }
            }
            MenuAction::Pause | MenuAction::Resume => {
                let paused = matches!(action, MenuAction::Pause);
                let label = if paused {
                    "恢复键鼠响应"
                } else {
                    "暂停键鼠响应"
                };
                desktop.paused.store(paused, Ordering::Relaxed);
                let _ = window.emit("pet-input-enabled", desktop.input_enabled());
                if let Some(items) = desktop.tray_items.get() {
                    items.pause.set_text(label)?;
                }
                #[cfg(target_os = "linux")]
                if let Some(context_menu) = lock_unpoisoned(&desktop.context_menu).as_ref() {
                    context_menu.pause.set_text(label)?;
                }
            }
            MenuAction::EnablePassThrough | MenuAction::DisablePassThrough => {
                let enabled = matches!(action, MenuAction::EnablePassThrough);
                window.set_ignore_cursor_events(enabled)?;
                // 对方窗口也要一起穿透 / 恢复可点，否则开着穿透还能点到对端窗口。
                crate::peer_windows::set_peers_click_through(app, enabled);
                #[cfg(windows)]
                {
                    windows_topmost::ensure_tool_window_style(&window);
                    if desktop.always_on_top.load(Ordering::Relaxed)
                        && desktop.visible.load(Ordering::Relaxed)
                    {
                        windows_topmost::reassert_topmost(&window);
                    }
                }
                desktop.click_through.store(enabled, Ordering::Relaxed);
                let label = click_through_label(enabled);
                if let Some(items) = desktop.tray_items.get() {
                    items.click_through.set_text(label)?;
                }
                #[cfg(target_os = "linux")]
                if let Some(context_menu) = lock_unpoisoned(&desktop.context_menu).as_ref() {
                    context_menu.click_through.set_text(label)?;
                }
                sync_pass_through_hover(app);
                let mut file = lock_unpoisoned(&desktop.file);
                let previous = file.saved.click_through;
                if previous != enabled {
                    file.saved.click_through = enabled;
                    if let Err(error) = file.save() {
                        file.saved.click_through = previous;
                        return Err(error.into());
                    }
                    if let Some(task) = file.pending_save.take() {
                        task.abort();
                    }
                }
            }
            MenuAction::Reset => {
                let scale = lock_unpoisoned(&desktop.file).saved.preferences.scale;
                reset_position(&window, desktop.size(scale))?;
                set_visible(&window, &desktop, true)?;
            }
            MenuAction::Quit => unreachable!(),
        }
        Ok(())
    };
    apply().map_err(|e| e.to_string())
}
