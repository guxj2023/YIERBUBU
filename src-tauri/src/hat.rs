//! 帽子枚举。单独成文件，让 desktop.rs 相对 main 少改一点。

use serde::{Deserialize, Serialize};

/// 帽子。反序列化是**宽松**的：未知值当没戴。
///
/// 不能用 derive 的严格枚举 —— SettingsFile::load 解析失败会整个退回默认值，
/// 也就是说文件里出现一个未知帽子（新版写的、旧版读的，或者手改过），角色的
/// 尺寸、透明度、配列会一起丢光。
#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) enum HatId {
    #[default]
    None,
    Huangdi,
    Mian,
    Beanie,
    Crown,
    Graduation,
    Santa,
    Wizard,
    Magician,
}

impl HatId {
    /// 从配饰变体 / 旧设置文件 / 协议里的字符串解析。未知值当没戴。
    pub(crate) fn from_variant(raw: &str) -> Self {
        match raw {
            // 旧版叫 zhuangyuan，兼容已有设置文件。
            "huangdi" | "zhuangyuan" => Self::Huangdi,
            "mian" => Self::Mian,
            "beanie" => Self::Beanie,
            "crown" => Self::Crown,
            "graduation" => Self::Graduation,
            "santa" => Self::Santa,
            "wizard" => Self::Wizard,
            "magician" => Self::Magician,
            _ => Self::None,
        }
    }

    /// 协议里的字符串（"none" / "huangdi" / …）。
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Huangdi => "huangdi",
            Self::Mian => "mian",
            Self::Beanie => "beanie",
            Self::Crown => "crown",
            Self::Graduation => "graduation",
            Self::Santa => "santa",
            Self::Wizard => "wizard",
            Self::Magician => "magician",
        }
    }
}

impl<'de> Deserialize<'de> for HatId {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = String::deserialize(deserializer)?;
        Ok(Self::from_variant(&raw))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(raw: &str) -> HatId {
        serde_json::from_value(serde_json::Value::String(raw.to_owned())).unwrap()
    }

    #[test]
    fn hat_strings_round_trip_and_unknown_falls_back() {
        for (raw, expected) in [
            ("none", "none"),
            ("huangdi", "huangdi"),
            ("zhuangyuan", "huangdi"),
            ("mian", "mian"),
            ("beanie", "beanie"),
            ("crown", "crown"),
            ("graduation", "graduation"),
            ("santa", "santa"),
            ("wizard", "wizard"),
            ("magician", "magician"),
            ("unknown", "none"),
        ] {
            let hat = parse(raw);
            assert_eq!(hat.as_str(), expected, "{raw}");
            let saved = serde_json::to_value(hat).unwrap();
            assert_eq!(parse(saved.as_str().unwrap()).as_str(), expected, "{raw}");
        }
    }
}
