use super::settings::{
    headphone_preference, preferred_hat_style, set_builtin_hat_accessory,
    AccessoryPreferenceChange, Preferences, SettingsFile,
};
#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
use super::tray_menu::{menu_action_for_id, menu_preference_change};
use super::{Character, InputMode, MenuAction, PreferenceChange};
use crate::hat::HatId;
use std::fs;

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
fn maps_companion_menu_ids_to_expected_actions() {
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
}

#[test]
fn hat_migrates_to_builtin_accessory_and_stays_in_sync() {
    // 旧设置文件只有 preferences.hat：加载时迁移成 builtin:hat 配饰记录。
    let legacy: Preferences = serde_json::from_str(r#"{"hat":"crown"}"#).unwrap();
    assert!(legacy.accessories.is_empty());
    assert_eq!(legacy.effective_hat(), HatId::Crown);

    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("settings.json");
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
}
