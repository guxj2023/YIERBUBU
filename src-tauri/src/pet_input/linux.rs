//! Observe XInput2 raw events on an independent X11 connection. No device grabs,
//! text decoding, root privileges, or access to /dev/input are needed.

use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

use serde::Serialize;
use tauri::{AppHandle, Manager};
use x11rb::{
    connection::Connection,
    protocol::{
        xinput::{self, Device, EventMask, Fp3232, KeyEventFlags, XIEventMask},
        Event,
    },
    rust_connection::RustConnection,
};

use super::{MouseButton, PetAction};
use crate::desktop::{Desktop, InputMode};

const EVENT_INTERVAL: Duration = Duration::from_millis(8);
const MOUSE_INTERVAL: Duration = Duration::from_millis(16);

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum InputStatus {
    Running,
    Wayland,
    Unavailable,
}

pub fn is_wayland() -> bool {
    session_is_wayland(
        std::env::var("XDG_SESSION_TYPE").ok().as_deref(),
        std::env::var_os("WAYLAND_DISPLAY").is_some_and(|value| !value.is_empty()),
    )
}

fn session_is_wayland(session: Option<&str>, wayland_display: bool) -> bool {
    session == Some("wayland") || (session != Some("x11") && wayland_display)
}

pub struct PetInput {
    stop: Arc<AtomicBool>,
    worker: Mutex<Option<JoinHandle<()>>>,
    status: InputStatus,
}

impl PetInput {
    pub fn start(app: AppHandle) -> Self {
        let mut input = Self {
            stop: Arc::new(AtomicBool::new(false)),
            worker: Mutex::new(None),
            status: InputStatus::Unavailable,
        };
        // XWayland cannot observe input from native Wayland applications. Do not
        // report a partially working XWayland listener as global input support.
        if is_wayland() {
            input.status = InputStatus::Wayland;
            return input;
        }
        let stop = input.stop.clone();
        let (ready, started) = mpsc::sync_channel(1);
        match thread::Builder::new()
            .name("pet-input-x11".into())
            .spawn(move || {
                let connection = match XInputConnection::open() {
                    Ok(connection) => connection,
                    Err(error) => {
                        eprintln!("failed to start Linux background input: {error}");
                        let _ = ready.send(false);
                        return;
                    }
                };
                let _ = ready.send(true);
                if let Err(error) = connection.run(&app, &stop) {
                    eprintln!("Linux background input stopped: {error}");
                }
                stop.store(true, Ordering::Release);
                PetAction::Reset.emit(&app);
            }) {
            Ok(worker) => {
                if started.recv().unwrap_or(false) {
                    input.status = InputStatus::Running;
                }
                *input.worker.get_mut().unwrap_or_else(|e| e.into_inner()) = Some(worker);
            }
            Err(error) => eprintln!("failed to create Linux input thread: {error}"),
        }
        input
    }

    pub fn status(&self) -> InputStatus {
        if self.stop.load(Ordering::Acquire) {
            InputStatus::Unavailable
        } else {
            self.status
        }
    }

    pub fn stop(&self) {
        self.stop.store(true, Ordering::Relaxed);
        let worker = self.worker.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(worker) = worker {
            let _ = worker.join();
        }
    }
}

impl Drop for PetInput {
    fn drop(&mut self) {
        self.stop();
    }
}

// A separate Rust connection returns protocol and I/O failures to this worker.
// Never replace GTK's process-wide Xlib handlers.
struct XInputConnection(RustConnection);

impl XInputConnection {
    fn open() -> Result<Self, Box<dyn std::error::Error>> {
        let (conn, screen) = RustConnection::connect(None)?;
        let version = xinput::xi_query_version(&conn, 2, 1)?.reply()?;
        if (version.major_version, version.minor_version) < (2, 1) {
            return Err("XInput 2.1 is unavailable".into());
        }
        let root = conn.setup().roots[screen].root;
        let mask = XIEventMask::RAW_KEY_PRESS
            | XIEventMask::RAW_KEY_RELEASE
            | XIEventMask::RAW_BUTTON_PRESS
            | XIEventMask::RAW_BUTTON_RELEASE
            | XIEventMask::RAW_MOTION;
        let events = EventMask {
            deviceid: Device::ALL_MASTER.into(),
            mask: vec![mask],
        };
        xinput::xi_select_events(&conn, root, &[events])?.check()?;
        Ok(Self(conn))
    }

    fn run(&self, app: &AppHandle, stop: &AtomicBool) -> Result<(), Box<dyn std::error::Error>> {
        let desktop = app.state::<Desktop>();
        let mut mouse = (0.0, 0.0);
        let mut mouse_activity = false;
        let mut last_mouse = Instant::now();
        let mut mode = desktop.input_mode();
        while !stop.load(Ordering::Relaxed) {
            let next_mode = desktop.input_mode();
            if next_mode != mode {
                mode = next_mode;
                mouse = (0.0, 0.0);
                mouse_activity = false;
                PetAction::Reset.emit(app);
            }
            // Bound each batch to keep shutdown responsive under sustained input.
            for _ in 0..256 {
                let Some(event) = self.0.poll_for_event()? else {
                    break;
                };
                if matches!(event, Event::Error(_)) {
                    return Err("XInput protocol error".into());
                }
                if mode == InputMode::Off {
                    continue;
                }
                match event {
                    Event::XinputRawKeyPress(ref raw) | Event::XinputRawKeyRelease(ref raw) => {
                        let down = matches!(event, Event::XinputRawKeyPress(_));
                        if down && raw.flags.contains(KeyEventFlags::KEY_REPEAT) {
                            continue;
                        }
                        if let Some(code) = key_code(raw.detail as i32) {
                            PetAction::Key {
                                code: code.into(),
                                down,
                            }
                            .emit(app);
                        } else if down {
                            PetAction::Activity.emit(app);
                        }
                    }
                    Event::XinputRawMotion(raw) => {
                        let mask = raw.valuator_mask.first().copied().unwrap_or_default();
                        let (dx, dy) = raw_motion(mask, &raw.axisvalues_raw);
                        mouse.0 += dx;
                        mouse.1 += dy;
                        mouse_activity = true;
                    }
                    Event::XinputRawButtonPress(ref raw)
                    | Event::XinputRawButtonRelease(ref raw) => {
                        let down = matches!(event, Event::XinputRawButtonPress(_));
                        mouse_activity |= down;
                        if let Some(button) = mouse_button(raw.detail as i32) {
                            PetAction::MouseButton { button, down }.emit(app);
                        } else if down && (4..=7).contains(&raw.detail) {
                            super::stats::record(app, super::stats::Sample::Scroll);
                        } else if !down {
                            PetAction::Activity.emit(app);
                        }
                    }
                    _ => {}
                }
            }
            if mode != InputMode::Off && mouse_activity && last_mouse.elapsed() >= MOUSE_INTERVAL {
                PetAction::Mouse {
                    dx: mouse.0,
                    dy: mouse.1,
                }
                .emit(app);
                mouse = (0.0, 0.0);
                mouse_activity = false;
                last_mouse = Instant::now();
            }
            thread::sleep(EVENT_INTERVAL);
        }
        Ok(())
    }
}

// Only set bits contribute values. A Y-only event has Y at index zero.
fn raw_motion(mask: u32, values: &[Fp3232]) -> (f64, f64) {
    let mut values = values.iter();
    let mut axis = |bit| {
        if mask & bit == 0 {
            return 0.0;
        }
        values.next().map_or(0.0, |v| {
            f64::from(v.integral) + f64::from(v.frac) / 4294967296.0
        })
    };
    (axis(1u32), axis(2u32))
}

fn mouse_button(detail: i32) -> Option<MouseButton> {
    match detail {
        1 => Some(MouseButton::Left),
        2 => Some(MouseButton::Middle),
        3 => Some(MouseButton::Right),
        _ => None,
    }
}

// Ubuntu's Xorg evdev/libinput keycodes are Linux input codes plus eight.
// Physical positions match DOM KeyboardEvent.code regardless of text layout,
// covering full 87 / 98 / 104 / 108 keyboard layouts (F-row, navigation cluster, and Numpad).
fn key_code(xcode: i32) -> Option<&'static str> {
    Some(match xcode.checked_sub(8)? {
        1 => "Escape",
        2 => "Digit1",
        3 => "Digit2",
        4 => "Digit3",
        5 => "Digit4",
        6 => "Digit5",
        7 => "Digit6",
        8 => "Digit7",
        9 => "Digit8",
        10 => "Digit9",
        11 => "Digit0",
        12 => "Minus",
        13 => "Equal",
        14 => "Backspace",
        15 => "Tab",
        16 => "KeyQ",
        17 => "KeyW",
        18 => "KeyE",
        19 => "KeyR",
        20 => "KeyT",
        21 => "KeyY",
        22 => "KeyU",
        23 => "KeyI",
        24 => "KeyO",
        25 => "KeyP",
        26 => "BracketLeft",
        27 => "BracketRight",
        28 => "Enter",
        29 => "ControlLeft",
        30 => "KeyA",
        31 => "KeyS",
        32 => "KeyD",
        33 => "KeyF",
        34 => "KeyG",
        35 => "KeyH",
        36 => "KeyJ",
        37 => "KeyK",
        38 => "KeyL",
        39 => "Semicolon",
        40 => "Quote",
        41 => "Backquote",
        42 => "ShiftLeft",
        43 => "Backslash",
        44 => "KeyZ",
        45 => "KeyX",
        46 => "KeyC",
        47 => "KeyV",
        48 => "KeyB",
        49 => "KeyN",
        50 => "KeyM",
        51 => "Comma",
        52 => "Period",
        53 => "Slash",
        54 => "ShiftRight",
        55 => "NumpadMultiply",
        56 => "AltLeft",
        57 => "Space",
        58 => "CapsLock",
        59 => "F1",
        60 => "F2",
        61 => "F3",
        62 => "F4",
        63 => "F5",
        64 => "F6",
        65 => "F7",
        66 => "F8",
        67 => "F9",
        68 => "F10",
        69 => "NumLock",
        70 => "ScrollLock",
        71 => "Numpad7",
        72 => "Numpad8",
        73 => "Numpad9",
        74 => "NumpadSubtract",
        75 => "Numpad4",
        76 => "Numpad5",
        77 => "Numpad6",
        78 => "NumpadAdd",
        79 => "Numpad1",
        80 => "Numpad2",
        81 => "Numpad3",
        82 => "Numpad0",
        83 => "NumpadDecimal",
        86 => "IntlBackslash",
        87 => "F11",
        88 => "F12",
        96 => "NumpadEnter",
        97 => "ControlRight",
        98 => "NumpadDivide",
        99 => "PrintScreen",
        100 => "AltRight",
        102 => "Home",
        103 => "ArrowUp",
        104 => "PageUp",
        105 => "ArrowLeft",
        106 => "ArrowRight",
        107 => "End",
        108 => "ArrowDown",
        109 => "PageDown",
        110 => "Insert",
        111 => "Delete",
        113 => "AudioVolumeMute",
        114 => "AudioVolumeDown",
        115 => "AudioVolumeUp",
        119 => "Pause",
        125 => "MetaLeft",
        126 => "MetaRight",
        127 => "ContextMenu",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wayland_does_not_masquerade_as_global_x11_input() {
        assert!(session_is_wayland(Some("wayland"), false));
        assert!(session_is_wayland(None, true));
        assert!(!session_is_wayland(Some("x11"), true));
        assert!(!session_is_wayland(None, false));
    }

    #[test]
    fn maps_physical_keys_and_modifier_sides() {
        assert_eq!(key_code(38), Some("KeyA"));
        assert_eq!(key_code(24), Some("KeyQ"));
        assert_eq!(key_code(50), Some("ShiftLeft"));
        assert_eq!(key_code(62), Some("ShiftRight"));
        assert_eq!(key_code(105), Some("ControlRight"));
        assert_eq!(key_code(113), Some("ArrowLeft"));
        // Function row, navigation cluster, and full Numpad for 87/98/104/108 layouts
        assert_eq!(key_code(59 + 8), Some("F1"));
        assert_eq!(key_code(68 + 8), Some("F10"));
        assert_eq!(key_code(87 + 8), Some("F11"));
        assert_eq!(key_code(88 + 8), Some("F12"));
        assert_eq!(key_code(102 + 8), Some("Home"));
        assert_eq!(key_code(107 + 8), Some("End"));
        assert_eq!(key_code(104 + 8), Some("PageUp"));
        assert_eq!(key_code(109 + 8), Some("PageDown"));
        assert_eq!(key_code(110 + 8), Some("Insert"));
        assert_eq!(key_code(111 + 8), Some("Delete"));
        assert_eq!(key_code(99 + 8), Some("PrintScreen"));
        assert_eq!(key_code(70 + 8), Some("ScrollLock"));
        assert_eq!(key_code(119 + 8), Some("Pause"));
        assert_eq!(key_code(127 + 8), Some("ContextMenu"));
        assert_eq!(key_code(69 + 8), Some("NumLock"));
        assert_eq!(key_code(82 + 8), Some("Numpad0"));
        assert_eq!(key_code(71 + 8), Some("Numpad7"));
        assert_eq!(key_code(83 + 8), Some("NumpadDecimal"));
        assert_eq!(key_code(78 + 8), Some("NumpadAdd"));
        assert_eq!(key_code(74 + 8), Some("NumpadSubtract"));
        assert_eq!(key_code(55 + 8), Some("NumpadMultiply"));
        assert_eq!(key_code(98 + 8), Some("NumpadDivide"));
        assert_eq!(key_code(0), None);
        assert_eq!(key_code(i32::MIN), None);
        assert_eq!(key_code(255), None);
    }

    #[test]
    fn decodes_sparse_motion_valuators() {
        let values = [
            Fp3232 {
                integral: 2,
                frac: 1 << 31,
            },
            Fp3232 {
                integral: -4,
                frac: 0,
            },
        ];
        for (mask, expected) in [
            (0b11, (2.5, -4.0)),
            (0b10, (0.0, 2.5)),
            (0b01, (2.5, 0.0)),
            (0b100, (0.0, 0.0)),
        ] {
            assert_eq!(raw_motion(mask, &values), expected);
        }
        assert_eq!(raw_motion(3, &[]), (0.0, 0.0));
    }

    #[test]
    #[ignore = "requires an isolated X11 display; run under xvfb-run"]
    fn receives_raw_keys_on_x11() {
        let connection = XInputConnection::open().expect("XInput 2.1 on DISPLAY");
        let injected = std::process::Command::new("xdotool")
            .args(["key", "--delay", "20", "a"])
            .status()
            .expect("xdotool installed for isolated input test");
        assert!(injected.success());
        let deadline = Instant::now() + Duration::from_secs(2);
        let (mut pressed, mut released) = (false, false);
        while Instant::now() < deadline && !(pressed && released) {
            match connection.0.poll_for_event().unwrap() {
                Some(Event::XinputRawKeyPress(raw))
                    if key_code(raw.detail as i32) == Some("KeyA") =>
                {
                    pressed = true
                }
                Some(Event::XinputRawKeyRelease(raw))
                    if key_code(raw.detail as i32) == Some("KeyA") =>
                {
                    released = true
                }
                None => thread::sleep(EVENT_INTERVAL),
                _ => {}
            }
        }
        assert!(
            pressed && released,
            "did not receive both raw key transitions"
        );
    }
}
