//! 房间成员。把协议帧合并到本会话的成员状态，释放锁后再通知窗口。
use super::{client::call_peer, Hub, Session};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager};

/// 退场动画时长，和前端 exit.ts 的 exitMs 对齐。
const EXIT_MS: u64 = 2_700;

/// 角色选择（支持外部角色包）：{packId, memberId}。
#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SelectionView {
    pub pack_id: String,
    pub member_id: String,
}

/// 耳机状态（陪伴模式同步）：是否戴着 + 型号 + 配色（空字符串 = 按角色默认/该型号无配色）。
/// 型号：airpodsMax / earPods / beihaiBear；旧客户端不带 model，按空字符串处理（前端回退 Max）。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HeadphonesView {
    pub on: bool,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub model: String,
}

/// 对端的可见状态。只包含事件，没有任何界面参数。
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerView {
    pub id: String,
    pub nickname: String,
    pub character: String,
    /// 对端当前的键盘配列（"87"/"98"/"104"/"108"）。
    /// 对方窗口要按**对端的**配列画键盘 —— 用本机的配列画，对方按下的键
    /// 在整个键区上的真实位置就会对不上。
    pub keyboard_layout: String,
    /// 对端当前的角色选择（外部角色包用）。旧客户端不带，缺省为 None。
    pub selection: Option<SelectionView>,
    /// 对端是否正在长待机。只用来判重（每帧 state 都带 idle，变了才推）。
    #[serde(skip)]
    pub idle: bool,
    /// 最近一次动作帧（序列化好的 JSON），建窗时回放用。
    /// 对方窗口是收到对端之后才建的，webview 加载又慢一步，
    /// 紧跟 hello 的 entrance 帧到的时候 window.__peer 还不存在，会丢。
    pub anim: Option<String>,
    /// 对端的帽子（帽子 ID）。自己戴什么对方就看到什么 —— 帽子是对外形象的一部分。
    /// 白名单在 hat.ts 里，不认识的值前端当没戴，这里不做校验。
    pub hat: Option<String>,
    /// 对端的耳机状态。旧客户端不带，缺省为 None（前端当没戴）。
    pub headphones: Option<HeadphonesView>,
    /// 对端是否正戴着耳机听歌（摇摆 + 音符）。旧客户端不带，缺省为 false。
    #[serde(default)]
    pub music: bool,
    /// 开始播退场的时刻。remove_peer 要按这个扣掉已经播过的那段 ——
    /// 中继点退出会先演满 2.7 秒再断线，peerBye 到时退场早已结束，
    /// 再整轮等一遍就是窗口空停 2.7 秒。不序列化：前端用不上。
    #[serde(skip)]
    pub exit_at: Option<std::time::Instant>,
}

fn parse_selection(value: &serde_json::Value) -> Option<SelectionView> {
    let object = value.as_object()?;
    let pack_id = object.get("packId")?.as_str()?.to_owned();
    let member_id = object.get("memberId")?.as_str()?.to_owned();
    if pack_id.is_empty() || member_id.is_empty() {
        None
    } else {
        Some(SelectionView { pack_id, member_id })
    }
}

fn parse_headphones(value: &serde_json::Value) -> Option<HeadphonesView> {
    let object = value.as_object()?;
    let on = object.get("on")?.as_bool()?;
    let color: String = object
        .get("color")
        .and_then(|color| color.as_str())
        .unwrap_or_default()
        .chars()
        .take(16)
        .collect();
    let model: String = object
        .get("model")
        .and_then(|model| model.as_str())
        .unwrap_or_default()
        .chars()
        .take(16)
        .collect();
    Some(HeadphonesView { on, color, model })
}

impl PeerView {
    pub(super) fn from_frame(id: String, value: &Value) -> Self {
        Self {
            id,
            nickname: value["nickname"].as_str().unwrap_or("对方").to_owned(),
            character: value["character"].as_str().unwrap_or("一二").to_owned(),
            keyboard_layout: value["keyboardLayout"].as_str().unwrap_or("87").to_owned(),
            hat: value["hat"].as_str().map(str::to_owned),
            selection: parse_selection(&value["selection"]),
            headphones: parse_headphones(&value["headphones"]),
            music: value["music"].as_bool().unwrap_or(false),
            idle: false,
            anim: None,
            exit_at: None,
        }
    }

    /// 旧客户端可能只发送一部分字段。缺失的属性沿用最近一次有效值。
    fn apply_state(&mut self, value: &Value) {
        if let Some(character) = value["character"].as_str() {
            self.character = character.to_owned();
        }
        if let Some(layout) = value["keyboardLayout"].as_str() {
            self.keyboard_layout = layout.to_owned();
        }
        if let Some(hat) = value["hat"].as_str() {
            self.hat = Some(hat.to_owned());
        }
        if let Some(selection) = parse_selection(&value["selection"]) {
            self.selection = Some(selection);
        }
        if let Some(headphones) = parse_headphones(&value["headphones"]) {
            self.headphones = Some(headphones);
        }
        if let Some(music) = value["music"].as_bool() {
            self.music = music;
        }
    }

    fn publish(&self, app: &AppHandle) {
        let payload = serde_json::to_value(self).unwrap_or(Value::Null);
        call_peer(app, &self.id, "onState", payload);
    }
}

impl Session {
    pub(super) fn peers_snapshot(&self) -> Vec<PeerView> {
        self.peers.lock().unwrap().clone()
    }

    pub(super) fn peer_character(&self, id: &str) -> Option<String> {
        self.peers
            .lock()
            .unwrap()
            .iter()
            .find(|p| p.id == id)
            .map(|p| p.character.clone())
    }

    /// 记对端的待机状态。返回 true 表示变了（之前不待机 / 之前待机），
    /// 只有变了才推给窗口，否则每帧 state 都会把正在演的待机打断重来。
    pub(super) fn note_idle(&self, id: &str, idle: bool) -> bool {
        let mut peers = self.peers.lock().unwrap();
        let Some(peer) = peers.iter_mut().find(|p| p.id == id) else {
            return false;
        };
        if peer.idle == idle {
            return false;
        }
        peer.idle = idle;
        true
    }

    /// 记一帧动作。返回 true 表示和上一次不一样（需要推给窗口）。
    /// state 帧里也会带当前动作，每帧 state 都推一次会把正在演的动作打断重来。
    /// 比较只看 kind + on：同一个动作的后续 state 只更新 elapsed / 剩余 ms 快照，
    /// 不是新动作，推过去会被对端当成又一次 on（叠叠乐的转头就被打断了）。
    pub(super) fn note_anim_if_changed(&self, id: &str, frame: &serde_json::Value) -> bool {
        let mut peers = self.peers.lock().unwrap();
        let Some(peer) = peers.iter_mut().find(|p| p.id == id) else {
            return false;
        };
        let same = peer
            .anim
            .as_deref()
            .and_then(|old| serde_json::from_str::<serde_json::Value>(old).ok())
            .map(|old| old.get("kind") == frame.get("kind") && old.get("on") == frame.get("on"))
            .unwrap_or(false);
        peer.anim = Some(frame.to_string());
        !same
    }

    pub(super) fn note_anim(&self, id: &str, frame: &serde_json::Value) {
        let mut peers = self.peers.lock().unwrap();
        if let Some(peer) = peers.iter_mut().find(|p| p.id == id) {
            peer.anim = Some(frame.to_string());
            if frame["kind"].as_str() == Some("exit") && frame["on"].as_bool() == Some(true) {
                peer.exit_at = Some(std::time::Instant::now());
            }
        }
    }

    pub(super) fn set_peer(&self, app: &AppHandle, next: PeerView) {
        let added = {
            let mut peers = self.peers.lock().unwrap();
            if let Some(current) = peers.iter_mut().find(|p| p.id == next.id) {
                *current = next.clone();
                None
            } else {
                peers.push(next.clone());
                Some(peers.clone())
            }
        };
        if let Some(snapshot) = added {
            crate::peer_windows::show_peer_window(app, &snapshot);
        }
        next.publish(app);
    }

    pub(super) fn update_peer(&self, app: &AppHandle, id: &str, frame: &Value) {
        let next = {
            let mut peers = self.peers.lock().unwrap();
            let Some(current) = peers.iter_mut().find(|p| p.id == id) else {
                return;
            };
            current.apply_state(frame);
            current.clone()
        };
        next.publish(app);
    }

    pub(super) fn contains(&self, id: &str) -> bool {
        self.peers.lock().unwrap().iter().any(|p| p.id == id)
    }

    /// 某个人离开了。删掉了就关窗口并重排。
    /// 判断和删除放在同一次持锁里：分两次加锁的话，中间可能被别的线程插进来改，
    /// 前面算的 removed 就不作数了。
    pub(super) fn remove_peer(&self, app: &AppHandle, id: &str) {
        let (remaining, exit_elapsed) = {
            let mut peers = self.peers.lock().unwrap();
            let before = peers.len();
            let exit_elapsed = peers
                .iter()
                .find(|p| p.id == id)
                .and_then(|p| p.exit_at)
                .map(|at| at.elapsed());
            peers.retain(|p| p.id != id);
            if peers.len() == before {
                return; // 本来就不在，什么都不用做
            }
            (peers.clone(), exit_elapsed)
        };
        // 对端可能正在演退场（exit on 之后紧跟 peerBye）。立刻关窗口的话
        // 动画演到一半就没了，所以要等退场播完再关 —— 但只等**还没播完的那截**。
        // 中继点退出会先演满 2.7 秒再断线，等 peerBye 过来时动画其实早就结束了，
        // 再整轮等一遍就是窗口空停 2.7 秒。只有突然断线（没发过 exit 帧）才等满。
        let wait = exit_elapsed
            .map(|elapsed| EXIT_MS.saturating_sub(elapsed.as_millis() as u64))
            .unwrap_or(EXIT_MS);
        // 这里只是延迟「关窗口」这一个动作，peer 列表和布局已经更新了 ——
        // 新加入的人可以立刻排进来，不用等这个窗口消失。
        let app_for_close = app.clone();
        let id_for_close = id.to_owned();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(wait)).await;
            // 这 2.7 秒里对端可能又加回来了。确认一下再关，
            // 别把刚建好的新窗口关掉。
            let still_gone = app_for_close
                .try_state::<Hub>()
                .map(|hub| !hub.session().contains(&id_for_close))
                .unwrap_or(true);
            if still_gone {
                crate::peer_windows::close_peer_window(&app_for_close, &id_for_close);
            }
        });
        crate::peer_windows::sync_peer_windows(app, &remaining);
    }

    pub(super) fn clear_peers(&self, app: &AppHandle) {
        let had = {
            let mut peers = self.peers.lock().unwrap();
            let had = !peers.is_empty();
            peers.clear();
            had
        };
        if had {
            crate::peer_windows::close_all_peer_windows(app);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_headphones_frame_and_rejects_invalid() {
        let value = json!({ "on": true, "color": "blue", "model": "beihaiBear" });
        assert_eq!(
            parse_headphones(&value),
            Some(HeadphonesView {
                on: true,
                color: "blue".into(),
                model: "beihaiBear".into()
            })
        );
        assert_eq!(
            parse_headphones(&json!({ "on": false })),
            Some(HeadphonesView {
                on: false,
                color: String::new(),
                model: String::new()
            })
        );
        assert_eq!(parse_headphones(&json!(null)), None);
        assert_eq!(parse_headphones(&json!({ "color": "blue" })), None);
        let long = "x".repeat(40);
        let parsed =
            parse_headphones(&json!({ "on": true, "color": long, "model": long })).unwrap();
        assert_eq!(parsed.color.chars().count(), 16);
        assert_eq!(parsed.model.chars().count(), 16);
    }

    #[test]
    fn headphones_view_serializes_model_and_defaults_missing_fields() {
        let view: HeadphonesView = serde_json::from_str(r#"{"on":true,"color":"blue"}"#).unwrap();
        assert_eq!(view.model, "");
        let json = serde_json::to_value(HeadphonesView {
            on: true,
            color: "bear-pink".into(),
            model: "beihaiBear".into(),
        })
        .unwrap();
        assert_eq!(json["model"], "beihaiBear");
        assert_eq!(json["color"], "bear-pink");
    }

    #[test]
    fn relay_contract_preserves_missing_fields_and_applies_explicit_changes() {
        let cases: Value = serde_json::from_str(crate::net::CONTRACT).unwrap();
        let hello = &cases["peer"];
        let mut peer = PeerView::from_frame(hello["id"].as_str().unwrap().to_owned(), hello);
        assert!(peer.selection.is_none() && peer.headphones.is_none() && !peer.music);
        for step in cases["states"].as_array().unwrap() {
            peer.apply_state(&step["wire"]);
            let actual = serde_json::to_value(&peer).unwrap();
            for (key, expected) in step["expected"].as_object().unwrap() {
                assert_eq!(actual.get(key), Some(expected), "{key}");
            }
        }
    }
}
