//! 实际 Rust 传输层与本机 Node 中继联调，不启动 Tauri 窗口。
use super::{client::initial_frames, session::follow, Companion, Session};
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader},
    process::{Child, Command, Stdio},
    sync::Arc,
    time::Duration,
};
use tokio::{
    sync::{mpsc, watch},
    time::timeout,
};

struct Relay(Child);

impl Drop for Relay {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

async fn start_relay(data: &std::path::Path) -> (Relay, String) {
    let mut relay = Relay(
        Command::new("node")
            .current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/../relay"))
            .arg("src/server.js")
            .env("RELAY_HOST", "127.0.0.1")
            .env("PORT", "0")
            .env_remove("RELAY_ADMIN_TOKEN")
            .env("RELAY_NOTES_FILE", data.join("notes.json"))
            .env("RELAY_RANKINGS_FILE", data.join("rankings.json"))
            .env(
                "RELAY_ADMIN_PASSWORD_FILE",
                data.join("admin-password.json"),
            )
            .stdout(Stdio::piped())
            .spawn()
            .expect("start Node relay"),
    );
    let output = relay.0.stdout.take().unwrap();
    let port = tokio::task::spawn_blocking(move || {
        BufReader::new(output)
            .lines()
            .map_while(Result::ok)
            .find_map(|line| {
                line.strip_prefix("relay listening on ")?
                    .parse::<u16>()
                    .ok()
            })
            .expect("relay did not start")
    })
    .await
    .unwrap();
    (relay, format!("ws://127.0.0.1:{port}"))
}

fn identity(addr: &str, id: &str, room: &str) -> Arc<Session> {
    Session::new(
        Companion {
            id: id.into(),
            room: room.into(),
            addr: addr.into(),
            ..Companion::default()
        },
        true,
        || id.into(),
    )
}

fn connect(initial: Arc<Session>) -> (watch::Sender<Arc<Session>>, mpsc::UnboundedReceiver<Value>) {
    let (tx, rx) = watch::channel(initial);
    let (send, events) = mpsc::unbounded_channel();
    tokio::spawn(follow(
        rx,
        |config| {
            initial_frames(
                config,
                json!({
                    "t":"state", "keyboardLayout":"87", "character":"test"
                }),
                "test",
            )
        },
        Vec::new,
        move |_, text| {
            let _ = send.send(serde_json::from_str(text).unwrap());
        },
        |_| {},
    ));
    (tx, events)
}

async fn expect_peer(events: &mut mpsc::UnboundedReceiver<Value>, event: &str, id: &str) {
    loop {
        let frame = events.recv().await.unwrap();
        if frame["t"] == "peerState" {
            continue;
        }
        assert_eq!(frame["t"], event);
        assert_eq!(frame["id"], id);
        return;
    }
}

#[tokio::test]
#[ignore = "requires node and npm ci in relay; run net:: with --include-ignored"]
async fn room_switch_with_local_node_relay() {
    timeout(Duration::from_secs(15), async {
        let data = tempfile::tempdir().unwrap();
        let (_relay, addr) = start_relay(data.path()).await;
        let (_a, mut a) = connect(identity(&addr, "a", "one"));
        let (switch, mut b) = connect(identity(&addr, "b", "one"));
        let (_c, mut c) = connect(identity(&addr, "c", "two"));
        expect_peer(&mut a, "peer", "b").await;
        expect_peer(&mut b, "peer", "a").await;

        switch.send_replace(identity(&addr, "b", "two"));
        expect_peer(&mut a, "peerBye", "b").await;
        expect_peer(&mut c, "peer", "b").await;
        expect_peer(&mut b, "peer", "c").await;

        switch.send_replace(identity(&addr, "b", "one"));
        expect_peer(&mut c, "peerBye", "b").await;
        expect_peer(&mut a, "peer", "b").await;
        expect_peer(&mut b, "peer", "a").await;
        let state = b.recv().await.unwrap();
        assert_eq!(state["t"], "peerState");
        assert_eq!(state["id"], "a");
        assert_eq!(state["keyboardLayout"], "87");
    })
    .await
    .expect("local relay integration timed out");
}
