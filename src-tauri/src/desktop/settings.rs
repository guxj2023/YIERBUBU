use std::{
    collections::BTreeMap,
    fs, io,
    path::PathBuf,
};

use serde::{Deserialize, Serialize};
use tauri::async_runtime::JoinHandle;

use crate::character_packs::{
    store::CharacterPackStore,
    validator::{is_valid_member_id, is_valid_pack_id},
    CharacterSelection, BUILTIN_MEMBER_BUBU, BUILTIN_MEMBER_YIER, BUILTIN_PACK_ID,
};

pub(super) const SCALE_RANGE: std::ops::RangeInclusive<u16> = 25..=150;
pub(super) const OPACITY_RANGE: std::ops::RangeInclusive<u16> = 10..=100;
pub(super) const BUILTIN_AIRPODS_MAX_ID: &str = "airpodsMax";

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
pub enum Character {
    #[default]
    一二,
    布布,
}

impl Character {
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    pub(super) fn other(self) -> Self {
        match self {
            Self::一二 => Self::布布,
            Self::布布 => Self::一二,
        }
    }

    pub(super) fn to_selection(self) -> CharacterSelection {
        match self {
            Self::一二 => CharacterSelection::builtin_yier(),
            Self::布布 => CharacterSelection::builtin_bubu(),
        }
    }

    pub(super) fn from_selection(selection: &CharacterSelection) -> Option<Self> {
        if selection.pack_id != BUILTIN_PACK_ID {
            return None;
        }
        match selection.member_id.as_str() {
            BUILTIN_MEMBER_YIER => Some(Self::一二),
            BUILTIN_MEMBER_BUBU => Some(Self::布布),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
pub enum KeyboardLayout {
    #[default]
    #[serde(rename = "87")]
    Layout87,
    #[serde(rename = "98")]
    Layout98,
    #[serde(rename = "104")]
    Layout104,
    #[serde(rename = "108")]
    Layout108,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UpdateMode {
    Manual,
    #[default]
    Auto,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum RestReminderCondition {
    #[default]
    NoFishing,
    Interval,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RestReminder {
    pub(super) enabled: bool,
    pub(super) minutes: u16,
    pub(super) condition: RestReminderCondition,
}

impl Default for RestReminder {
    fn default() -> Self {
        Self {
            enabled: false,
            minutes: 30,
            condition: RestReminderCondition::NoFishing,
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedAccessoryState {
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub variant: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AccessoryPreferenceChange {
    pub accessory_id: String,
    pub enabled: bool,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub variant: Option<String>,
}

pub(super) fn accessory_storage_key(selection: &CharacterSelection, accessory_id: &str) -> String {
    if selection.is_builtin() {
        format!("builtin:{accessory_id}")
    } else {
        format!(
            "{}:{}:{accessory_id}",
            selection.pack_id, selection.member_id
        )
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Preferences {
    pub(super) character: Character,
    pub(super) scale: u16,
    pub(super) opacity: u16,
    pub(super) always_on_top: bool,
    pub(super) key_projection: bool,
    #[cfg(windows)]
    pub(super) power_saving: bool,
    pub(super) headphones: bool,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub(super) accessories: BTreeMap<String, SavedAccessoryState>,
    pub(super) devices_face_pet: bool,
    pub(super) keyboard_layout: KeyboardLayout,
    pub(super) update_mode: UpdateMode,
    pub(super) rest_reminder: RestReminder,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            character: Character::一二,
            scale: 100,
            opacity: 100,
            always_on_top: true,
            key_projection: false,
            #[cfg(windows)]
            power_saving: false,
            headphones: false,
            accessories: BTreeMap::new(),
            devices_face_pet: false,
            keyboard_layout: KeyboardLayout::default(),
            update_mode: UpdateMode::Auto,
            rest_reminder: RestReminder::default(),
        }
    }
}

#[derive(Clone, Deserialize)]
#[serde(tag = "kind", content = "value", rename_all = "camelCase")]
pub enum PreferenceChange {
    Character(Character),
    Scale(u16),
    Opacity(u16),
    AlwaysOnTop(bool),
    KeyProjection(bool),
    #[cfg(windows)]
    PowerSaving(bool),
    Accessory(AccessoryPreferenceChange),
    DevicesFacePet(bool),
    KeyboardLayout(KeyboardLayout),
    UpdateMode(UpdateMode),
    RestReminder(RestReminder),
    #[cfg(target_os = "macos")]
    OverFullscreen(bool),
}

#[derive(Clone, Copy, Deserialize, PartialEq, Serialize)]
pub(super) struct Position {
    pub(super) x: i32,
    pub(super) y: i32,
    // Tao reports physical pixels in the *window's* backing scale.
    #[cfg(target_os = "macos")]
    #[serde(default)]
    pub(super) scale: Option<f64>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) enum RawSelectionField {
    #[default]
    Absent,
    Valid(CharacterSelection),
    Malformed,
}

impl RawSelectionField {
    pub(super) fn as_selection(&self) -> Option<&CharacterSelection> {
        match self {
            Self::Valid(sel) => Some(sel),
            Self::Absent | Self::Malformed => None,
        }
    }

    pub(super) fn is_absent(&self) -> bool {
        matches!(self, Self::Absent)
    }
}

impl Serialize for RawSelectionField {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::Valid(sel) => sel.serialize(serializer),
            Self::Absent | Self::Malformed => serializer.serialize_none(),
        }
    }
}

impl<'de> Deserialize<'de> for RawSelectionField {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = serde_json::Value::deserialize(deserializer)?;
        if raw.is_null() {
            return Ok(Self::Absent);
        }
        match serde_json::from_value::<CharacterSelection>(raw) {
            Ok(sel) if is_valid_pack_id(&sel.pack_id) && is_valid_member_id(&sel.member_id) => {
                Ok(Self::Valid(sel))
            }
            _ => Ok(Self::Malformed),
        }
    }
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
pub(super) struct SavedSettings {
    pub(super) preferences: Preferences,
    #[serde(
        default,
        rename = "characterSelection",
        skip_serializing_if = "RawSelectionField::is_absent"
    )]
    pub(super) character_selection: RawSelectionField,
    pub(super) position: Option<Position>,
    pub(super) click_through: bool,
    pub(super) ignored_update_version: Option<String>,
    #[cfg(target_os = "macos")]
    pub(super) last_launch_version: Option<String>,
    #[cfg(target_os = "macos")]
    pub(super) macos_input_paused: bool,
    #[cfg(target_os = "macos")]
    pub(super) macos_over_fullscreen: bool,
}

pub(super) struct SelectionResolution {
    pub(super) fallback_reason: Option<String>,
    pub(super) repaired: bool,
}

pub(super) fn effective_saved_selection(saved: &SavedSettings) -> CharacterSelection {
    saved
        .character_selection
        .as_selection()
        .cloned()
        .unwrap_or_else(|| saved.preferences.character.to_selection())
}

pub(super) fn resolve_saved_selection(
    saved: &mut SavedSettings,
    store: &CharacterPackStore,
) -> SelectionResolution {
    let fallback = saved.preferences.character.to_selection();
    match &saved.character_selection {
        RawSelectionField::Absent => SelectionResolution {
            fallback_reason: None,
            repaired: false,
        },
        RawSelectionField::Malformed => {
            saved.character_selection = RawSelectionField::Valid(fallback);
            SelectionResolution {
                fallback_reason: Some("保存的角色选择格式异常，已恢复为内置角色".into()),
                repaired: true,
            }
        }
        RawSelectionField::Valid(sel) => {
            if let Some(legacy) = Character::from_selection(sel) {
                saved.preferences.character = legacy;
                return SelectionResolution {
                    fallback_reason: None,
                    repaired: false,
                };
            }
            if sel.is_builtin() {
                let bad_member = sel.member_id.clone();
                saved.character_selection = RawSelectionField::Valid(fallback);
                return SelectionResolution {
                    fallback_reason: Some(format!(
                        "内置角色成员 \"{bad_member}\" 无效，已恢复为默认内置角色"
                    )),
                    repaired: true,
                };
            }
            match store.load_pack_data(&sel.pack_id) {
                Ok(payload) => {
                    let member_exists = payload
                        .summary
                        .members
                        .iter()
                        .any(|m| m.id == sel.member_id);
                    if member_exists {
                        SelectionResolution {
                            fallback_reason: None,
                            repaired: false,
                        }
                    } else {
                        let bad_member = sel.member_id.clone();
                        let bad_pack = sel.pack_id.clone();
                        saved.character_selection = RawSelectionField::Valid(fallback);
                        SelectionResolution {
                            fallback_reason: Some(format!(
                                "角色包 \"{bad_pack}\" 中未找到成员 \"{bad_member}\"，已恢复为内置角色"
                            )),
                            repaired: true,
                        }
                    }
                }
                Err(err) => {
                    let bad_pack = sel.pack_id.clone();
                    saved.character_selection = RawSelectionField::Valid(fallback);
                    let reason = if err.code == "ERR_PACK_NOT_FOUND" {
                        format!("角色包 \"{bad_pack}\" 已被移除，已恢复为内置角色")
                    } else {
                        format!(
                            "角色包 \"{bad_pack}\" 损坏或不兼容（{}），已恢复为内置角色",
                            err.code
                        )
                    };
                    SelectionResolution {
                        fallback_reason: Some(reason),
                        repaired: true,
                    }
                }
            }
        }
    }
}

pub(super) struct SettingsFile {
    pub(super) path: PathBuf,
    pub(super) saved: SavedSettings,
    pub(super) pending_save: Option<JoinHandle<()>>,
}

impl SettingsFile {
    pub(super) fn load(path: PathBuf) -> Self {
        let mut saved = match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|error| {
                eprintln!("failed to read pet settings: {error}");
                SavedSettings::default()
            }),
            Err(error) => {
                if error.kind() != io::ErrorKind::NotFound {
                    eprintln!("failed to open pet settings: {error}");
                }
                SavedSettings::default()
            }
        };
        if !SCALE_RANGE.contains(&saved.preferences.scale) {
            saved.preferences.scale = 100;
        }
        if !OPACITY_RANGE.contains(&saved.preferences.opacity) {
            saved.preferences.opacity = 100;
        }
        if saved.preferences.rest_reminder.minutes == 0 {
            saved.preferences.rest_reminder.minutes = RestReminder::default().minutes;
        }
        Self {
            path,
            saved,
            pending_save: None,
        }
    }

    pub(super) fn flush_pending(&mut self) {
        if self.pending_save.take().is_some() {
            if let Err(error) = self.save() {
                eprintln!("failed to save pet settings: {error}");
            }
        }
    }

    pub(super) fn save(&self) -> io::Result<()> {
        crate::atomic_file::write(&self.path, &serde_json::to_vec(&self.saved)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failed_replace_preserves_last_saved_preferences() {
        let root = std::env::temp_dir().join(format!("yb-replace-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("desktop.json");
        let mut file = SettingsFile::load(path.clone());
        file.saved.preferences.scale = 75;
        file.save().unwrap();
        file.saved.preferences.scale = 90;
        file.save().unwrap();
        assert!(crate::atomic_file::rename_atomic_with_retry(&root.join("missing.tmp"), &path).is_err());
        assert_eq!(SettingsFile::load(path.clone()).saved.preferences.scale, 90);
        fs::remove_file(path).unwrap();
        fs::remove_dir(root).unwrap();
    }
}
