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
use x11_dl::{xinput2, xlib};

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
        match thread::Builder::new().name("pet-input-x11".into()).spawn(move || {
            let connection = match XInputConnection::open() {
                Ok(connection) => connection,
                Err(error) => {
                    eprintln!("failed to start Linux background input: {error}");
                    let _ = ready.send(false);
                    return;
                }
            };
            let _ = ready.send(true);
            connection.run(&app, &stop);
        }) {
            Ok(worker) => {
                if started.recv().unwrap_or(false) {
                    input.status = InputStatus::Running;
                }
                *input.worker.lock().unwrap() = Some(worker);
            }
            Err(error) => eprintln!("failed to create Linux input thread: {error}"),
        }
        input
    }

    pub fn status(&self) -> InputStatus {
        self.status
    }

    pub fn stop(&self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(worker) = self.worker.lock().unwrap().take() {
            let _ = worker.join();
        }
    }
}

impl Drop for PetInput {
    fn drop(&mut self) {
        self.stop();
    }
}

struct XInputConnection {
    xlib: xlib::Xlib,
    // Keep libXi loaded for the lifetime of the connection.
    xi: xinput2::XInput2,
    display: *mut xlib::Display,
    opcode: i32,
}

impl XInputConnection {
    fn open() -> Result<Self, String> {
        let xlib = xlib::Xlib::open().map_err(|error| error.to_string())?;
        let xi = xinput2::XInput2::open().map_err(|error| error.to_string())?;
        // This display is opened, used, and closed on this worker only; no Xlib
        // pointer is shared with GTK or another thread.
        let display = unsafe { (xlib.XOpenDisplay)(std::ptr::null()) };
        if display.is_null() {
            return Err("cannot open DISPLAY; use an Ubuntu on Xorg session".into());
        }
        let mut connection = Self { xlib, xi: xi, display, opcode: 0 };
        let (mut event, mut error, mut major, mut minor) = (0, 0, 2, 1);
        let available = unsafe {
            (connection.xlib.XQueryExtension)(
                display,
                c"XInputExtension".as_ptr(),
                &mut connection.opcode,
                &mut event,
                &mut error,
            ) != 0
                && (connection.xi.XIQueryVersion)(display, &mut major, &mut minor) == 0
                && (major, minor) >= (2, 1)
        };
        if !available {
            return Err("XInput 2.1 is unavailable".into());
        }
        let mut mask = [0u8; 4];
        for event in [
            xinput2::XI_RawKeyPress,
            xinput2::XI_RawKeyRelease,
            xinput2::XI_RawButtonPress,
            xinput2::XI_RawButtonRelease,
            xinput2::XI_RawMotion,
        ] {
            xinput2::XISetMask(&mut mask, event);
        }
        let mut selection = xinput2::XIEventMask {
            deviceid: xinput2::XIAllMasterDevices,
            mask_len: mask.len() as i32,
            mask: mask.as_mut_ptr(),
        };
        let selected = unsafe {
            let root = (connection.xlib.XDefaultRootWindow)(display);
            let result = (connection.xi.XISelectEvents)(display, root, &mut selection, 1);
            (connection.xlib.XSync)(display, 0);
            result == 0
        };
        if !selected {
            return Err("cannot subscribe to XInput raw events".into());
        }
        Ok(connection)
    }

    fn run(&self, app: &AppHandle, stop: &AtomicBool) {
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
            // XPending buffers actual events, so short key presses are retained
            // between wakeups. Bound the batch to keep shutdown responsive.
            for _ in 0..256 {
                if unsafe { (self.xlib.XPending)(self.display) } == 0 {
                    break;
                }
                let mut event: xlib::XEvent = unsafe { std::mem::zeroed() };
                unsafe { (self.xlib.XNextEvent)(self.display, &mut event) };
                if event.get_type() != xlib::GenericEvent {
                    continue;
                }
                // Cookie data remains valid until XFreeEventData below.
                unsafe {
                    let cookie = &mut event.generic_event_cookie;
                    if cookie.extension != self.opcode
                        || (self.xlib.XGetEventData)(self.display, cookie) == 0
                    {
                        continue;
                    }
                    if mode != InputMode::Off && !cookie.data.is_null() {
                        let raw = &*cookie.data.cast::<xinput2::XIRawEvent>();
                        match cookie.evtype {
                            xinput2::XI_RawKeyPress | xinput2::XI_RawKeyRelease => {
                                let down = cookie.evtype == xinput2::XI_RawKeyPress;
                                if !down || raw.flags & xinput2::XIKeyRepeat == 0 {
                                    if let Some(code) = key_code(raw.detail) {
                                        PetAction::Key { code: code.into(), down }.emit(app);
                                    } else if down {
                                        PetAction::Activity.emit(app);
                                    }
                                }
                            }
                            xinput2::XI_RawMotion => {
                                let (dx, dy) = raw_motion(raw);
                                mouse.0 += dx;
                                mouse.1 += dy;
                                // Smooth scrolling can use valuators beyond X/Y.
                                mouse_activity = true;
                            }
                            xinput2::XI_RawButtonPress => {
                                mouse_activity = true;
                                if let Some(button) = mouse_button(raw.detail) {
                                    PetAction::MouseButton { button, down: true }.emit(app);
                                } else if (4..=7).contains(&raw.detail) {
                                    // X11 maps vertical and horizontal wheel steps to buttons 4–7.
                                    super::stats::record(app, super::stats::Sample::Scroll);
                                }
                            }
                            xinput2::XI_RawButtonRelease => {
                                if let Some(button) = mouse_button(raw.detail) {
                                    PetAction::MouseButton { button, down: false }.emit(app);
                                } else {
                                    PetAction::Activity.emit(app);
                                }
                            }
                            _ => {}
                        }
                    }
                    (self.xlib.XFreeEventData)(self.display, cookie);
                }
            }
            if mode != InputMode::Off && mouse_activity && last_mouse.elapsed() >= MOUSE_INTERVAL {
                PetAction::Mouse { dx: mouse.0, dy: mouse.1 }.emit(app);
                mouse = (0.0, 0.0);
                mouse_activity = false;
                last_mouse = Instant::now();
            }
            thread::sleep(EVENT_INTERVAL);
        }
        PetAction::Reset.emit(app);
    }
}

impl Drop for XInputConnection {
    fn drop(&mut self) {
        unsafe { (self.xlib.XCloseDisplay)(self.display) };
    }
}

// XInput packs values only for set bits. Y can be the first value when X is
// absent; scroll-only devices may supply neither axis.
unsafe fn raw_motion(raw: &xinput2::XIRawEvent) -> (f64, f64) {
    if raw.valuators.mask_len <= 0 || raw.valuators.mask.is_null() || raw.raw_values.is_null() {
        return (0.0, 0.0);
    }
    let mask = unsafe { *raw.valuators.mask };
    let x = if mask & 1 != 0 { unsafe { *raw.raw_values } } else { 0.0 };
    let y = if mask & 2 != 0 {
        unsafe { *raw.raw_values.add(usize::from(mask & 1 != 0)) }
    } else { 0.0 };
    (x, y)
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
// Physical positions match DOM KeyboardEvent.code regardless of text layout.
fn key_code(xcode: i32) -> Option<&'static str> {
    Some(match xcode.checked_sub(8)? {
        1 => "Escape",
        2 => "Digit1", 3 => "Digit2", 4 => "Digit3", 5 => "Digit4", 6 => "Digit5",
        7 => "Digit6", 8 => "Digit7", 9 => "Digit8", 10 => "Digit9", 11 => "Digit0",
        12 => "Minus", 13 => "Equal", 14 => "Backspace", 15 => "Tab",
        16 => "KeyQ", 17 => "KeyW", 18 => "KeyE", 19 => "KeyR", 20 => "KeyT",
        21 => "KeyY", 22 => "KeyU", 23 => "KeyI", 24 => "KeyO", 25 => "KeyP",
        26 => "BracketLeft", 27 => "BracketRight", 28 => "Enter", 29 => "ControlLeft",
        30 => "KeyA", 31 => "KeyS", 32 => "KeyD", 33 => "KeyF", 34 => "KeyG",
        35 => "KeyH", 36 => "KeyJ", 37 => "KeyK", 38 => "KeyL",
        39 => "Semicolon", 40 => "Quote", 41 => "Backquote", 42 => "ShiftLeft",
        43 => "Backslash", 44 => "KeyZ", 45 => "KeyX", 46 => "KeyC", 47 => "KeyV",
        48 => "KeyB", 49 => "KeyN", 50 => "KeyM", 51 => "Comma", 52 => "Period",
        53 => "Slash", 54 => "ShiftRight", 56 => "AltLeft", 57 => "Space", 58 => "CapsLock",
        96 => "NumpadEnter", 97 => "ControlRight", 100 => "AltRight",
        103 => "ArrowUp", 105 => "ArrowLeft", 106 => "ArrowRight", 108 => "ArrowDown",
        125 => "MetaLeft", 126 => "MetaRight",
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
        assert_eq!(key_code(0), None);
        assert_eq!(key_code(i32::MIN), None);
        assert_eq!(key_code(255), None);
    }

    #[test]
    fn decodes_sparse_motion_valuators() {
        let mut values = [2.5, -4.0];
        for (mut mask, expected) in [
            (0b11, (2.5, -4.0)),
            (0b10, (0.0, 2.5)),
            (0b01, (2.5, 0.0)),
            (0b100, (0.0, 0.0)),
        ] {
            let mut raw = xinput2::XIRawEvent::default();
            raw.valuators.mask_len = 1;
            raw.valuators.mask = &mut mask;
            raw.raw_values = values.as_mut_ptr();
            assert_eq!(unsafe { raw_motion(&raw) }, expected);
        }
        assert_eq!(unsafe { raw_motion(&xinput2::XIRawEvent::default()) }, (0.0, 0.0));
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
            unsafe {
                if (connection.xlib.XPending)(connection.display) == 0 {
                    thread::sleep(EVENT_INTERVAL);
                    continue;
                }
                let mut event: xlib::XEvent = std::mem::zeroed();
                (connection.xlib.XNextEvent)(connection.display, &mut event);
                if event.get_type() != xlib::GenericEvent {
                    continue;
                }
                let cookie = &mut event.generic_event_cookie;
                if cookie.extension != connection.opcode
                    || (connection.xlib.XGetEventData)(connection.display, cookie) == 0
                {
                    continue;
                }
                if !cookie.data.is_null()
                    && matches!(cookie.evtype, xinput2::XI_RawKeyPress | xinput2::XI_RawKeyRelease)
                {
                    let raw = &*cookie.data.cast::<xinput2::XIRawEvent>();
                    if key_code(raw.detail) == Some("KeyA") {
                        pressed |= cookie.evtype == xinput2::XI_RawKeyPress;
                        released |= cookie.evtype == xinput2::XI_RawKeyRelease;
                    }
                }
                (connection.xlib.XFreeEventData)(connection.display, cookie);
            }
        }
        assert!(pressed && released, "did not receive both raw key transitions");
    }
}
