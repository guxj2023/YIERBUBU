use super::positioning::top_pixels;
#[cfg(target_os = "macos")]
use super::positioning::visible_on_screen;
use super::selection::{exit_animation_timeout_ms, selection_has_exit_animation};
use super::settings::preferred_hat_style;
use super::settings::set_builtin_hat_accessory;
use super::settings::{
    effective_saved_selection, AccessoryPreferenceChange, KeyboardLayout, Position, Preferences,
    RawSelectionField, RestReminder, RestReminderCondition, SavedAccessoryState, SavedSettings,
};
use super::tray_menu::menu_preference_change;
use super::tray_menu::{menu_action_for_id, partner_help_label, PetInteraction};
use super::visibility::{normalize_pass_through_cursor, PassThroughCursor};
use super::*;
#[cfg(target_os = "linux")]
use super::{selection::switch_character_label, tray_menu::exclusive_interact_label};
use crate::character_packs::CharacterSelection;
use crate::hat::HatId;
use std::{fs, path::PathBuf};
#[cfg(target_os = "macos")]
use tauri::PhysicalPosition;

#[test]
fn settings_keep_counts_without_enabling_pet_actions() {
    assert_eq!(InputMode::resolve(true, false, true), InputMode::StatsOnly);
    assert_eq!(
        InputMode::resolve(true, false, false),
        InputMode::Interactive
    );
    for focused in [false, true] {
        assert_eq!(InputMode::resolve(false, false, focused), InputMode::Off);
        assert_eq!(InputMode::resolve(true, true, focused), InputMode::Off);
    }
}

#[cfg(target_os = "macos")]
#[test]
fn restores_mixed_scale_layouts_and_detects_removed_screens() {
    let visible = |saved, scale, x, y| {
        visible_on_screen(
            saved,
            LogicalSize::new(336.0, 308.0),
            scale,
            PhysicalPosition::new(x, y),
            tauri::PhysicalSize::new(1920, 1080),
        )
    };
    let left = Position {
        x: -2000,
        y: 360,
        scale: Some(2.0),
    };
    let at = visible(left, 1.0, -1920, 0).unwrap();
    assert_eq!((at.x, at.y), (-1000.0, 152.0));
    assert!(visible(left, 2.0, 0, 0).is_none());
    let right = Position {
        x: 1450,
        y: 50,
        scale: Some(1.0),
    };
    assert!(visible(right, 2.0, 0, 0).is_none());
    assert!(visible(right, 2.0, 1920, 0).is_some());
    let above = Position {
        x: 0,
        y: -300,
        scale: Some(1.0),
    };
    assert!(visible(above, 1.0, 0, -1080).is_some());
    let legacy: Position = serde_json::from_str(r#"{"x":200,"y":100}"#).unwrap();
    assert_eq!(visible(legacy, 2.0, 0, 0).unwrap().x, 100.0);
    assert!(visible(Position { x: 1870, ..legacy }, 1.0, 0, 0).is_some());
    assert!(visible(Position { x: 1871, ..legacy }, 1.0, 0, 0).is_none());
}

#[test]
fn padded_window_preserves_stage_position_at_different_scales() {
    for (height, pad) in [(77, 7), (308, 28), (385, 35), (462, 42), (616, 56)] {
        assert_eq!(top_pixels(height), pad);
        let saved_y = -170;
        let window_y = saved_y - top_pixels(height);
        assert_eq!(window_y + height, saved_y + height - pad);
    }
}

#[test]
fn headphone_preference_reads_model_and_beihai_color() {
    let prefs: Preferences = serde_json::from_str(
        r#"{"accessories":{"builtin:airpodsMax":{"enabled":true,"model":"beihaiBear","variant":"blue"},"builtin:beihaiBear":{"enabled":false,"variant":"bear-pink"}}}"#,
    )
    .unwrap();
    assert_eq!(
        headphone_preference(&prefs),
        (true, "bear-pink".into(), "beihaiBear".into())
    );

    let prefs: Preferences = serde_json::from_str(
        r#"{"accessories":{"builtin:airpodsMax":{"enabled":true,"model":"earPods"}}}"#,
    )
    .unwrap();
    assert_eq!(
        headphone_preference(&prefs),
        (true, String::new(), "earPods".into())
    );

    let prefs: Preferences = serde_json::from_str(
        r#"{"accessories":{"builtin:airpodsMax":{"enabled":true,"model":"bogus","variant":"orange"}}}"#,
    )
    .unwrap();
    assert_eq!(
        headphone_preference(&prefs),
        (true, "orange".into(), "airpodsMax".into())
    );

    // 旧配置只有 headphones 开关：没戴耳机、默认 Max。
    let prefs: Preferences = serde_json::from_str(r#"{"headphones":false}"#).unwrap();
    assert_eq!(
        headphone_preference(&prefs),
        (false, String::new(), "airpodsMax".into())
    );
}

#[test]
fn ignores_retired_music_switches_without_losing_headphones() {
    let prefs: Preferences = serde_json::from_str(
        r#"{"musicMotion":false,"musicNotes":false,"accessories":{"builtin:airpodsMax":{"enabled":true,"model":"earPods"}}}"#,
    )
    .unwrap();
    let saved = serde_json::to_value(prefs).unwrap();
    assert_eq!(
        saved["accessories"]["builtin:airpodsMax"]["model"],
        "earPods"
    );
    assert_eq!(saved["accessories"]["builtin:airpodsMax"]["enabled"], true);
    assert!(saved.get("musicMotion").is_none() && saved.get("musicNotes").is_none());
}

#[cfg(windows)]
#[test]
fn power_saving_is_opt_in_and_survives_reload() {
    let mut legacy: Preferences = serde_json::from_str(r#"{"keyProjection":true}"#).unwrap();
    assert!(!legacy.power_saving);
    let change: PreferenceChange =
        serde_json::from_str(r#"{"kind":"powerSaving","value":true}"#).unwrap();
    let PreferenceChange::PowerSaving(enabled) = change else {
        panic!("expected powerSaving preference");
    };
    legacy.power_saving = enabled;
    let saved = serde_json::to_value(legacy).unwrap();
    assert_eq!(saved["powerSaving"], true);
    let restored: Preferences = serde_json::from_value(saved).unwrap();
    assert!(restored.power_saving && restored.key_projection);
}

#[test]
fn saved_settings_defaults_and_round_trips_click_through() {
    let legacy: SavedSettings = serde_json::from_str("{}").unwrap();
    assert!(!legacy.click_through);
    assert!(!legacy.preferences.headphones);
    assert_eq!(legacy.preferences.update_mode, UpdateMode::Auto);
    assert_eq!(legacy.preferences.rest_reminder, RestReminder::default());
    assert_eq!(legacy.ignored_update_version, None);

    let rest_reminder = RestReminder {
        enabled: true,
        minutes: 45,
        condition: RestReminderCondition::Interval,
    };
    let saved = SavedSettings {
        preferences: Preferences {
            headphones: true,
            update_mode: UpdateMode::Auto,
            rest_reminder,
            ..Default::default()
        },
        click_through: true,
        ignored_update_version: Some("0.2.0".into()),
        ..Default::default()
    };
    let encoded = serde_json::to_vec(&saved).unwrap();
    let decoded: SavedSettings = serde_json::from_slice(&encoded).unwrap();
    assert!(decoded.click_through);
    assert!(decoded.preferences.headphones);
    assert_eq!(decoded.preferences.update_mode, UpdateMode::Auto);
    assert_eq!(decoded.preferences.rest_reminder, rest_reminder);
    assert_eq!(decoded.ignored_update_version.as_deref(), Some("0.2.0"));
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
#[test]
fn normalizes_pass_through_cursor_within_window_bounds() {
    assert_eq!(
        normalize_pass_through_cursor(150.0, 250.0, 100.0, 200.0, 200.0, 100.0),
        Some(PassThroughCursor { x: 0.25, y: 0.5 })
    );
    assert_eq!(
        normalize_pass_through_cursor(99.9, 250.0, 100.0, 200.0, 200.0, 100.0),
        None
    );
    assert_eq!(
        normalize_pass_through_cursor(300.0, 250.0, 100.0, 250.0, 200.0, 100.0),
        None
    );
    assert_eq!(
        normalize_pass_through_cursor(150.0, 250.0, 100.0, 200.0, 0.0, 100.0),
        None
    );
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
#[test]
fn switches_character_and_round_trips_menu_action() {
    assert_eq!(Character::一二.other(), Character::布布);
    assert_eq!(Character::布布.other(), Character::一二);
    let action: MenuAction = serde_json::from_str("\"switchCharacter\"").unwrap();
    assert_eq!(action, MenuAction::SwitchCharacter);
    let help: MenuAction = serde_json::from_str("\"partnerHelp\"").unwrap();
    assert_eq!(help, MenuAction::PartnerHelp);
    let leave: MenuAction = serde_json::from_str("\"partnerLeave\"").unwrap();
    assert_eq!(leave, MenuAction::PartnerLeave);
    let interact: MenuAction = serde_json::from_str("{\"interact\":\"nosePick\"}").unwrap();
    assert_eq!(interact, MenuAction::Interact(PetInteraction::NosePick));
    for (raw, expected) in [
        ("aiThink", PetInteraction::AiThink),
        ("aiType", PetInteraction::AiType),
        ("aiRaise", PetInteraction::AiRaise),
        ("aiCelebrate", PetInteraction::AiCelebrate),
        ("aiCrazy", PetInteraction::AiCrazy),
    ] {
        let parsed: MenuAction = serde_json::from_str(&format!(r#"{{"interact":"{raw}"}}"#)).unwrap();
        assert_eq!(parsed, MenuAction::Interact(expected));
        assert_eq!(serde_json::to_string(&expected).unwrap(), format!("\"{raw}\""));
    }
    let nuzzle: MenuAction = serde_json::from_str(r#"{"interact":"nuzzle"}"#).unwrap();
    assert_eq!(nuzzle, MenuAction::Interact(PetInteraction::Nuzzle));
    let kiss: MenuAction = serde_json::from_str(r#"{"interact":"cheekKiss"}"#).unwrap();
    assert_eq!(kiss, MenuAction::Interact(PetInteraction::CheekKiss));
    let noodle: MenuAction = serde_json::from_str("{\"interact\":\"noodle\"}").unwrap();
    assert_eq!(noodle, MenuAction::Interact(PetInteraction::Noodle));
    let drumstick: MenuAction = serde_json::from_str("{\"interact\":\"drumstick\"}").unwrap();
    assert_eq!(drumstick, MenuAction::Interact(PetInteraction::Drumstick));
    let cookie: MenuAction = serde_json::from_str("{\"interact\":\"cookie\"}").unwrap();
    assert_eq!(cookie, MenuAction::Interact(PetInteraction::Cookie));
    let cola: MenuAction = serde_json::from_str("{\"interact\":\"cola\"}").unwrap();
    assert_eq!(cola, MenuAction::Interact(PetInteraction::Cola));
    let cheek_rub: MenuAction = serde_json::from_str("{\"interact\":\"cheekRub\"}").unwrap();
    assert_eq!(cheek_rub, MenuAction::Interact(PetInteraction::CheekRub));
    assert_eq!(
        serde_json::to_string(&PetInteraction::CheekRub).unwrap(),
        "\"cheekRub\""
    );
    assert_eq!(
        serde_json::to_string(&PetInteraction::Makeup).unwrap(),
        "\"makeup\""
    );
}

#[cfg(any(windows, target_os = "macos"))]
#[test]
fn places_cascading_menu_within_horizontal_bounds() {
    use super::pet_menu::{fit_menu_axis, place_menu_horizontal};

    assert_eq!(
        place_menu_horizontal(200.0, 426.0, 180.0, 0.0, 1920.0),
        (200.0, false)
    );
    assert_eq!(
        place_menu_horizontal(1650.0, 426.0, 180.0, 0.0, 1920.0),
        (1404.0, true)
    );
    assert_eq!(
        place_menu_horizontal(1880.0, 426.0, 180.0, 0.0, 1920.0),
        (1454.0, true)
    );
    assert_eq!(
        place_menu_horizontal(-100.0, 426.0, 180.0, -1920.0, 1920.0),
        (-526.0, true)
    );
    assert_eq!(fit_menu_axis(900.0, 234.0, 0.0, 1080.0), 666.0);
    assert_eq!(fit_menu_axis(200.0, 234.0, 0.0, 1080.0), 200.0);
}

#[cfg(any(windows, target_os = "macos"))]
#[test]
fn computes_pet_menu_size_for_text_scaling_and_dpi_mismatch() {
    use super::pet_menu::compute_pet_menu_size;

    assert_eq!(
        compute_pet_menu_size(
            (426.0, 234.0),
            (340.8, 187.2),
            (426.0, 234.0),
            180.0,
            1.0,
            Some((1920.0, 1040.0)),
        ),
        Some((533.0, 293.0, 225.0))
    );
    assert_eq!(
        compute_pet_menu_size(
            (540.0, 290.0),
            (639.0, 351.0),
            (959.0, 527.0),
            215.0,
            1.5,
            Some((2560.0, 1400.0)),
        ),
        Some((811.0, 436.0, 323.0))
    );
    assert_eq!(
        compute_pet_menu_size(
            (437.0, 292.0),
            (639.0, 351.0),
            (437.0, 292.0),
            180.0,
            1.0,
            Some((1920.0, 1040.0)),
        ),
        Some((437.0, 292.0, 180.0))
    );
    assert_eq!(
        compute_pet_menu_size(
            (600.0, 400.0),
            (300.0, 200.0),
            (600.0, 400.0),
            240.0,
            1.0,
            Some((800.0, 600.0)),
        ),
        Some((800.0, 600.0, 480.0))
    );
    assert_eq!(
        compute_pet_menu_size(
            (426.0, 234.0),
            (0.0, 234.0),
            (426.0, 234.0),
            180.0,
            1.0,
            None,
        ),
        None
    );
}

#[cfg(target_os = "linux")]
#[test]
fn formats_linux_context_menu_labels() {
    assert_eq!(switch_character_label(Character::一二), "让布布交班");
    assert_eq!(switch_character_label(Character::布布), "让一二交班");
    assert_eq!(exclusive_interact_label(Character::一二), "补妆");
    assert_eq!(exclusive_interact_label(Character::布布), "抠鼻屎");
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
#[test]
fn hat_style_remembers_last_or_defaults_to_first() {
    let fresh: Preferences = serde_json::from_str("{}").unwrap();
    assert_eq!(preferred_hat_style(&fresh), HatId::Huangdi);
    let remembered: Preferences = serde_json::from_str(
        r#"{"accessories":{"builtin:hat":{"enabled":false,"variant":"santa"}}}"#,
    )
    .unwrap();
    assert_eq!(preferred_hat_style(&remembered), HatId::Santa);
    let legacy: Preferences = serde_json::from_str(r#"{"hat":"crown"}"#).unwrap();
    assert_eq!(preferred_hat_style(&legacy), HatId::Crown);
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
#[test]
fn menu_actions_convert_to_validated_preference_changes() {
    let empty: Preferences = serde_json::from_str("{}").unwrap();
    assert!(matches!(
        menu_preference_change(&empty, &MenuAction::Headphones(true)),
        Ok(Some(PreferenceChange::Accessory(AccessoryPreferenceChange {
            ref accessory_id,
            enabled: true,
            model: None,
            variant: None,
        }))) if accessory_id == "airpodsMax"
    ));

    // 选型号即戴上：即使之前没戴，点型号也会打开耳机。
    let off: Preferences =
        serde_json::from_str(r#"{"accessories":{"builtin:airpodsMax":{"enabled":false}}}"#)
            .unwrap();
    assert!(matches!(
        menu_preference_change(&off, &MenuAction::HeadphoneModel("beihaiBear".into())),
        Ok(Some(PreferenceChange::Accessory(AccessoryPreferenceChange {
            ref accessory_id,
            enabled: true,
            model: Some(ref model),
            variant: None,
        }))) if accessory_id == "airpodsMax" && model == "beihaiBear"
    ));
    assert!(matches!(
        menu_preference_change(&off, &MenuAction::HeadphoneModel("bogus".into())),
        Err(_)
    ));

    // 北海巨熊的配色记在 builtin:beihaiBear；Max 的配色记在 builtin:airpodsMax，选配色即戴上。
    let bear: Preferences = serde_json::from_str(
        r#"{"accessories":{"builtin:airpodsMax":{"enabled":true,"model":"beihaiBear"}}}"#,
    )
    .unwrap();
    assert!(matches!(
        menu_preference_change(&bear, &MenuAction::HeadphoneColor("bear-cat-pink".into())),
        Ok(Some(PreferenceChange::Accessory(AccessoryPreferenceChange {
            ref accessory_id,
            enabled: true,
            model: None,
            variant: Some(ref variant),
        }))) if accessory_id == "beihaiBear" && variant == "bear-cat-pink"
    ));
    assert!(matches!(
        menu_preference_change(&bear, &MenuAction::HeadphoneColor("silver".into())),
        Err(_)
    ));

    let max: Preferences = serde_json::from_str(
        r#"{"accessories":{"builtin:airpodsMax":{"enabled":false,"model":"airpodsMax"}}}"#,
    )
    .unwrap();
    assert!(matches!(
        menu_preference_change(&max, &MenuAction::HeadphoneColor("purple".into())),
        Ok(Some(PreferenceChange::Accessory(AccessoryPreferenceChange {
            ref accessory_id,
            enabled: true,
            model: Some(ref model),
            variant: Some(ref variant),
        }))) if accessory_id == "airpodsMax" && model == "airpodsMax" && variant == "purple"
    ));
    assert!(matches!(
        menu_preference_change(&max, &MenuAction::HeadphoneColor("bear-pink".into())),
        Err(_)
    ));

    let ear: Preferences = serde_json::from_str(
        r#"{"accessories":{"builtin:airpodsMax":{"enabled":true,"model":"earPods"}}}"#,
    )
    .unwrap();
    assert!(matches!(
        menu_preference_change(&ear, &MenuAction::HeadphoneColor("silver".into())),
        Err(_)
    ));

    assert!(matches!(
        menu_preference_change(&empty, &MenuAction::Scale(80)),
        Ok(Some(PreferenceChange::Scale(80)))
    ));
    assert!(matches!(
        menu_preference_change(&empty, &MenuAction::Opacity(30)),
        Ok(Some(PreferenceChange::Opacity(30)))
    ));
    assert!(matches!(
        menu_preference_change(&empty, &MenuAction::LeaveRoom),
        Ok(None)
    ));

    // 前端 close_pet_menu 传来的 JSON 形状
    assert_eq!(
        serde_json::from_str::<MenuAction>(r#"{"headphones":false}"#).unwrap(),
        MenuAction::Headphones(false)
    );
    assert_eq!(
        serde_json::from_str::<MenuAction>(r#"{"headphoneModel":"beihaiBear"}"#).unwrap(),
        MenuAction::HeadphoneModel("beihaiBear".into())
    );
    assert_eq!(
        serde_json::from_str::<MenuAction>(r#"{"headphoneColor":"blue"}"#).unwrap(),
        MenuAction::HeadphoneColor("blue".into())
    );
    assert_eq!(
        serde_json::from_str::<MenuAction>(r#"{"scale":80}"#).unwrap(),
        MenuAction::Scale(80)
    );
    assert_eq!(
        serde_json::from_str::<MenuAction>(r#"{"opacity":30}"#).unwrap(),
        MenuAction::Opacity(30)
    );
    assert_eq!(
        serde_json::from_str::<MenuAction>(r#""leaveRoom""#).unwrap(),
        MenuAction::LeaveRoom
    );
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
#[test]
fn formats_tray_click_through_labels() {
    assert_eq!(click_through_label(false), "开启鼠标穿透");
    assert_eq!(click_through_label(true), "关闭鼠标穿透");
    assert_eq!(partner_help_label(Character::一二, false), "让布布帮忙");
    assert_eq!(partner_help_label(Character::一二, true), "让布布先撤");
    assert_eq!(partner_help_label(Character::布布, false), "让一二帮忙");
    assert_eq!(partner_help_label(Character::布布, true), "让一二先撤");
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
#[test]
fn maps_all_native_menu_ids_to_expected_actions() {
    assert_eq!(
        menu_action_for_id("settings", true, false, false, Character::一二),
        Some(MenuAction::Settings)
    );
    assert_eq!(
        menu_action_for_id("switch-character", true, false, false, Character::一二),
        Some(MenuAction::SwitchCharacter)
    );
    assert_eq!(
        menu_action_for_id("partner-help", true, false, false, Character::一二),
        Some(MenuAction::PartnerHelp)
    );
    assert_eq!(
        menu_action_for_id("partner-leave", true, false, false, Character::一二),
        Some(MenuAction::PartnerLeave)
    );
    assert_eq!(
        menu_action_for_id("interact-ai-think", true, false, false, Character::一二),
        Some(MenuAction::Interact(PetInteraction::AiThink))
    );
    assert_eq!(
        menu_action_for_id("interact-ai-type", true, false, false, Character::一二),
        Some(MenuAction::Interact(PetInteraction::AiType))
    );
    assert_eq!(
        menu_action_for_id("interact-ai-raise", true, false, false, Character::一二),
        Some(MenuAction::Interact(PetInteraction::AiRaise))
    );
    assert_eq!(
        menu_action_for_id("interact-ai-celebrate", true, false, false, Character::一二),
        Some(MenuAction::Interact(PetInteraction::AiCelebrate))
    );
    assert_eq!(
        menu_action_for_id("interact-ai-crazy", true, false, false, Character::一二),
        Some(MenuAction::Interact(PetInteraction::AiCrazy))
    );
    assert_eq!(
        menu_action_for_id("interact-noodle", true, false, false, Character::一二),
        Some(MenuAction::Interact(PetInteraction::Noodle))
    );
    assert_eq!(
        menu_action_for_id("interact-drumstick", true, false, false, Character::一二),
        Some(MenuAction::Interact(PetInteraction::Drumstick))
    );
    assert_eq!(
        menu_action_for_id("interact-cookie", true, false, false, Character::一二),
        Some(MenuAction::Interact(PetInteraction::Cookie))
    );
    assert_eq!(
        menu_action_for_id("interact-tea", true, false, false, Character::一二),
        Some(MenuAction::Interact(PetInteraction::Tea))
    );
    assert_eq!(
        menu_action_for_id("interact-boba", true, false, false, Character::一二),
        Some(MenuAction::Interact(PetInteraction::Boba))
    );
    assert_eq!(
        menu_action_for_id("interact-cola", true, false, false, Character::一二),
        Some(MenuAction::Interact(PetInteraction::Cola))
    );
    assert_eq!(
        menu_action_for_id("interact-cheek-rub", true, false, false, Character::一二),
        Some(MenuAction::Interact(PetInteraction::CheekRub))
    );
    assert_eq!(
        menu_action_for_id("interact-stretch", true, false, false, Character::一二),
        Some(MenuAction::Interact(PetInteraction::Stretch))
    );
    assert_eq!(
        menu_action_for_id("interact-whistle", true, false, false, Character::一二),
        Some(MenuAction::Interact(PetInteraction::Whistle))
    );
    assert_eq!(
        menu_action_for_id("interact-head-stack", true, false, false, Character::布布),
        Some(MenuAction::Interact(PetInteraction::HeadStack))
    );
    assert_eq!(
        menu_action_for_id("interact-cheek-kiss", true, false, false, Character::一二),
        Some(MenuAction::Interact(PetInteraction::CheekKiss))
    );
    assert_eq!(
        menu_action_for_id("interact-cheek-kiss", true, false, false, Character::布布),
        None
    );
    assert_eq!(
        menu_action_for_id("interact-nuzzle", true, false, false, Character::布布),
        Some(MenuAction::Interact(PetInteraction::Nuzzle))
    );
    assert_eq!(
        menu_action_for_id("interact-nuzzle", true, false, false, Character::一二),
        None
    );
    assert_eq!(
        menu_action_for_id("interact-exclusive", true, false, false, Character::一二),
        Some(MenuAction::Interact(PetInteraction::Makeup))
    );
    assert_eq!(
        menu_action_for_id("interact-exclusive", true, false, false, Character::布布),
        Some(MenuAction::Interact(PetInteraction::NosePick))
    );
    assert_eq!(
        menu_action_for_id("hp-off", true, false, false, Character::一二),
        Some(MenuAction::Headphones(false))
    );
    assert_eq!(
        menu_action_for_id("hp-on", true, false, false, Character::一二),
        Some(MenuAction::Headphones(true))
    );
    assert_eq!(
        menu_action_for_id("hp-model-beihaiBear", true, false, false, Character::一二),
        Some(MenuAction::HeadphoneModel("beihaiBear".into()))
    );
    assert_eq!(
        menu_action_for_id(
            "hp-color-bear-cat-pink",
            true,
            false,
            false,
            Character::一二
        ),
        Some(MenuAction::HeadphoneColor("bear-cat-pink".into()))
    );
    assert_eq!(
        menu_action_for_id("scale-80", true, false, false, Character::一二),
        Some(MenuAction::Scale(80))
    );
    assert_eq!(
        menu_action_for_id("opacity-30", true, false, false, Character::一二),
        Some(MenuAction::Opacity(30))
    );
    assert_eq!(
        menu_action_for_id("room-leave", true, false, false, Character::一二),
        Some(MenuAction::LeaveRoom)
    );
    let unconfigured = SavedAccessoryState {
        enabled: true,
        model: None,
        variant: None,
    };
    let unconfigured_json = serde_json::to_string(&unconfigured).unwrap();
    assert!(!unconfigured_json.contains("variant"));
    assert!(!unconfigured_json.contains("model"));
    let configured = SavedAccessoryState {
        enabled: true,
        model: Some("airpodsMax".into()),
        variant: Some("starlight".into()),
    };
    let configured_json = serde_json::to_string(&configured).unwrap();
    assert!(configured_json.contains("\"model\":\"airpodsMax\""));
    assert!(configured_json.contains("\"variant\":\"starlight\""));
    let pref_toggle: PreferenceChange = serde_json::from_str(
        r#"{"kind":"accessory","value":{"accessoryId":"airpodsMax","enabled":true}}"#,
    )
    .unwrap();
    assert!(matches!(
        pref_toggle,
        PreferenceChange::Accessory(AccessoryPreferenceChange {
            ref accessory_id,
            enabled: true,
            model: None,
            variant: None,
        }) if accessory_id == "airpodsMax"
    ));
    let pref_color: PreferenceChange = serde_json::from_str(
        r#"{"kind":"accessory","value":{"accessoryId":"airpodsMax","enabled":true,"variant":"orange"}}"#,
    )
    .unwrap();
    assert!(matches!(
        pref_color,
        PreferenceChange::Accessory(AccessoryPreferenceChange {
            ref accessory_id,
            enabled: true,
            model: None,
            ref variant,
        }) if accessory_id == "airpodsMax" && variant.as_deref() == Some("orange")
    ));
    assert_eq!(
        menu_action_for_id("visibility", true, false, false, Character::一二),
        Some(MenuAction::Hide)
    );
    assert_eq!(
        menu_action_for_id("visibility", false, false, false, Character::一二),
        Some(MenuAction::Show)
    );
    assert_eq!(
        menu_action_for_id("pause-input", true, false, false, Character::一二),
        Some(MenuAction::Pause)
    );
    assert_eq!(
        menu_action_for_id("pause-input", true, true, false, Character::一二),
        Some(MenuAction::Resume)
    );
    assert_eq!(
        menu_action_for_id("click-through", true, false, false, Character::一二),
        Some(MenuAction::EnablePassThrough)
    );
    assert_eq!(
        menu_action_for_id("click-through", true, false, true, Character::一二),
        Some(MenuAction::DisablePassThrough)
    );
    assert_eq!(
        menu_action_for_id("reset-position", true, false, false, Character::一二),
        Some(MenuAction::Reset)
    );
    assert_eq!(
        menu_action_for_id("quit", true, false, false, Character::一二),
        Some(MenuAction::Quit)
    );
    assert_eq!(
        menu_action_for_id("unknown-id", true, false, false, Character::一二),
        None
    );
}

#[cfg(windows)]
#[test]
fn recognizes_system_shell_windows_for_topmost_yield() {
    assert!(windows_topmost::is_system_shell_window("Shell_TrayWnd"));
    assert!(windows_topmost::is_system_shell_window(
        "ControlCenterWindow"
    ));
    assert!(windows_topmost::is_system_shell_window(
        "NotifyIconOverflowWindow"
    ));
    assert!(!windows_topmost::is_system_shell_window(
        "Chrome_WidgetWin_1"
    ));
    assert!(!windows_topmost::is_system_shell_window(""));
}

#[cfg(windows)]
#[test]
fn topmost_retry_guard_caps_retries_and_resets_per_foreground() {
    let mut guard = windows_topmost::TopmostRetryGuard::new();
    let t0 = std::time::Instant::now();
    let fg_a = 0x1001;
    let fg_b = 0x2002;

    assert!(guard.should_reassert(fg_a, false, t0));
    assert!(!guard.should_reassert(fg_a, false, t0 + Duration::from_millis(50)));
    assert!(guard.should_reassert(
        fg_a,
        false,
        t0 + windows_topmost::REASSERT_COOLDOWN + Duration::from_millis(10)
    ));
    assert!(!guard.should_reassert(fg_a, true, t0 + Duration::from_secs(1)));

    assert!(guard.should_reassert(fg_b, false, t0 + Duration::from_secs(1)));
    guard.reset();
    assert!(guard.should_reassert(fg_b, false, t0 + Duration::from_secs(1)));
}

#[test]
fn blocks_uninstalling_pack_while_activation_is_in_flight() {
    use crate::character_packs::archive::build_test_zip;
    use std::time::{SystemTime, UNIX_EPOCH};

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let root =
        std::env::temp_dir().join(format!("yierbubu-in-flight-{}-{nanos}", std::process::id()));
    fs::create_dir_all(&root).unwrap();
    let store = CharacterPackStore::new(root.join("character-packs"));
    let fixture_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("tests")
        .join("fixtures")
        .join("character-packs")
        .join("sprouts-full");
    let zip_bytes = build_test_zip(&[
        (
            "manifest.json",
            &fs::read(fixture_dir.join("manifest.json")).unwrap(),
            None,
        ),
        (
            "characters/a.json",
            &fs::read(fixture_dir.join("characters/a.json")).unwrap(),
            None,
        ),
        (
            "characters/b.json",
            &fs::read(fixture_dir.join("characters/b.json")).unwrap(),
            None,
        ),
    ]);
    let ybpack = root.join("sprouts.ybpack");
    fs::write(&ybpack, zip_bytes).unwrap();
    store.install_from_archive(&ybpack).unwrap();

    // Active is still builtin.yierbubu, but example.sprouts is in-flight activating: must reject uninstall!
    let err = store
        .uninstall_pack_checked("example.sprouts", &["builtin.yierbubu", "example.sprouts"])
        .unwrap_err();
    assert_eq!(err.code, "ERR_PACK_IN_USE");
    assert!(store.load_pack_data("example.sprouts").is_ok());

    // Once activation lease clears and builtin remains active, uninstall succeeds cleanly.
    store
        .uninstall_pack_checked("example.sprouts", &["builtin.yierbubu"])
        .unwrap();
    assert!(store.list_summaries().unwrap().is_empty());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn uninstalling_unrelated_pack_preserves_hidden_and_resumed_handoff() {
    use super::selection::{
        can_commit_activation, resume_pending_activation, uninstall_pack_locked,
        CharacterActivationRequest,
    };
    use crate::character_packs::archive::build_test_zip;
    use std::time::{SystemTime, UNIX_EPOCH};

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let root = std::env::temp_dir().join(format!(
        "yierbubu-hide-resume-{}-{nanos}",
        std::process::id()
    ));
    fs::create_dir_all(&root).unwrap();
    let store = CharacterPackStore::new(root.join("character-packs"));
    let fixture_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("tests")
        .join("fixtures")
        .join("character-packs")
        .join("sprouts-full");
    let sprouts_manifest = fs::read(fixture_dir.join("manifest.json")).unwrap();
    let a_json = fs::read(fixture_dir.join("characters/a.json")).unwrap();
    let b_json = fs::read(fixture_dir.join("characters/b.json")).unwrap();

    for (filename, manifest_bytes) in [
        ("sprouts.ybpack", sprouts_manifest.clone()),
        (
            "other.ybpack",
            String::from_utf8(sprouts_manifest)
                .unwrap()
                .replace("\"example.sprouts\"", "\"example.other\"")
                .into_bytes(),
        ),
    ] {
        let zip_bytes = build_test_zip(&[
            ("manifest.json", &manifest_bytes, None),
            ("characters/a.json", &a_json, None),
            ("characters/b.json", &b_json, None),
        ]);
        let path = root.join(filename);
        fs::write(&path, zip_bytes).unwrap();
        store.install_from_archive(&path).unwrap();
    }

    let active = CharacterSelection::builtin_yier();
    let target_req = CharacterActivationRequest {
        selection: CharacterSelection {
            pack_id: "example.sprouts".into(),
            member_id: "leaf".into(),
        },
        request_seq: 42,
    };

    // Case 1: active handoff aged past 30s while hidden; uninstalling another pack must keep it.
    let mut pending = None;
    let mut activating = Some((target_req.clone(), Instant::now() - Duration::from_secs(60)));
    assert_eq!(
        uninstall_pack_locked(
            &store,
            &active,
            &mut pending,
            &mut activating,
            "example.other"
        )
        .unwrap(),
        false
    );
    assert!(activating.is_some());
    assert!(can_commit_activation(
        42,
        &activating,
        &target_req.selection,
        42
    ));

    // Uninstalling the target pack itself while still fresh fails; after expiry it clears the ticket.
    let mut fresh = Some((target_req.clone(), Instant::now()));
    assert_eq!(
        uninstall_pack_locked(&store, &active, &mut pending, &mut fresh, "example.sprouts")
            .unwrap_err()
            .code,
        "ERR_PACK_IN_USE"
    );
    assert!(fresh.is_some());

    // Case 2: deferred while hidden; resume after visibility restore and verify commit ticket survives.
    let mut deferred_pending = Some(target_req.clone());
    let mut deferred_activating = None;
    let resumed = resume_pending_activation(&mut deferred_pending, &mut deferred_activating)
        .expect("deferred request should resume");
    assert_eq!(resumed.request_seq, 42);
    assert!(can_commit_activation(
        42,
        &deferred_activating,
        &target_req.selection,
        42
    ));

    // Expired target pack can finally be uninstalled, reporting target change to listeners.
    assert_eq!(
        uninstall_pack_locked(
            &store,
            &active,
            &mut pending,
            &mut activating,
            "example.sprouts"
        )
        .unwrap(),
        true
    );
    assert!(activating.is_none());
    assert!(store.list_summaries().unwrap().is_empty());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn migrates_legacy_settings_and_recovers_malformed_or_missing_character_selection() {
    use crate::character_packs::archive::build_test_zip;
    use std::time::{SystemTime, UNIX_EPOCH};

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let root = std::env::temp_dir().join(format!("yierbubu-d3-{}-{nanos}", std::process::id()));
    fs::create_dir_all(&root).unwrap();
    let store = CharacterPackStore::new(root.join("character-packs"));

    let legacy_path = root.join("legacy-bubu.json");
    fs::write(
        &legacy_path,
        r#"{
          "preferences": {
            "character": "布布",
            "scale": 80,
            "opacity": 75,
            "alwaysOnTop": false,
            "keyProjection": true,
            "devicesFacePet": true,
            "keyboardLayout": "104",
            "updateMode": "auto",
            "restReminder": { "enabled": true, "minutes": 45, "condition": "interval" }
          },
          "position": { "x": 120, "y": 240 },
          "click_through": true,
          "ignored_update_version": "0.3.0"
        }"#,
    )
    .unwrap();
    let mut legacy = SettingsFile::load(legacy_path);
    let res = resolve_saved_selection(&mut legacy.saved, &store);
    assert_eq!(
        effective_saved_selection(&legacy.saved),
        CharacterSelection::builtin_bubu()
    );
    assert_eq!(res.fallback_reason, None);
    assert!(!res.repaired);
    assert_eq!(legacy.saved.preferences.scale, 80);
    assert_eq!(legacy.saved.preferences.opacity, 75);
    assert!(legacy.saved.click_through);
    assert_eq!(legacy.saved.position.unwrap().x, 120);

    let malformed_path = root.join("malformed-selection.json");
    fs::write(
        &malformed_path,
        r#"{
          "preferences": {
            "character": "布布",
            "scale": 120,
            "opacity": 65,
            "keyProjection": true,
            "devicesFacePet": true,
            "keyboardLayout": "98",
            "updateMode": "auto",
            "restReminder": { "enabled": true, "minutes": 20, "condition": "interval" }
          },
          "characterSelection": { "packId": "../evil", "memberId": 42 },
          "position": { "x": 310, "y": 420 },
          "click_through": true
        }"#,
    )
    .unwrap();
    let mut malformed = SettingsFile::load(malformed_path);
    let res = resolve_saved_selection(&mut malformed.saved, &store);
    assert_eq!(
        effective_saved_selection(&malformed.saved),
        CharacterSelection::builtin_bubu()
    );
    assert!(res.fallback_reason.is_some());
    assert!(res.repaired);
    assert_eq!(malformed.saved.preferences.scale, 120);
    assert_eq!(malformed.saved.preferences.opacity, 65);
    assert!(malformed.saved.preferences.key_projection);
    assert!(malformed.saved.preferences.devices_face_pet);
    assert!(malformed.saved.preferences.rest_reminder.enabled);
    assert_eq!(malformed.saved.preferences.rest_reminder.minutes, 20);
    assert!(malformed.saved.click_through);
    assert_eq!(malformed.saved.position.unwrap().y, 420);

    let fixture_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("tests")
        .join("fixtures")
        .join("character-packs")
        .join("sprouts-full");
    let zip_bytes = build_test_zip(&[
        (
            "manifest.json",
            &fs::read(fixture_dir.join("manifest.json")).unwrap(),
            None,
        ),
        (
            "characters/a.json",
            &fs::read(fixture_dir.join("characters/a.json")).unwrap(),
            None,
        ),
        (
            "characters/b.json",
            &fs::read(fixture_dir.join("characters/b.json")).unwrap(),
            None,
        ),
    ]);
    let ybpack = root.join("sprouts.ybpack");
    fs::write(&ybpack, zip_bytes).unwrap();
    store.install_from_archive(&ybpack).unwrap();

    let ext_path = root.join("external-selection.json");
    let mut ext_file = SettingsFile::load(ext_path.clone());
    ext_file.saved.preferences.character = Character::布布;
    ext_file.saved.preferences.opacity = 85;
    ext_file.saved.character_selection = RawSelectionField::Valid(CharacterSelection {
        pack_id: "example.sprouts".into(),
        member_id: "leaf".into(),
    });
    ext_file.save().unwrap();

    let raw_json: serde_json::Value =
        serde_json::from_slice(&fs::read(&ext_path).unwrap()).unwrap();
    assert_eq!(raw_json["characterSelection"]["packId"], "example.sprouts");
    assert_eq!(raw_json["characterSelection"]["memberId"], "leaf");
    assert_eq!(raw_json["preferences"]["character"], "布布");

    let mut reloaded = SettingsFile::load(ext_path.clone());
    let res = resolve_saved_selection(&mut reloaded.saved, &store);
    let reloaded_sel = effective_saved_selection(&reloaded.saved);
    assert_eq!(reloaded_sel.pack_id, "example.sprouts");
    assert_eq!(reloaded_sel.member_id, "leaf");
    assert_eq!(res.fallback_reason, None);
    assert!(!res.repaired);

    store
        .uninstall_pack("example.sprouts", &CharacterSelection::builtin_yier())
        .unwrap();
    let mut after_delete = SettingsFile::load(ext_path);
    let res = resolve_saved_selection(&mut after_delete.saved, &store);
    assert_eq!(
        effective_saved_selection(&after_delete.saved),
        CharacterSelection::builtin_bubu()
    );
    assert!(res
        .fallback_reason
        .as_deref()
        .unwrap_or("")
        .contains("example.sprouts"));
    assert!(res.repaired);
    assert_eq!(after_delete.saved.preferences.opacity, 85);

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn checks_exit_animation_presence_and_dynamic_menu_action_ids() {
    use crate::character_packs::archive::build_test_zip;
    use std::time::{SystemTime, UNIX_EPOCH};

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let root = std::env::temp_dir().join(format!("yierbubu-e1e3-{}-{nanos}", std::process::id()));
    fs::create_dir_all(&root).unwrap();
    let store = CharacterPackStore::new(root.join("character-packs"));

    assert!(selection_has_exit_animation(
        &CharacterSelection::builtin_yier(),
        &store
    ));
    assert!(selection_has_exit_animation(
        &CharacterSelection::builtin_bubu(),
        &store
    ));

    let zero_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("tests")
        .join("fixtures")
        .join("character-packs")
        .join("zero-registration-omitted");
    let zip_bytes = build_test_zip(&[
        (
            "manifest.json",
            &fs::read(zero_dir.join("manifest.json")).unwrap(),
            None,
        ),
        (
            "characters/a.json",
            &fs::read(zero_dir.join("characters/a.json")).unwrap(),
            None,
        ),
        (
            "characters/b.json",
            &fs::read(zero_dir.join("characters/b.json")).unwrap(),
            None,
        ),
    ]);
    let ybpack = root.join("zero.ybpack");
    fs::write(&ybpack, zip_bytes).unwrap();
    store.install_from_archive(&ybpack).unwrap();
    assert!(!selection_has_exit_animation(
        &CharacterSelection {
            pack_id: "example.zero.omitted".into(),
            member_id: "leaf".into(),
        },
        &store
    ));
    assert_eq!(
        exit_animation_timeout_ms(&CharacterSelection::builtin_yier(), &store),
        Some(6500)
    );
    assert_eq!(
        exit_animation_timeout_ms(
            &CharacterSelection {
                pack_id: "example.zero.omitted".into(),
                member_id: "leaf".into(),
            },
            &store
        ),
        None
    );

    let custom_exit_manifest = serde_json::to_vec(&serde_json::json!({
        "apiVersion": 1,
        "id": "example.g3exit",
        "name": "退场时长测试包",
        "version": "1.0.0",
        "author": "Tester",
        "members": [
            {
                "id": "leaf",
                "name": "小叶",
                "model": "characters/a.json",
                "actions": [{
                    "id": "bye",
                    "triggers": [{ "type": "exit" }],
                    "behavior": {
                        "durationMs": 1100,
                        "target": "head.y",
                        "keyframes": [[0, 0], [1100, 70]]
                    }
                }]
            },
            { "id": "bud", "name": "小芽", "model": "characters/b.json" }
        ]
    }))
    .unwrap();
    let g3_zip = build_test_zip(&[
        ("manifest.json", &custom_exit_manifest, None),
        (
            "characters/a.json",
            &fs::read(zero_dir.join("characters/a.json")).unwrap(),
            None,
        ),
        (
            "characters/b.json",
            &fs::read(zero_dir.join("characters/b.json")).unwrap(),
            None,
        ),
    ]);
    let g3_path = root.join("g3exit.ybpack");
    fs::write(&g3_path, g3_zip).unwrap();
    store.install_from_archive(&g3_path).unwrap();
    assert_eq!(
        exit_animation_timeout_ms(
            &CharacterSelection {
                pack_id: "example.g3exit".into(),
                member_id: "leaf".into(),
            },
            &store
        ),
        Some(1250)
    );
    assert_eq!(
        exit_animation_timeout_ms(
            &CharacterSelection {
                pack_id: "example.g3exit".into(),
                member_id: "bud".into(),
            },
            &store
        ),
        None
    );

    assert_eq!(
        menu_action_for_id("act:7:nod", true, false, false, Character::一二),
        Some(MenuAction::InteractAction {
            action_id: "nod".into(),
            selection_version: 7,
        })
    );
    assert_eq!(
        menu_action_for_id("act:notanumber:nod", true, false, false, Character::一二),
        None
    );

    let parsed: MenuAction = serde_json::from_str(
        r#"{ "interactAction": { "actionId": "bloom", "selectionVersion": 12 } }"#,
    )
    .unwrap();
    assert_eq!(
        parsed,
        MenuAction::InteractAction {
            action_id: "bloom".into(),
            selection_version: 12,
        }
    );

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn falls_back_cleanly_when_active_pack_model_is_corrupted_on_disk_at_restart() {
    use crate::character_packs::archive::build_test_zip;
    use std::time::{SystemTime, UNIX_EPOCH};

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let root = std::env::temp_dir().join(format!(
        "yierbubu-f2-corrupt-{}-{nanos}",
        std::process::id()
    ));
    fs::create_dir_all(&root).unwrap();
    let store_dir = root.join("character-packs");
    let store = CharacterPackStore::new(store_dir.clone());

    let pack_fixture = |name: &str, out: &str| {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("tests")
            .join("fixtures")
            .join("character-packs")
            .join(name);
        let bytes = build_test_zip(&[
            (
                "manifest.json",
                &fs::read(dir.join("manifest.json")).unwrap(),
                None,
            ),
            (
                "characters/a.json",
                &fs::read(dir.join("characters/a.json")).unwrap(),
                None,
            ),
            (
                "characters/b.json",
                &fs::read(dir.join("characters/b.json")).unwrap(),
                None,
            ),
        ]);
        let dest = root.join(out);
        fs::write(&dest, bytes).unwrap();
        dest
    };

    let sprouts_zip = pack_fixture("sprouts-full", "sprouts.ybpack");
    let zero_zip = pack_fixture("zero-registration-omitted", "zero.ybpack");
    store.install_from_archive(&sprouts_zip).unwrap();
    store.install_from_archive(&zero_zip).unwrap();

    let settings_path = root.join("desktop.json");
    let mut settings = SettingsFile::load(settings_path.clone());
    settings.saved.preferences.character = Character::布布;
    settings.saved.preferences.opacity = 70;
    settings.saved.preferences.scale = 115;
    settings.saved.preferences.keyboard_layout = KeyboardLayout::Layout108;
    settings.saved.preferences.rest_reminder.enabled = true;
    settings.saved.preferences.rest_reminder.minutes = 40;
    settings.saved.position = Some(Position {
        x: 222,
        y: 333,
        #[cfg(target_os = "macos")]
        scale: None,
    });
    settings.saved.click_through = true;
    settings.saved.character_selection = RawSelectionField::Valid(CharacterSelection {
        pack_id: "example.sprouts".into(),
        member_id: "leaf".into(),
    });
    settings.save().unwrap();

    let active_model = store_dir
        .join("packs")
        .join("pack_.example.sprouts")
        .join("characters")
        .join("a.json");
    fs::write(&active_model, b"{truncated model json").unwrap();
    fs::create_dir_all(store_dir.join("packs").join(".tmp-interrupted")).unwrap();

    let restarted_store = CharacterPackStore::new(store_dir.clone());
    assert!(!store_dir.join("packs").join(".tmp-interrupted").exists());
    let mut restarted_settings = SettingsFile::load(settings_path);
    let res = resolve_saved_selection(&mut restarted_settings.saved, &restarted_store);

    assert_eq!(
        effective_saved_selection(&restarted_settings.saved),
        CharacterSelection::builtin_bubu()
    );
    assert!(res.repaired);
    assert!(res
        .fallback_reason
        .as_deref()
        .unwrap_or("")
        .contains("example.sprouts"));
    assert_eq!(restarted_settings.saved.preferences.opacity, 70);
    assert_eq!(restarted_settings.saved.preferences.scale, 115);
    assert!(matches!(
        restarted_settings.saved.preferences.keyboard_layout,
        KeyboardLayout::Layout108
    ));
    assert!(restarted_settings.saved.preferences.rest_reminder.enabled);
    assert_eq!(
        restarted_settings.saved.preferences.rest_reminder.minutes,
        40
    );
    assert_eq!(restarted_settings.saved.position.unwrap().x, 222);
    assert_eq!(restarted_settings.saved.position.unwrap().y, 333);
    assert!(restarted_settings.saved.click_through);
    assert!(restarted_store
        .load_pack_data("example.zero.omitted")
        .is_ok());

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn hat_migrates_to_builtin_accessory_and_stays_in_sync() {
    // 旧设置文件只有 preferences.hat：加载时迁移成 builtin:hat 配饰记录。
    let legacy: Preferences = serde_json::from_str(r#"{"hat":"crown"}"#).unwrap();
    assert!(legacy.accessories.is_empty());
    assert_eq!(legacy.effective_hat(), HatId::Crown);

    let root = std::env::temp_dir().join(format!("yierbubu-hat-migration-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    let path = root.join("settings.json");
    fs::write(&path, br#"{"preferences":{"hat":"crown"}}"#).unwrap();
    let migrated = SettingsFile::load(path.clone());
    let state = migrated
        .saved
        .preferences
        .accessories
        .get("builtin:hat")
        .expect("legacy hat should be migrated into accessories");
    assert!(state.enabled);
    assert_eq!(state.variant.as_deref(), Some("crown"));
    assert_eq!(migrated.saved.preferences.hat, HatId::Crown);
    assert_eq!(migrated.saved.preferences.effective_hat(), HatId::Crown);

    // 关闭帽子保留已选款式；重新开启但缺款式时回落到默认皇上帽。
    let mut prefs = migrated.saved.preferences.clone();
    set_builtin_hat_accessory(&mut prefs, HatId::None);
    assert_eq!(prefs.hat, HatId::None);
    assert_eq!(prefs.effective_hat(), HatId::None);
    assert_eq!(
        prefs
            .accessories
            .get("builtin:hat")
            .unwrap()
            .variant
            .as_deref(),
        Some("crown")
    );
    prefs.accessories.get_mut("builtin:hat").unwrap().enabled = true;
    prefs.accessories.get_mut("builtin:hat").unwrap().variant = None;
    assert_eq!(prefs.effective_hat(), HatId::Huangdi);

    // 配饰表里的款式优先于旧字段。
    prefs.hat = HatId::None;
    prefs.accessories.get_mut("builtin:hat").unwrap().variant = Some("wizard".into());
    assert_eq!(prefs.effective_hat(), HatId::Wizard);
    set_builtin_hat_accessory(&mut prefs, HatId::Santa);
    assert_eq!(prefs.hat, HatId::Santa);
    assert_eq!(
        prefs
            .accessories
            .get("builtin:hat")
            .unwrap()
            .variant
            .as_deref(),
        Some("santa")
    );

    // 只有配饰记录、旧字段不一致的设置文件：加载时把旧字段同步过来。
    fs::write(
        &path,
        br#"{"preferences":{"hat":"none","accessories":{"builtin:hat":{"enabled":true,"variant":"santa"}}}}"#,
    )
    .unwrap();
    let synced = SettingsFile::load(path);
    assert_eq!(synced.saved.preferences.hat, HatId::Santa);
    assert_eq!(synced.saved.preferences.effective_hat(), HatId::Santa);

    let _ = fs::remove_dir_all(&root);
}
