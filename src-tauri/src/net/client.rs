//! 客户端连接与收帧分发：WebSocket 生命周期、重连、状态广播、帧解码。

use super::*;

/// 本机角色、配列或帽子变了：立刻广播一次状态。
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

/// 偏好变了：每个对方窗口也要换透明度 / 投影 / 键鼠方向（角色和配列跟 state 走）。
pub fn broadcast_peer_prefs(app: &AppHandle, preferences: serde_json::Value) {
    let Some(hub) = app.try_state::<Hub>() else {
        return;
    };
    for peer in hub.peers_snapshot() {
        call_peer(app, &peer.id, "onPrefs", preferences.clone());
    }
}

// ---------------------------------------------------------------- 客户端

pub(super) fn restart(app: &AppHandle) {
    let hub = app.state::<Hub>();
    let generation = {
        let mut current = hub.generation.lock().unwrap();
        *current += 1;
        *current
    };
    *hub.outbound.lock().unwrap() = None;
    hub.clear_peers(app);
    let mut config = hub.config.lock().unwrap().clone();
    // 会话身份在重连/broadcast 时冻结：之后输入框草稿怎么改，都不影响这次连接的房间和昵称。
    // 空昵称也在这里落成当前角色名，菜单据此判断输入有没有改成别的。
    if config.nickname.is_empty() {
        config.nickname = local_character(app);
    }
    *hub.active.lock().unwrap() = config.clone();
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

/// 当前连接会话的配置快照（不是 `config` 里的输入框草稿）。
fn current_config(app: &AppHandle) -> Option<Companion> {
    app.try_state::<Hub>()
        .map(|hub| hub.active.lock().unwrap().clone())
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
    // 没进房间就发空房间码：中继会把人记进「在线」，但不进任何房间。
    let joined = app.try_state::<Hub>().map(|hub| *hub.joined.lock().unwrap()).unwrap_or(false);
    let hello = json!({
        "t": "hello",
        "room": if joined { config.room.clone() } else { String::new() },
        "id": config.id,
        "nickname": if config.nickname.is_empty() { local_character(&app) } else { config.nickname.clone() },
        "character": local_character(&app),
        "keyboardLayout": local_layout(&app),
        "hat": local_hat(&app),
        "selection": local_selection(&app),
        "headphones": local_headphones(&app),
        // 客户端版本随身份上报，中继状态页按成员显示（旧客户端没有这个字段）。
        "version": app.package_info().version.to_string(),
        // 客户端偏好设置，中继工作台成员卡里展开查看。
        "preferences": local_preferences(&app),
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
    let mut frame = json!({
        "t": "state",
        "character": local_character(app),
        "keyboardLayout": local_layout(app),
        "hat": local_hat(app),
        "selection": local_selection(app),
        "headphones": local_headphones(app),
        "music": local_music(app),
        "preferences": local_preferences(app),
    });
    // 正在进行的动作（睡觉、喝茶…）一起带上：中继在握手时会把房里已有成员的
    // 最后一帧 state 发给新人，不带这个字段的话新来的人只看到醒着的角色。
    if let Some(hub) = app.try_state::<Hub>() {
        if let Some((mut anim, started)) = hub.my_anim.lock().unwrap().clone() {
            // 手动动作带 ms：发剩余时长。走过 5 秒的 8 秒动作，新人只该看 3 秒。
            // 自动待机没有 ms：原样发，对方一直演到我这边有活动为止。
            let spent = started.elapsed().as_millis() as u64;
            let expired = match anim["ms"].as_u64() {
                Some(total) if spent >= total => true,
                Some(total) => {
                    anim["ms"] = json!(total - spent);
                    false
                }
                None => false,
            };
            // 已经演了多久：对端靠它对齐姿态进度（睡觉的头越垂越低）。
            if !expired {
                anim["elapsed"] = json!(spent);
                frame["anim"] = anim;
            }
        }
        // 长待机状态。显式给 null，收端才知道是「不待机」而不是「旧版本没这个字段」。
        frame["idle"] = match *hub.my_idle.lock().unwrap() {
            Some(started) => json!({ "elapsedMs": started.elapsed().as_millis() as u64 }),
            None => serde_json::Value::Null,
        };
    }
    frame
}

/// 本机当前角色 / 配列。唯一来源是设置文件，不留缓存副本。
fn local_character(app: &AppHandle) -> String {
    app.try_state::<crate::desktop::Desktop>()
        .map(|desktop| character_name(desktop.current_character()).to_owned())
        .unwrap_or_else(|| "一二".into())
}

/// 本机当前角色选择（含外部角色包）。桌面端还没初始化时给 None。
fn local_selection(app: &AppHandle) -> Option<SelectionView> {
    app.try_state::<crate::desktop::Desktop>().map(|desktop| {
        let selection = desktop.current_selection();
        SelectionView {
            pack_id: selection.pack_id,
            member_id: selection.member_id,
        }
    })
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

fn local_hat(app: &AppHandle) -> String {
    app.try_state::<crate::desktop::Desktop>()
        .map(|desktop| desktop.hat())
        .unwrap_or_else(|| "none".into())
}

/// 本机耳机状态。优先用主窗上报的可见状态；还没上报时回退到设置里的配饰开关。
fn local_headphones(app: &AppHandle) -> serde_json::Value {
    if let Some(hub) = app.try_state::<Hub>() {
        if let Some(view) = hub.my_headphones.lock().unwrap().clone() {
            return serde_json::to_value(view).unwrap_or(serde_json::Value::Null);
        }
    }
    let (on, color, model) = app
        .try_state::<crate::desktop::Desktop>()
        .map(|desktop| desktop.headphones())
        .unwrap_or_else(|| (false, String::new(), "airpodsMax".into()));
    let color: String = color.chars().take(16).collect();
    let model: String = model.chars().take(16).collect();
    serde_json::to_value(HeadphonesView { on, color, model }).unwrap_or(serde_json::Value::Null)
}

/// 本机是否正戴着耳机听歌（由主窗随媒体监听上报）。没上报过或对方窗口都不是主窗时为 false。
fn local_music(app: &AppHandle) -> bool {
    app.try_state::<Hub>()
        .and_then(|hub| *hub.my_music.lock().unwrap())
        .unwrap_or(false)
}

/// 本机偏好设置快照（桌面端还没初始化时为 null）。
fn local_preferences(app: &AppHandle) -> serde_json::Value {
    app.try_state::<crate::desktop::Desktop>()
        .and_then(|desktop| desktop.preferences_json())
        .unwrap_or(serde_json::Value::Null)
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

fn local_layout(app: &AppHandle) -> String {
    app.try_state::<crate::desktop::Desktop>()
        .map(|desktop| desktop.keyboard_layout())
        .unwrap_or_else(|| "87".into())
}


/// 对方窗口右键菜单里点了「揉揉头 / 捏捏脸」：只在这个窗口里播一次他自己的手势。
///
/// 不另造动作帧、也不直接给对方投 —— 对方窗口（local=false）本来就会在 updateInput 里
/// 把本窗口的手势以 target=peer + to=peerId 协同给对方，所以动作只有一条，
/// 本地渲染和远端渲染看的是同一件事。
pub(crate) fn play_touch_from_menu(app: &AppHandle, kind: crate::desktop::TouchKind, peer_id: &str) {
    if matches!(kind, crate::desktop::TouchKind::HeadStack) {
        // 叠叠乐：本机的对方窗口先演；同时定向发给对方，让对方自己的主窗也演一遍
        // （对方主窗演的时候会像本机触发一样广播 anim，本机对方窗口靠那条广播保持同节奏）。
        call_peer(app, peer_id, "playTouchFromMenu", json!("headStack"));
        if let Some(hub) = app.try_state::<Hub>() {
            let _ = hub.send_peer_action("headStack", peer_id);
        }
        return;
    }
    let kind = match kind {
        crate::desktop::TouchKind::Rub => "rub",
        crate::desktop::TouchKind::Pinch => "pinch",
        crate::desktop::TouchKind::HeadStack => unreachable!(),
    };
    call_peer(app, peer_id, "playTouchFromMenu", json!(kind));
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
pub(super) fn call_peer(app: &AppHandle, id: &str, function: &str, args: serde_json::Value) {
    let label = crate::peer_windows::peer_label(id);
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
                hat: value["hat"].as_str().map(str::to_owned),
                selection: parse_selection(&value["selection"]),
                headphones: parse_headphones(&value["headphones"]),
                music: value["music"].as_bool().unwrap_or(false),
                idle: false,
                anim: None,
                exit_at: None,
            };
            hub.set_peer(app, view);
        }
        "peerState" => {
            hub.update_peer(
                app,
                &id,
                value["character"].as_str().map(str::to_owned),
                value["keyboardLayout"].as_str().map(str::to_owned),
                value["hat"].as_str().map(str::to_owned),
                parse_selection(&value["selection"]),
                parse_headphones(&value["headphones"]),
                value.get("music").and_then(Value::as_bool),
            );
            // state 里带的是「对端此刻正在演的动作」（睡觉、喝茶…）。中途进房间
            // 的人收不到当初那条 peerAnim，只能从这里补 —— 否则看到的角色是醒的。
            // 长待机状态。只在「该对端从不待机变成待机」或反过来时才推 ——
            // 每帧 state 都推会把对端正演着的待机打断重来。
            match value.get("idle") {
                Some(idle) if idle.is_object() => {
                    // 变了（之前不待机）才推。
                    if hub.note_idle(&id, true) {
                        call_peer(app, &id, "onIdle", json!({
                            "id": id,
                            "elapsedMs": idle["elapsedMs"].as_u64().unwrap_or(0),
                        }));
                    }
                }
                Some(idle) if idle.is_null() => {
                    // 变了（之前待机，现在醒了）才推。
                    if hub.note_idle(&id, false) {
                        call_peer(app, &id, "onIdle", json!({ "id": id, "elapsedMs": null }));
                    }
                }
                _ => {}
            }
            if let Some(anim) = value.get("anim") {
                if anim.is_object() {
                    let frame = json!({
                        "id": id,
                        "kind": anim["kind"].as_str().unwrap_or_default(),
                        "on": anim["on"].as_bool().unwrap_or(false),
                        "ms": anim["ms"].as_u64(),
                        // 已经演了多久：对端靠它对齐进度（外部动作/睡觉姿态）。
                        "elapsed": anim["elapsed"].as_u64(),
                    });
                    if hub.note_anim_if_changed(&id, &frame) {
                        call_peer(app, &id, "onAnim", frame);
                    }
                }
            }
        }
        "peerAnim" => {
            // 对方在右键菜单里对我触发动作（叠叠乐）：投给我的主窗，由主窗按本机触发演，
            // 演的时候照常广播 anim，对方的对方窗口就跟着出画面。
            if value["target"].as_str() == Some("peer") {
                let _ = app.emit_to("main", "peer-action", json!({
                    "kind": value["kind"].as_str().unwrap_or(""),
                    "ms": value["ms"].as_u64(),
                }));
                return;
            }
            let frame = json!({
                "id": id,
                "kind": value["kind"].as_str().unwrap_or("phone"),
                "on": value["on"].as_bool().unwrap_or(false),
                // 手动触发的长动作带时长：对端据此免疫键鼠打断并按此时长收尾。
                "ms": value["ms"].as_u64(),
                // 中途加入时 hub 补帧会带已演时长：对端据此对齐进度，而不是从 0 重播。
                "elapsed": value["elapsed"].as_u64(),
            });
            hub.note_anim(&id, &frame);
            call_peer(app, &id, "onAnim", frame);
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
                call_peer(app, &id, "onTouch", frame);
            }
        }
        "peerOp" => {
            call_peer(app, &id, "onOp", json!({ "id": id, "op": value["op"].as_str().unwrap_or("") }));
        }
        "peerBye" => hub.remove_peer(app, &id),
        // 中继工作台手动推送的新版本：自动/手动更新模式都会弹提示。
        "update" => {
            if let Some(version) = value["version"].as_str() {
                crate::updater::handle_pushed_update(app, version);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_headphones_frame_and_rejects_invalid() {
        let value = json!({ "on": true, "color": "blue", "model": "beihaiBear" });
        assert_eq!(
            parse_headphones(&value),
            Some(HeadphonesView { on: true, color: "blue".into(), model: "beihaiBear".into() })
        );
        assert_eq!(
            parse_headphones(&json!({ "on": false })),
            Some(HeadphonesView { on: false, color: String::new(), model: String::new() })
        );
        assert_eq!(parse_headphones(&json!(null)), None);
        assert_eq!(parse_headphones(&json!({ "color": "blue" })), None);
        let long = "x".repeat(40);
        let parsed = parse_headphones(&json!({ "on": true, "color": long, "model": long })).unwrap();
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
}
