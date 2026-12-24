//! 一次加入或退出对应一份会话。切换时旧连接、握手和重试等待一起取消。
use super::{Companion, PeerView};
use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{mpsc, watch};
use tokio_tungstenite::{connect_async, tungstenite::Message};

const RECONNECT_DELAY: Duration = Duration::from_secs(2);
const STATS_INTERVAL: Duration = Duration::from_secs(15);

pub(super) struct Session {
    pub identity: Companion,
    pub peers: Mutex<Vec<PeerView>>,
    outbound: Mutex<Option<mpsc::UnboundedSender<String>>>,
}

impl Session {
    pub fn new(
        mut identity: Companion,
        joined: bool,
        fallback: impl FnOnce() -> String,
    ) -> Arc<Self> {
        // 输入框草稿留在 Hub。重连只读本次加入时冻结的身份。
        if !joined {
            identity.room.clear();
        }
        if identity.nickname.is_empty() {
            identity.nickname = fallback();
        }
        Arc::new(Self {
            identity,
            peers: Mutex::new(Vec::new()),
            outbound: Mutex::new(None),
        })
    }

    pub fn joined(&self) -> bool {
        !self.identity.room.is_empty()
    }

    pub fn sender(&self) -> Option<mpsc::UnboundedSender<String>> {
        self.outbound.lock().unwrap().clone()
    }

    pub fn connected(&self) -> bool {
        self.outbound
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|tx| !tx.is_closed())
    }

    pub(super) fn send_frame(&self, frame: Value) -> Result<(), String> {
        if !self.joined() {
            return Err("不在任何房间".into());
        }
        // 所有定向消息都在同一会话里核验并发送，目标离开后不能改成广播。
        if let Some(to) = frame.get("to").and_then(Value::as_str) {
            if to.is_empty() || !self.contains(to) {
                return Err("对方已离开房间".into());
            }
        }
        self.sender()
            .ok_or("还没连上对方")?
            .send(frame.to_string())
            .map_err(|_| "连接已断开".to_string())
    }

    async fn exchange(
        &self,
        initial: &impl Fn(&Companion) -> Vec<String>,
        stats: &impl Fn() -> Vec<String>,
        receive: &impl Fn(&Session, &str),
    ) {
        let (socket, _) = match connect_async(&self.identity.addr).await {
            Ok(connection) => connection,
            Err(error) => {
                eprintln!("companion: connect failed: {error}");
                return;
            }
        };
        let (mut sink, mut incoming) = socket.split();
        let (tx, mut rx) = mpsc::unbounded_channel::<String>();
        // 先入队 hello 和完整状态，再允许其他线程发帧。
        {
            let mut outbound = self.outbound.lock().unwrap();
            for frame in initial(&self.identity) {
                tx.send(frame).expect("new session owns the receiver");
            }
            *outbound = Some(tx.clone());
        }

        // 每次连接在 hello 和 state 后补发一次，之后只发变化的当日累计值。
        // 切房、掉线会与读写一起取消，不给旧会话留下后台任务。
        let report = async {
            let mut last = None;
            let mut timer = tokio::time::interval(STATS_INTERVAL);
            timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                timer.tick().await;
                for frame in stats() {
                    if last.as_ref() == Some(&frame) {
                        continue;
                    }
                    if tx.send(frame.clone()).is_err() {
                        return;
                    }
                    last = Some(frame);
                }
            }
        };

        // 两个方向共用生命周期。任一方向断开或切房，另一个也随即释放。
        let write = async {
            while let Some(frame) = rx.recv().await {
                if sink.send(Message::text(frame)).await.is_err() {
                    break;
                }
            }
        };
        let read = async {
            while let Some(Ok(frame)) = incoming.next().await {
                match frame {
                    Message::Text(text) => receive(self, text.as_str()),
                    Message::Close(_) => break,
                    _ => {}
                }
            }
        };
        tokio::select! { _ = write => {}, _ = read => {}, _ = report => {} }
    }
}

/// 全应用只运行一个连接循环。连续切换时只取最新会话，旧任务不会再发布发送通道。
pub(super) async fn follow(
    mut sessions: watch::Receiver<Arc<Session>>,
    initial: impl Fn(&Companion) -> Vec<String>,
    stats: impl Fn() -> Vec<String>,
    receive: impl Fn(&Session, &str),
    clear: impl Fn(&Session),
) {
    loop {
        let current = sessions.borrow_and_update().clone();
        let change = tokio::select! {
            biased;
            changed = sessions.changed() => Some(changed),
            () = current.exchange(&initial, &stats, &receive) => None,
        };
        current.outbound.lock().unwrap().take();
        clear(&current);
        match change {
            Some(Err(_)) => break,
            Some(Ok(())) => continue,
            None => {
                // 网络断开时等一下再试，手动切换则立即跳过等待。
                let _ = tokio::time::timeout(RECONNECT_DELAY, sessions.changed()).await;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::net::client::initial_frames;
    use serde_json::json;
    use tokio::{
        net::{TcpListener, TcpStream},
        time::timeout,
    };
    use tokio_tungstenite::{accept_async, WebSocketStream};

    fn session_at(listener: &TcpListener, room: &str) -> Arc<Session> {
        let identity = Companion {
            addr: format!("ws://{}", listener.local_addr().unwrap()),
            id: "client".into(),
            room: room.into(),
            ..Companion::default()
        };
        Session::new(identity, true, || "name".into())
    }

    fn handshake(identity: &Companion) -> Vec<String> {
        initial_frames(
            identity,
            json!({"t":"state", "keyboardLayout":"87"}),
            "test",
        )
    }

    fn stats_frame() -> Value {
        serde_json::from_str::<Value>(crate::net::CONTRACT).unwrap()["inputStats"].clone()
    }

    async fn accept(listener: &TcpListener) -> WebSocketStream<TcpStream> {
        let (tcp, _) = listener.accept().await.unwrap();
        accept_async(tcp).await.unwrap()
    }

    async fn frame(socket: &mut WebSocketStream<TcpStream>) -> Value {
        let data = socket.next().await.unwrap().unwrap();
        serde_json::from_str(data.to_text().unwrap()).unwrap()
    }

    #[tokio::test]
    async fn switching_room_cancels_pending_handshake_and_stale_sender() {
        timeout(Duration::from_secs(5), async {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let slow = session_at(&listener, "slow");
            let (tx, rx) = watch::channel(slow.clone());
            let worker = tokio::spawn(follow(
                rx,
                handshake,
                || vec![stats_frame().to_string()],
                |_, _| {},
                |_| {},
            ));
            // 让旧服务器只接收 TCP，不完成 WebSocket 握手。
            let (_delayed, _) = listener.accept().await.unwrap();
            tx.send_replace(session_at(&listener, "skipped"));
            let active = session_at(&listener, "current");
            tx.send_replace(active.clone());
            let mut socket = accept(&listener).await;
            assert_eq!(frame(&mut socket).await["room"], "current");
            assert!(!slow.connected());
            assert!(active.connected());
            assert_eq!(frame(&mut socket).await["t"], "state");
            assert_eq!(frame(&mut socket).await, stats_frame());
            active.send_frame(json!({"t":"next"})).unwrap();
            assert_eq!(frame(&mut socket).await["t"], "next");

            // 旧收件人离开后，定向请求不能变成发给所有人的帧。
            assert!(active
                .send_touch("peer", "rub", 0.0, 0.0, true, Some("gone"))
                .is_err());
            active.send_frame(json!({"t":"after"})).unwrap();
            assert_eq!(frame(&mut socket).await["t"], "after");
            let old_sender = active.sender().unwrap();
            let lobby = Session::new(active.identity.clone(), false, || unreachable!());
            tx.send_replace(lobby.clone());
            let mut next = accept(&listener).await;
            assert_eq!(frame(&mut next).await["room"], "");
            assert_eq!(frame(&mut next).await["t"], "state");
            assert_eq!(frame(&mut next).await, stats_frame());
            assert!(old_sender.is_closed());
            assert!(!active.connected());
            assert!(lobby.send_frame(json!({"t":"next"})).is_err());
            drop(tx);
            worker.await.unwrap();
            assert!(!lobby.connected());
        })
        .await
        .expect("switching rooms should not wait for the old socket");
    }

    #[tokio::test]
    async fn reconnect_reuses_identity_and_refreshes_the_queue() {
        timeout(Duration::from_secs(8), async {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let active = session_at(&listener, "room");
            let (tx, rx) = watch::channel(active.clone());
            let (events, mut received) = mpsc::unbounded_channel();
            let worker = tokio::spawn(follow(
                rx,
                handshake,
                || vec![stats_frame().to_string()],
                move |_, text| {
                    events.send(text.to_owned()).unwrap();
                },
                |_| {},
            ));
            let mut socket = accept(&listener).await;
            let hello = frame(&mut socket).await;
            assert_eq!(hello["t"], "hello");
            assert_eq!(hello["nickname"], "name");
            assert_eq!(frame(&mut socket).await["t"], "state");
            assert_eq!(frame(&mut socket).await, stats_frame());
            let old_sender = active.sender().unwrap();
            socket.close(None).await.unwrap();

            let mut next = accept(&listener).await;
            assert!(old_sender.is_closed());
            assert_eq!(frame(&mut next).await, hello);
            assert_eq!(frame(&mut next).await["t"], "state");
            assert_eq!(frame(&mut next).await, stats_frame());
            next.send(Message::text("reply")).await.unwrap();
            assert_eq!(received.recv().await.as_deref(), Some("reply"));
            drop(tx);
            worker.await.unwrap();
        })
        .await
        .expect("reconnect should finish");
    }
}
