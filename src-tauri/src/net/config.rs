//! 持久化房间草稿和自动加入偏好。只有用户主动加入时才把草稿变为当前身份。
use super::{Hub, DEFAULT_ADDR};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{fs, path::Path};

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Companion {
    /// 下次启动自动加入 `room`，**默认是关的**：新装不替用户选房间，只保持在线；
    /// 用户自己填了房间并勾选后，才会在启动时自动进那一间。房间码为空时始终只在线。
    pub auto_join: bool,
    /// 自己本机的身份，首次启动时生成并保存，之后不变。
    pub id: String,
    pub addr: String,
    /// 记住的房间码（右键菜单「房间」子菜单输入框）。点「退出房间」不清空，方便再点回去。
    pub room: String,
    pub nickname: String,
}

impl Default for Companion {
    fn default() -> Self {
        Self {
            // 新装默认只在线、不进任何房间：房间号和「自动加入」都交给用户自己填/勾。
            auto_join: false,
            id: String::new(),
            addr: DEFAULT_ADDR.into(),
            room: String::new(),
            nickname: String::new(),
        }
    }
}

impl Companion {
    fn decode(raw: Value) -> serde_json::Result<Self> {
        // 仅迁移旧版明确保存的 enabled。新字段优先，只有房间草稿时不自动加入。
        let legacy = raw
            .get("enabled")
            .and_then(Value::as_bool)
            .filter(|_| raw.get("autoJoin").is_none());
        let mut config: Self = serde_json::from_value(raw)?;
        if let Some(enabled) = legacy {
            config.auto_join = enabled;
        }
        Ok(config)
    }

    pub(super) fn load(path: &Path) -> Self {
        let config = match fs::read(path) {
            Ok(bytes) => match serde_json::from_slice(&bytes).and_then(Self::decode) {
                Ok(config) => config,
                Err(error) => {
                    eprintln!("failed to read companion settings: {error}");
                    return Self::default().normalized();
                }
            },
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Self::default(),
            Err(error) => {
                eprintln!("failed to open companion settings: {error}");
                return Self::default().normalized();
            }
        };
        // 不进房也需要固定身份，否则重启后同一台电脑会在日榜上重复出现。
        let fresh = config.id.is_empty();
        let config = config.normalized();
        if fresh {
            if let Err(error) = save(path, &config) {
                eprintln!("failed to save companion identity: {error}");
            }
        }
        config
    }

    fn normalized(mut self) -> Self {
        let trimmed = self.addr.trim();
        self.addr = if trimmed.is_empty() {
            DEFAULT_ADDR.into()
        } else {
            trimmed.to_owned()
        };
        // 房间码不补默认值：空就是不在任何房间。
        self.room = self.room.trim().to_owned();
        self.nickname = self.nickname.trim().to_owned();
        if self.id.is_empty() {
            self.id = uuid::Uuid::new_v4().simple().to_string();
        }
        // 房间码为空时保留「自动加入」的勾选：用户只是还没填完房间，
        // 填上之后下次启动照样自动进；真正的进房条件是 auto_join && !room.is_empty()。
        self
    }

    fn valid(&self) -> Result<(), String> {
        if !self.addr.starts_with("ws://") && !self.addr.starts_with("wss://") {
            return Err("地址需要以 ws:// 或 wss:// 开头".into());
        }
        if self.room.chars().count() > 32 {
            return Err("房间码太长".into());
        }
        Ok(())
    }
}

impl Hub {
    /// 同一把锁内读取、修改并保存。落盘失败时内存仍是上一次成功保存的草稿。
    pub(super) fn edit_config(
        &self,
        change: impl FnOnce(&mut Companion),
    ) -> Result<Companion, String> {
        let mut draft = self.config.lock().unwrap();
        let mut next = draft.clone();
        change(&mut next);
        let next = next.normalized();
        next.valid()?;
        save(&self.path, &next)?;
        *draft = next.clone();
        Ok(next)
    }
}

fn save(path: &Path, config: &Companion) -> Result<(), String> {
    if let Some(directory) = path.parent() {
        fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    }
    let temp = path.with_extension(format!("{}.tmp", std::process::id()));
    let bytes = serde_json::to_vec_pretty(config).map_err(|error| error.to_string())?;
    if let Err(error) = fs::write(&temp, bytes).and_then(|_| fs::rename(&temp, path)) {
        let _ = fs::remove_file(&temp);
        return Err(error.to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn test_hub() -> (tempfile::TempDir, Hub) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("companion.json");
        let hub = Hub::new(path, Companion::default(), || "default".into());
        (dir, hub)
    }

    #[test]
    fn lobby_identity_survives_restarts_without_replacing_unreadable_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("companion.json");
        let first = Companion::load(&path);
        assert!(!first.auto_join && !first.id.is_empty());
        assert_eq!(first.id, Companion::load(&path).id);
        fs::write(&path, b"{").unwrap();
        let _ = Companion::load(&path);
        assert_eq!(fs::read(path).unwrap(), b"{");
    }

    #[test]
    fn only_missing_client_ids_are_generated() {
        let fresh = Companion::default().normalized();
        let id = uuid::Uuid::parse_str(&fresh.id).unwrap();
        assert_eq!(id.get_version_num(), 4);
        assert_eq!(fresh.id, id.simple().to_string());
        let existing = Companion::decode(json!({"id":"19adfe77123"})).unwrap();
        assert_eq!(existing.normalized().id, "19adfe77123");
    }

    /// 老配置（只有 enabled）迁移：当作「记住并自动加入」；显式写了 autoJoin:false 的不动。
    #[test]
    fn migrates_legacy_enabled_to_auto_join() {
        let raw: serde_json::Value =
            serde_json::from_str(r#"{"enabled":true,"room":"yierbubu"}"#).expect("json");
        let config = Companion::decode(raw).unwrap();
        assert!(config.auto_join);

        let raw: serde_json::Value =
            serde_json::from_str(r#"{"enabled":true,"autoJoin":false,"room":"a"}"#).expect("json");
        let config = Companion::decode(raw).unwrap();
        assert!(!config.auto_join, "显式关掉不能被迁移打开");
    }

    #[test]
    fn room_draft_without_an_explicit_opt_in_stays_in_lobby() {
        for raw in [
            json!({"room":"draft"}),
            json!({"room":"draft","enabled":false}),
        ] {
            let config = Companion::decode(raw).unwrap();
            assert!(!config.auto_join);
        }
    }

    /// 只在线（房间码为空）是合法状态：app 开着就连中继，房间只决定协不协同。
    #[test]
    fn allows_online_without_room() {
        let config = Companion {
            room: String::new(),
            ..Companion::default()
        };
        assert!(config.normalized().valid().is_ok());
    }

    /// 新装默认：房间码为空、「自动加入」关闭，启动只在线、不进任何房间。
    #[test]
    fn fresh_install_defaults_to_lobby_only() {
        let fresh = Companion::default().normalized();
        assert!(fresh.room.is_empty(), "新装不应预填房间号");
        assert!(!fresh.auto_join, "新装不应默认自动加入房间");
        assert!(
            !(fresh.auto_join && !fresh.room.is_empty()),
            "启动时不应自动进房"
        );
    }

    /// 房间码清空时保留「自动加入」的勾选（只是还没填房间），但启动不会进空房间。
    #[test]
    fn empty_room_keeps_auto_join_but_stays_online() {
        let config = Companion {
            room: "   ".into(),
            auto_join: true,
            ..Companion::default()
        }
        .normalized();
        assert!(config.room.is_empty());
        assert!(config.auto_join);
        assert!(!(config.auto_join && !config.room.is_empty()));
    }

    /// 回归：调用方持有 config 锁时再调用 save，旧实现会在 save 内部二次加锁直接死锁。
    #[test]
    fn save_while_holding_config_lock() {
        let (_dir, hub) = test_hub();
        let next = Companion {
            room: "regression".into(),
            ..Companion::default()
        };
        let _guard = hub.config.lock().unwrap();
        save(&hub.path, &next).expect("save should succeed");
        drop(_guard);
        let stored = std::fs::read_to_string(&hub.path).expect("config written");
        assert!(stored.contains("regression"));
    }

    #[test]
    fn failed_save_keeps_draft_and_current_session() {
        let (_dir, hub) = test_hub();
        fs::create_dir(&hub.path).unwrap();
        let before = hub.room_menu_status();
        let saved = hub.edit_config(|draft| draft.room = "not-persisted".into());
        assert!(saved.is_err());
        assert_eq!(hub.room_menu_status(), before);
        assert!(!hub
            .path
            .with_extension(format!("{}.tmp", std::process::id()))
            .exists());
    }

    #[test]
    fn editing_draft_keeps_the_joined_identity_frozen() {
        let (_dir, hub) = test_hub();
        let saved = hub
            .edit_config(|draft| {
                draft.room = " room-a ".into();
                draft.nickname = " one ".into();
            })
            .unwrap();
        hub.switch_session(saved, true, || unreachable!());
        hub.edit_config(|draft| {
            draft.room = "room-b".into();
            draft.nickname = "two".into();
            draft.auto_join = true;
        })
        .unwrap();
        let menu = hub.room_menu_status();
        assert_eq!(
            (menu.room.as_str(), menu.nickname.as_str()),
            ("room-b", "two")
        );
        assert_eq!(
            (menu.joined_room.as_str(), menu.joined_nickname.as_str()),
            ("room-a", "one")
        );
        let stored = Companion::load(&hub.path);
        assert_eq!(stored.room, "room-b");
        assert!(stored.auto_join);
    }
}
