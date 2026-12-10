use std::{
    collections::HashMap,
    io,
    sync::{mpsc, Mutex},
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

use tao::keyboard::KeyCode;
use tauri::{AppHandle, Manager};
use windows::{
    core::{w, PCWSTR},
    Win32::{
        Devices::HumanInterfaceDevice::{
            HID_USAGE_GENERIC_KEYBOARD, HID_USAGE_GENERIC_MOUSE, HID_USAGE_PAGE_GENERIC,
        },
        Foundation::{HWND, LPARAM, WPARAM},
        System::Threading::GetCurrentThreadId,
        UI::{
            Input::{
                GetRawInputData,
                KeyboardAndMouse::{MapVirtualKeyW, MAPVK_VK_TO_VSC_EX, VK_NUMLOCK, VK_SHIFT},
                RegisterRawInputDevices, HRAWINPUT, MOUSE_MOVE_ABSOLUTE, MOUSE_VIRTUAL_DESKTOP,
                RAWINPUT, RAWINPUTDEVICE, RAWINPUTHEADER, RAWKEYBOARD, RAWMOUSE, RIDEV_DEVNOTIFY,
                RIDEV_INPUTSINK, RIDEV_REMOVE, RID_INPUT, RIM_TYPEKEYBOARD, RIM_TYPEMOUSE,
            },
            WindowsAndMessaging::{
                CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW,
                GetSystemMetrics, KillTimer, PostThreadMessageW, SetTimer, GIDC_REMOVAL,
                HWND_MESSAGE, MSG, RIM_INPUTSINK, RI_KEY_BREAK, RI_KEY_E0, RI_KEY_E1,
                RI_MOUSE_BUTTON_4_DOWN, RI_MOUSE_BUTTON_5_DOWN, RI_MOUSE_HWHEEL,
                RI_MOUSE_LEFT_BUTTON_DOWN, RI_MOUSE_LEFT_BUTTON_UP, RI_MOUSE_MIDDLE_BUTTON_DOWN,
                RI_MOUSE_MIDDLE_BUTTON_UP, RI_MOUSE_RIGHT_BUTTON_DOWN, RI_MOUSE_RIGHT_BUTTON_UP,
                RI_MOUSE_WHEEL, SM_CXSCREEN, SM_CXVIRTUALSCREEN, SM_CYSCREEN, SM_CYVIRTUALSCREEN,
                WM_INPUT, WM_INPUT_DEVICE_CHANGE, WM_QUIT, WM_TIMER,
            },
        },
    },
};

use super::{MouseButton, PetAction};
use crate::desktop::Desktop;

const MOUSE_INTERVAL: Duration = Duration::from_millis(16);
const MOUSE_TIMER: usize = 1;
const MOUSE_ACTIVATE: u32 = RI_MOUSE_LEFT_BUTTON_DOWN
    | RI_MOUSE_RIGHT_BUTTON_DOWN
    | RI_MOUSE_MIDDLE_BUTTON_DOWN
    | RI_MOUSE_BUTTON_4_DOWN
    | RI_MOUSE_BUTTON_5_DOWN
    | RI_MOUSE_WHEEL
    | RI_MOUSE_HWHEEL;
const MOUSE_BUTTON_MASK: u32 = RI_MOUSE_LEFT_BUTTON_DOWN
    | RI_MOUSE_LEFT_BUTTON_UP
    | RI_MOUSE_RIGHT_BUTTON_DOWN
    | RI_MOUSE_RIGHT_BUTTON_UP
    | RI_MOUSE_MIDDLE_BUTTON_DOWN
    | RI_MOUSE_MIDDLE_BUTTON_UP;
const MOUSE_BUTTON_FLAGS: [(u32, MouseButton, bool); 6] = [
    (RI_MOUSE_LEFT_BUTTON_DOWN, MouseButton::Left, true),
    (RI_MOUSE_LEFT_BUTTON_UP, MouseButton::Left, false),
    (RI_MOUSE_RIGHT_BUTTON_DOWN, MouseButton::Right, true),
    (RI_MOUSE_RIGHT_BUTTON_UP, MouseButton::Right, false),
    (RI_MOUSE_MIDDLE_BUTTON_DOWN, MouseButton::Middle, true),
    (RI_MOUSE_MIDDLE_BUTTON_UP, MouseButton::Middle, false),
];

pub struct PetInput {
    thread_id: u32,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl PetInput {
    pub fn start(app: AppHandle) -> Result<Self, Box<dyn std::error::Error>> {
        let (ready, started) = mpsc::sync_channel(1);
        let worker = thread::Builder::new()
            .name("pet-input".into())
            .spawn(move || {
                // A message-only window can receive Raw Input without participating in focus or painting.
                let window = match unsafe {
                    CreateWindowExW(
                        Default::default(),
                        w!("STATIC"),
                        PCWSTR::null(),
                        Default::default(),
                        0,
                        0,
                        0,
                        0,
                        Some(HWND_MESSAGE),
                        None,
                        None,
                        None,
                    )
                } {
                    Ok(window) => window,
                    Err(error) => {
                        let _ = ready.send(Err(error));
                        return;
                    }
                };
                let devices = |target, flags| {
                    [HID_USAGE_GENERIC_KEYBOARD, HID_USAGE_GENERIC_MOUSE].map(|usage| {
                        RAWINPUTDEVICE {
                            usUsagePage: HID_USAGE_PAGE_GENERIC,
                            usUsage: usage,
                            dwFlags: flags,
                            hwndTarget: target,
                        }
                    })
                };
                let size = size_of::<RAWINPUTDEVICE>() as u32;
                let registration = unsafe {
                    RegisterRawInputDevices(
                        &devices(window, RIDEV_INPUTSINK | RIDEV_DEVNOTIFY),
                        size,
                    )
                };
                match registration {
                    Ok(()) => {
                        let thread_id = unsafe { GetCurrentThreadId() };
                        if ready.send(Ok(thread_id)).is_ok() {
                            let desktop = app.state::<Desktop>();
                            InputState::new(app.clone(), window).run(&desktop);
                        }
                        let _ = unsafe {
                            RegisterRawInputDevices(&devices(HWND::default(), RIDEV_REMOVE), size)
                        };
                    }
                    Err(error) => {
                        let _ = ready.send(Err(error));
                    }
                }
                let _ = unsafe { DestroyWindow(window) };
            })?;
        Ok(Self {
            thread_id: started.recv()??,
            worker: Mutex::new(Some(worker)),
        })
    }

    pub fn stop(&self) {
        let worker = self.worker.lock().unwrap().take();
        if let Some(worker) = worker {
            if unsafe { PostThreadMessageW(self.thread_id, WM_QUIT, WPARAM(0), LPARAM(0)) }.is_ok()
                || worker.is_finished()
            {
                let _ = worker.join();
            }
        }
    }
}

struct InputState {
    app: AppHandle,
    window: HWND,
    mouse_delta: (f64, f64),
    last_mouse: Option<Instant>,
    mouse_timer: bool,
    absolute_positions: HashMap<usize, (i32, i32)>,
}

impl InputState {
    fn new(app: AppHandle, window: HWND) -> Self {
        Self {
            app,
            window,
            mouse_delta: (0.0, 0.0),
            last_mouse: None,
            mouse_timer: false,
            absolute_positions: HashMap::new(),
        }
    }

    fn run(&mut self, desktop: &Desktop) {
        let mut message = MSG::default();
        loop {
            let result = unsafe { GetMessageW(&mut message, None, 0, 0) }.0;
            if result <= 0 {
                if result < 0 {
                    eprintln!(
                        "failed to receive Windows input: {}",
                        io::Error::last_os_error()
                    );
                    self.send(PetAction::Reset);
                }
                return;
            }
            match message.message {
                WM_INPUT => {
                    let background = (message.wParam.0 & 0xff) as u32 == RIM_INPUTSINK;
                    if desktop.input_enabled() {
                        self.handle_raw_input(HRAWINPUT(message.lParam.0 as _), background);
                    } else {
                        self.reset_mouse();
                    }
                    if !background {
                        // Foreground Raw Input messages require DefWindowProcW for cleanup.
                        unsafe {
                            DefWindowProcW(
                                message.hwnd,
                                message.message,
                                message.wParam,
                                message.lParam,
                            );
                        }
                    }
                }
                WM_INPUT_DEVICE_CHANGE if message.wParam.0 == GIDC_REMOVAL as usize => {
                    self.reset_mouse();
                    self.send(PetAction::Reset);
                }
                WM_TIMER if message.wParam.0 == MOUSE_TIMER && self.mouse_timer => {
                    if desktop.input_enabled() {
                        self.flush_mouse();
                    } else {
                        self.reset_mouse();
                    }
                }
                _ => {
                    unsafe { DispatchMessageW(&message) };
                }
            }
        }
    }

    fn handle_raw_input(&mut self, input: HRAWINPUT, background: bool) {
        let mut data = RAWINPUT::default();
        let mut size = size_of::<RAWINPUT>() as u32;
        let read = unsafe {
            GetRawInputData(
                input,
                RID_INPUT,
                Some((&mut data as *mut RAWINPUT).cast()),
                &mut size,
                size_of::<RAWINPUTHEADER>() as u32,
            )
        };
        if !(size_of::<RAWINPUTHEADER>() as u32..=size_of::<RAWINPUT>() as u32).contains(&read) {
            return;
        }
        match data.header.dwType {
            kind if kind == RIM_TYPEKEYBOARD.0 => {
                self.handle_key(unsafe { data.data.keyboard }, background);
            }
            kind if kind == RIM_TYPEMOUSE.0 => {
                self.handle_mouse(data.header.hDevice.0 as usize, unsafe { data.data.mouse });
            }
            _ => {}
        }
    }

    fn handle_key(&self, key: RAWKEYBOARD, background: bool) {
        let down = u32::from(key.Flags) & RI_KEY_BREAK == 0;
        // The DOM handles foreground presses. A release can finish a background hold.
        if down && !background {
            return;
        }
        // Windows can report a fake key when a keyboard's input buffer overflows.
        if key.MakeCode == 0xff || key.VKey == 0xff {
            return;
        }
        let extension = if u32::from(key.Flags) & RI_KEY_E0 != 0 {
            0xe000
        } else if u32::from(key.Flags) & RI_KEY_E1 != 0 {
            0xe100
        } else {
            0
        };
        let scancode = if key.MakeCode == 0 {
            unsafe { MapVirtualKeyW(u32::from(key.VKey), MAPVK_VK_TO_VSC_EX) }
        } else {
            u32::from(key.MakeCode) | extension
        };
        // Pause and Print Screen arrive with a synthetic modifier prefix.
        if matches!(scancode, 0xe11d | 0xe02a) {
            return;
        }
        let code = if key.VKey == VK_NUMLOCK.0 {
            KeyCode::NumLock
        } else {
            KeyCode::from_scancode(scancode)
        };
        if key.VKey == VK_SHIFT.0
            && matches!(
                code,
                KeyCode::NumpadDecimal
                    | KeyCode::Numpad0
                    | KeyCode::Numpad1
                    | KeyCode::Numpad2
                    | KeyCode::Numpad3
                    | KeyCode::Numpad4
                    | KeyCode::Numpad5
                    | KeyCode::Numpad6
                    | KeyCode::Numpad7
                    | KeyCode::Numpad8
                    | KeyCode::Numpad9
            )
        {
            // Shift with a numpad key can insert a fake Shift event with the numpad scan code.
            return;
        }
        let code = match code {
            KeyCode::SuperLeft => "MetaLeft".into(),
            KeyCode::SuperRight => "MetaRight".into(),
            KeyCode::Unidentified(_) => {
                if background {
                    self.send(PetAction::Activity);
                }
                return;
            }
            code => code.to_string(),
        };
        self.send(PetAction::BackgroundKey { code, down });
    }

    fn handle_mouse(&mut self, device: usize, mouse: RAWMOUSE) {
        let flags = u32::from(unsafe { mouse.Anonymous.Anonymous.usButtonFlags });
        let (dx, dy) = self.mouse_movement(device, &mouse);

        // 精确操作：发给中继，它会同时转给对方桌宠和状态页。
        if flags & RI_MOUSE_LEFT_BUTTON_DOWN != 0 {
            super::note_mouse_click(&self.app, "左键");
        }
        if flags & RI_MOUSE_RIGHT_BUTTON_DOWN != 0 {
            super::note_mouse_click(&self.app, "右键");
        }
        if flags & RI_MOUSE_MIDDLE_BUTTON_DOWN != 0 {
            super::note_mouse_click(&self.app, "中键");
        }
        if flags & (RI_MOUSE_WHEEL | RI_MOUSE_HWHEEL) != 0 {
            super::note_mouse_scroll(&self.app);
            self.send(PetAction::Scroll);
        }
        if dx != 0.0 || dy != 0.0 {
            super::note_mouse_move(&self.app, dx, dy);
        }

        self.mouse_delta.0 += dx;
        self.mouse_delta.1 += dy;

        let moved = dx != 0.0 || dy != 0.0;
        let has_button = flags & MOUSE_BUTTON_MASK != 0;
        if flags & MOUSE_ACTIVATE != 0
            || (moved
                && self
                    .last_mouse
                    .is_none_or(|last| last.elapsed() >= MOUSE_INTERVAL))
        {
            self.flush_mouse();
        } else if moved {
            if !self.mouse_timer {
                self.mouse_timer = unsafe {
                    SetTimer(
                        Some(self.window),
                        MOUSE_TIMER,
                        MOUSE_INTERVAL.as_millis() as u32,
                        None,
                    )
                } != 0;
                if !self.mouse_timer {
                    self.flush_mouse();
                }
            }
        } else if flags != 0 && !has_button {
            self.send(PetAction::Activity);
        }

        if has_button {
            for (flag, button, down) in MOUSE_BUTTON_FLAGS {
                if flags & flag != 0 {
                    self.send(PetAction::MouseButton { button, down });
                }
            }
        }
    }

    fn mouse_movement(&mut self, device: usize, mouse: &RAWMOUSE) -> (f64, f64) {
        let (x, y) = (mouse.lLastX, mouse.lLastY);
        if mouse.usFlags.0 & MOUSE_MOVE_ABSOLUTE.0 == 0 {
            return (f64::from(x), f64::from(y));
        }
        let Some((previous_x, previous_y)) = self.absolute_positions.insert(device, (x, y)) else {
            return (0.0, 0.0);
        };
        let (width_metric, height_metric) = if mouse.usFlags.0 & MOUSE_VIRTUAL_DESKTOP.0 != 0 {
            (SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN)
        } else {
            (SM_CXSCREEN, SM_CYSCREEN)
        };
        let width = f64::from(unsafe { GetSystemMetrics(width_metric) });
        let height = f64::from(unsafe { GetSystemMetrics(height_metric) });
        (
            (f64::from(x) - f64::from(previous_x)) * width / 65535.0,
            (f64::from(y) - f64::from(previous_y)) * height / 65535.0,
        )
    }

    fn send(&self, action: PetAction) {
        action.emit(&self.app);
    }

    fn flush_mouse(&mut self) {
        self.cancel_mouse_timer();
        let (dx, dy) = std::mem::take(&mut self.mouse_delta);
        self.last_mouse = Some(Instant::now());
        self.send(PetAction::Mouse { dx, dy });
    }

    fn reset_mouse(&mut self) {
        self.cancel_mouse_timer();
        self.mouse_delta = (0.0, 0.0);
        self.last_mouse = None;
        self.absolute_positions.clear();
    }

    fn cancel_mouse_timer(&mut self) {
        if std::mem::take(&mut self.mouse_timer) {
            let _ = unsafe { KillTimer(Some(self.window), MOUSE_TIMER) };
        }
    }
}
