//! 陪伴模式的传输层：同一地址上的两人房间，一条 WebSocket。
//!
//! 协议只传事件——活动状态、问候、互动动作。位置、缩放、按键细节全部留在本机，
//! 所以对端看到的构图由它自己的设置决定，不需要互相同步场景参数。
//!
//! 中继是独立的服务（yierbubu-relay），这里只做客户端。

mod client;
pub(crate) mod commands;
pub(crate) mod input_report;

pub use client::{broadcast_peer_prefs, broadcast_state};
pub(crate) use client::play_touch_from_menu;
pub use input_report::{note_key, note_key_release};
pub(crate) use input_report::{
    note_mouse_move, note_mouse_press, note_mouse_release, note_mouse_scroll,
};

use client::{call_peer, restart};

/// 退场动画时长，和前端 exit.ts 的 exitMs 对齐。
const EXIT_MS: u64 = 2_700;

use std::{
    fs,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering},
        Mutex,
    },
    time::Duration,
};

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::{
    net::TcpStream,
    sync::mpsc,
};
use tokio_tungstenite::{connect_async, tungstenite::Message};

use crate::{
    desktop::Character,
};

/// 默认中继地址（内测用）。设置页暂时不暴露地址，要换改这一行。
pub const DEFAULT_ADDR: &str =
    "wss://pet-companion-relay.app.workbuddy.host/?sharecode=VCYXUQH3BT";
/// 新装默认进的房间（就是以前写死的那一间）。
/// 房间可配：设置页能改成别的、也能退出；这个值只影响「从没配置过」的新装。
pub const DEFAULT_ROOM: &str = "yierbubu";
const RECONNECT_DELAY: Duration = Duration::from_secs(2);

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Companion {
    /// 下次启动自动加入 `room`，**默认是开的**：新装会直接回到 `DEFAULT_ROOM`，
    /// 之后回到你最后填的那一间；取消勾选才不自动进。房间码为空时启动只在线。
    pub auto_join: bool,
    /// 自己本机的身份，首次保存时生成，之后不变。
    pub id: String,
    pub addr: String,
    /// 记住的房间码（右键菜单「房间」子菜单输入框）。点「退出房间」不清空，方便再点回去。
    pub room: String,
    pub nickname: String,
}

impl Default for Companion {
    fn default() -> Self {
        Self {
            // 新装即加入默认房间：和以前写死的行为一致，用户不用先配再连。
            auto_join: true,
            id: String::new(),
            addr: DEFAULT_ADDR.into(),
            room: DEFAULT_ROOM.into(),
            nickname: String::new(),
        }
    }
}

/// 老版本的配置里只有 `enabled`，它同时表示「现在就加入」和「下次自动加入」。
/// 文件里没有 `autoJoin` 字段时沿用 `enabled`，迁移一次，用户不用回去重新勾。
/// 新模型里没有 `enabled`：app 只要开着就在线，房间只决定协不协同。
fn with_legacy_auto_join(mut config: Companion, raw: &serde_json::Value) -> Companion {
    if raw.get("autoJoin").is_none() {
        config.auto_join = raw
            .get("enabled")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(true);
    }
    config
}

impl Companion {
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
            self.id = new_id();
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

/// 右键菜单「房间」子菜单要的全部状态：草稿（输入框）+ 当前会话实际身份。
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RoomMenuStatus {
    pub room: String,
    pub nickname: String,
    pub auto_join: bool,
    pub joined: bool,
    pub connected: bool,
    /// 当前会话实际加入的房间 / 昵称；没加入时为空串。输入框改了但还没点「重新加入」时和草稿不同。
    pub joined_room: String,
    pub joined_nickname: String,
}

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
    /// 当前连接会话用的配置快照：`restart` 时从 `config` 拍下（默认昵称也在那时定成角色名）。
    /// 输入框草稿（room / nickname）边输边存进 `config`，但不影响已经连上的会话，
    /// 否则改一个字就会在断线重连时把连接带进另一个房间。
    active: Mutex<Companion>,
    outbound: Mutex<Option<mpsc::UnboundedSender<String>>>,
    /// 每次重新配置就 +1，旧任务看到代数变了会自己退出。
    generation: Mutex<u64>,
    /// 房间里的其他人。人数不限，按加入顺序排。
    peers: Mutex<Vec<PeerView>>,
    /// 这次启动有没有进房间。false = 只在线（中继那边能看到人，但不协同）。
    /// 不落盘：下次启动还是看 `auto_join`。
    joined: Mutex<bool>,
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

impl Hub {
    fn generation(&self) -> u64 {
        *self.generation.lock().unwrap()
    }

    fn alive(&self, generation: u64) -> bool {
        self.generation() == generation
    }

    /// 落盘。**调用方负责提供配置内容**：这个函数绝不自己加 config 锁——
    /// 之前它内部再 lock 一次，而调用方已经持锁，std::sync::Mutex 不可重入，直接死锁。
    fn save(&self, config: &Companion) -> Result<(), String> {
        if let Some(directory) = self.path.parent() {
            fs::create_dir_all(directory).map_err(|error| error.to_string())?;
        }
        let temp = self
            .path
            .with_extension(format!("{}.tmp", std::process::id()));
        let bytes = serde_json::to_vec_pretty(config).map_err(|error| error.to_string())?;
        fs::write(&temp, bytes)
            .and_then(|_| fs::rename(&temp, &self.path))
            .map_err(|error| error.to_string())
    }

    /// 记对端的待机状态。返回 true 表示变了（之前不待机 / 之前待机），
    /// 只有变了才推给窗口，否则每帧 state 都会把正在演的待机打断重来。
    fn note_idle(&self, id: &str, idle: bool) -> bool {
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
    fn note_anim_if_changed(&self, id: &str, frame: &serde_json::Value) -> bool {
        let mut peers = self.peers.lock().unwrap();
        let Some(peer) = peers.iter_mut().find(|p| p.id == id) else {
            return false;
        };
        let same = peer.anim.as_deref()
            .and_then(|old| serde_json::from_str::<serde_json::Value>(old).ok())
            .map(|old| old.get("kind") == frame.get("kind") && old.get("on") == frame.get("on"))
            .unwrap_or(false);
        peer.anim = Some(frame.to_string());
        !same
    }

    fn note_anim(&self, id: &str, frame: &serde_json::Value) {
        let mut peers = self.peers.lock().unwrap();
        if let Some(peer) = peers.iter_mut().find(|p| p.id == id) {
            peer.anim = Some(frame.to_string());
            if frame["kind"].as_str() == Some("exit") && frame["on"].as_bool() == Some(true) {
                peer.exit_at = Some(std::time::Instant::now());
            }
        }
    }

    fn view(&self) -> CompanionView {
        CompanionView {
            companion: self.config.lock().unwrap().clone(),
            connected: self.outbound.lock().unwrap().is_some(),
            joined: *self.joined.lock().unwrap(),
            peers: self.peers.lock().unwrap().clone(),
        }
    }

    /// 按 id 查对端角色。右键对方窗口时菜单主题要跟那个对端走。
    pub fn peer_character(&self, id: &str) -> Option<String> {
        self.peers
            .lock()
            .unwrap()
            .iter()
            .find(|p| p.id == id)
            .map(|p| p.character.clone())
    }

    /// 右键菜单「房间」子菜单用：输入框草稿 + 当前会话实际加入的房间/昵称。
    pub fn room_menu_status(&self) -> RoomMenuStatus {
        let config = self.config.lock().unwrap().clone();
        let active = self.active.lock().unwrap().clone();
        let joined = *self.joined.lock().unwrap();
        RoomMenuStatus {
            room: config.room,
            nickname: config.nickname,
            auto_join: config.auto_join,
            joined,
            connected: self.outbound.lock().unwrap().is_some(),
            joined_room: if joined { active.room } else { String::new() },
            joined_nickname: if joined { active.nickname } else { String::new() },
        }
    }

    /// 给窗口布局用：当前房间里都有谁。
    pub fn peers_snapshot(&self) -> Vec<PeerView> {
        self.peers.lock().unwrap().clone()
    }

    /// 插入或更新一个对端，然后把最新状态推给它的窗口。
    /// 新来的人先建窗口再推状态：反过来的话这条会发给一个还不存在的窗口，直接丢掉。
    fn set_peer(&self, app: &AppHandle, next: PeerView) {
        let (added, snapshot) = {
            let mut peers = self.peers.lock().unwrap();
            let added = match peers.iter_mut().find(|p| p.id == next.id) {
                Some(current) => {
                    *current = next.clone();
                    false
                }
                None => {
                    peers.push(next.clone());
                    true
                }
            };
            (added, peers.clone())
        };
        // 窗口操作不持 peers 锁：主线程上的命令（pet_menu_state 等）也会拿这把锁。
        if added {
            crate::peer_windows::show_peer_window(app, &snapshot);
        }
        // 直接调 JS —— emit_to 到不了运行时创建的 webview。
        // 这条要是丢了，对方窗口角色永远停在引擎默认值。
        let payload = serde_json::to_value(&next).unwrap_or(serde_json::Value::Null);
        call_peer(app, &next.id, "onState", payload);
    }

    /// 角色或配列变了。只在有人在房间里时才改，改完走 set_peer 推给窗口。
    fn update_peer(
        &self,
        app: &AppHandle,
        id: &str,
        character: Option<String>,
        keyboard_layout: Option<String>,
        hat: Option<String>,
        selection: Option<SelectionView>,
        headphones: Option<HeadphonesView>,
        music: Option<bool>,
    ) {
        let next = {
            let mut peers = self.peers.lock().unwrap();
            let Some(current) = peers.iter_mut().find(|p| p.id == id) else {
                return;
            };
            // 缺字段就沿用旧值，别把对端角色重置成默认。
            if let Some(character) = character {
                current.character = character;
            }
            if let Some(layout) = keyboard_layout {
                current.keyboard_layout = layout;
            }
            if let Some(hat) = hat {
                current.hat = Some(hat);
            }
            if let Some(selection) = selection {
                current.selection = Some(selection);
            }
            if let Some(headphones) = headphones {
                current.headphones = Some(headphones);
            }
            if let Some(music) = music {
                current.music = music;
            }
            current.clone()
        };
        self.set_peer(app, next);
    }

    fn contains(&self, id: &str) -> bool {
        self.peers.lock().unwrap().iter().any(|p| p.id == id)
    }

    /// 某个人离开了。删掉了就关窗口并重排。
    /// 判断和删除放在同一次持锁里：分两次加锁的话，中间可能被别的线程插进来改，
    /// 前面算的 removed 就不作数了。
    fn remove_peer(&self, app: &AppHandle, id: &str) {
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
                .map(|hub| !hub.contains(&id_for_close))
                .unwrap_or(true);
            if still_gone {
                crate::peer_windows::close_peer_window(&app_for_close, &id_for_close);
            }
        });
        crate::peer_windows::sync_peer_windows(app, &remaining);
    }

    fn clear_peers(&self, app: &AppHandle) {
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

    /// 往中继发一帧。没连上就报错，调用方自己决定要不要吞。
    fn send_frame(&self, frame: serde_json::Value) -> Result<(), String> {
        // 只在在线、没进房间：中继会直接丢掉房间帧，这边干脆不发。
        if !*self.joined.lock().unwrap() {
            return Err("不在任何房间".into());
        }
        let sender = self
            .outbound
            .lock()
            .unwrap()
            .clone()
            .ok_or("还没连上对方")?;
        sender
            .send(frame.to_string())
            .map_err(|_| "连接已断开".to_string())
    }

    /// 摸鱼/睡觉/进场/离场这类动画事件。只传「种类 + 起/止」：
    /// 两端用同一份绘制代码，接收端按自己的时钟起算即可，传时间没有意义
    /// （相位差就是网络延迟，传 elapsed 也补不回来）。
    fn send_anim(&self, app: &AppHandle, kind: &str, on: bool, ms: Option<u64>) -> Result<(), String> {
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

    /// 揉头/捏脸。坐标是**相对桌宠的场景坐标**（600×500 那套），
    /// 所以两边窗口大小、缩放、屏幕位置不同也不会错位。
    pub(crate) fn send_touch(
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

fn new_id() -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_nanos())
        .unwrap_or(0);
    format!("{nanos:x}{:x}", std::process::id())
}

pub fn setup(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let path = app.path().app_config_dir()?.join("companion.json");
    let config = match fs::read(&path) {
        Ok(bytes) => {
            let raw = serde_json::from_slice::<serde_json::Value>(&bytes).ok();
            let parsed = serde_json::from_slice::<Companion>(&bytes).unwrap_or_else(|error| {
                eprintln!("failed to read companion settings: {error}");
                Companion::default()
            });
            let parsed = match raw {
                Some(raw) => with_legacy_auto_join(parsed, &raw),
                None => parsed,
            };
            parsed.normalized()
        }
        Err(error) => {
            if error.kind() != std::io::ErrorKind::NotFound {
                eprintln!("failed to open companion settings: {error}");
            }
            Companion::default().normalized()
        }
    };
    // app 开着就连中继（中继据此统计谁在用）；进不进房间只看「记住并自动加入」。
    let joined = config.auto_join && !config.room.is_empty();
    app.manage(Hub {
        path,
        active: Mutex::new(config.clone()),
        config: Mutex::new(config),
        outbound: Mutex::new(None),
        generation: Mutex::new(0),
        peers: Mutex::new(Vec::new()),
        joined: Mutex::new(joined),
        my_anim: Mutex::new(None),
        my_idle: Mutex::new(None),
        my_headphones: Mutex::new(None),
        my_music: Mutex::new(None),
    });
    restart(app);
    Ok(())
}

pub fn character_name(character: Character) -> &'static str {
    match character {
        Character::一二 => "一二",
        Character::布布 => "布布",
    }
}

// ---------------------------------------------------------------- 中继


#[cfg(test)]
mod tests {
    use super::*;

    fn test_hub() -> Hub {
        Hub {
            path: std::env::temp_dir().join("yb-companion-regression.json"),
            config: Mutex::new(Companion::default()),
            active: Mutex::new(Companion::default()),
            outbound: Mutex::new(None),
            generation: Mutex::new(0),
            peers: Mutex::new(Vec::new()),
            joined: Mutex::new(false),
            my_anim: Mutex::new(None),
            my_idle: Mutex::new(None),
            my_headphones: Mutex::new(None),
            my_music: Mutex::new(None),
        }
    }

    /// 老配置（只有 enabled）迁移：当作「记住并自动加入」；显式写了 autoJoin:false 的不动。
    #[test]
    fn migrates_legacy_enabled_to_auto_join() {
        let raw: serde_json::Value = serde_json::from_str(r#"{"enabled":true,"room":"yierbubu"}"#)
            .expect("json");
        let config = with_legacy_auto_join(serde_json::from_value(raw.clone()).unwrap(), &raw);
        assert!(config.auto_join);

        let raw: serde_json::Value =
            serde_json::from_str(r#"{"enabled":true,"autoJoin":false,"room":"a"}"#).expect("json");
        let config = with_legacy_auto_join(serde_json::from_value(raw.clone()).unwrap(), &raw);
        assert!(!config.auto_join, "显式关掉不能被迁移打开");
    }

    /// 只在线（房间码为空）是合法状态：app 开着就连中继，房间只决定协不协同。
    #[test]
    fn allows_online_without_room() {
        let config = Companion { room: String::new(), ..Companion::default() };
        assert!(config.normalized().valid().is_ok());
    }

    /// 新装默认：房间码就是 DEFAULT_ROOM，且「记住并自动加入」是勾着的。
    #[test]
    fn fresh_install_defaults_to_the_room() {
        let fresh = Companion::default().normalized();
        assert_eq!(fresh.room, DEFAULT_ROOM);
        assert!(fresh.auto_join, "默认应该勾着「记住」");
    }

    /// 房间码清空时保留「自动加入」的勾选（只是还没填房间），但启动不会进空房间。
    #[test]
    fn empty_room_keeps_auto_join_but_stays_online() {
        let config = Companion { room: "   ".into(), auto_join: true, ..Companion::default() }
            .normalized();
        assert!(config.room.is_empty());
        assert!(config.auto_join);
        assert!(!(config.auto_join && !config.room.is_empty()));
    }

    /// 回归：调用方持有 config 锁时再调用 save，旧实现会在 save 内部二次加锁直接死锁。
    #[test]
    fn save_while_holding_config_lock() {
        let hub = test_hub();
        let next = Companion {
            room: "regression".into(),
            ..Companion::default()
        };
        let _guard = hub.config.lock().unwrap();
        hub.save(&next).expect("save should succeed");
        drop(_guard);
        let stored = std::fs::read_to_string(&hub.path).expect("config written");
        assert!(stored.contains("regression"));
        let _ = std::fs::remove_file(&hub.path);
    }
}

