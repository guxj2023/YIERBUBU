//! 陪伴模式入口。配置草稿由 config 持久化，session 负责连接，peers 保存成员，
//! client 和 commands 分别对接桌面事件与前端命令。

mod client;
pub(crate) mod commands;
mod config;
pub(crate) mod input_report;
mod peers;
#[cfg(test)]
mod relay_test;
mod session;

#[cfg(test)]
const CONTRACT: &str = include_str!("../../../relay/test/contract.json");

pub(crate) use client::play_touch_from_menu;
pub use client::{broadcast_peer_prefs, broadcast_state};
pub use input_report::{note_key, note_key_release};
pub(crate) use input_report::{
    note_mouse_move, note_mouse_press, note_mouse_release, note_mouse_scroll,
};

pub use config::Companion;
pub use peers::{HeadphonesView, PeerView, SelectionView};
use session::Session;

use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering},
        Arc, Mutex,
    },
};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::watch;

use crate::desktop::Character;

/// 默认中继地址（内测用）。设置页暂时不暴露地址，要换改这一行。
pub const DEFAULT_ADDR: &str = "wss://pet-companion-relay.app.workbuddy.host/?sharecode=VCYXUQH3BT";

/// 右键菜单「房间」子菜单要的全部状态：草稿（输入框）+ 当前会话实际身份。
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RoomMenuStatus {
    pub room: String,
    pub nickname: String,
    pub auto_join: bool,
    pub joined: bool,
    pub connected: bool,
    /// 当前会话实际加入的房间 / 昵称；未加入时为空串。编辑草稿不影响当前会话。
    pub joined_room: String,
    pub joined_nickname: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanionView {
    companion: Companion,
    /// 自己的 outbound 通道是否已经连上。
    connected: bool,
    /// 这次启动有没有进房间。false = 只在线，不协同。
    joined: bool,
    peers: Vec<PeerView>,
}

pub struct Hub {
    path: PathBuf,
    config: Mutex<Companion>,
    /// 与输入框草稿分开。切换时整份替换房间身份、发送通道和成员列表。
    active: watch::Sender<Arc<Session>>,
    /// 我自己最后一次上报的动作帧，以及它的开始时刻。
    ///
    /// 随 state 一起发 —— 不然中途进房间的人只拿到角色和帽子，看不到我正在睡觉。
    /// 手动触发的动作带固定时长（到点自己醒），自动待机的不带（一直睡到有活动），
    /// 所以得记住开始时刻，给新人发**剩余时长**而不是原始时长。
    my_anim: Mutex<Option<(serde_json::Value, std::time::Instant)>>,
    /// 长待机状态：这段待机开始的时刻。待机是**状态**（空闲多久），
    /// 睡觉只是它目前的呈现方式 —— 所以这里不存动作名。
    my_idle: Mutex<Option<std::time::Instant>>,
    /// 我自己当前上报给房间的耳机状态。前端耳机状态机随动作摘戴（待机/退场等），
    /// 不只是设置里的开关，所以由主窗每次变化时调用 `set_companion_headphones` 更新；
    /// 还没上报过时回退到设置文件里的配饰开关。
    my_headphones: Mutex<Option<HeadphonesView>>,
    /// 我自己当前上报给房间的听歌状态（戴着耳机正在放音乐）。主窗随媒体监听变化更新，
    /// 还没上报过时视为没在听。
    my_music: Mutex<Option<bool>>,
}

pub(crate) fn publish_actions(app: &AppHandle) {
    let Some(hub) = app.try_state::<Hub>() else {
        return;
    };
    let session = hub.session();
    if !session.joined() {
        return;
    }
    if let (Some(tx), Some(frame)) = (
        session.sender(),
        app.state::<crate::action_catalog::ActionCatalog>().relay_frame(),
    ) {
        let _ = tx.send(frame);
    }
}

impl Hub {
    fn new(path: PathBuf, config: Companion, fallback: impl FnOnce() -> String) -> Self {
        let initial = Session::new(config.clone(), config.auto_join, fallback);
        Self {
            path,
            config: Mutex::new(config),
            active: watch::Sender::new(initial),
            my_anim: Mutex::new(None),
            my_idle: Mutex::new(None),
            my_headphones: Mutex::new(None),
            my_music: Mutex::new(None),
        }
    }

    fn session(&self) -> Arc<Session> {
        self.active.borrow().clone()
    }

    fn switch_session(&self, config: Companion, joined: bool, fallback: impl FnOnce() -> String) {
        self.active
            .send_replace(Session::new(config, joined, fallback));
    }

    fn draft(&self) -> Companion {
        self.config.lock().unwrap().clone()
    }

    fn view(&self) -> CompanionView {
        let session = self.session();
        CompanionView {
            companion: self.draft(),
            connected: session.connected(),
            joined: session.joined(),
            peers: session.peers_snapshot(),
        }
    }

    pub fn peer_character(&self, id: &str) -> Option<String> {
        self.session().peer_character(id)
    }

    /// 右键菜单同时显示草稿和实际加入的房间。
    pub fn room_menu_status(&self) -> RoomMenuStatus {
        let config = self.draft();
        let session = self.session();
        let joined = session.joined();
        RoomMenuStatus {
            room: config.room,
            nickname: config.nickname,
            auto_join: config.auto_join,
            joined,
            connected: session.connected(),
            joined_room: session.identity.room.clone(),
            joined_nickname: if joined {
                session.identity.nickname.clone()
            } else {
                String::new()
            },
        }
    }

    pub fn peers_snapshot(&self) -> Vec<PeerView> {
        self.session().peers_snapshot()
    }

    fn send_frame(&self, frame: Value) -> Result<(), String> {
        self.session().send_frame(frame)
    }

    /// 摸鱼/睡觉/进场/离场这类动画事件。只传「种类 + 起/止」：
    /// 两端用同一份绘制代码，接收端按自己的时钟起算即可，传时间没有意义
    /// （相位差就是网络延迟，传 elapsed 也补不回来）。
    fn send_anim(
        &self,
        app: &AppHandle,
        kind: &str,
        on: bool,
        ms: Option<u64>,
    ) -> Result<(), String> {
        // ms 只在手动触发的长动作上出现：对端收到它就知道该演多久、
        // 并且要和自己一样免疫键鼠打断。自动待机不发这个字段。
        let frame = json!({ "kind": kind, "on": on, "ms": ms });
        // 记下来，随 state 发给中途进房间的人。只记「开着」的动作 ——
        // 关掉（on=false）时对端本来就该停，没必要再补一帧旧状态。
        *self.my_anim.lock().unwrap() = if on {
            Some((frame.clone(), std::time::Instant::now()))
        } else {
            None
        };
        let result = self.send_frame(json!({ "t": "anim", "kind": kind, "on": on, "ms": ms }));
        // 中继只在收到 state 时刷新「最后一帧快照」。动作起止后各广播一次 state：
        // 否则动作进行中广播过 state（改帽子/配列等）后，中继里会留着带 anim:on 的旧快照，
        // 动作结束后新进房间的人会看到对端永远停在这个动作上。
        crate::net::broadcast_state(app);
        result
    }

    /// 对方窗口右键菜单触发的动作（叠叠乐）：只定向发给对方一人，让他的主窗像本机
    /// 触发一样演并广播 anim（发起方的对方窗口就靠那条广播同步画面）。
    /// 不记 my_anim、不广播 state —— 发起方自己的主窗并没有在演，别让中途进来的人补帧。
    fn send_peer_action(&self, kind: &str, to: &str) -> Result<(), String> {
        self.send_frame(json!({
            "t": "anim",
            "kind": kind,
            "on": true,
            "ms": null,
            "to": to,
            "target": "peer",
        }))
    }
}

impl Session {
    /// 揉头/捏脸。坐标是**相对桌宠的场景坐标**（600×500 那套），
    /// 所以两边窗口大小、缩放、屏幕位置不同也不会错位。
    fn send_touch(
        &self,
        target: &str,
        kind: &str,
        x: f64,
        y: f64,
        on: bool,
        to: Option<&str>,
    ) -> Result<(), String> {
        self.send_frame(json!({
            "t": "touch",
            "target": target,
            "kind": kind,
            "x": x,
            "y": y,
            "on": on,
            // 多对端下要指明给谁，中继只投递给这一个人；不带就广播。
            "to": to,
        }))
    }
}

pub fn setup(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let path = app.path().app_config_dir()?.join("companion.json");
    let config = Companion::load(&path);
    let hub = Hub::new(path, config, || client::local_character(app));
    let sessions = hub.active.subscribe();
    app.manage(hub);
    client::start(app.clone(), sessions);
    Ok(())
}

pub fn character_name(character: Character) -> &'static str {
    match character {
        Character::一二 => "一二",
        Character::布布 => "布布",
    }
}
