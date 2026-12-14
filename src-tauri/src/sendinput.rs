//! Win32 `SendInput` keyboard & mouse injection for PadForge macro automation.
//!
//! Supports:
//! - Key combinations (`KeyCombo` with Win32 Virtual-Key codes `VK_*`)
//! - Mouse button click / hold (`Left`, `Right`, `Middle`, `X1`, `X2`)
//! - Relative mouse movement (`dx`, `dy`)
//!
//! Uses a trait (`InputInjector`) so macro engine tests can assert exact emitted events
//! without synthesizing real OS keystrokes or mouse moves during `cargo test`.

use crate::protocol::MouseButton;

/// Abstract OS keyboard & mouse event injector.
pub trait InputInjector: Send + Sync {
    fn key_down(&self, vk: u16);
    fn key_up(&self, vk: u16);
    fn mouse_down(&self, button: MouseButton);
    fn mouse_up(&self, button: MouseButton);
    fn mouse_move_rel(&self, dx: i32, dy: i32);

    /// Presses all keys in `keys` in order, then releases them in reverse order.
    fn send_key_combo_tap(&self, keys: &[u16]) {
        for &vk in keys {
            self.key_down(vk);
        }
        for &vk in keys.iter().rev() {
            self.key_up(vk);
        }
    }

    /// Performs an atomic click (down + up) of `button`.
    fn send_mouse_click(&self, button: MouseButton) {
        self.mouse_down(button);
        self.mouse_up(button);
    }
}

/// Production Windows `SendInput` injector.
#[derive(Debug, Default, Clone, Copy)]
pub struct Win32SendInputInjector;

#[cfg(windows)]
impl Win32SendInputInjector {
    fn send_key_event(vk: u16, key_up: bool) {
        use std::mem::{size_of, zeroed};
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
            MapVirtualKeyW, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT,
            KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, MAPVK_VK_TO_VSC,
        };

        // Extended virtual keys (arrows, navigation cluster, right ctrl/alt, etc.)
        let is_extended = matches!(
            vk,
            0x21..=0x28 // PgUp, PgDn, End, Home, Left, Up, Right, Down
                | 0x2D  // Insert
                | 0x2E  // Delete
                | 0x5B  // LWin
                | 0x5C  // RWin
                | 0x5D  // Apps
                | 0xA3  // RCtrl
                | 0xA5  // RAlt
                | 0x6F  // Divide
        );

        let mut flags = 0u32;
        if is_extended {
            flags |= KEYEVENTF_EXTENDEDKEY;
        }
        if key_up {
            flags |= KEYEVENTF_KEYUP;
        }

        unsafe {
            let scan = MapVirtualKeyW(vk as u32, MAPVK_VK_TO_VSC) as u16;
            let mut input: INPUT = zeroed();
            input.r#type = INPUT_KEYBOARD;
            input.Anonymous = INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: vk,
                    wScan: scan,
                    dwFlags: flags,
                    time: 0,
                    dwExtraInfo: 0,
                },
            };
            SendInput(1, &input, size_of::<INPUT>() as i32);
        }
    }

    fn send_mouse_button(button: MouseButton, down: bool) {
        use std::mem::{size_of, zeroed};
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
            SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP,
            MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_RIGHTDOWN,
            MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_XDOWN, MOUSEEVENTF_XUP, MOUSEINPUT,
        };

        const XBUTTON1: u32 = 0x0001;
        const XBUTTON2: u32 = 0x0002;

        let (flags, mouse_data) = match (button, down) {
            (MouseButton::Left, true) => (MOUSEEVENTF_LEFTDOWN, 0),
            (MouseButton::Left, false) => (MOUSEEVENTF_LEFTUP, 0),
            (MouseButton::Right, true) => (MOUSEEVENTF_RIGHTDOWN, 0),
            (MouseButton::Right, false) => (MOUSEEVENTF_RIGHTUP, 0),
            (MouseButton::Middle, true) => (MOUSEEVENTF_MIDDLEDOWN, 0),
            (MouseButton::Middle, false) => (MOUSEEVENTF_MIDDLEUP, 0),
            (MouseButton::X1, true) => (MOUSEEVENTF_XDOWN, XBUTTON1),
            (MouseButton::X1, false) => (MOUSEEVENTF_XUP, XBUTTON1),
            (MouseButton::X2, true) => (MOUSEEVENTF_XDOWN, XBUTTON2),
            (MouseButton::X2, false) => (MOUSEEVENTF_XUP, XBUTTON2),
        };

        unsafe {
            let mut input: INPUT = zeroed();
            input.r#type = INPUT_MOUSE;
            input.Anonymous = INPUT_0 {
                mi: MOUSEINPUT {
                    dx: 0,
                    dy: 0,
                    mouseData: mouse_data,
                    dwFlags: flags,
                    time: 0,
                    dwExtraInfo: 0,
                },
            };
            SendInput(1, &input, size_of::<INPUT>() as i32);
        }
    }
}

#[cfg(windows)]
impl InputInjector for Win32SendInputInjector {
    fn key_down(&self, vk: u16) {
        Self::send_key_event(vk, false);
    }

    fn key_up(&self, vk: u16) {
        Self::send_key_event(vk, true);
    }

    fn mouse_down(&self, button: MouseButton) {
        Self::send_mouse_button(button, true);
    }

    fn mouse_up(&self, button: MouseButton) {
        Self::send_mouse_button(button, false);
    }

    fn mouse_move_rel(&self, dx: i32, dy: i32) {
        use std::mem::{size_of, zeroed};
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
            SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_MOVE, MOUSEINPUT,
        };

        unsafe {
            let mut input: INPUT = zeroed();
            input.r#type = INPUT_MOUSE;
            input.Anonymous = INPUT_0 {
                mi: MOUSEINPUT {
                    dx,
                    dy,
                    mouseData: 0,
                    dwFlags: MOUSEEVENTF_MOVE,
                    time: 0,
                    dwExtraInfo: 0,
                },
            };
            SendInput(1, &input, size_of::<INPUT>() as i32);
        }
    }
}

#[cfg(not(windows))]
impl InputInjector for Win32SendInputInjector {
    fn key_down(&self, _vk: u16) {}
    fn key_up(&self, _vk: u16) {}
    fn mouse_down(&self, _button: MouseButton) {}
    fn mouse_up(&self, _button: MouseButton) {}
    fn mouse_move_rel(&self, _dx: i32, _dy: i32) {}
}

/// No-op injector useful when evaluating pure remapping without OS side effects.
#[derive(Debug, Default, Clone, Copy)]
pub struct NoopInjector;

impl InputInjector for NoopInjector {
    fn key_down(&self, _vk: u16) {}
    fn key_up(&self, _vk: u16) {}
    fn mouse_down(&self, _button: MouseButton) {}
    fn mouse_up(&self, _button: MouseButton) {}
    fn mouse_move_rel(&self, _dx: i32, _dy: i32) {}
}
