//! 陪伴模式的传输层：同一地址上的两人房间，一条 WebSocket。
//!
//! 协议只传事件——活动状态、问候、互动动作。位置、缩放、按键细节全部留在本机，
//! 所以对端看到的构图由它自己的设置决定，不需要互相同步场景参数。
//!
//! 中继是独立的服务（yierbubu-relay），这里只做客户端。

/// 退场动画时长，和前端 exit.ts 的 exitMs 对齐。
const EXIT_MS: u64 = 2_700;

use std::{
    fs,
    path::PathBuf,
    sync::Mutex,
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

/// 内测默认值：装上就连这个中继、进同一个房间，不需要用户填任何东西。
/// 要换地址时改这两行常量即可；已有的 companion.json 不会被覆盖。
pub const DEFAULT_ADDR: &str =
    "wss://pet-companion-relay.app.workbuddy.host/?sharecode=VCYXUQH3BT";
pub const DEFAULT_ROOM: &str = "yierbubu";
const RECONNECT_DELAY: Duration = Duration::from_secs(2);

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Companion {
    pub enabled: bool,
    /// 自己本机的身份，首次保存时生成，之后不变。
    pub id: String,
    pub addr: String,
    pub room: String,
    pub nickname: String,
}

impl Default for Companion {
    fn default() -> Self {
        Self {
            enabled: true,
            id: String::new(),
            addr: DEFAULT_ADDR.into(),
            room: DEFAULT_ROOM.into(),
            nickname: String::new(),
        }
    }
}

impl Companion {
    fn normalized(mut self) -> Self {
        let trimmed = self.addr.trim();
        self.addr = if trimmed.is_empty() {
            DEFAULT_ADDR.into()
        } else {
            trimmed.to_owned()
        };
        self.room = {
            let trimmed = self.room.trim().to_owned();
            if trimmed.is_empty() { DEFAULT_ROOM.to_owned() } else { trimmed }
        };
        self.nickname = self.nickname.trim().to_owned();
        if self.id.is_empty() {
            self.id = new_id();
        }
        self
    }

    fn valid(&self) -> Result<(), String> {
        if !self.addr.starts_with("ws://") && !self.addr.starts_with("wss://") {
            return Err("地址需要以 ws:// 或 wss:// 开头".into());
        }
        if self.room.is_empty() {
            return Err("房间码不能为空".into());
        }
        if self.room.chars().count() > 32 {
            return Err("房间码太长".into());
        }
        Ok(())
    }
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
    /// 最近一次动作帧（序列化好的 JSON），建窗时回放用。
    /// 对方窗口是收到对端之后才建的，webview 加载又慢一步，
    /// 紧跟 hello 的 entrance 帧到的时候 window.__peer 还不存在，会丢。
    pub anim: Option<String>,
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
    peers: Vec<PeerView>,
}

pub struct Hub {
    path: PathBuf,
    config: Mutex<Companion>,
    outbound: Mutex<Option<mpsc::UnboundedSender<String>>>,
    /// 每次重新配置就 +1，旧任务看到代数变了会自己退出。
    generation: Mutex<u64>,
    /// 房间里的其他人。人数不限，按加入顺序排。
    peers: Mutex<Vec<PeerView>>,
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
            peers: self.peers.lock().unwrap().clone(),
        }
    }

    /// 给窗口布局用：当前房间里都有谁。
    /// 按 id 查对端角色。右键对方窗口时菜单主题要跟那个对端走。
    pub fn peer_character(&self, id: &str) -> Option<String> {
        self.peers
            .lock()
            .unwrap()
            .iter()
            .find(|p| p.id == id)
            .map(|p| p.character.clone())
    }

    pub fn peers_snapshot(&self) -> Vec<PeerView> {
        self.peers.lock().unwrap().clone()
    }

    /// 插入或更新一个对端，然后把最新状态推给它的窗口。
    /// 新来的人先建窗口再推状态：反过来的话这条会发给一个还不存在的窗口，直接丢掉。
    fn set_peer(&self, app: &AppHandle, next: PeerView) {
        let added = {
            let mut peers = self.peers.lock().unwrap();
            match peers.iter_mut().find(|p| p.id == next.id) {
                Some(current) => {
                    *current = next.clone();
                    false
                }
                None => {
                    peers.push(next.clone());
                    true
                }
            }
        };
        if added {
            crate::desktop::show_peer_window(app, &self.peers.lock().unwrap().clone());
        }
        // 直接调 JS —— emit_to 到不了运行时创建的 webview。
        // 这条要是丢了，对方窗口角色永远停在引擎默认值。
        let payload = serde_json::to_value(&next).unwrap_or(serde_json::Value::Null);
        call_peer(app, &next.id, "onState", payload);
    }

    /// 角色或配列变了。只在有人在房间里时才改，改完走 set_peer 推给窗口。
    fn update_peer(&self, app: &AppHandle, id: &str, character: String, keyboard_layout: Option<String>) {
        let next = {
            let mut peers = self.peers.lock().unwrap();
            let Some(current) = peers.iter_mut().find(|p| p.id == id) else {
                return;
            };
            current.character = character;
            if let Some(layout) = keyboard_layout {
                current.keyboard_layout = layout;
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
                crate::desktop::close_peer_window(&app_for_close, &id_for_close);
            }
        });
        crate::desktop::sync_peer_windows(app, &remaining);
    }

    fn clear_peers(&self, app: &AppHandle) {
        let had = {
            let mut peers = self.peers.lock().unwrap();
            let had = !peers.is_empty();
            peers.clear();
            had
        };
        if had {
            crate::desktop::close_all_peer_windows(app);
        }
    }

    /// 角色或配列变了都通知对端重画。没连上就什么也不做。
    /// 摸鱼/睡觉/进场/离场这类动画事件。只传「种类 + 起/止」：
    /// 两端用同一份绘制代码，接收端按自己的时钟起算即可，传时间没有意义
    /// （相位差就是网络延迟，传 elapsed 也补不回来）。
    /// 往中继发一帧。没连上就报错，调用方自己决定要不要吞。
    fn send_frame(&self, frame: serde_json::Value) -> Result<(), String> {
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

    fn send_anim(&self, kind: &str, on: bool, ms: Option<u64>) -> Result<(), String> {
        // ms 只在手动触发的长动作上出现：对端收到它就知道该演多久、
        // 并且要和自己一样免疫键鼠打断。自动待机不发这个字段。
        self.send_frame(json!({ "t": "anim", "kind": kind, "on": on, "ms": ms }))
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
        Ok(bytes) => serde_json::from_slice::<Companion>(&bytes)
            .unwrap_or_else(|error| {
                eprintln!("failed to read companion settings: {error}");
                Companion::default()
            })
            .normalized(),
        Err(error) => {
            if error.kind() != std::io::ErrorKind::NotFound {
                eprintln!("failed to open companion settings: {error}");
            }
            Companion::default().normalized()
        }
    };
    let enabled = config.enabled;
    app.manage(Hub {
        path,
        config: Mutex::new(config),
        outbound: Mutex::new(None),
        generation: Mutex::new(0),
        peers: Mutex::new(Vec::new()),
    });
    if enabled {
        restart(app);
    }
    Ok(())
}

pub fn character_name(character: Character) -> &'static str {
    match character {
        Character::一二 => "一二",
        Character::布布 => "布布",
    }
}

/// 本机输入操作：走和 action / anim / touch 完全相同的那条 outbound 通道。
/// 中继收到后广播给对方桌宠、同时记进状态页——两边看到的是同一条消息，没有第二套上报。
/// 帧里只有物理键码（KeyA / Space / Enter）或鼠标动作，不含任何字符内容。
pub fn note_operation(app: &AppHandle, op: &str) {
    let Some(hub) = app.try_state::<Hub>() else {
        return;
    };
    let _ = hub.send_frame(json!({ "t": "op", "op": op }));
}

/// 按键按下 → "按 KeyA"。鼠标移动 400ms 节流在输入层做，这里只管发送。
pub fn note_key(app: &AppHandle, code: &str) {
    note_operation(app, &format!("按 {}", code));
}

/// 本机角色变了：更新握手用的角色，并立刻广播一次状态。
/// 配列变了：更新并广播，让对端窗口换成我这边的键盘。
/// 角色或键盘配列变了：立刻广播一次状态。
///
/// 值不在这里存 —— 本机设置就是唯一来源，存一份迟早对不上。
pub fn broadcast_state(app: &AppHandle) {
    let Some(hub) = app.try_state::<Hub>() else {
        return;
    };
    let Some(sender) = hub.outbound.lock().unwrap().clone() else {
        return;
    };
    let _ = sender.send(state_frame(app).to_string());
}

#[tauri::command]
pub fn get_companion(app: AppHandle, hub: State<'_, Hub>) -> CompanionView {
    let _ = app;
    hub.view()
}

#[tauri::command]
pub fn set_companion(app: AppHandle, hub: State<'_, Hub>, companion: Companion) -> Result<CompanionView, String> {
    let next = companion.normalized();
    next.valid()?;
    let previous = {
        let mut config = hub.config.lock().unwrap();
        std::mem::replace(&mut *config, next.clone())
    };
    if let Err(error) = hub.save(&next) {
        *hub.config.lock().unwrap() = previous;
        return Err(error);
    }
    restart(&app);
    Ok(hub.view())
}

/// 摸鱼、睡觉、进场、离场。只在起止时各发一次。
#[tauri::command]
pub fn send_companion_anim(hub: State<'_, Hub>, kind: String, on: bool, ms: Option<u64>) -> Result<(), String> {
    // 不在这里维护白名单：调用方是引擎的 onAnim 回调，kind 已经被 isPlayableKind
    // 筛过。手写一份枚举的话，上游加动作时这里会漏（cheekRub 就漏过）。
    // 中继那边对不认识的 kind 会丢帧并落一条「未知动作」，可见。
    if kind.len() > 16 {
        return Err("动画名过长".into());
    }
    hub.send_anim(&kind, on, ms.map(|v| v.min(60_000)))
}

/// 揉头 / 捏脸的连续手势。拖拽时前端大约 30 Hz 调一次。
#[tauri::command]
pub fn send_companion_touch(
    hub: State<'_, Hub>,
    target: String,
    kind: String,
    x: f64,
    y: f64,
    on: bool,
    to: Option<String>,
) -> Result<(), String> {
    if !matches!(kind.as_str(), "rub" | "pinch") {
        return Err("不认识的手势".into());
    }
    if !matches!(target.as_str(), "self" | "peer") {
        return Err("不认识的目标".into());
    }
    // 偏移量本来就只会落在 ±78 以内，超出说明数据不对，别让它把对端画面拉飞。
    let x = if x.is_finite() { x.clamp(-200.0, 200.0) } else { 0.0 };
    let y = if y.is_finite() { y.clamp(-200.0, 200.0) } else { 0.0 };
    // to 只接受房间里真有的人，防止前端传个乱七八糟的 id 出去。
    let to = to.filter(|id| hub.peers.lock().unwrap().iter().any(|p| &p.id == id));
    hub.send_touch(&target, &kind, x, y, on, to.as_deref())
}

fn restart(app: &AppHandle) {
    let hub = app.state::<Hub>();
    let generation = {
        let mut current = hub.generation.lock().unwrap();
        *current += 1;
        *current
    };
    *hub.outbound.lock().unwrap() = None;
    hub.clear_peers(app);
    let config = hub.config.lock().unwrap().clone();
    if !config.enabled {
        return;
    }
    if !config.addr.trim().is_empty() {
        let app = app.clone();
        tauri::async_runtime::spawn(async move { run_client(app, generation).await });
    }
}

// ---------------------------------------------------------------- 客户端

async fn run_client(app: AppHandle, generation: u64) {
    loop {
        if !alive(&app, generation) {
            return;
        }
        let Some(config) = current_config(&app) else {
            return;
        };
        match connect_async(&config.addr).await {
            Ok((stream, _)) => {
                client_session(app.clone(), generation, config, stream).await;
                if !alive(&app, generation) {
                    return;
                }
                // 断线：清掉对端，让对方窗口先收起来，再重连。
                if let Some(hub) = app.try_state::<Hub>() {
                    hub.clear_peers(&app);
                    *hub.outbound.lock().unwrap() = None;
                }
                eprintln!("companion: disconnected, retrying");
            }
            Err(error) => {
                eprintln!("companion: connect {} failed: {error}", config.addr);
                if let Some(hub) = app.try_state::<Hub>() {
                    hub.clear_peers(&app);
                }
            }
        }
        tokio::time::sleep(RECONNECT_DELAY).await;
    }
}

fn alive(app: &AppHandle, generation: u64) -> bool {
    app.try_state::<Hub>()
        .map(|hub| hub.alive(generation))
        .unwrap_or(false)
}

fn current_config(app: &AppHandle) -> Option<Companion> {
    app.try_state::<Hub>()
        .map(|hub| hub.config.lock().unwrap().clone())
}

async fn client_session(
    app: AppHandle,
    generation: u64,
    config: Companion,
    stream: tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<TcpStream>>,
) {
    use futures_util::stream::{SplitSink, SplitStream};

    let (sink, mut incoming): (
        SplitSink<_, Message>,
        SplitStream<tokio_tungstenite::WebSocketStream<_>>,
    ) = stream.split();
    let (tx, rx) = mpsc::unbounded_channel::<String>();
    if let Some(hub) = app.try_state::<Hub>() {
        *hub.outbound.lock().unwrap() = Some(tx.clone());
    }
    let hello = json!({
        "t": "hello",
        "room": config.room,
        "id": config.id,
        "nickname": if config.nickname.is_empty() { local_character(&app) } else { config.nickname.clone() },
        "character": local_character(&app),
        "keyboardLayout": local_layout(&app),
    });
    let initial = state_frame(&app);
    let _ = tx.send(hello.to_string());
    let _ = tx.send(initial.to_string());

    let writer = tauri::async_runtime::spawn(write_loop(sink, rx));
    while let Some(frame) = incoming.next().await {
        if !alive(&app, generation) {
            break;
        }
        match frame {
            Ok(Message::Text(text)) => handle_incoming(&app, text.as_str()),
            Ok(Message::Close(_)) | Err(_) => break,
            _ => {}
        }
    }
    writer.abort();
}

async fn write_loop<S>(mut sink: S, mut rx: mpsc::UnboundedReceiver<String>)
where
    S: futures_util::Sink<Message> + Unpin,
{
    use futures_util::SinkExt as _;
    while let Some(frame) = rx.recv().await {
        if sink.send(Message::text(frame)).await.is_err() {
            break;
        }
    }
}

/// 上报给房间的自身状态。握手和后续变更共用这一份形状。
fn state_frame(app: &AppHandle) -> serde_json::Value {
    json!({
        "t": "state",
        "character": local_character(app),
        "keyboardLayout": local_layout(app),
    })
}

/// 本机当前角色 / 配列。唯一来源是设置文件，不留缓存副本。
fn local_character(app: &AppHandle) -> String {
    app.try_state::<crate::desktop::Desktop>()
        .map(|desktop| character_name(desktop.current_character()).to_owned())
        .unwrap_or_else(|| "一二".into())
}

fn local_layout(app: &AppHandle) -> String {
    app.try_state::<crate::desktop::Desktop>()
        .map(|desktop| desktop.keyboard_layout())
        .unwrap_or_else(|| "87".into())
}


/// 往一个对方窗口注入一次 `window.__peer.<function>(args)`。
///
/// 外面一定要包一层存在性检查：窗口刚建、页面还没跑起来时 __peer 是 undefined，
/// 直接调会抛错。args 已经是 JSON 文本。
pub(crate) fn eval_peer(window: &tauri::WebviewWindow, function: &str, args: &str) {
    let _ = window.eval(format!(
        "window.__peer && window.__peer.{function} && window.__peer.{function}({args})"
    ));
}

/// 按 id 找到对方窗口再注入。
///
/// 不能用 emit / emit_to：实测它们到不了运行时用 WebviewWindowBuilder 建的
/// webview，只有启动时就存在的窗口在事件路由表里。动作帧是瞬时的、轮询补不
/// 回来，所以直接注入 JS。窗口还不存在就放弃 —— 建窗时由 get_companion
/// 回放兜底。
pub(crate) fn call_peer(app: &AppHandle, id: &str, function: &str, args: serde_json::Value) {
    let label = crate::desktop::peer_label(id);
    let Some(window) = app.get_webview_window(&label) else {
        return;
    };
    eval_peer(&window, function, &args.to_string());
}

fn handle_incoming(app: &AppHandle, text: &str) {
    let Ok(value) = serde_json::from_str::<Value>(text) else {
        return;
    };
    let Some(hub) = app.try_state::<Hub>() else {
        return;
    };
    let id = value["id"].as_str().unwrap_or("").to_owned();
    match value["t"].as_str().unwrap_or_default() {
        "peer" => {
            let view = PeerView {
                id,
                nickname: value["nickname"].as_str().unwrap_or("对方").to_owned(),
                character: value["character"].as_str().unwrap_or("一二").to_owned(),
                keyboard_layout: value["keyboardLayout"].as_str().unwrap_or("87").to_owned(),
                anim: None,
                exit_at: None,
            };
            hub.set_peer(app, view);
        }
        "peerState" => {
            hub.update_peer(
                app,
                &id,
                value["character"].as_str().unwrap_or("一二").to_owned(),
                value["keyboardLayout"].as_str().map(str::to_owned),
            );
        }
        "peerAnim" => {
            let frame = json!({
                "id": id,
                "kind": value["kind"].as_str().unwrap_or("phone"),
                "on": value["on"].as_bool().unwrap_or(false),
                // 手动触发的长动作带时长：对端据此免疫键鼠打断并按此时长收尾。
                "ms": value["ms"].as_u64(),
            });
            hub.note_anim(&id, &frame);
            call_peer(&app, &id, "onAnim", frame);
        }
        "peerTouch" => {
            let frame = json!({
                "id": id,
                "target": value["target"].as_str().unwrap_or("peer"),
                "kind": value["kind"].as_str().unwrap_or("rub"),
                "x": value["x"].as_f64().unwrap_or(0.0),
                "y": value["y"].as_f64().unwrap_or(0.0),
                "on": value["on"].as_bool().unwrap_or(false),
            });
            // target=self：对方揉的是他自己的宠物，投给对方窗口演（那只宠物长什么样）。
            // target=peer：对方揉的是**我这只**，要投给主窗，否则我会没感觉。
            if frame["target"] == "peer" {
                let _ = app.emit_to("main", "peer-touch", frame);
            } else {
                call_peer(&app, &id, "onTouch", frame);
            }
        }
        "peerOp" => {
            call_peer(&app, &id, "onOp", json!({ "id": id, "op": value["op"].as_str().unwrap_or("") }));
        }
        "peerBye" => hub.remove_peer(app, &id),
        _ => {}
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
            outbound: Mutex::new(None),
            generation: Mutex::new(0),
            peers: Mutex::new(Vec::new()),
        }
    }

    /// 回归：调用方持有 config 锁时再调用 save，旧实现会在 save 内部二次加锁直接死锁。
    #[test]
    fn save_while_holding_config_lock() {
        let hub = test_hub();
        let next = Companion {
            enabled: true,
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
