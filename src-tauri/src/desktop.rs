use std::{collections::BTreeMap, fs, io, path::PathBuf, sync::Mutex, time::Duration};

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    OnceLock,
};

use serde::{Deserialize, Serialize};
use tauri::{
    async_runtime::{self, JoinHandle},
    App, AppHandle, Emitter, LogicalSize, Manager, Monitor, PhysicalPosition, State, WebviewWindow,
    WebviewWindowBuilder,
};
#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
use tauri::{
    menu::{MenuBuilder, MenuItem},
    tray::TrayIcon,
};
#[cfg(target_os = "linux")]
use tauri::menu::SubmenuBuilder;
#[cfg(not(windows))]
use tauri_plugin_autostart::ManagerExt;

use crate::action_catalog::{ActionCatalog, PetAction};
use crate::character_packs::{
    picker,
    store::CharacterPackStore,
    validator::{is_valid_member_id, is_valid_pack_id},
    CharacterSelection, MenuActionSummary, PackError, PackSummary, ValidatedPackPayload,
    BUILTIN_MEMBER_BUBU, BUILTIN_MEMBER_YIER, BUILTIN_PACK_ID,
};
use crate::hat::HatId;
#[cfg(target_os = "macos")]
use crate::pet_input::macos::{self, InputStatus};

const SCALE_RANGE: std::ops::RangeInclusive<u16> = 25..=150;
const OPACITY_RANGE: std::ops::RangeInclusive<u16> = 10..=100;
#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
const PASS_THROUGH_POLL_INTERVAL: Duration = Duration::from_millis(50);
#[cfg(any(windows, target_os = "macos"))]
const PET_MENU_ROOT_WIDTH: f64 = 180.0;
#[cfg(windows)]
const WEBVIEW_SUSPEND_DELAY: Duration = Duration::from_millis(80);
#[cfg(target_os = "macos")]
const MACOS_SETTINGS_HEIGHT: f64 = 860.0;

/// 耳机型号与配色白名单，与前端 src/accessories.ts 对齐（右键菜单用）。
const HEADPHONE_MODELS: [&str; 3] = ["airpodsMax", "earPods", "beihaiBear"];
const AIRPODS_MAX_COLOR_IDS: [&str; 6] = ["silver", "midnight", "starlight", "blue", "purple", "orange"];
const BEIHAI_BEAR_COLOR_IDS: [&str; 4] = ["bear-black", "bear-pink", "bear-cat-black", "bear-cat-pink"];
/// 右键菜单「尺寸」「透明度」的预设档位（与前端 petMenu.ts 一致，Linux 原生菜单用）。
#[cfg(target_os = "linux")]
const MENU_SCALE_PRESETS: [u16; 7] = [25, 42, 60, 80, 100, 120, 150];
#[cfg(target_os = "linux")]
const MENU_OPACITY_PRESETS: [u16; 10] = [100, 90, 80, 70, 60, 50, 40, 30, 20, 10];

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
pub enum Character {
    #[default]
    一二,
    布布,
}

impl Character {
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    fn other(self) -> Self {
        match self {
            Self::一二 => Self::布布,
            Self::布布 => Self::一二,
        }
    }

    fn to_selection(self) -> CharacterSelection {
        match self {
            Self::一二 => CharacterSelection::builtin_yier(),
            Self::布布 => CharacterSelection::builtin_bubu(),
        }
    }

    fn from_selection(selection: &CharacterSelection) -> Option<Self> {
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
enum RestReminderCondition {
    #[default]
    NoFishing,
    Interval,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RestReminder {
    enabled: bool,
    minutes: u16,
    condition: RestReminderCondition,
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

const BUILTIN_AIRPODS_MAX_ID: &str = "airpodsMax";
const EARPODS_MODEL_ID: &str = "earPods";
const BEIHAI_BEAR_MODEL_ID: &str = "beihaiBear";
const BUILTIN_HAT_ID: &str = "hat";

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

fn accessory_storage_key(selection: &CharacterSelection, accessory_id: &str) -> String {
    if selection.is_builtin() {
        format!("builtin:{accessory_id}")
    } else {
        format!("{}:{}:{accessory_id}", selection.pack_id, selection.member_id)
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct Preferences {
    character: Character,
    scale: u16,
    opacity: u16,
    always_on_top: bool,
    key_projection: bool,
    #[cfg(windows)]
    power_saving: bool,
    headphones: bool,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    accessories: BTreeMap<String, SavedAccessoryState>,
    devices_face_pet: bool,
    keyboard_layout: KeyboardLayout,
    update_mode: UpdateMode,
    rest_reminder: RestReminder,
    /// 帽子。加新帽子：这里加一个枚举项 + 前端 hat.ts 里画出来，就这两处。
    hat: HatId,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            character: Character::一二,
            // 小挂件形态：42% 尺寸，开按键投影和反向键鼠。
            scale: 42,
            opacity: 100,
            always_on_top: true,
            key_projection: true,
            #[cfg(windows)]
            power_saving: false,
            headphones: false,
            accessories: BTreeMap::new(),
            devices_face_pet: true,
            keyboard_layout: KeyboardLayout::default(),
            update_mode: UpdateMode::Auto,
            rest_reminder: RestReminder::default(),
            hat: HatId::None,
        }
    }
}

/// 配饰表里的内置帽子记录 → 实际生效的帽子：关闭即不戴；开启时缺省/未知款式回落到皇上帽。
fn builtin_hat_from_accessory(state: &SavedAccessoryState) -> HatId {
    if !state.enabled {
        return HatId::None;
    }
    state
        .variant
        .as_deref()
        .map(HatId::from_variant)
        .filter(|hat| *hat != HatId::None)
        .unwrap_or(HatId::Huangdi)
}

impl Preferences {
    /// 当前生效的帽子：以配饰表（builtin:hat）为准，兼容只有旧 `hat` 字段的设置文件。
    fn effective_hat(&self) -> HatId {
        self.accessories
            .get(&format!("builtin:{BUILTIN_HAT_ID}"))
            .map_or(self.hat, builtin_hat_from_accessory)
    }
}

/// 耳机偏好 → (是否戴上, 配色, 型号)，和前端 accessories.ts 的 headphonePreference 对齐：
/// 总开关、型号和 Max 配色存在 `builtin:airpodsMax`，北海巨熊的颜色单独记在
/// `builtin:beihaiBear`；未知型号回退到 BearPods Max。
fn headphone_preference(prefs: &Preferences) -> (bool, String, String) {
    let saved = prefs
        .accessories
        .get(&format!("builtin:{BUILTIN_AIRPODS_MAX_ID}"));
    let model = saved
        .and_then(|state| state.model.as_deref())
        .filter(|model| {
            matches!(*model, BUILTIN_AIRPODS_MAX_ID | EARPODS_MODEL_ID | BEIHAI_BEAR_MODEL_ID)
        })
        .unwrap_or(BUILTIN_AIRPODS_MAX_ID);
    let on = saved.map(|state| state.enabled).unwrap_or(prefs.headphones);
    let color = if model == BEIHAI_BEAR_MODEL_ID {
        prefs
            .accessories
            .get(&format!("builtin:{BEIHAI_BEAR_MODEL_ID}"))
            .and_then(|state| state.variant.clone())
    } else {
        saved.and_then(|state| state.variant.clone())
    };
    (on, color.unwrap_or_default(), model.to_owned())
}

/// 帽子开关重新打开时选哪一款：优先上次选过的款式（关闭时配饰表仍保留 variant），
/// 从未选过（或旧数据没有有效款式）就用第一个默认：皇上帽。
fn preferred_hat_style(preferences: &Preferences) -> HatId {
    let remembered = preferences
        .accessories
        .get(&format!("builtin:{BUILTIN_HAT_ID}"))
        .and_then(|state| state.variant.as_deref())
        .map(HatId::from_variant)
        .unwrap_or(HatId::None);
    if remembered != HatId::None {
        return remembered;
    }
    if preferences.hat != HatId::None {
        return preferences.hat;
    }
    HatId::Huangdi
}

/// 把帽子写入配饰表并同步旧 `hat` 字段；关闭时保留已选款式方便再次戴上。
fn set_builtin_hat_accessory(preferences: &mut Preferences, hat: HatId) {
    let entry = preferences
        .accessories
        .entry(format!("builtin:{BUILTIN_HAT_ID}"))
        .or_default();
    match hat {
        HatId::None => entry.enabled = false,
        other => {
            entry.enabled = true;
            entry.variant = Some(other.as_str().to_owned());
        }
    }
    preferences.hat = hat;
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
    Hat(HatId),
    #[cfg(target_os = "macos")]
    OverFullscreen(bool),
}

#[derive(Clone, Copy, Deserialize, PartialEq, Serialize)]
struct Position {
    x: i32,
    y: i32,
    // Tao reports physical pixels in the *window's* backing scale.
    #[cfg(target_os = "macos")]
    #[serde(default)]
    scale: Option<f64>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
enum RawSelectionField {
    #[default]
    Absent,
    Valid(CharacterSelection),
    Malformed,
}

impl RawSelectionField {
    fn as_selection(&self) -> Option<&CharacterSelection> {
        match self {
            Self::Valid(sel) => Some(sel),
            Self::Absent | Self::Malformed => None,
        }
    }

    fn is_absent(&self) -> bool {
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
struct SavedSettings {
    preferences: Preferences,
    #[serde(
        default,
        rename = "characterSelection",
        skip_serializing_if = "RawSelectionField::is_absent"
    )]
    character_selection: RawSelectionField,
    position: Option<Position>,
    click_through: bool,
    ignored_update_version: Option<String>,
    #[cfg(target_os = "macos")]
    macos_input_paused: bool,
    #[cfg(target_os = "macos")]
    macos_over_fullscreen: bool,
}

struct SelectionResolution {
    fallback_reason: Option<String>,
    repaired: bool,
}

fn effective_saved_selection(saved: &SavedSettings) -> CharacterSelection {
    saved
        .character_selection
        .as_selection()
        .cloned()
        .unwrap_or_else(|| saved.preferences.character.to_selection())
}

fn resolve_saved_selection(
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

struct SettingsFile {
    path: PathBuf,
    saved: SavedSettings,
    pending_save: Option<JoinHandle<()>>,
}

impl SettingsFile {
    fn load(path: PathBuf) -> Self {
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
        // 旧设置文件只有 preferences.hat：迁移成 builtin:hat 配饰记录，并保持两个字段一致。
        let hat_key = format!("builtin:{BUILTIN_HAT_ID}");
        if saved.preferences.accessories.contains_key(&hat_key) {
            let effective = saved.preferences.effective_hat();
            saved.preferences.hat = effective;
        } else {
            let legacy = saved.preferences.hat;
            if legacy != HatId::None {
                set_builtin_hat_accessory(&mut saved.preferences, legacy);
            }
        }
        Self {
            path,
            saved,
            pending_save: None,
        }
    }

    fn save(&self) -> io::Result<()> {
        if let Some(directory) = self.path.parent() {
            fs::create_dir_all(directory)?;
        }
        let temp = self
            .path
            .with_extension(format!("{}.tmp", std::process::id()));
        fs::write(&temp, serde_json::to_vec(&self.saved)?)?;
        fs::rename(&temp, &self.path)
    }
}

#[cfg(any(windows, target_os = "macos"))]
#[derive(Clone, Copy)]
struct PetMenuAnchor {
    anchor_x: f64,
    anchor_y: f64,
    area: Option<(f64, f64, f64, f64)>,
    #[cfg(windows)]
    min_ratio: f64,
}

#[cfg(any(windows, target_os = "macos"))]
impl PetMenuAnchor {
    fn place(
        self,
        width: f64,
        height: f64,
        root_width: f64,
        fallback_expand: bool,
    ) -> (f64, f64, bool) {
        if let Some((start_x, start_y, span_w, span_h)) = self.area {
            let (left, expand_left) =
                place_menu_horizontal(self.anchor_x, width, root_width, start_x, span_w);
            let top = fit_menu_axis(self.anchor_y, height, start_y, span_h);
            (left, top, expand_left)
        } else {
            (self.anchor_x, self.anchor_y, fallback_expand)
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum InputMode {
    Off,
    StatsOnly,
    Interactive,
}

impl InputMode {
    fn resolve(visible: bool, paused: bool, settings_focused: bool) -> Self {
        if !visible || paused {
            Self::Off
        } else if settings_focused {
            Self::StatsOnly
        } else {
            Self::Interactive
        }
    }
}

pub struct Desktop {
    file: Mutex<SettingsFile>,
    pack_store: CharacterPackStore,
    selection_version: AtomicU64,
    request_seq: AtomicU64,
    pending_selection: Mutex<Option<CharacterActivationRequest>>,
    selection_fallback_reason: Mutex<Option<String>>,
    /// 对方窗口右键时记下「给谁的」，菜单据此只显示互动项。
    pet_menu_peer: Mutex<Option<String>>,
    exit_notify: std::sync::Arc<tokio::sync::Notify>,
    base_size: LogicalSize<f64>,
    settings_window: Mutex<()>,
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    visible: AtomicBool,
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    paused: AtomicBool,
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    click_through: AtomicBool,
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    pass_through_hover: Mutex<Option<JoinHandle<()>>>,
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    settings_focused: AtomicBool,
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    tray_items: OnceLock<TrayItems>,
    #[cfg(any(windows, target_os = "macos"))]
    pet_menu_window: Mutex<()>,
    #[cfg(any(windows, target_os = "macos"))]
    pet_menu_anchor: Mutex<Option<PetMenuAnchor>>,
    #[cfg(any(windows, target_os = "macos"))]
    pet_menu_layout_seq: AtomicU64,
    #[cfg(any(windows, target_os = "macos"))]
    pet_menu_expand_left: AtomicBool,
    #[cfg(any(windows, target_os = "macos"))]
    pet_menu_focused: AtomicBool,
    #[cfg(target_os = "linux")]
    context_menu: Mutex<Option<ContextMenu>>,
    #[cfg(windows)]
    always_on_top: AtomicBool,
    #[cfg(windows)]
    pending_suspend: Mutex<Option<JoinHandle<()>>>,
    #[cfg(windows)]
    pending_topmost_recheck: Mutex<Option<JoinHandle<()>>>,
}

// The saved position refers to the original 600 × 500 stage, below the
// transparent space reserved for headphones and floating music notes.
const SCENE_TOP: f64 = 50.0;
const STAGE_HEIGHT: f64 = 500.0;

fn top_pixels(height: i32) -> i32 {
    (f64::from(height) * SCENE_TOP / (STAGE_HEIGHT + SCENE_TOP)).round() as i32
}

#[cfg(target_os = "macos")]
fn top_logical(height: f64) -> f64 {
    height * SCENE_TOP / (STAGE_HEIGHT + SCENE_TOP)
}

#[tauri::command]
pub fn register_pet_actions(app: AppHandle, catalog: State<'_, ActionCatalog>, actions: Vec<PetAction>) {
    catalog.replace(actions);
    crate::net::publish_actions(&app);
    #[cfg(target_os = "linux")]
    if let Err(err) = rebuild_linux_context_menu(&app, &app.state::<Desktop>()) {
        eprintln!("failed to refresh AI actions: {err}");
    }
}

impl Desktop {
    fn size(&self, scale: u16) -> LogicalSize<f64> {
        let factor = f64::from(scale) / 100.0;
        LogicalSize::new(
            self.base_size.width * factor,
            self.base_size.height * factor * (1.0 + SCENE_TOP / STAGE_HEIGHT),
        )
    }

    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    pub(crate) fn input_mode(&self) -> InputMode {
        InputMode::resolve(
            self.visible.load(Ordering::Relaxed),
            self.paused.load(Ordering::Relaxed),
            self.settings_focused.load(Ordering::Relaxed),
        )
    }

    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    pub fn input_enabled(&self) -> bool {
        self.input_mode() == InputMode::Interactive
    }

    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    fn pass_through_active(&self) -> bool {
        self.click_through.load(Ordering::Relaxed) && self.visible.load(Ordering::Relaxed)
    }

    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    fn input_enabled(&self) -> bool {
        true
    }

    pub fn update_mode(&self) -> UpdateMode {
        self.file.lock().unwrap().saved.preferences.update_mode
    }

    pub fn ignored_update_version(&self) -> Option<String> {
        self.file.lock().unwrap().saved.ignored_update_version.clone()
    }

    pub fn set_ignored_update_version(&self, version: Option<String>) -> Result<(), String> {
        let mut file = self.file.lock().unwrap();
        let previous = file.saved.ignored_update_version.clone();
        if previous == version {
            return Ok(());
        }
        file.saved.ignored_update_version = version;
        if let Some(task) = file.pending_save.take() {
            task.abort();
        }
        if let Err(error) = file.save() {
            file.saved.ignored_update_version = previous;
            return Err(error.to_string());
        }
        Ok(())
    }

    pub fn current_character(&self) -> Character {
        self.file.lock().unwrap().saved.preferences.character
    }

    /// 当前角色选择（可能是外部角色包）。
    pub fn current_selection(&self) -> CharacterSelection {
        let file = self.file.lock().unwrap();
        effective_saved_selection(&file.saved)
    }

    /// 当前键盘配列，转成协议里的字符串（"87" / "98" / "104" / "108"）。
    pub fn keyboard_layout(&self) -> String {
        match self.file.lock().unwrap().saved.preferences.keyboard_layout {
            KeyboardLayout::Layout87 => "87".to_owned(),
            KeyboardLayout::Layout98 => "98".to_owned(),
            KeyboardLayout::Layout104 => "104".to_owned(),
            KeyboardLayout::Layout108 => "108".to_owned(),
        }
    }

    /// 当前帽子 ID，转成协议里的字符串。
    pub fn hat(&self) -> String {
        self.file
            .lock()
            .unwrap()
            .saved
            .preferences
            .effective_hat()
            .as_str()
            .to_owned()
    }

    /// 客户端偏好快照：随 state 上报给中继工作台展示（中继只做字段白名单裁剪）。
    pub fn preferences_json(&self) -> Option<serde_json::Value> {
        let file = self.file.lock().unwrap();
        serde_json::to_value(&file.saved.preferences).ok()
    }

    /// 当前耳机佩戴偏好（是否戴上 + 配色 + 型号），给陪伴协议当初始值。
    /// 实际可见状态（待机/退场时会先摘下）由主窗耳机状态机通过
    /// `set_companion_headphones` 上报，这里只在前端还没上报时兜底。
    pub fn headphones(&self) -> (bool, String, String) {
        let file = self.file.lock().unwrap();
        headphone_preference(&file.saved.preferences)
    }

    /// 给对方窗口建窗用：宽高（按本机缩放）、置顶、桌宠当前是否可见。
    pub(crate) fn peer_window_setup(&self) -> (f64, f64, bool, bool) {
        let file = self.file.lock().unwrap();
        let prefs = &file.saved.preferences;
        let size = self.size(prefs.scale);
        (size.width, size.height, prefs.always_on_top, pet_visible(self))
    }
}

#[cfg(target_os = "linux")]
fn switch_character_label(character: Character) -> &'static str {
    match character {
        Character::一二 => "让布布交班",
        Character::布布 => "让一二交班",
    }
}

#[cfg(target_os = "linux")]
fn exclusive_interact_label(character: Character) -> &'static str {
    match character {
        Character::一二 => "补妆",
        Character::布布 => "抠鼻屎",
    }
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
fn click_through_label(enabled: bool) -> &'static str {
    if enabled {
        "关闭鼠标穿透"
    } else {
        "开启鼠标穿透"
    }
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct PassThroughCursor {
    x: f64,
    y: f64,
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutostartState {
    pub enabled: bool,
    #[cfg(windows)]
    pub game_mode: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PetSettings {
    app_version: String,
    scene_top: f64,
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    music_available: bool,
    preferences: Preferences,
    character_selection: CharacterSelection,
    selection_version: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    selection_fallback_reason: Option<String>,
    input_enabled: bool,
    autostart: bool,
    #[cfg(windows)]
    autostart_game_mode: bool,
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    pass_through_cursor: Option<PassThroughCursor>,
    #[cfg(windows)]
    game_mode: bool,
    #[cfg(target_os = "macos")]
    low_power_mode: bool,
    #[cfg(target_os = "macos")]
    macos_input: InputStatus,
    #[cfg(target_os = "macos")]
    over_fullscreen: bool,
    #[cfg(target_os = "linux")]
    linux_input: crate::pet_input::linux::InputStatus,
}

#[tauri::command]
pub fn get_pet_settings(app: AppHandle, desktop: State<'_, Desktop>) -> PetSettings {
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    let pass_through_cursor = app
        .get_webview_window("main")
        .and_then(|window| current_pass_through_cursor(&window, &desktop));
    #[cfg(windows)]
    let autostart_state = crate::windows_autostart::current_state();
    #[cfg(target_os = "macos")]
    let macos_input = {
        let paused = desktop.file.lock().unwrap().saved.macos_input_paused;
        macos::sync(&app, paused)
    };
    #[cfg(target_os = "macos")]
    let over_fullscreen = desktop.file.lock().unwrap().saved.macos_over_fullscreen;
    let (preferences, character_selection, selection_version) = {
        let file = desktop.file.lock().unwrap();
        let sel = effective_saved_selection(&file.saved);
        (file.saved.preferences.clone(), sel, desktop.selection_version.load(Ordering::Relaxed))
    };
    let selection_fallback_reason = desktop.selection_fallback_reason.lock().unwrap().clone();
    PetSettings {
        app_version: app.package_info().version.to_string(),
        scene_top: SCENE_TOP,
        #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
        music_available: crate::music::supported(),
        preferences,
        character_selection,
        selection_version,
        selection_fallback_reason,
        input_enabled: desktop.input_enabled(),
        #[cfg(windows)]
        autostart: autostart_state.enabled,
        #[cfg(not(windows))]
        autostart: app.autolaunch().is_enabled().unwrap_or(false),
        #[cfg(windows)]
        autostart_game_mode: autostart_state.game_mode,
        #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
        pass_through_cursor,
        #[cfg(windows)]
        game_mode: crate::game_mode::is_elevated(),
        #[cfg(target_os = "macos")]
        low_power_mode: crate::dock_menu::low_power_mode(),
        #[cfg(target_os = "macos")]
        macos_input,
        #[cfg(target_os = "macos")]
        over_fullscreen,
        #[cfg(target_os = "linux")]
        linux_input: app
            .try_state::<crate::pet_input::linux::PetInput>()
            .map(|input| input.status())
            .unwrap_or(crate::pet_input::linux::InputStatus::Unavailable),
    }
}

#[tauri::command]
pub async fn set_autostart(
    window: WebviewWindow,
    enabled: bool,
    game_mode: bool,
) -> Result<AutostartState, String> {
    if window.label() != "settings" {
        return Err("请从桌宠设置调整开机自启动。".into());
    }
    #[cfg(windows)]
    {
        static UPDATING: AtomicBool = AtomicBool::new(false);
        if UPDATING.swap(true, Ordering::Relaxed) {
            return Err("正在更新开机自启动设置，请稍候。".into());
        }
        struct ResetGuard;
        impl Drop for ResetGuard {
            fn drop(&mut self) {
                UPDATING.store(false, Ordering::Relaxed);
            }
        }
        let _guard = ResetGuard;
        let owner = window.hwnd().unwrap_or_default().0 as isize;
        let state = async_runtime::spawn_blocking(move || {
            crate::windows_autostart::apply(
                windows::Win32::Foundation::HWND(owner as *mut _),
                enabled,
                game_mode,
            )
        })
        .await
        .map_err(|error| format!("无法更新开机自启动：{error}"))??;
        Ok(AutostartState {
            enabled: state.enabled,
            game_mode: state.game_mode,
        })
    }
    #[cfg(not(windows))]
    {
        let _ = game_mode;
        let manager = window.app_handle().autolaunch();
        let result = if enabled {
            manager.enable()
        } else {
            manager.disable()
        };
        result.map_err(|error| error.to_string())?;
        Ok(AutostartState {
            enabled: manager.is_enabled().unwrap_or(enabled),
        })
    }
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub fn set_macos_input(
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    enabled: bool,
) -> Result<InputStatus, String> {
    if window.label() != "settings" {
        return Err("请从桌宠设置调整键鼠同步".into());
    }
    let app = window.app_handle();
    let paused = !enabled;
    {
        let mut file = desktop.file.lock().unwrap();
        let previous = file.saved.macos_input_paused;
        if previous != paused {
            file.saved.macos_input_paused = paused;
            if let Err(error) = file.save() {
                file.saved.macos_input_paused = previous;
                return Err(error.to_string());
            }
            if let Some(task) = file.pending_save.take() {
                task.abort();
            }
        }
    }
    if enabled {
        macos::request_permission();
    }
    Ok(macos::sync(app, paused))
}

fn save_and_emit_preferences(
    app: &AppHandle,
    mut file: std::sync::MutexGuard<'_, SettingsFile>,
    rollback: impl FnOnce(&mut Preferences),
) -> Result<(), String> {
    if let Err(error) = file.save() {
        rollback(&mut file.saved.preferences);
        return Err(error.to_string());
    }
    if let Some(task) = file.pending_save.take() {
        task.abort();
    }
    let preferences = file.saved.preferences.clone();
    drop(file);
    app.emit("pet-preferences", preferences)
        .map_err(|error| error.to_string())?;
    crate::net::broadcast_state(app);
    Ok(())
}

#[tauri::command]
pub fn set_pet_preference(
    app: AppHandle,
    desktop: State<'_, Desktop>,
    change: PreferenceChange,
) -> Result<(), String> {
    let window = app.get_webview_window("main").ok_or("找不到桌宠窗口")?;
    match change {
        PreferenceChange::Character(value) => {
            return dispatch_character_activation(&app, &desktop, value.to_selection())
                .map(|_| ())
                .map_err(|err| err.message);
        }
        PreferenceChange::Scale(scale) => {
            if !SCALE_RANGE.contains(&scale) {
                return Err("不支持这个尺寸".into());
            }
            if scale == desktop.file.lock().unwrap().saved.preferences.scale {
                return Ok(());
            }
            resize_window(&window, desktop.size(scale)).map_err(|error| error.to_string())?;
            // 对方窗口的尺寸也是本机设置：主窗变了，旁边的也要跟着变。
            crate::peer_windows::relayout_peers(&app);
            // 窗口尺寸变更在部分平台上是异步生效的，立刻重排可能还读到旧尺寸，补一次。
            let app_later = app.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(80)).await;
                crate::peer_windows::relayout_peers(&app_later);
            });
        }
        PreferenceChange::AlwaysOnTop(value) => {
            window
                .set_always_on_top(value)
                .map_err(|error| error.to_string())?;
            crate::peer_windows::set_peers_always_on_top(&app, value);
            #[cfg(windows)]
            {
                desktop.always_on_top.store(value, Ordering::Relaxed);
                if value {
                    windows_topmost::reset_retry_state();
                } else {
                    windows_topmost::cancel_pending_recheck(&desktop);
                }
                windows_topmost::ensure_tool_window_style(&window);
            }
        }
        #[cfg(target_os = "macos")]
        PreferenceChange::OverFullscreen(enabled) => {
            set_over_fullscreen(&app, enabled).map_err(|error| error.to_string())?;
            if let Some(settings) = app.get_webview_window("settings") {
                let _ = settings.set_focus();
            }
        }
        _ => {}
    }
    let mut file = desktop.file.lock().unwrap();
    match change {
        PreferenceChange::Character(_) => unreachable!(),
        PreferenceChange::Scale(value) => file.saved.preferences.scale = value,
        PreferenceChange::Opacity(value) => {
            if !OPACITY_RANGE.contains(&value) {
                return Err("透明度需在 10% 到 100% 之间".into());
            }
            if file.saved.preferences.opacity == value {
                return Ok(());
            }
            file.saved.preferences.opacity = value;
        }
        PreferenceChange::AlwaysOnTop(value) => file.saved.preferences.always_on_top = value,
        PreferenceChange::KeyProjection(value) => file.saved.preferences.key_projection = value,
        #[cfg(windows)]
        PreferenceChange::PowerSaving(value) => {
            let previous = file.saved.preferences.power_saving;
            if value == previous {
                return Ok(());
            }
            file.saved.preferences.power_saving = value;
            return save_and_emit_preferences(&app, file, |prefs| prefs.power_saving = previous);
        }
        PreferenceChange::Accessory(ref update) => {
            let selection = effective_saved_selection(&file.saved);
            let key = accessory_storage_key(&selection, &update.accessory_id);
            let entry = file.saved.preferences.accessories.entry(key).or_default();
            entry.enabled = update.enabled;
            if let Some(model) = update.model.as_ref().filter(|s| !s.is_empty()) {
                entry.model = Some(model.clone());
            }
            if let Some(variant) = update.variant.as_ref().filter(|s| !s.is_empty()) {
                entry.variant = Some(variant.clone());
            }
            let hat = (selection.is_builtin() && update.accessory_id == BUILTIN_HAT_ID)
                .then(|| builtin_hat_from_accessory(entry));
            if selection.is_builtin() && update.accessory_id == BUILTIN_AIRPODS_MAX_ID {
                file.saved.preferences.headphones = update.enabled;
            }
            if let Some(hat) = hat {
                file.saved.preferences.hat = hat;
            }
        }
        PreferenceChange::DevicesFacePet(value) => file.saved.preferences.devices_face_pet = value,
        PreferenceChange::KeyboardLayout(value) => file.saved.preferences.keyboard_layout = value,
        PreferenceChange::UpdateMode(value) => file.saved.preferences.update_mode = value,
        PreferenceChange::Hat(value) => {
            set_builtin_hat_accessory(&mut file.saved.preferences, value);
        }
        PreferenceChange::RestReminder(value) => {
            if value.minutes == 0 {
                return Err("提醒间隔至少为 1 分钟".into());
            }
            let previous = file.saved.preferences.rest_reminder;
            if value == previous {
                return Ok(());
            }
            file.saved.preferences.rest_reminder = value;
            return save_and_emit_preferences(&app, file, |prefs| prefs.rest_reminder = previous);
        }
        #[cfg(target_os = "macos")]
        PreferenceChange::OverFullscreen(value) => file.saved.macos_over_fullscreen = value,
    }
    let preferences = file.saved.preferences.clone();
    let saved = if matches!(change, PreferenceChange::Scale(_) | PreferenceChange::Opacity(_)) {
        schedule_settings_save(&app, &mut file);
        Ok(())
    } else {
        if let Some(task) = file.pending_save.take() {
            task.abort();
        }
        file.save()
    };
    drop(file);
    if matches!(
        change,
        PreferenceChange::Opacity(_)
            | PreferenceChange::KeyProjection(_)
            | PreferenceChange::Accessory(_)
            | PreferenceChange::DevicesFacePet(_)
            | PreferenceChange::KeyboardLayout(_)
            | PreferenceChange::Hat(_)
    ) {
        let preferences_json = serde_json::to_value(&preferences).unwrap_or_default();
        app.emit("pet-preferences", preferences)
            .map_err(|error| error.to_string())?;
        crate::net::broadcast_peer_prefs(&app, preferences_json);
    }
    let result = saved.map_err(|error| error.to_string());
    // 偏好变化后把最新 state（含 preferences）广播给中继工作台。
    if result.is_ok() {
        crate::net::broadcast_state(&app);
    }
    result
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
struct ActiveMenuMetadata {
    selection: CharacterSelection,
    selection_version: u64,
    is_builtin: bool,
    theme: &'static str,
    partner_selection: CharacterSelection,
    switch_label: String,
    menu_actions: Vec<MenuActionSummary>,
}

fn current_active_selection(desktop: &Desktop) -> CharacterSelection {
    let file = desktop.file.lock().unwrap();
    effective_saved_selection(&file.saved)
}

fn exit_animation_timeout_ms(
    selection: &CharacterSelection,
    store: &CharacterPackStore,
) -> Option<u64> {
    if selection.is_builtin() {
        // 切换型号时，偏好已写入新型号，画面可能仍在摘旧耳机。
        // 按最长的 EarPods 摘下动作（3333 ms）留出余量，正常退出由前端完成事件立即结束。
        return Some(2850 + 3650);
    }
    if !selection_has_exit_animation(selection, store) {
        return None;
    }
    let loaded = store.load_pack_data(&selection.pack_id).ok()?;
    let members = loaded.manifest.get("members")?.as_array()?;
    let member = members
        .iter()
        .find(|m| m.get("id").and_then(serde_json::Value::as_str) == Some(selection.member_id.as_str()))?;
    let actions = member.get("actions")?.as_array()?;
    let exit_action = actions.iter().find(|a| {
        a.get("triggers")
            .and_then(serde_json::Value::as_array)
            .map(|ts| ts.iter().any(|t| t.get("type").and_then(serde_json::Value::as_str) == Some("exit")))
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
                if let Some(last_t) = kfs.last().and_then(|k| k.as_array()).and_then(|p| p.first()).and_then(serde_json::Value::as_f64) {
                    if last_t > dur_ms {
                        dur_ms = last_t;
                    }
                }
            }
        }
    } else if let Some(kfs) = behavior.get("keyframes").and_then(serde_json::Value::as_array) {
        if let Some(last_t) = kfs.last().and_then(|k| k.as_array()).and_then(|p| p.first()).and_then(serde_json::Value::as_f64) {
            if last_t > dur_ms {
                dur_ms = last_t;
            }
        }
    }
    let total = if dur_ms > 0.0 {
        (dur_ms.ceil() as u64).saturating_add(150).clamp(300, 10_150)
    } else {
        2850
    };
    Some(total)
}

fn selection_has_exit_animation(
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

fn resolve_active_menu_metadata(desktop: &Desktop) -> ActiveMenuMetadata {
    let selection = current_active_selection(desktop);
    let selection_version = desktop.selection_version.load(Ordering::Relaxed);
    if let Some(legacy) = Character::from_selection(&selection) {
        let partner = legacy.other();
        let exclusive = match legacy {
            Character::一二 => MenuActionSummary {
                id: "makeup".into(),
                label: "补妆".into(),
            },
            Character::布布 => MenuActionSummary {
                id: "nosePick".into(),
                label: "抠鼻屎".into(),
            },
        };
        return ActiveMenuMetadata {
            selection,
            selection_version,
            is_builtin: true,
            theme: if legacy == Character::布布 { "cool" } else { "warm" },
            partner_selection: partner.to_selection(),
            switch_label: match partner {
                Character::一二 => "让一二交班".into(),
                Character::布布 => "让布布交班".into(),
            },
            menu_actions: vec![
                MenuActionSummary { id: "noodle".into(), label: "吃泡面".into() },
                MenuActionSummary { id: "drumstick".into(), label: "吃鸡腿".into() },
                MenuActionSummary { id: "cookie".into(), label: "吃饼干".into() },
                MenuActionSummary { id: "tea".into(), label: "喝热茶".into() },
                MenuActionSummary { id: "boba".into(), label: "喝珍珠奶茶".into() },
                MenuActionSummary { id: "cola".into(), label: "喝可乐".into() },
                MenuActionSummary { id: "headStack".into(), label: "叠叠乐".into() },
                MenuActionSummary { id: "cheekRub".into(), label: "揉脸".into() },
                MenuActionSummary { id: "stretch".into(), label: "伸懒腰".into() },
                MenuActionSummary { id: "whistle".into(), label: "吹口哨".into() },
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

    // Fallback metadata if external pack disappeared mid-session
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

fn dispatch_character_activation(
    app: &AppHandle,
    desktop: &Desktop,
    selection: CharacterSelection,
) -> Result<CharacterActivationResponse, PackError> {
    validate_selection_target(&desktop.pack_store, &selection)?;
    // Serialize issuance with the final stale check and settings write.
    let guard = desktop.file.lock().unwrap();
    let mut pending = desktop.pending_selection.lock().unwrap();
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
        return Ok(CharacterActivationResponse {
            status: "deferred",
            selection,
            request_seq,
        });
    }

    *pending = None;
    drop(pending);
    drop(guard);
    if let Some(main_window) = app.get_webview_window("main") {
        let _ = main_window.emit("pet-activate-selection", payload);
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
            format!("Window \"{}\" is not permitted to invoke this command", window.label()),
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
    async_runtime::spawn_blocking(picker::pick_ybpack_file)
        .await
        .map_err(|err| PackError::single("ERR_PICKER_FAILED", "dialog", err.to_string()))?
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
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    pack_id: String,
) -> Result<(), PackError> {
    require_window_label(&window, &["settings"])?;
    let active = current_active_selection(&desktop);
    desktop.pack_store.uninstall_pack(&pack_id, &active)?;
    let mut pending = desktop.pending_selection.lock().unwrap();
    if pending.as_ref().is_some_and(|req| req.selection.pack_id == pack_id) {
        *pending = None;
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

#[tauri::command]
pub fn set_character_selection(
    app: AppHandle,
    window: WebviewWindow,
    desktop: State<'_, Desktop>,
    selection: CharacterSelection,
    request_seq: u64,
) -> Result<CharacterSelectionSnapshot, PackError> {
    require_window_label(&window, &["main"])?;
    validate_selection_target(&desktop.pack_store, &selection)?;

    let mut file = desktop.file.lock().unwrap();
    if request_seq == 0 || request_seq != desktop.request_seq.load(Ordering::Relaxed) {
        return Err(PackError::single("ERR_STALE_REQUEST", "requestSeq", "Selection superseded"));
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
        return Err(PackError::single(
            "ERR_SETTINGS_SAVE_FAILED",
            "desktop.json",
            err.to_string(),
        ));
    }
    let version = desktop.selection_version.fetch_add(1, Ordering::Relaxed) + 1;
    drop(file);
    *desktop.selection_fallback_reason.lock().unwrap() = None;
    #[cfg(target_os = "linux")]
    let _ = rebuild_linux_context_menu(&app, &desktop);
    let snapshot = CharacterSelectionSnapshot { selection, version, request_seq };
    let _ = app.emit("pet-character-selection", snapshot.clone());
    // 换角色（包括外部角色包）要立刻广播给房间里的对端。
    crate::net::broadcast_state(&app);
    Ok(snapshot)
}

#[tauri::command]
pub fn start_pet_dragging(window: WebviewWindow) -> Result<(), String> {
    // 对方窗口也能拖：整组一起走，拖哪个都一样。
    let label = window.label().to_owned();
    if label != "main" && !label.starts_with("peer-") {
        return Ok(());
    }
    // 陪伴模式先试整组拖拽（主窗 + 对方窗口一起走）。不用系统的模态拖拽：
    // 它会霸占消息循环，对方窗口的 set_position 排队到松手才执行，
    // 看起来就是「主窗动、别人不动」。读不到光标位置时退回下面的单窗拖拽。
    #[cfg(any(windows, target_os = "macos"))]
    if crate::group_drag::begin_group_drag(&window) {
        return Ok(());
    }
    #[cfg(windows)]
    {
        use windows::Win32::{
            Foundation::{HWND, LPARAM, POINT, WPARAM},
            UI::{
                Input::KeyboardAndMouse::{
                    GetAsyncKeyState, ReleaseCapture, VK_LBUTTON, VK_RBUTTON,
                },
                WindowsAndMessaging::{
                    GetCursorPos, GetSystemMetrics, PostMessageW, HTCAPTION, SM_SWAPBUTTON,
                    WM_NCLBUTTONDOWN,
                },
            },
        };
        let hwnd = window.hwnd().map_err(|error| error.to_string())?.0 as isize;
        // Bypass tao's `window_state.dragging` lock, which never clears if a quick click
        // never triggers WM_EXITSIZEMOVE, and pass packed cursor coordinates in LPARAM.
        window
            .run_on_main_thread(move || unsafe {
                let primary_button = if GetSystemMetrics(SM_SWAPBUTTON) != 0 {
                    VK_RBUTTON
                } else {
                    VK_LBUTTON
                };
                if GetAsyncKeyState(i32::from(primary_button.0)) >= 0 {
                    return;
                }
                let mut pos = POINT::default();
                let _ = GetCursorPos(&mut pos);
                let lparam = LPARAM(
                    ((pos.x as u16 as usize) | ((pos.y as u16 as usize) << 16)) as isize,
                );
                let _ = ReleaseCapture();
                let _ = PostMessageW(
                    Some(HWND(hwnd as *mut _)),
                    WM_NCLBUTTONDOWN,
                    WPARAM(HTCAPTION as usize),
                    lparam,
                );
            })
            .map_err(|error| error.to_string())
    }
    #[cfg(not(windows))]
    {
        window.start_dragging().map_err(|error| error.to_string())
    }
}

#[tauri::command]
pub async fn open_pet_settings(app: AppHandle) -> Result<(), String> {
    async_runtime::spawn_blocking(move || show_settings(&app))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
}

fn show_settings(app: &AppHandle) -> tauri::Result<()> {
    let desktop = app.state::<Desktop>();
    let _opening = desktop.settings_window.lock().unwrap();
    if let Some(window) = app.get_webview_window("settings") {
        window.unminimize()?;
        window.show()?;
        return window.set_focus();
    }

    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "settings")
        .expect("desktop settings window is configured");
    let builder = WebviewWindowBuilder::from_config(app, config)?;
    #[cfg(target_os = "macos")]
    let builder = builder.inner_size(config.width, MACOS_SETTINGS_HEIGHT);
    #[cfg(windows)]
    let builder = {
        let tray = app
            .tray_by_id("pet-tray")
            .expect("Windows tray is configured");
        // Set the owner at creation so the shell never sees an independent taskbar window.
        builder.owner_raw(tray_owner(&tray)?)
    };
    let window = builder.build()?;
    #[cfg(target_os = "macos")]
    if desktop.file.lock().unwrap().saved.macos_over_fullscreen {
        crate::dock_menu::set_overlay(&window, true)?;
    }
    window.show()?;
    window.set_focus()
}

#[cfg(windows)]
fn clear_window_border(window: &WebviewWindow) {
    if let Ok(hwnd) = window.hwnd() {
        use windows::Win32::Graphics::Dwm::{
            DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE,
        };
        let color = DWMWA_COLOR_NONE;
        // Windows 11 can draw a DWM border even on an undecorated window.
        // Older versions ignore this attribute.
        let _ = unsafe {
            DwmSetWindowAttribute(
                hwnd,
                DWMWA_BORDER_COLOR,
                std::ptr::from_ref(&color).cast(),
                std::mem::size_of_val(&color) as u32,
            )
        };
    }
}

#[cfg(windows)]
fn tray_owner(tray: &TrayIcon) -> tauri::Result<windows::Win32::Foundation::HWND> {
    let owner = tray.with_inner_tray_icon(|icon| icon.window_handle() as usize)?;
    Ok(windows::Win32::Foundation::HWND(owner as *mut _))
}

#[cfg(target_os = "macos")]
fn set_over_fullscreen(app: &AppHandle, enabled: bool) -> tauri::Result<()> {
    app.set_activation_policy(if enabled {
        tauri::ActivationPolicy::Accessory
    } else {
        tauri::ActivationPolicy::Regular
    })?;
    for label in ["main", "pet-menu", "settings"] {
        if let Some(window) = app.get_webview_window(label) {
            crate::dock_menu::set_overlay(&window, enabled)?;
        }
    }
    Ok(())
}

#[cfg(target_os = "macos")]
pub fn with_launch_policy(mut app: App) -> App {
    let over_fullscreen = app.path().app_config_dir().is_ok_and(|directory| {
        SettingsFile::load(directory.join("desktop.json"))
            .saved
            .macos_over_fullscreen
    });
    if over_fullscreen {
        app.set_activation_policy(tauri::ActivationPolicy::Accessory);
    }
    app
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
pub fn set_settings_focus(app: &AppHandle, focused: bool) {
    let desktop = app.state::<Desktop>();
    if desktop.settings_focused.swap(focused, Ordering::Relaxed) != focused {
        let _ = app.emit_to("main", "pet-input-enabled", desktop.input_enabled());
    }
}

pub fn setup(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    let mut config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "main")
        .expect("desktop pet window is configured")
        .clone();
    let mut file = SettingsFile::load(app.path().app_config_dir()?.join("desktop.json"));
    let pack_store = CharacterPackStore::new(app.path().app_data_dir()?.join("character-packs"));
    let resolution = resolve_saved_selection(&mut file.saved, &pack_store);
    if resolution.repaired {
        if let Err(err) = file.save() {
            eprintln!("failed to save repaired character selection: {err}");
        }
    }
    let initial = file.saved.preferences.clone();
    let position = file.saved.position;
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    let click_through = file.saved.click_through;
    #[cfg(target_os = "macos")]
    let macos_input_paused = file.saved.macos_input_paused;
    #[cfg(target_os = "macos")]
    let macos_over_fullscreen = file.saved.macos_over_fullscreen;
    app.manage(Desktop {
        file: Mutex::new(file),
        pack_store,
        selection_version: AtomicU64::new(1),
        request_seq: AtomicU64::new(0),
        pending_selection: Mutex::new(None),
        selection_fallback_reason: Mutex::new(resolution.fallback_reason),
        pet_menu_peer: Mutex::new(None),
        exit_notify: std::sync::Arc::new(tokio::sync::Notify::new()),
        base_size: LogicalSize::new(config.width, config.height),
        settings_window: Mutex::new(()),
        #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
        visible: AtomicBool::new(true),
        #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
        paused: AtomicBool::new(false),
        #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
        click_through: AtomicBool::new(click_through),
        #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
        pass_through_hover: Mutex::new(None),
        #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
        settings_focused: AtomicBool::new(false),
        #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
        tray_items: OnceLock::new(),
        #[cfg(any(windows, target_os = "macos"))]
        pet_menu_window: Mutex::new(()),
        #[cfg(any(windows, target_os = "macos"))]
        pet_menu_anchor: Mutex::new(None),
        #[cfg(any(windows, target_os = "macos"))]
        pet_menu_layout_seq: AtomicU64::new(0),
        #[cfg(any(windows, target_os = "macos"))]
        pet_menu_expand_left: AtomicBool::new(false),
        #[cfg(any(windows, target_os = "macos"))]
        pet_menu_focused: AtomicBool::new(false),
        #[cfg(target_os = "linux")]
        context_menu: Mutex::new(None),
        #[cfg(windows)]
        always_on_top: AtomicBool::new(initial.always_on_top),
        #[cfg(windows)]
        pending_suspend: Mutex::new(None),
        #[cfg(windows)]
        pending_topmost_recheck: Mutex::new(None),
    });

    let size = app.state::<Desktop>().size(initial.scale);
    #[cfg(target_os = "linux")]
    {
        config.skip_taskbar = true;
    }
    #[cfg(windows)]
    {
        // Let tao's WM_GETMINMAXINFO handler override Windows' default SM_CXMINTRACK floor
        // so small pet scales (down to 25%) are never widened into a stretched aspect ratio.
        config.min_width = Some(1.0);
        config.min_height = Some(1.0);
    }
    config.width = size.width;
    config.height = size.height;
    config.always_on_top = initial.always_on_top;
    config.visible = false;
    #[cfg(windows)]
    let tray = app
        .tray_by_id("pet-tray")
        .expect("Windows tray is configured");
    #[cfg(windows)]
    let window = {
        const STAGE: &str = "create main window and WebView2";
        crate::game_mode::log_startup(STAGE, "begin");
        let window = WebviewWindowBuilder::from_config(app, &config)
            .and_then(WebviewWindowBuilder::build)
            .unwrap_or_else(|error| crate::game_mode::fail_startup(STAGE, &error));
        crate::game_mode::log_startup(STAGE, "ok");
        window
    };
    #[cfg(not(windows))]
    let window = {
        let builder = WebviewWindowBuilder::from_config(app, &config)?;
        #[cfg(target_os = "macos")]
        let builder = builder.visible_on_all_workspaces(true);
        builder.build()?
    };
    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::{BinExt, WidgetExt};

        // GTK falls back to 200×200 if the window's child requests no size.
        if let Some(content) = window.gtk_window()?.child() {
            content.set_size_request(1, 1);
        }
        crate::linux_presentation::install(&window, !crate::pet_input::linux::is_wayland())?;
    }
    #[cfg(windows)]
    clear_window_border(&window);
    #[cfg(target_os = "macos")]
    let result = restore_macos_position(&window, position, size);
    #[cfg(not(target_os = "macos"))]
    let result = match position.and_then(|p| reachable_position(&window, p, size)) {
        Some(at) => window.set_position(at),
        _ => reset_position(&window, size),
    };
    if let Err(error) = result {
        eprintln!("failed to restore pet position: {error}");
    }
    #[cfg(windows)]
    // CreateWindowExW fires its first WM_GETMINMAXINFO before tao attaches userdata,
    // clamping widths below SM_CXMINTRACK. Re-apply the target size now that min_width
    // and min_height are active and the window is on its target monitor.
    if let Err(error) = window.set_size(size) {
        eprintln!("failed to apply initial pet size: {error}");
    }
    #[cfg(windows)]
    setup_tray(app, &tray)?;
    #[cfg(target_os = "macos")]
    if let Some(tray) = app.tray_by_id("pet-tray") {
        setup_tray(app, &tray)?;
    }
    #[cfg(target_os = "linux")]
    {
        let tray = app.tray_by_id("pet-tray").expect("Linux tray is configured");
        setup_tray(app, &tray)?;
    }
    #[cfg(target_os = "linux")]
    setup_context_menu(app)?;
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    app.on_menu_event(handle_menu_event);
    #[cfg(target_os = "macos")]
    if macos_over_fullscreen {
        set_over_fullscreen(app.handle(), true)?;
    }
    #[cfg(target_os = "macos")]
    crate::dock_menu::install(app.handle(), &window);
    #[cfg(target_os = "linux")]
    app.manage(crate::pet_input::linux::PetInput::start(app.handle().clone()));
    window.show()?;
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    if click_through {
        if let Err(error) = window.set_ignore_cursor_events(true) {
            eprintln!("failed to restore click-through: {error}");
            let desktop = app.state::<Desktop>();
            desktop.click_through.store(false, Ordering::Relaxed);
            if let Some(items) = desktop.tray_items.get() {
                let _ = items.click_through.set_text(click_through_label(false));
            }
        } else {
            sync_pass_through_hover(app.handle());
        }
    }
    #[cfg(windows)]
    {
        // Both showing the window and restoring click-through can replace its extended style.
        windows_topmost::ensure_tool_window_style(&window);
        if initial.always_on_top {
            windows_topmost::reassert_topmost(&window);
        }
        windows_topmost::install(app.handle().clone());
    }
    #[cfg(windows)]
    match crate::pet_input::PetInput::start(app.handle().clone()) {
        Ok(input) => {
            app.manage(input);
        }
        Err(error) => eprintln!("failed to start Windows background input: {error}"),
    }
    #[cfg(target_os = "macos")]
    macos::sync(app.handle(), macos_input_paused);
    if let Ok(position) = window.outer_position() {
        remember_position(app.handle(), position);
    }
    // 陪伴模式要在 Desktop 状态建好之后才能起（net::setup 会读当前角色）。
    if let Err(error) = crate::net::setup(app.handle()) {
        eprintln!("failed to start companion mode: {error}");
    }
    crate::updater::schedule_startup_check(app.handle());
    Ok(())
}

#[cfg(target_os = "macos")]
fn visible_on_screen(
    saved: Position,
    size: LogicalSize<f64>,
    screen_scale: f64,
    origin: PhysicalPosition<i32>,
    area: tauri::PhysicalSize<u32>,
) -> Option<tauri::LogicalPosition<f64>> {
    // Older settings only have pixels. Interpret those on the candidate screen.
    let scale = saved
        .scale
        .filter(|s| s.is_finite() && *s > 0.0)
        .unwrap_or(screen_scale);
    let stage = PhysicalPosition::new(saved.x, saved.y).to_logical::<f64>(scale);
    let at = tauri::LogicalPosition::new(stage.x, stage.y - top_logical(size.height));
    let origin = origin.to_logical::<f64>(screen_scale);
    let area = area.to_logical::<f64>(screen_scale);
    let width = (at.x + size.width).min(origin.x + area.width) - at.x.max(origin.x);
    let height = (at.y + size.height).min(origin.y + area.height) - stage.y.max(origin.y);
    (width >= 50.0 && height >= 50.0).then_some(at)
}

#[cfg(target_os = "macos")]
fn reachable_macos_position(
    window: &WebviewWindow,
    saved: Position,
    size: LogicalSize<f64>,
) -> tauri::Result<Option<tauri::LogicalPosition<f64>>> {
    Ok(window.available_monitors()?.iter().find_map(|monitor| {
        let area = monitor.work_area();
        visible_on_screen(
            saved,
            size,
            monitor.scale_factor(),
            area.position,
            area.size,
        )
    }))
}

#[cfg(target_os = "macos")]
fn restore_macos_position(
    window: &WebviewWindow,
    saved: Option<Position>,
    size: LogicalSize<f64>,
) -> tauri::Result<()> {
    if let Some(position) = saved {
        if let Some(at) = reachable_macos_position(window, position, size)? {
            return window.set_position(at);
        }
    }
    reset_position(window, size)
}

#[cfg(target_os = "macos")]
pub fn screens_changed(app: &AppHandle) -> tauri::Result<()> {
    let Some(window) = app.get_webview_window("main") else {
        return Ok(());
    };
    // AppKit may have already moved the window. Only rescue an unreachable pet.
    let at = window.outer_position()?;
    let scale = window.scale_factor()?;
    let outer = window.outer_size()?;
    let size = outer.to_logical::<f64>(scale);
    let current = Position {
        x: at.x,
        y: at.y.saturating_add(top_pixels(outer.height as i32)),
        scale: Some(scale),
    };
    if reachable_macos_position(&window, current, size)?.is_none() {
        reset_position(&window, size)?;
    }
    remember_position(app, window.outer_position()?);
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn reachable_position(
    window: &WebviewWindow,
    position: Position,
    size: LogicalSize<f64>,
) -> Option<PhysicalPosition<i32>> {
    window.available_monitors().ok()?.iter().find_map(|monitor| {
        let area = monitor.work_area();
        let size = size.to_physical::<i32>(monitor.scale_factor());
        let y = position.y.saturating_sub(top_pixels(size.height));
        let margin = (50.0 * monitor.scale_factor()).round() as i32;
        let visible_width = position
            .x
            .saturating_add(size.width)
            .min(area.position.x + area.size.width as i32)
            .saturating_sub(position.x.max(area.position.x));
        let visible_height = y
            .saturating_add(size.height)
            .min(area.position.y + area.size.height as i32)
            .saturating_sub(position.y.max(area.position.y));
        (visible_width >= margin && visible_height >= margin)
            .then_some(PhysicalPosition::new(position.x, y))
    })
}

fn reset_position(window: &WebviewWindow, size: LogicalSize<f64>) -> tauri::Result<()> {
    let monitor = window
        .primary_monitor()?
        .or_else(|| window.current_monitor().ok().flatten());
    if let Some(monitor) = monitor {
        let target = bottom_right(&monitor, size);
        #[cfg(target_os = "macos")]
        let target = target.to_logical::<f64>(monitor.scale_factor());
        window.set_position(target)?;
    }
    Ok(())
}

fn resize_window(window: &WebviewWindow, size: LogicalSize<f64>) -> tauri::Result<()> {
    #[cfg(any(windows, target_os = "linux"))]
    let old_padding = top_pixels(window.inner_size()?.height as i32);
    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::GtkWindowExt;

        let handle = window.clone();
        window.run_on_main_thread(move || match handle.gtk_window() {
            Ok(native) => {
                // GTK uses the default size as a floor for non-resizable windows.
                let width = size.width.round() as i32;
                let height = size.height.round() as i32;
                native.set_default_size(width, height);
                native.resize(width, height);
            }
            Err(error) => eprintln!("failed to resize the GTK pet window: {error}"),
        })?;
    }
    #[cfg(not(target_os = "linux"))]
    window.set_size(size)?;
    if let (Ok(Some(monitor)), Ok(position)) = (window.current_monitor(), window.outer_position()) {
        let area = monitor.work_area();
        let size = size.to_physical::<i32>(monitor.scale_factor());
        // AppKit's `-[NSWindow setContentSize:]` already anchors the bottom edge of
        // the window; Windows and GTK anchor the top-left corner and shift by padding.
        #[cfg(any(windows, target_os = "linux"))]
        let y = position.y.saturating_add(old_padding - top_pixels(size.height));
        #[cfg(not(any(windows, target_os = "linux")))]
        let y = position.y;
        let target = PhysicalPosition::new(
            position.x.clamp(
                area.position.x,
                area.position.x + (area.size.width as i32 - size.width).max(0),
            ),
            y.clamp(
                area.position.y,
                area.position.y + (area.size.height as i32 - size.height).max(0),
            ),
        );
        if target != position {
            if let Err(error) = window.set_position(target) {
                eprintln!("failed to keep resized pet on screen: {error}");
            }
        }
    }
    Ok(())
}

fn bottom_right(monitor: &Monitor, size: LogicalSize<f64>) -> PhysicalPosition<i32> {
    let area = monitor.work_area();
    let size = size.to_physical::<i32>(monitor.scale_factor());
    let margin = (16.0 * monitor.scale_factor()).round() as i32;
    PhysicalPosition::new(
        area.position.x + (area.size.width as i32 - size.width - margin).max(0),
        area.position.y + (area.size.height as i32 - size.height - margin).max(0),
    )
}

pub fn remember_position(app: &AppHandle, at: PhysicalPosition<i32>) {
    let Some(desktop) = app.try_state::<Desktop>() else {
        return;
    };
    let Some(size) = app
        .get_webview_window("main")
        .and_then(|w| w.inner_size().ok())
    else {
        return;
    };
    let position = Position {
        x: at.x,
        y: at.y.saturating_add(top_pixels(size.height as i32)),
        #[cfg(target_os = "macos")]
        scale: app
            .get_webview_window("main")
            .and_then(|window| window.scale_factor().ok()),
    };
    let mut file = desktop.file.lock().unwrap();
    if file.saved.position == Some(position) {
        return;
    }
    file.saved.position = Some(position);
    schedule_settings_save(app, &mut file);
}

fn schedule_settings_save(app: &AppHandle, file: &mut SettingsFile) {
    if let Some(task) = file.pending_save.take() {
        task.abort();
    }
    let app = app.clone();
    file.pending_save = Some(async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(250)).await;
        flush_settings(&app);
    }));
}

#[cfg(target_os = "macos")]
pub fn pet_needs_recovery(app: &AppHandle) -> bool {
    app.try_state::<Desktop>().is_some_and(|desktop| {
        !desktop.visible.load(Ordering::Relaxed) || desktop.click_through.load(Ordering::Relaxed)
    })
}

/// 强制更新期间隐藏桌宠主窗（同步 visible 状态、对方窗口与托盘文案）。
/// 更新安装完成后应用重启，主窗按正常启动流程恢复显示。
pub fn hide_pet_for_forced_update(app: &AppHandle) {
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    if let (Some(window), Some(desktop)) = (
        app.get_webview_window("main"),
        app.try_state::<Desktop>(),
    ) {
        if desktop.visible.load(Ordering::Relaxed) {
            let _ = set_visible(&window, &desktop, false);
        }
    }
}

pub fn focus_existing(app: &AppHandle) {
    if crate::updater::focus_forced_update_window(app) {
        return;
    }
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    if let Some(desktop) = app.try_state::<Desktop>() {
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        if desktop.click_through.load(Ordering::Relaxed) {
            if let Err(error) = run_menu_action(app, MenuAction::DisablePassThrough) {
                eprintln!("恢复桌宠点击失败: {error}");
            }
        }
        let _ = set_visible(&window, &desktop, true);
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
}

pub fn prepare_for_update_exit(app: &AppHandle) {
    #[cfg(windows)]
    shutdown_windows_topmost(app);
    #[cfg(windows)]
    if let Some(input) = app.try_state::<crate::pet_input::PetInput>() {
        input.stop();
    }
    #[cfg(target_os = "macos")]
    crate::pet_input::macos::stop();
    #[cfg(target_os = "linux")]
    if let Some(input) = app.try_state::<crate::pet_input::linux::PetInput>() {
        input.stop();
    }
    #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
    crate::pet_input::stats::flush(app);
    flush_settings(app);
}

#[cfg(windows)]
pub fn shutdown_windows_topmost(app: &AppHandle) {
    windows_topmost::uninstall(app);
}

pub fn flush_settings(app: &AppHandle) {
    if let Some(desktop) = app.try_state::<Desktop>() {
        #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
        if let Some(task) = desktop.pass_through_hover.lock().unwrap().take() {
            task.abort();
        }
        #[cfg(windows)]
        if let Some(task) = desktop.pending_suspend.lock().unwrap().take() {
            task.abort();
        }
        #[cfg(windows)]
        windows_topmost::cancel_pending_recheck(&desktop);
        let mut file = desktop.file.lock().unwrap();
        if file.pending_save.take().is_some() {
            if let Err(error) = file.save() {
                eprintln!("failed to save pet settings: {error}");
            }
        }
    }
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
struct TrayItems {
    visibility: MenuItem<tauri::Wry>,
    pause: MenuItem<tauri::Wry>,
    click_through: MenuItem<tauri::Wry>,
}

#[cfg(target_os = "linux")]
struct ContextMenu {
    menu: tauri::menu::Menu<tauri::Wry>,
    pause: MenuItem<tauri::Wry>,
}

#[cfg(target_os = "linux")]
fn rebuild_linux_context_menu(app: &AppHandle, desktop: &Desktop) -> tauri::Result<()> {
    let meta = resolve_active_menu_metadata(desktop);
    let paused = desktop.paused.load(Ordering::Relaxed);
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

    let mut builder = MenuBuilder::new(app)
        .text("settings", "设置…")
        .separator()
        .items(&[&switch_character]);

    if meta.is_builtin {
        let character = Character::from_selection(&meta.selection).unwrap_or_default();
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
        let do_menu = SubmenuBuilder::new(app, "做点啥")
            .text("interact-head-stack", "叠叠乐")
            .text("interact-cheek-rub", "揉脸")
            .text("interact-stretch", "伸懒腰")
            .text("interact-whistle", "吹口哨")
            .items(&[&exclusive_interact])
            .text("interact-fishing", "摸会儿鱼")
            .text("interact-phone", "玩会儿手机")
            .build()?;
        let mut interact = SubmenuBuilder::new(app, "互动")
            .items(&[&eat_menu, &drink_menu, &do_menu]);
        let ai_actions = app.state::<ActionCatalog>().ai_menu();
        if !ai_actions.is_empty() {
            let mut ai = SubmenuBuilder::new(app, "AI 动作");
            for action in ai_actions {
                ai = ai.text(format!("act:{}:{}", meta.selection_version, action.id), &action.label);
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
        .items(&[&pause])
        .text("click-through", "开启鼠标穿透")
        .separator()
        .text("quit", "退出")
        .build()?;
    *desktop.context_menu.lock().unwrap() = Some(ContextMenu {
        menu: context_menu,
        pause,
    });
    Ok(())
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
fn setup_tray(app: &App, tray: &TrayIcon) -> tauri::Result<()> {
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
fn setup_context_menu(app: &App) -> tauri::Result<()> {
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
fn menu_action_for_id(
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
    if let Some(scale) = id.strip_prefix("scale-").and_then(|raw| raw.parse::<u16>().ok()) {
        return Some(MenuAction::Scale(scale));
    }
    if let Some(opacity) = id.strip_prefix("opacity-").and_then(|raw| raw.parse::<u16>().ok()) {
        return Some(MenuAction::Opacity(opacity));
    }
    Some(match id {
        "settings" => MenuAction::Settings,
        "switch-character" => MenuAction::SwitchCharacter,
        "interact-noodle" => MenuAction::Interact(PetInteraction::Noodle),
        "interact-drumstick" => MenuAction::Interact(PetInteraction::Drumstick),
        "interact-cookie" => MenuAction::Interact(PetInteraction::Cookie),
        "interact-tea" => MenuAction::Interact(PetInteraction::Tea),
        "interact-boba" => MenuAction::Interact(PetInteraction::Boba),
        "interact-cola" => MenuAction::Interact(PetInteraction::Cola),
        "interact-cheek-rub" => MenuAction::Interact(PetInteraction::CheekRub),
        "interact-stretch" => MenuAction::Interact(PetInteraction::Stretch),
        "interact-whistle" => MenuAction::Interact(PetInteraction::Whistle),
        "interact-head-stack" => MenuAction::Interact(PetInteraction::HeadStack),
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
fn handle_menu_event(app: &AppHandle, event: tauri::menu::MenuEvent) {
    let desktop = app.state::<Desktop>();
    let id = event.id().as_ref();
    let character = if id == "interact-exclusive" {
        desktop.file.lock().unwrap().saved.preferences.character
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

#[cfg(windows)]
fn set_webview_suspended(window: &WebviewWindow, suspended: bool) {
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::ICoreWebView2_3, TrySuspendCompletedHandler,
    };
    use windows::core::Interface;

    let app = window.app_handle().clone();
    if let Err(error) = window.with_webview(move |webview| unsafe {
        if suspended
            && app
                .try_state::<Desktop>()
                .is_none_or(|desktop| desktop.visible.load(Ordering::Relaxed))
        {
            return;
        }
        let controller = webview.controller();
        if suspended {
            let _ = controller.SetIsVisible(false);
            if let Ok(core) = controller.CoreWebView2() {
                if let Ok(webview3) = core.cast::<ICoreWebView2_3>() {
                    let controller_on_done = controller.clone();
                    let webview3_on_done = webview3.clone();
                    let app_on_done = app.clone();
                    let handler = TrySuspendCompletedHandler::create(Box::new(
                        move |_hr, succeeded| {
                            if succeeded
                                && app_on_done
                                    .try_state::<Desktop>()
                                    .is_some_and(|desktop| desktop.visible.load(Ordering::Relaxed))
                            {
                                let _ = webview3_on_done.Resume();
                                let _ = controller_on_done.SetIsVisible(true);
                            }
                            Ok(())
                        },
                    ));
                    let _ = webview3.TrySuspend(&handler);
                }
            }
        } else {
            if let Ok(core) = controller.CoreWebView2() {
                if let Ok(webview3) = core.cast::<ICoreWebView2_3>() {
                    let _ = webview3.Resume();
                }
            }
            let _ = controller.SetIsVisible(true);
        }
    }) {
        eprintln!("failed to toggle WebView2 suspend state: {error}");
    }
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
fn set_visible(window: &WebviewWindow, desktop: &Desktop, visible: bool) -> tauri::Result<()> {
    #[cfg(windows)]
    if let Some(task) = desktop.pending_suspend.lock().unwrap().take() {
        task.abort();
    }
    desktop.visible.store(visible, Ordering::Relaxed);
    if visible {
        #[cfg(windows)]
        set_webview_suspended(window, false);
        window.show()?;
        if desktop.click_through.load(Ordering::Relaxed) {
            let _ = window.set_ignore_cursor_events(true);
        }
        #[cfg(windows)]
        {
            windows_topmost::ensure_tool_window_style(window);
            if desktop.always_on_top.load(Ordering::Relaxed) {
                windows_topmost::reset_retry_state();
                windows_topmost::reassert_topmost(window);
            }
        }
        let _ = window.emit("pet-visible", true);
        let pending = desktop.pending_selection.lock().unwrap().take();
        if let Some(request) = pending {
            let _ = window.emit("pet-activate-selection", request);
        }
    } else {
        #[cfg(windows)]
        windows_topmost::cancel_pending_recheck(desktop);
        #[cfg(any(windows, target_os = "macos"))]
        {
            let app = window.app_handle().clone();
            async_runtime::spawn_blocking(move || destroy_pet_menu(&app));
        }
        let _ = window.emit("pet-visible", false);
        window.hide()?;
        #[cfg(windows)]
        {
            let app = window.app_handle().clone();
            let handle = async_runtime::spawn(async move {
                tokio::time::sleep(WEBVIEW_SUSPEND_DELAY).await;
                if let Some(desktop) = app.try_state::<Desktop>() {
                    if !desktop.visible.load(Ordering::Relaxed) {
                        if let Some(main_window) = app.get_webview_window("main") {
                            set_webview_suspended(&main_window, true);
                        }
                    }
                }
            });
            *desktop.pending_suspend.lock().unwrap() = Some(handle);
        }
    }
    // 对方窗口跟着主窗一起显隐，否则隐藏桌宠后它们还挂在桌面上。
    crate::peer_windows::sync_peer_visibility(
        window.app_handle(),
        visible,
        desktop.click_through.load(Ordering::Relaxed),
    );
    sync_pass_through_hover(window.app_handle());
    let _ = window.emit("pet-input-enabled", desktop.input_enabled());
    if let Some(items) = desktop.tray_items.get() {
        items.visibility.set_text(if visible {
            "隐藏桌宠"
        } else {
            "显示桌宠"
        })?;
    }
    Ok(())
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
    HeadStack,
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
fn menu_preference_change(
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
            *desktop.pending_selection.lock().unwrap() = None;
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
                let _ = tokio::time::timeout(Duration::from_millis(exit_timeout_ms), notify.notified()).await;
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
        let prefs = desktop.file.lock().unwrap().saved.preferences.clone();
        menu_preference_change(&prefs, &action)?
    };
    if let Some(change) = menu_change {
        return set_pet_preference(app.clone(), desktop, change);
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
                    if let Err(error) = open_pet_settings(app).await {
                        eprintln!("打开设置失败: {error}");
                    }
                });
            }
            MenuAction::SwitchCharacter => unreachable!(),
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
                if let Some(context_menu) = desktop.context_menu.lock().unwrap().as_ref() {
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
                if let Some(items) = desktop.tray_items.get() {
                    items.click_through.set_text(click_through_label(enabled))?;
                }
                sync_pass_through_hover(app);
                let mut file = desktop.file.lock().unwrap();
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
                let scale = desktop.file.lock().unwrap().saved.preferences.scale;
                reset_position(&window, desktop.size(scale))?;
                set_visible(&window, &desktop, true)?;
            }
            MenuAction::Quit => unreachable!(),
        }
        Ok(())
    };
    apply().map_err(|e| e.to_string())
}

#[cfg(windows)]
fn windows_text_scale() -> f64 {
    use windows::{
        core::w,
        Win32::System::Registry::{
            RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, KEY_QUERY_VALUE,
            REG_DWORD, REG_VALUE_TYPE,
        },
    };

    let mut key = HKEY::default();
    let opened = unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            w!(r"Software\Microsoft\Accessibility"),
            Some(0),
            KEY_QUERY_VALUE,
            &mut key,
        )
    };
    if opened.is_err() {
        return 1.0;
    }
    let mut value = 100u32;
    let mut kind = REG_VALUE_TYPE::default();
    let mut size = std::mem::size_of::<u32>() as u32;
    let queried = unsafe {
        RegQueryValueExW(
            key,
            w!("TextScaleFactor"),
            None,
            Some(&mut kind),
            Some(std::ptr::from_mut(&mut value).cast()),
            Some(&mut size),
        )
    };
    unsafe {
        let _ = RegCloseKey(key);
    }
    if queried.is_ok() && kind == REG_DWORD && size == std::mem::size_of::<u32>() as u32 {
        (f64::from(value) / 100.0).clamp(1.0, 2.25)
    } else {
        1.0
    }
}

#[cfg(any(windows, target_os = "macos"))]
fn compute_pet_menu_size(
    required_css: (f64, f64),
    viewport_css: (f64, f64),
    current_native: (f64, f64),
    root_css_width: f64,
    min_ratio: f64,
    max_native: Option<(f64, f64)>,
) -> Option<(f64, f64, f64)> {
    let (req_w, req_h) = required_css;
    let (vp_w, vp_h) = viewport_css;
    let (cur_w, cur_h) = current_native;
    if ![req_w, req_h, vp_w, vp_h, cur_w, cur_h, root_css_width]
        .into_iter()
        .all(|value| value.is_finite() && value > 0.0)
    {
        return None;
    }
    let floor = if min_ratio.is_finite() && min_ratio > 0.0 {
        min_ratio
    } else {
        1.0
    };
    let ratio_x = (cur_w / vp_w).clamp(floor, 6.0);
    let ratio_y = (cur_h / vp_h).clamp(floor, 6.0);
    let mut width = (req_w * ratio_x).ceil();
    let mut height = (req_h * ratio_y).ceil();
    if let Some((max_w, max_h)) = max_native {
        if max_w > 0.0 {
            width = width.min(max_w.floor().max(1.0));
        }
        if max_h > 0.0 {
            height = height.min(max_h.floor().max(1.0));
        }
    }
    let root_width = (root_css_width * ratio_x).ceil().min(width);
    Some((width, height, root_width))
}

#[cfg(any(windows, target_os = "macos"))]
#[tauri::command]
pub async fn open_pet_menu(
    window: WebviewWindow,
    x: f64,
    y: f64,
    viewport_width: Option<f64>,
    viewport_height: Option<f64>,
) -> Result<(), String> {
    // 对方窗口右键：记下「给谁的」，菜单只显示互动项。主窗照旧。
    let label = window.label().to_owned();
    let peer_id = label.strip_prefix("peer-").map(str::to_owned);
    if label != "main" && peer_id.is_none() {
        return Err("请从桌宠打开菜单".into());
    }
    *window.app_handle().state::<Desktop>().pet_menu_peer.lock().unwrap() = peer_id;
    async_runtime::spawn_blocking(move || {
        show_pet_menu(&window, x, y, viewport_width, viewport_height)
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())
}

#[cfg(any(windows, target_os = "macos"))]
fn show_pet_menu(
    window: &WebviewWindow,
    x: f64,
    y: f64,
    viewport_width: Option<f64>,
    viewport_height: Option<f64>,
) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    use tauri::LogicalPosition;
    #[cfg(windows)]
    use tauri::PhysicalSize;

    let app = window.app_handle();
    let desktop = app.state::<Desktop>();
    let _guard = desktop.pet_menu_window.lock().unwrap();

    let scale = window.scale_factor()?;
    // Windows locates monitors in physical pixels; CoreGraphics uses screen points.
    #[cfg(windows)]
    let point = {
        let inner_pos = window.inner_position()?;
        let inner_size = window.inner_size()?;
        let scale_x = viewport_width
            .filter(|v| v.is_finite() && *v > 0.0)
            .map(|v| f64::from(inner_size.width) / v)
            .unwrap_or(scale);
        let scale_y = viewport_height
            .filter(|v| v.is_finite() && *v > 0.0)
            .map(|v| f64::from(inner_size.height) / v)
            .unwrap_or(scale);
        PhysicalPosition::new(
            f64::from(inner_pos.x) + x * scale_x,
            f64::from(inner_pos.y) + y * scale_y,
        )
    };
    #[cfg(target_os = "macos")]
    let point = {
        let _ = (viewport_width, viewport_height);
        let origin = window.inner_position()?.to_logical::<f64>(scale);
        LogicalPosition::new(origin.x + x, origin.y + y)
    };

    let mut config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "pet-menu")
        .expect("pet menu config")
        .clone();
    // 对方窗口的菜单只有两项，窗口按内容缩小，否则下面一大块空白。
    if desktop.pet_menu_peer.lock().unwrap().is_some() {
        config.width = 180.0;
        config.height = 76.0;
    }

    #[cfg(windows)]
    let text_scale = windows_text_scale();

    let mut anchor = PetMenuAnchor {
        anchor_x: point.x,
        anchor_y: point.y,
        area: None,
        #[cfg(windows)]
        min_ratio: scale,
    };
    #[cfg(windows)]
    let mut target_size: Option<PhysicalSize<u32>> = None;

    let (left, top, expand_left) = if let Some(monitor) = window
        .monitor_from_point(point.x, point.y)?
        .or(window.current_monitor()?)
    {
        let area = monitor.work_area();
        let dpi = monitor.scale_factor();
        #[cfg(windows)]
        let (start, span, width, height, root_width) = {
            anchor.min_ratio = dpi;
            let start = area.position.cast::<f64>();
            let span = area.size.cast::<f64>();
            let raw = LogicalSize::new(config.width * text_scale, config.height * text_scale)
                .to_physical::<f64>(dpi);
            let width = raw.width.ceil().min(span.width.floor().max(1.0));
            let height = raw.height.ceil().min(span.height.floor().max(1.0));
            target_size = Some(PhysicalSize::new(width as u32, height as u32));
            (
                start,
                span,
                width,
                height,
                (PET_MENU_ROOT_WIDTH * text_scale * dpi).ceil().min(width),
            )
        };
        #[cfg(target_os = "macos")]
        let (start, span, width, height, root_width) = (
            area.position.to_logical::<f64>(dpi),
            area.size.to_logical::<f64>(dpi),
            config.width,
            config.height,
            PET_MENU_ROOT_WIDTH,
        );
        anchor.area = Some((start.x, start.y, span.width, span.height));
        anchor.place(width, height, root_width, false)
    } else {
        (point.x, point.y, false)
    };

    *desktop.pet_menu_anchor.lock().unwrap() = Some(anchor);
    desktop.pet_menu_layout_seq.fetch_add(1, Ordering::Relaxed);
    desktop
        .pet_menu_expand_left
        .store(expand_left, Ordering::Relaxed);

    let menu = if let Some(existing) = app.get_webview_window("pet-menu") {
        // Repositioning a key window doesn't emit a second Focused(true).
        // Keep the first focus event so the next outside click can dismiss it.
        let _ = existing.emit("pet-menu-layout", expand_left);
        // 窗口是复用的：上次是主窗菜单还是对方窗口菜单，前端靠 pet_menu_state 现查，
        // 但它只在 focus 事件里查 —— 复用时窗口可能仍有焦点，focus 不再触发，
        // 内容就停在上一次（实测：右键主窗后再右键对方窗口，弹的还是主菜单）。
        // 所以显式通知一次，前端收到就重新 refresh。
        let _ = existing.emit("pet-menu-opened", ());
        existing
    } else {
        desktop.pet_menu_focused.store(false, Ordering::Relaxed);
        let builder = WebviewWindowBuilder::from_config(app, &config)?;
        #[cfg(windows)]
        let builder = builder.owner(window)?;
        #[cfg(target_os = "macos")]
        let builder = builder.visible_on_all_workspaces(true);
        let created = builder.build()?;
        #[cfg(windows)]
        clear_window_border(&created);
        #[cfg(target_os = "macos")]
        if desktop.file.lock().unwrap().saved.macos_over_fullscreen {
            let _ = crate::dock_menu::set_overlay(&created, true);
        }
        created
    };

    #[cfg(windows)]
    {
        let target_pos = PhysicalPosition::new(left.round() as i32, top.round() as i32);
        menu.set_position(target_pos)?;
        if let Some(size) = target_size {
            // Re-apply physical size and position after moving to the target monitor so
            // mixed-DPI monitors and Windows accessibility text scaling never clip submenus.
            menu.set_size(size)?;
            menu.set_position(target_pos)?;
        }
    }
    #[cfg(target_os = "macos")]
    menu.set_position(LogicalPosition::new(left, top))?;
    menu.show()?;
    menu.set_focus()
}

#[cfg(any(windows, target_os = "macos"))]
#[tauri::command]
pub async fn fit_pet_menu(
    window: WebviewWindow,
    width: f64,
    height: f64,
    root_width: f64,
    viewport_width: f64,
    viewport_height: f64,
    layout_seq: u64,
) -> Result<bool, String> {
    if window.label() != "pet-menu" {
        return Err("请从桌宠菜单调整尺寸".into());
    }
    async_runtime::spawn_blocking(move || {
        apply_pet_menu_fit(
            &window,
            width,
            height,
            root_width,
            viewport_width,
            viewport_height,
            layout_seq,
        )
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())
}

#[cfg(any(windows, target_os = "macos"))]
fn apply_pet_menu_fit(
    menu: &WebviewWindow,
    width: f64,
    height: f64,
    root_width: f64,
    viewport_width: f64,
    viewport_height: f64,
    layout_seq: u64,
) -> tauri::Result<bool> {
    #[cfg(target_os = "macos")]
    use tauri::LogicalPosition;
    #[cfg(windows)]
    use tauri::PhysicalSize;

    let app = menu.app_handle();
    let desktop = app.state::<Desktop>();
    let _guard = desktop.pet_menu_window.lock().unwrap();

    let fallback_expand = desktop.pet_menu_expand_left.load(Ordering::Relaxed);
    if desktop.pet_menu_layout_seq.load(Ordering::Relaxed) != layout_seq {
        return Ok(fallback_expand);
    }

    let anchor = *desktop.pet_menu_anchor.lock().unwrap();
    let max_native = anchor.and_then(|a| a.area.map(|(_, _, w, h)| (w, h)));
    #[cfg(windows)]
    let min_ratio = anchor.map(|a| a.min_ratio).unwrap_or(1.0);
    #[cfg(target_os = "macos")]
    let min_ratio = 1.0;

    #[cfg(windows)]
    let current_native = {
        let inner = menu.inner_size()?;
        (f64::from(inner.width), f64::from(inner.height))
    };
    #[cfg(target_os = "macos")]
    let current_native = {
        let scale = menu.scale_factor()?;
        let inner = menu.inner_size()?.to_logical::<f64>(scale);
        (inner.width, inner.height)
    };

    let Some((target_w, target_h, target_root_w)) = compute_pet_menu_size(
        (width, height),
        (viewport_width, viewport_height),
        current_native,
        root_width,
        min_ratio,
        max_native,
    ) else {
        return Ok(fallback_expand);
    };

    let (target_pos, expand_left) = if let Some(anchor) = anchor {
        let (left, top, expand_left) =
            anchor.place(target_w, target_h, target_root_w, fallback_expand);
        (Some((left, top)), expand_left)
    } else {
        (None, fallback_expand)
    };

    desktop.pet_menu_layout_seq.fetch_add(1, Ordering::Relaxed);
    desktop
        .pet_menu_expand_left
        .store(expand_left, Ordering::Relaxed);

    #[cfg(windows)]
    {
        menu.set_size(PhysicalSize::new(target_w as u32, target_h as u32))?;
        if let Some((left, top)) = target_pos {
            menu.set_position(PhysicalPosition::new(
                left.round() as i32,
                top.round() as i32,
            ))?;
        }
    }
    #[cfg(target_os = "macos")]
    {
        menu.set_size(LogicalSize::new(target_w, target_h))?;
        if let Some((left, top)) = target_pos {
            menu.set_position(LogicalPosition::new(left, top))?;
        }
    }

    Ok(expand_left)
}

#[cfg(any(windows, target_os = "macos"))]
pub fn note_pet_menu_focus(app: &AppHandle) {
    if let Some(desktop) = app.try_state::<Desktop>() {
        desktop.pet_menu_focused.store(true, Ordering::Relaxed);
    }
}

#[cfg(any(windows, target_os = "macos"))]
pub fn should_destroy_pet_menu_on_blur(app: &AppHandle) -> bool {
    app.try_state::<Desktop>()
        .is_some_and(|desktop| desktop.pet_menu_focused.swap(false, Ordering::Relaxed))
}

#[cfg(any(windows, target_os = "macos"))]
pub fn destroy_pet_menu(app: &AppHandle) {
    let Some(desktop) = app.try_state::<Desktop>() else {
        return;
    };
    let _guard = desktop.pet_menu_window.lock().unwrap();
    *desktop.pet_menu_anchor.lock().unwrap() = None;
    *desktop.pet_menu_peer.lock().unwrap() = None;
    desktop.pet_menu_layout_seq.fetch_add(1, Ordering::Relaxed);
    desktop.pet_menu_focused.store(false, Ordering::Relaxed);
    if let Some(menu) = app.get_webview_window("pet-menu") {
        let _ = menu.hide();
        let _ = menu.destroy();
    }
    let _ = app.emit_to("main", "pet-menu-closed", ());
    #[cfg(windows)]
    windows_topmost::reassert_if_topmost_lost(app);
}

#[cfg(any(windows, target_os = "macos"))]
fn place_menu_horizontal(
    anchor: f64,
    total_width: f64,
    root_width: f64,
    start: f64,
    span: f64,
) -> (f64, bool) {
    let end = start + span;
    if anchor + total_width <= end {
        let left = anchor.clamp(start, (end - total_width).max(start));
        return (left, false);
    }
    let preferred = if anchor + root_width <= end {
        anchor + root_width - total_width
    } else {
        anchor - total_width
    };
    let left = preferred.clamp(start, (end - total_width).max(start));
    (left, true)
}

#[cfg(any(windows, target_os = "macos"))]
fn fit_menu_axis(anchor: f64, size: f64, start: f64, span: f64) -> f64 {
    let end = start + span;
    let origin = if anchor + size > end {
        anchor - size
    } else {
        anchor
    };
    origin.clamp(start, (end - size).max(start))
}

#[cfg(any(windows, target_os = "macos"))]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MenuHeadphones {
    enabled: bool,
    model: String,
    color: String,
}

#[cfg(any(windows, target_os = "macos"))]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PetMenuState {
    paused: bool,
    character: Character,
    /// 当前帽子（右键菜单「帽子」子菜单据此打勾）。
    hat: HatId,
    /// 帽子开关重新打开时要选的款式（上次选的；没选过为第一个默认皇上帽）。
    hat_style: HatId,
    /// 当前耳机偏好（右键菜单「耳机」子菜单据此打勾）。
    headphones: MenuHeadphones,
    /// 当前尺寸 / 透明度百分比（右键菜单「尺寸」「透明度」子菜单据此打勾）。
    scale: u16,
    opacity: u16,
    /// 陪伴房间状态（右键菜单「房间」子菜单：输入框草稿 + 当前会话实际加入的房间）。中继未启动时为 None。
    room: Option<crate::net::RoomMenuStatus>,
    selection: CharacterSelection,
    selection_version: u64,
    is_builtin: bool,
    theme: &'static str,
    switch_label: String,
    menu_actions: Vec<MenuActionSummary>,
    ai_actions: Vec<MenuActionSummary>,
    /// 非空 = 这次是从对方窗口打开的，只显示揉头 / 捏脸。
    peer_id: Option<String>,
    /// 那个对端的角色。菜单主题跟它走 —— 右键布布看到布布色，右键一二看到一二色。
    peer_character: Option<String>,
    expand_left: bool,
    layout_seq: u64,
}

#[cfg(any(windows, target_os = "macos"))]
#[tauri::command]
pub fn pet_menu_state(app: AppHandle, desktop: State<'_, Desktop>) -> PetMenuState {
    let meta = resolve_active_menu_metadata(&desktop);
    // 一次拿锁，算完两个字段。同一个 std::sync::Mutex 在一个表达式里 lock 两次会死锁。
    let (peer_id, peer_character) = {
        let guard = desktop.pet_menu_peer.lock().unwrap();
        let id = guard.clone();
        let character = id
            .as_deref()
            .and_then(|id| app.try_state::<crate::net::Hub>().and_then(|hub| hub.peer_character(id)));
        (id, character)
    };
    let (character, hat, hat_style, scale, opacity, (hp_enabled, hp_color, hp_model)) = {
        let file = desktop.file.lock().unwrap();
        let prefs = &file.saved.preferences;
        (
            prefs.character,
            prefs.effective_hat(),
            preferred_hat_style(prefs),
            prefs.scale,
            prefs.opacity,
            headphone_preference(prefs),
        )
    };
    let room = app.try_state::<crate::net::Hub>().map(|hub| hub.room_menu_status());
    PetMenuState {
        paused: desktop.paused.load(Ordering::Relaxed),
        character,
        hat,
        hat_style,
        headphones: MenuHeadphones { enabled: hp_enabled, model: hp_model, color: hp_color },
        scale,
        opacity,
        room,
        selection: meta.selection,
        selection_version: meta.selection_version,
        is_builtin: meta.is_builtin,
        theme: meta.theme,
        switch_label: meta.switch_label,
        menu_actions: meta.menu_actions,
        ai_actions: app.state::<ActionCatalog>().ai_menu(),
        peer_id,
        peer_character,
        expand_left: desktop.pet_menu_expand_left.load(Ordering::Relaxed),
        layout_seq: desktop.pet_menu_layout_seq.load(Ordering::Relaxed),
    }
}

/// 右键菜单里的就地调整（帽子 / 耳机 / 尺寸 / 透明度）：只应用偏好，不关闭、不销毁菜单窗口。
#[cfg(any(windows, target_os = "macos"))]
#[tauri::command]
pub fn apply_pet_menu_action(window: WebviewWindow, action: MenuAction) -> Result<(), String> {
    if window.label() != "pet-menu" {
        return Err("请从桌宠菜单操作".into());
    }
    run_menu_action(window.app_handle(), action)
}

#[cfg(any(windows, target_os = "macos"))]
#[tauri::command]
pub fn close_pet_menu(window: WebviewWindow, action: Option<MenuAction>) -> Result<(), String> {
    if window.label() != "pet-menu" {
        return Err("请从桌宠菜单操作".into());
    }
    let app = window.app_handle().clone();
    if let Some(desktop) = app.try_state::<Desktop>() {
        desktop.pet_menu_focused.store(false, Ordering::Relaxed);
    }
    let _ = window.hide();
    // 打开时记下的「给谁的」用完即清，避免下一次菜单/关闭操作读到旧值。
    let menu_peer = app
        .try_state::<Desktop>()
        .and_then(|desktop| desktop.pet_menu_peer.lock().unwrap().take());
    let mut action = action;
    // 对方窗口菜单的点击不带 peer_id（前端不知道），从打开时记的那份补上。
    if let Some(MenuAction::TouchPeer { peer_id, .. }) = &mut action {
        *peer_id = menu_peer.unwrap_or_default();
    }
    let result = match action {
        // 不是从对方窗口打开的菜单却收到 TouchPeer：忽略，别发空 id 出去。
        Some(MenuAction::TouchPeer { peer_id, .. }) if peer_id.is_empty() => Ok(()),
        Some(action) => run_menu_action(&app, action),
        None => Ok(()),
    };
    // Destroy the on-demand WebView2/WKWebView window after dismissing so no hidden webview lingers in memory.
    async_runtime::spawn_blocking(move || destroy_pet_menu(&app));
    result
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
#[tauri::command]
pub async fn open_pet_menu(app: AppHandle) -> Result<(), String> {
    open_pet_settings(app).await
}

#[cfg(target_os = "linux")]
#[tauri::command]
pub async fn open_pet_menu(
    window: WebviewWindow,
    x: f64,
    y: f64,
    _viewport_width: Option<f64>,
    _viewport_height: Option<f64>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("请从桌宠打开菜单".into());
    }
    let menu = window
        .state::<Desktop>()
        .context_menu
        .lock()
        .unwrap()
        .as_ref()
        .ok_or("找不到桌宠菜单")?
        .menu
        .clone();
    async_runtime::spawn_blocking(move || {
        let result = window.popup_menu_at(&menu, tauri::LogicalPosition::new(x, y));
        let _ = window.emit("pet-menu-closed", ());
        result
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
fn normalize_pass_through_cursor(
    cursor_x: f64,
    cursor_y: f64,
    origin_x: f64,
    origin_y: f64,
    width: f64,
    height: f64,
) -> Option<PassThroughCursor> {
    if width <= 0.0 || height <= 0.0 {
        return None;
    }
    let x = (cursor_x - origin_x) / width;
    let y = (cursor_y - origin_y) / height;
    ((0.0..1.0).contains(&x) && (0.0..1.0).contains(&y)).then_some(PassThroughCursor { x, y })
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
fn current_pass_through_cursor(
    window: &WebviewWindow,
    desktop: &Desktop,
) -> Option<PassThroughCursor> {
    if !desktop.pass_through_active() {
        return None;
    }
    #[cfg(target_os = "linux")]
    if crate::pet_input::linux::is_wayland() {
        return None;
    }
    let cursor = window.cursor_position().ok()?;
    let origin = window.inner_position().ok()?;
    let size = window.inner_size().ok()?;
    #[cfg(target_os = "macos")]
    let (cursor_x, cursor_y, origin_x, origin_y, width, height) = {
        let window_scale = window.scale_factor().ok()?;
        let cursor_scale = window
            .primary_monitor()
            .ok()
            .flatten()
            .map(|monitor| monitor.scale_factor())
            .unwrap_or(window_scale);
        let cursor = cursor.to_logical::<f64>(cursor_scale);
        let origin = origin.to_logical::<f64>(window_scale);
        let size = size.to_logical::<f64>(window_scale);
        (cursor.x, cursor.y, origin.x, origin.y, size.width, size.height)
    };
    #[cfg(not(target_os = "macos"))]
    let (cursor_x, cursor_y, origin_x, origin_y, width, height) = (
        cursor.x,
        cursor.y,
        f64::from(origin.x),
        f64::from(origin.y),
        f64::from(size.width),
        f64::from(size.height),
    );
    normalize_pass_through_cursor(cursor_x, cursor_y, origin_x, origin_y, width, height)
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
fn sync_pass_through_hover(app: &AppHandle) {
    let Some(desktop) = app.try_state::<Desktop>() else {
        return;
    };
    let mut watcher = desktop.pass_through_hover.lock().unwrap();
    if !desktop.pass_through_active() {
        if let Some(task) = watcher.take() {
            task.abort();
        }
        drop(watcher);
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.emit("pet-pass-through-cursor", Option::<PassThroughCursor>::None);
        }
        return;
    }
    if watcher.is_some() {
        return;
    }
    let handle = app.clone();
    *watcher = Some(async_runtime::spawn(async move {
        let mut last = None;
        loop {
            let Some(desktop) = handle.try_state::<Desktop>() else {
                break;
            };
            let Some(window) = handle.get_webview_window("main") else {
                break;
            };
            let next = current_pass_through_cursor(&window, &desktop);
            if next != last {
                last = next;
                let _ = window.emit("pet-pass-through-cursor", next);
            }
            tokio::time::sleep(PASS_THROUGH_POLL_INTERVAL).await;
        }
    }));
}

#[cfg(windows)]
mod windows_topmost {
    use std::{
        sync::{
            atomic::{AtomicBool, Ordering},
            Mutex, OnceLock,
        },
        time::{Duration, Instant},
    };

    use tauri::{async_runtime, AppHandle, Manager, WebviewWindow};
    use windows::Win32::{
        Foundation::{GetLastError, SetLastError, ERROR_SUCCESS, HWND, RECT},
        UI::{
            Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK},
            WindowsAndMessaging::{
                GetClassNameW, GetForegroundWindow, GetTopWindow, GetWindow, GetWindowRect,
                GetWindowThreadProcessId, IsIconic, IsWindowVisible, SetWindowPos,
                EVENT_SYSTEM_FOREGROUND, GWL_EXSTYLE, GW_HWNDNEXT, HWND_TOPMOST, SWP_FRAMECHANGED,
                SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, WINEVENT_OUTOFCONTEXT,
                WINEVENT_SKIPOWNPROCESS, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
            },
        },
    };

    use super::Desktop;

    pub(super) const MAX_REASSERT_ATTEMPTS: u8 = 2;
    pub(super) const REASSERT_COOLDOWN: Duration = Duration::from_millis(120);
    const FOREGROUND_RECHECK_DELAY: Duration = Duration::from_millis(180);
    const MAX_Z_ORDER_WALK: usize = 4096;

    static ACTIVE: AtomicBool = AtomicBool::new(false);
    static APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();
    static FOREGROUND_HOOK: Mutex<Option<isize>> = Mutex::new(None);
    static RETRY_GUARD: Mutex<TopmostRetryGuard> = Mutex::new(TopmostRetryGuard::new());

    #[derive(Debug)]
    pub(super) struct TopmostRetryGuard {
        last_fg: isize,
        attempts: u8,
        last_attempt: Option<Instant>,
    }

    impl TopmostRetryGuard {
        pub(super) const fn new() -> Self {
            Self {
                last_fg: 0,
                attempts: 0,
                last_attempt: None,
            }
        }

        pub(super) fn reset(&mut self) {
            self.last_fg = 0;
            self.attempts = 0;
            self.last_attempt = None;
        }

        pub(super) fn should_reassert(
            &mut self,
            fg_hwnd: isize,
            lost_topmost: bool,
            now: Instant,
        ) -> bool {
            if self.last_fg != fg_hwnd {
                self.last_fg = fg_hwnd;
                self.attempts = 0;
                self.last_attempt = None;
            }
            if self.attempts >= MAX_REASSERT_ATTEMPTS {
                return false;
            }
            if !lost_topmost
                && self
                    .last_attempt
                    .is_some_and(|last| now.saturating_duration_since(last) < REASSERT_COOLDOWN)
            {
                return false;
            }
            self.attempts = self.attempts.saturating_add(1);
            self.last_attempt = Some(now);
            true
        }
    }

    pub(super) fn is_system_shell_window(class_name: &str) -> bool {
        matches!(
            class_name,
            "Shell_TrayWnd"
                | "Shell_SecondaryTrayWnd"
                | "Progman"
                | "WorkerW"
                | "Windows.UI.Core.CoreWindow"
                | "XamlExplorerHostIslandWindow"
                | "ControlCenterWindow"
                | "TopLevelWindowForOverflowXamlIsland"
                | "NotifyIconOverflowWindow"
                | "MultitaskingViewFrame"
                | "TaskListThumbnailWnd"
                | "PopupHost"
        )
    }

    #[cfg(target_pointer_width = "64")]
    unsafe fn get_ex_style(hwnd: HWND) -> isize {
        windows::Win32::UI::WindowsAndMessaging::GetWindowLongPtrW(hwnd, GWL_EXSTYLE)
    }

    #[cfg(target_pointer_width = "32")]
    unsafe fn get_ex_style(hwnd: HWND) -> isize {
        windows::Win32::UI::WindowsAndMessaging::GetWindowLongW(hwnd, GWL_EXSTYLE) as isize
    }

    #[cfg(target_pointer_width = "64")]
    unsafe fn set_ex_style(hwnd: HWND, value: isize) -> isize {
        windows::Win32::UI::WindowsAndMessaging::SetWindowLongPtrW(hwnd, GWL_EXSTYLE, value)
    }

    #[cfg(target_pointer_width = "32")]
    unsafe fn set_ex_style(hwnd: HWND, value: isize) -> isize {
        windows::Win32::UI::WindowsAndMessaging::SetWindowLongW(hwnd, GWL_EXSTYLE, value as i32)
            as isize
    }

    fn apply_tool_window_style(hwnd: HWND) {
        unsafe {
            SetLastError(ERROR_SUCCESS);
            let ex = get_ex_style(hwnd);
            if ex == 0 {
                if let Err(error) = GetLastError().ok() {
                    eprintln!("failed to read pet window extended style: {error}");
                    return;
                }
            }
            let desired = (ex | (WS_EX_TOOLWINDOW.0 as isize)) & !(WS_EX_APPWINDOW.0 as isize);
            if desired == ex {
                return;
            }

            SetLastError(ERROR_SUCCESS);
            if set_ex_style(hwnd, desired) == 0 {
                if let Err(error) = GetLastError().ok() {
                    eprintln!("failed to set pet window extended style: {error}");
                    return;
                }
            }
            if let Err(error) = SetWindowPos(
                hwnd,
                None,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            ) {
                eprintln!("failed to refresh pet window frame: {error}");
            }
        }
    }

    fn apply_topmost_no_activate(hwnd: HWND) {
        unsafe {
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
    }

    fn has_topmost_style(hwnd: HWND) -> bool {
        unsafe { (get_ex_style(hwnd) & (WS_EX_TOPMOST.0 as isize)) != 0 }
    }

    fn window_pid(hwnd: HWND) -> u32 {
        let mut pid = 0u32;
        unsafe {
            let _ = GetWindowThreadProcessId(hwnd, Some(&mut pid));
        }
        pid
    }

    fn window_class_name(hwnd: HWND) -> String {
        let mut buf = [0u16; 96];
        let len = unsafe { GetClassNameW(hwnd, &mut buf) };
        if len <= 0 {
            return String::new();
        }
        String::from_utf16_lossy(&buf[..len as usize])
    }

    fn rects_overlap(a: HWND, b: HWND) -> bool {
        let mut ra = RECT::default();
        let mut rb = RECT::default();
        unsafe {
            if GetWindowRect(a, &mut ra).is_err() || GetWindowRect(b, &mut rb).is_err() {
                return false;
            }
        }
        ra.left < rb.right && ra.right > rb.left && ra.top < rb.bottom && ra.bottom > rb.top
    }

    fn is_window_above(candidate: HWND, target: HWND) -> bool {
        if candidate.0.is_null() || target.0.is_null() || candidate == target {
            return false;
        }
        let Ok(mut current) = (unsafe { GetTopWindow(None) }) else {
            return false;
        };
        for _ in 0..MAX_Z_ORDER_WALK {
            if current.0.is_null() {
                break;
            }
            if current == candidate {
                return true;
            }
            if current == target {
                return false;
            }
            match unsafe { GetWindow(current, GW_HWNDNEXT) } {
                Ok(next) => current = next,
                Err(_) => break,
            }
        }
        false
    }

    fn run_on_window_thread(window: &WebviewWindow, action: impl FnOnce(HWND) + Send + 'static) {
        let target = window.clone();
        let _ = window.run_on_main_thread(move || {
            if let Ok(hwnd) = target.hwnd() {
                action(hwnd);
            }
        });
    }

    pub fn ensure_tool_window_style(window: &WebviewWindow) {
        run_on_window_thread(window, apply_tool_window_style);
    }

    pub fn reassert_topmost(window: &WebviewWindow) {
        run_on_window_thread(window, |hwnd| unsafe {
            if IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool() {
                apply_topmost_no_activate(hwnd);
            }
        });
    }

    fn is_topmost_active(app: &AppHandle) -> bool {
        ACTIVE.load(Ordering::Acquire)
            && app.try_state::<Desktop>().is_some_and(|desktop| {
                desktop.always_on_top.load(Ordering::Relaxed)
                    && desktop.visible.load(Ordering::Relaxed)
            })
    }

    fn try_reassert_with_guard(main_hwnd: HWND, fg: HWND, lost_topmost: bool) {
        let allowed = RETRY_GUARD
            .try_lock()
            .map(|mut guard| guard.should_reassert(fg.0 as isize, lost_topmost, Instant::now()))
            .unwrap_or(false);
        if allowed {
            apply_topmost_no_activate(main_hwnd);
        }
    }

    pub fn reassert_if_topmost_lost(app: &AppHandle) {
        if !is_topmost_active(app) {
            return;
        }
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            if !is_topmost_active(&handle) {
                return;
            }
            let Some(window) = handle.get_webview_window("main") else {
                return;
            };
            let Ok(hwnd) = window.hwnd() else {
                return;
            };
            unsafe {
                if IsWindowVisible(hwnd).as_bool()
                    && !IsIconic(hwnd).as_bool()
                    && !has_topmost_style(hwnd)
                {
                    apply_topmost_no_activate(hwnd);
                }
            }
        });
    }

    pub fn reset_retry_state() {
        if let Ok(mut guard) = RETRY_GUARD.try_lock() {
            guard.reset();
        }
    }

    pub fn cancel_pending_recheck(desktop: &Desktop) {
        if let Ok(mut slot) = desktop.pending_topmost_recheck.lock() {
            if let Some(task) = slot.take() {
                task.abort();
            }
        }
    }

    pub fn install(app: AppHandle) {
        let _ = APP_HANDLE.set(app);
        ACTIVE.store(true, Ordering::Release);
        let Ok(mut slot) = FOREGROUND_HOOK.lock() else {
            return;
        };
        if slot.is_some() {
            return;
        }
        let hook = unsafe {
            SetWinEventHook(
                EVENT_SYSTEM_FOREGROUND,
                EVENT_SYSTEM_FOREGROUND,
                None,
                Some(foreground_event_proc),
                0,
                0,
                WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
            )
        };
        if !hook.is_invalid() {
            *slot = Some(hook.0 as isize);
        }
    }

    pub fn uninstall(app: &AppHandle) {
        ACTIVE.store(false, Ordering::Release);
        if let Some(desktop) = app.try_state::<Desktop>() {
            cancel_pending_recheck(&desktop);
        }
        let hook = FOREGROUND_HOOK
            .lock()
            .ok()
            .and_then(|mut slot| slot.take());
        if let Some(raw) = hook {
            let _ = app.run_on_main_thread(move || {
                let _ = unsafe { UnhookWinEvent(HWINEVENTHOOK(raw as *mut _)) };
            });
        }
    }

    fn schedule_recheck(app: &AppHandle, desktop: &Desktop) {
        let Ok(mut slot) = desktop.pending_topmost_recheck.try_lock() else {
            return;
        };
        if let Some(previous) = slot.take() {
            previous.abort();
        }
        let handle = app.clone();
        *slot = Some(async_runtime::spawn(async move {
            tokio::time::sleep(FOREGROUND_RECHECK_DELAY).await;
            if !ACTIVE.load(Ordering::Acquire) {
                return;
            }
            let app_for_main = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                evaluate_and_reassert(&app_for_main, None, false);
            });
        }));
    }

    fn evaluate_and_reassert(
        app: &AppHandle,
        hinted_fg: Option<HWND>,
        allow_schedule_recheck: bool,
    ) {
        if !is_topmost_active(app) {
            return;
        }
        let Some(desktop) = app.try_state::<Desktop>() else {
            return;
        };
        if let Some(menu) = app.get_webview_window("pet-menu") {
            if menu.is_visible().unwrap_or(true) {
                return;
            }
        }
        let Some(window) = app.get_webview_window("main") else {
            return;
        };
        let Ok(main_hwnd) = window.hwnd() else {
            return;
        };
        if unsafe { !IsWindowVisible(main_hwnd).as_bool() || IsIconic(main_hwnd).as_bool() } {
            return;
        }

        let live_fg = unsafe { GetForegroundWindow() };
        let fg = if !live_fg.0.is_null() {
            live_fg
        } else if let Some(hint) = hinted_fg.filter(|h| !h.0.is_null()) {
            hint
        } else {
            return;
        };
        if fg == main_hwnd || window_pid(fg) == std::process::id() {
            return;
        }

        let fg_class = window_class_name(fg);
        if is_system_shell_window(&fg_class) {
            return;
        }

        let fg_visible = unsafe { IsWindowVisible(fg).as_bool() && !IsIconic(fg).as_bool() };
        let lost_topmost = !has_topmost_style(main_hwnd);
        if has_topmost_style(fg) {
            if lost_topmost && (!fg_visible || !rects_overlap(fg, main_hwnd)) {
                try_reassert_with_guard(main_hwnd, fg, true);
            }
            return;
        }

        let occluded = fg_visible && rects_overlap(fg, main_hwnd) && is_window_above(fg, main_hwnd);
        if lost_topmost || occluded {
            try_reassert_with_guard(main_hwnd, fg, lost_topmost);
        }
        if allow_schedule_recheck && fg_visible {
            schedule_recheck(app, &desktop);
        }
    }

    unsafe extern "system" fn foreground_event_proc(
        _hook: HWINEVENTHOOK,
        event: u32,
        hwnd: HWND,
        _id_object: i32,
        _id_child: i32,
        _event_thread: u32,
        _event_time: u32,
    ) {
        if event != EVENT_SYSTEM_FOREGROUND || !ACTIVE.load(Ordering::Acquire) {
            return;
        }
        let Some(app) = APP_HANDLE.get() else {
            return;
        };
        evaluate_and_reassert(app, Some(hwnd), true);
    }
}

#[cfg(target_os = "linux")]
fn pet_visible(_desktop: &Desktop) -> bool {
    true
}

#[cfg(not(target_os = "linux"))]
fn pet_visible(desktop: &Desktop) -> bool {
    desktop.visible.load(Ordering::Relaxed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_keep_counts_without_enabling_pet_actions() {
        assert_eq!(InputMode::resolve(true, false, true), InputMode::StatsOnly);
        assert_eq!(InputMode::resolve(true, false, false), InputMode::Interactive);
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
        // A 2x window on a display to the left moves to a 1x backing scale,
        // shifting its top upward by 28pt so the 336 × 280 stage stays at y = 180.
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
        assert_eq!(headphone_preference(&prefs), (true, String::new(), "earPods".into()));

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
        assert_eq!(saved["accessories"]["builtin:airpodsMax"]["model"], "earPods");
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
            normalize_pass_through_cursor(300.0, 250.0, 100.0, 200.0, 200.0, 100.0),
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
        let interact: MenuAction = serde_json::from_str("{\"interact\":\"nosePick\"}").unwrap();
        assert_eq!(interact, MenuAction::Interact(PetInteraction::NosePick));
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
        // Windows 125% text scale zooms WebView2 viewport (426 -> 340.8) while HWND stays 426x234.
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
        // Font inflation grows CSS menu width/height without zooming viewport on 150% DPI monitor.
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
        // Stale viewport (639x351) after window already shrank to 437x292 never scales below min_ratio.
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
        // Clamps cleanly to monitor work area on very small screens.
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
        let off: Preferences = serde_json::from_str(
            r#"{"accessories":{"builtin:airpodsMax":{"enabled":false}}}"#,
        )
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
            menu_action_for_id("hp-color-bear-cat-pink", true, false, false, Character::一二),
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
        // Verify unconfigured color/model omits optional fields in JSON while configured ones persist
        let unconfigured = SavedAccessoryState { enabled: true, model: None, variant: None };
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
        assert!(!windows_topmost::is_system_shell_window("Chrome_WidgetWin_1"));
        assert!(!windows_topmost::is_system_shell_window(""));
    }

    #[cfg(windows)]
    #[test]
    fn topmost_retry_guard_caps_retries_and_resets_per_foreground() {
        let mut guard = windows_topmost::TopmostRetryGuard::new();
        let t0 = std::time::Instant::now();
        let fg_a = 0x1001;
        let fg_b = 0x2002;

        // First attempt succeeds immediately.
        assert!(guard.should_reassert(fg_a, false, t0));
        // Cooldown blocks immediate second attempt unless WS_EX_TOPMOST was stripped.
        assert!(!guard.should_reassert(fg_a, false, t0 + Duration::from_millis(50)));
        // After cooldown, second attempt is allowed.
        assert!(guard.should_reassert(
            fg_a,
            false,
            t0 + windows_topmost::REASSERT_COOLDOWN + Duration::from_millis(10)
        ));
        // Further attempts for the same foreground window are capped to prevent Z-order fighting.
        assert!(!guard.should_reassert(fg_a, true, t0 + Duration::from_secs(1)));

        // Switching to a different foreground window resets the retry budget.
        assert!(guard.should_reassert(fg_b, false, t0 + Duration::from_secs(1)));
        // Explicit reset restores budget for the same window.
        guard.reset();
        assert!(guard.should_reassert(fg_b, false, t0 + Duration::from_secs(1)));
    }

    #[test]
    fn migrates_legacy_settings_and_recovers_malformed_or_missing_character_selection() {
        use crate::character_packs::archive::build_test_zip;
        use std::time::{SystemTime, UNIX_EPOCH};

        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "yierbubu-d3-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&root).unwrap();
        let store = CharacterPackStore::new(root.join("character-packs"));

        // 1. Legacy file with only preferences.character = "布布"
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
        assert_eq!(effective_saved_selection(&legacy.saved), CharacterSelection::builtin_bubu());
        assert_eq!(res.fallback_reason, None);
        assert!(!res.repaired);
        assert_eq!(legacy.saved.preferences.scale, 80);
        assert_eq!(legacy.saved.preferences.opacity, 75);
        assert!(legacy.saved.click_through);
        assert_eq!(legacy.saved.position.unwrap().x, 120);

        // 2. Malformed characterSelection must NOT drop scale/position/click_through/restReminder!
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
        assert_eq!(effective_saved_selection(&malformed.saved), CharacterSelection::builtin_bubu());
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

        // 3. Valid external selection round-trips across restart, keeping legacy character untouched
        let fixture_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("tests")
            .join("fixtures")
            .join("character-packs")
            .join("sprouts-full");
        let zip_bytes = build_test_zip(&[
            ("manifest.json", &fs::read(fixture_dir.join("manifest.json")).unwrap(), None),
            ("characters/a.json", &fs::read(fixture_dir.join("characters/a.json")).unwrap(), None),
            ("characters/b.json", &fs::read(fixture_dir.join("characters/b.json")).unwrap(), None),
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

        // Check camelCase serialization field names match desktopApi.ts
        let raw_json: serde_json::Value =
            serde_json::from_slice(&fs::read(&ext_path).unwrap()).unwrap();
        assert_eq!(raw_json["characterSelection"]["packId"], "example.sprouts");
        assert_eq!(raw_json["characterSelection"]["memberId"], "leaf");
        assert_eq!(raw_json["preferences"]["character"], "布布");

        // Reload after restart -> external selection active, no fallback
        let mut reloaded = SettingsFile::load(ext_path.clone());
        let res = resolve_saved_selection(&mut reloaded.saved, &store);
        let reloaded_sel = effective_saved_selection(&reloaded.saved);
        assert_eq!(reloaded_sel.pack_id, "example.sprouts");
        assert_eq!(reloaded_sel.member_id, "leaf");
        assert_eq!(res.fallback_reason, None);
        assert!(!res.repaired);

        // 4. Uninstall pack while app is offline -> next startup falls back to 布布 with reason & preserves opacity
        store
            .uninstall_pack("example.sprouts", &CharacterSelection::builtin_yier())
            .unwrap();
        let mut after_delete = SettingsFile::load(ext_path);
        let res = resolve_saved_selection(&mut after_delete.saved, &store);
        assert_eq!(effective_saved_selection(&after_delete.saved), CharacterSelection::builtin_bubu());
        assert!(res.fallback_reason.as_deref().unwrap_or("").contains("example.sprouts"));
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

        // Builtin members have registered exit animations.
        assert!(selection_has_exit_animation(
            &CharacterSelection::builtin_yier(),
            &store
        ));
        assert!(selection_has_exit_animation(
            &CharacterSelection::builtin_bubu(),
            &store
        ));

        // Zero-registration external pack has NO exit animation -> skips 2850ms wait & show.
        let zero_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("tests")
            .join("fixtures")
            .join("character-packs")
            .join("zero-registration-omitted");
        let zip_bytes = build_test_zip(&[
            ("manifest.json", &fs::read(zero_dir.join("manifest.json")).unwrap(), None),
            ("characters/a.json", &fs::read(zero_dir.join("characters/a.json")).unwrap(), None),
            ("characters/b.json", &fs::read(zero_dir.join("characters/b.json")).unwrap(), None),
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

        // External member with declared G3 exit durationMs = 1100 -> timeout = 1250ms; partner without exit -> None.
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
            ("characters/a.json", &fs::read(zero_dir.join("characters/a.json")).unwrap(), None),
            ("characters/b.json", &fs::read(zero_dir.join("characters/b.json")).unwrap(), None),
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

        // Dynamic Linux native menu IDs carry selection_version to drop stale events.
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

        // Frontend custom menu JSON payload matches Rust MenuAction::InteractAction.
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
                ("manifest.json", &fs::read(dir.join("manifest.json")).unwrap(), None),
                ("characters/a.json", &fs::read(dir.join("characters/a.json")).unwrap(), None),
                ("characters/b.json", &fs::read(dir.join("characters/b.json")).unwrap(), None),
            ]);
            let dest = root.join(out);
            fs::write(&dest, bytes).unwrap();
            dest
        };

        let sprouts_zip = pack_fixture("sprouts-full", "sprouts.ybpack");
        let zero_zip = pack_fixture("zero-registration-omitted", "zero.ybpack");
        store.install_from_archive(&sprouts_zip).unwrap();
        store.install_from_archive(&zero_zip).unwrap();

        // Persist active external pack plus custom user settings & position.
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

        // Corrupt active pack's characters/a.json on disk and plant a stale interrupted install dir.
        let active_model = store_dir
            .join("packs")
            .join("pack_.example.sprouts")
            .join("characters")
            .join("a.json");
        fs::write(&active_model, b"{truncated model json").unwrap();
        fs::create_dir_all(store_dir.join("packs").join(".tmp-interrupted")).unwrap();

        // Simulate app restart.
        let restarted_store = CharacterPackStore::new(store_dir.clone());
        assert!(!store_dir.join("packs").join(".tmp-interrupted").exists());
        let mut restarted_settings = SettingsFile::load(settings_path);
        let res = resolve_saved_selection(&mut restarted_settings.saved, &restarted_store);

        assert_eq!(effective_saved_selection(&restarted_settings.saved), CharacterSelection::builtin_bubu());
        assert!(res.repaired);
        assert!(res
            .fallback_reason
            .as_deref()
            .unwrap_or("")
            .contains("example.sprouts"));
        // All unrelated preferences and window position stay untouched.
        assert_eq!(restarted_settings.saved.preferences.opacity, 70);
        assert_eq!(restarted_settings.saved.preferences.scale, 115);
        assert!(matches!(
            restarted_settings.saved.preferences.keyboard_layout,
            KeyboardLayout::Layout108
        ));
        assert!(restarted_settings.saved.preferences.rest_reminder.enabled);
        assert_eq!(restarted_settings.saved.preferences.rest_reminder.minutes, 40);
        assert_eq!(restarted_settings.saved.position.unwrap().x, 222);
        assert_eq!(restarted_settings.saved.position.unwrap().y, 333);
        assert!(restarted_settings.saved.click_through);
        // Other healthy installed pack remains completely intact & loadable.
        assert!(restarted_store.load_pack_data("example.zero.omitted").is_ok());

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
            prefs.accessories.get("builtin:hat").unwrap().variant.as_deref(),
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
        assert_eq!(prefs.accessories.get("builtin:hat").unwrap().variant.as_deref(), Some("santa"));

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
}
