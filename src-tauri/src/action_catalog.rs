//! 主窗登记的动作独立于联机生命周期，离线菜单和重连都读同一份目录。
use crate::character_packs::MenuActionSummary;
use crate::desktop::Character;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::Mutex;

#[derive(Deserialize, Serialize)]
enum Timing {
    #[serde(rename = "ms")]
    Short(u32),
    #[serde(rename = "holdMs")]
    Persistent(u32),
}

#[derive(Deserialize, Serialize)]
pub struct PetAction {
    kind: String,
    label: String,
    #[serde(flatten)]
    timing: Timing,
    #[serde(skip_serializing_if = "Option::is_none")]
    character: Option<Character>,
    #[serde(skip_serializing)]
    ai: bool,
}

#[derive(Default)]
pub struct ActionCatalog(Mutex<Option<Vec<PetAction>>>);

impl ActionCatalog {
    pub fn replace(&self, actions: Vec<PetAction>) {
        *self.0.lock().unwrap() = Some(actions);
    }

    pub fn ai_menu(&self) -> Vec<MenuActionSummary> {
        let actions = self.0.lock().unwrap();
        actions
            .as_deref()
            .unwrap_or_default()
            .iter()
            .filter(|action| action.ai)
            .map(|action| MenuActionSummary {
                id: action.kind.clone(),
                label: action.label.clone(),
            })
            .collect()
    }

    pub fn relay_frame(&self) -> Option<String> {
        let guard = self.0.lock().unwrap();
        let actions = guard.as_ref()?;
        let frame = json!({"t":"actionCatalog", "actions":actions}).to_string();
        if frame.len() > 8192 {
            eprintln!("动作目录超过中继单帧限制");
            return None;
        }
        Some(frame)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{from_str, from_value, Value};

    #[test]
    fn menu_and_reconnect_follow_the_latest_registration() {
        let catalog = ActionCatalog::default();
        assert!(catalog.relay_frame().is_none());
        catalog.replace(
            from_value(json!([
                {"kind":"tea","label":"喝茶","ms":700,"ai":false},
                {"kind":"nuzzle","label":"贴贴","character":"布布","ms":4500,"ai":false},
                {"kind":"sleep","label":"睡觉","holdMs":3250,"ai":false},
                {"kind":"wave","label":"挥手","ms":500,"ai":true}
            ]))
            .unwrap(),
        );
        let menu = catalog.ai_menu();
        assert_eq!(menu.len(), 1);
        assert_eq!(menu[0].id, "wave");
        assert_eq!(menu[0].label, "挥手");
        let frame = catalog.relay_frame().unwrap();
        assert_eq!(
            from_str::<Value>(&frame).unwrap(),
            json!({"t":"actionCatalog","actions":[
                {"kind":"tea","label":"喝茶","ms":700},
                {"kind":"nuzzle","label":"贴贴","character":"布布","ms":4500},
                {"kind":"sleep","label":"睡觉","holdMs":3250},
                {"kind":"wave","label":"挥手","ms":500}
            ]})
        );
        assert_eq!(catalog.relay_frame(), Some(frame));
        catalog.replace(vec![]);
        assert!(catalog.ai_menu().is_empty());
        assert_eq!(
            from_str::<Value>(&catalog.relay_frame().unwrap()).unwrap()["actions"],
            json!([])
        );
    }
}
