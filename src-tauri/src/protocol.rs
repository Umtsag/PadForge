//! PadForge shared IPC & domain protocol contract.
//!
//! This file is the single source of truth mirrored 1:1 in `src/types/protocol.ts`
//! and `src/lib/api.ts`.
//!
//! ## Tauri v2 Command Signatures
//! Note: Tauri v2 automatically maps Rust `snake_case` argument names to JS `camelCase`
//! payload keys when invoked via `@tauri-apps/api/core` `invoke()`.
//!
//! 1. `list_devices() -> Result<Vec<PhysicalDevice>, String>`
//! 2. `toggle_device_active(device_id: String, enabled: bool) -> Result<PhysicalDevice, String>`
//!    JS payload: `{ deviceId, enabled }`
//! 3. `list_profiles() -> Result<Vec<GamepadProfile>, String>`
//! 4. `save_profile(profile: GamepadProfile) -> Result<GamepadProfile, String>`
//!    JS payload: `{ profile }`
//! 5. `delete_profile(profile_id: String) -> Result<(), String>`
//!    JS payload: `{ profileId }`
//! 6. `select_device_profile(device_id: String, profile_id: String) -> Result<PhysicalDevice, String>`
//!    JS payload: `{ deviceId, profileId }`
//! 7. `run_baseline_scan(device_id: String, duration_ms: Option<u32>) -> Result<BaselineScanResult, String>`
//!    JS payload: `{ deviceId, durationMs }`
//! 8. `capture_wizard_step(
//!        device_id: String,
//!        target: WizardTarget,
//!        timeout_ms: Option<u32>,
//!        ignored_buttons_mask: Option<u32>,
//!        ignore_raw_lt: Option<bool>,
//!        ignore_raw_rt: Option<bool>,
//!        existing_bindings: Option<HashMap<XboxTarget, InputBinding>>
//!    ) -> Result<WizardStepCaptureResult, String>`
//!    JS payload: `{ deviceId, target, timeoutMs, ignoredButtonsMask, ignoreRawLt, ignoreRawRt, existingBindings }`
//! 9. `get_live_telemetry(device_id: Option<String>) -> Result<Vec<LiveTelemetry>, String>`
//!    JS payload: `{ deviceId }`
//! 10. `start_macro_record(device_id: String) -> Result<(), String>`
//!     JS payload: `{ deviceId }`
//! 11. `stop_macro_record(device_id: String) -> Result<MacroRecordResult, String>`
//!     JS payload: `{ deviceId }`
//! 12. `get_driver_status() -> Result<DriverStatus, String>`
//! 13. `set_autostart(enabled: bool) -> Result<bool, String>`
//!     JS payload: `{ enabled }`
//! 14. `get_autostart() -> Result<bool, String>`

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// Standard XInput / XUSB button bitmask constants (bits 0..15).
/// For DirectInput controllers, raw buttons occupy bits 0..31 as reported by WinMM/HID,
/// while output `out_buttons` always uses these exact XUSB_GAMEPAD bit positions.
pub mod buttons {
    pub const DPAD_UP: u32 = 0x0001;
    pub const DPAD_DOWN: u32 = 0x0002;
    pub const DPAD_LEFT: u32 = 0x0004;
    pub const DPAD_RIGHT: u32 = 0x0008;
    pub const START: u32 = 0x0010;
    pub const BACK: u32 = 0x0020;
    pub const LEFT_THUMB: u32 = 0x0040; // L3
    pub const RIGHT_THUMB: u32 = 0x0080; // R3
    pub const LEFT_SHOULDER: u32 = 0x0100; // LB
    pub const RIGHT_SHOULDER: u32 = 0x0200; // RB
    pub const GUIDE: u32 = 0x0400;
    pub const A: u32 = 0x1000;
    pub const B: u32 = 0x2000;
    pub const X: u32 = 0x4000;
    pub const Y: u32 = 0x8000;

    /// Virtual digital bits used when physical triggers act as macro/combo sources.
    pub const RAW_LT_BIT: u32 = 0x0001_0000;
    pub const RAW_RT_BIT: u32 = 0x0002_0000;
}

/// Transport API used to read the physical controller.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
pub enum DeviceTransport {
    XInput,
    DirectInput,
    Hid,
}

/// A detected physical gamepad on Windows (excludes keyboards, mice, headsets, and our own ViGEm virtual pads).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PhysicalDevice {
    /// Stable runtime identifier (e.g. "xinput:0" or "dinput:VID_056E&PID_2225:0").
    pub id: String,
    /// USB Vendor/Product identifier (e.g. "VID_056E&PID_2225").
    pub vid_pid: String,
    /// Human-readable device name from PnP/BusReportedDeviceDesc/WinMM.
    pub name: String,
    /// Underlying Windows input transport.
    pub transport: DeviceTransport,
    /// XInput user index (0..3) or WinMM/HID device index.
    pub slot_or_index: u32,
    /// Whether the physical device is currently attached.
    pub connected: bool,
    /// Master PadForge toggle: when true, virtual Xbox 360 slot is plugged in and physical pad is auto-hidden via HidHide.
    pub active_enabled: bool,
    /// Assigned ViGEmBus virtual Xbox 360 user index (0..3) when active.
    pub virtual_slot: Option<u8>,
    /// Currently selected profile ID for this gamepad.
    pub active_profile_id: Option<String>,
    /// Associated PnP `HID\...` and `USB\...` device instance IDs for HidHide cloaking.
    pub instance_ids: Vec<String>,
    /// Whether HidHide is currently cloaking this device's instance paths.
    #[serde(default)]
    pub hid_hidden: bool,
    /// Optional non-fatal Turkish warning (e.g. HidHide missing or requires elevation).
    #[serde(default)]
    pub warning_tr: Option<String>,
}

/// High-frequency live snapshot of raw physical input vs virtual Xbox 360 output.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LiveTelemetry {
    pub device_id: String,
    pub raw_buttons: u32,
    pub raw_lt: u8,
    pub raw_rt: u8,
    /// Normalized raw axes: `[lx, ly, rx, ry, extra1, extra2]` in `-32768..=32767`.
    pub raw_axes: [i16; 6],
    /// DirectInput POV hat in hundredths of a degree (0..=35900), or None if centered/unused.
    pub raw_pov: Option<u16>,
    /// Virtual Xbox 360 `XUSB_GAMEPAD.wButtons` bitmask.
    pub out_buttons: u16,
    pub out_lt: u8,
    pub out_rt: u8,
    pub out_lx: i16,
    pub out_ly: i16,
    pub out_rx: i16,
    pub out_ry: i16,
    pub virtual_connected: bool,
    /// IDs of macros currently active/firing on this device.
    #[serde(default)]
    pub active_macro_ids: Vec<String>,
}

/// Output of the 1.5s hands-off idle baseline scan used to auto-detect stuck triggers/buttons and drifting axes.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct BaselineScanResult {
    pub stuck_buttons: u32,
    pub stuck_lt: bool,
    pub stuck_rt: bool,
    /// Axis indices (0..=5) that exhibited abnormal resting offset or drift.
    pub drifting_axes: Vec<u8>,
    /// Measured resting center per axis (0..=5).
    #[serde(default)]
    pub baseline_axes: [i16; 6],
    /// Human-readable Turkish summary for the setup wizard.
    pub message_tr: String,
}

/// Target button or trigger on the virtual Xbox 360 controller.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
pub enum XboxTarget {
    A,
    B,
    X,
    Y,
    LB,
    RB,
    LT,
    RT,
    L3,
    R3,
    Back,
    Start,
    Guide,
    DpadUp,
    DpadDown,
    DpadLeft,
    DpadRight,
}

impl XboxTarget {
    /// Returns the XUSB_GAMEPAD button bit for digital Xbox targets, or None for analog triggers (LT/RT).
    pub fn xusb_bit(self) -> Option<u16> {
        match self {
            Self::DpadUp => Some(buttons::DPAD_UP as u16),
            Self::DpadDown => Some(buttons::DPAD_DOWN as u16),
            Self::DpadLeft => Some(buttons::DPAD_LEFT as u16),
            Self::DpadRight => Some(buttons::DPAD_RIGHT as u16),
            Self::Start => Some(buttons::START as u16),
            Self::Back => Some(buttons::BACK as u16),
            Self::L3 => Some(buttons::LEFT_THUMB as u16),
            Self::R3 => Some(buttons::RIGHT_THUMB as u16),
            Self::LB => Some(buttons::LEFT_SHOULDER as u16),
            Self::RB => Some(buttons::RIGHT_SHOULDER as u16),
            Self::Guide => Some(buttons::GUIDE as u16),
            Self::A => Some(buttons::A as u16),
            Self::B => Some(buttons::B as u16),
            Self::X => Some(buttons::X as u16),
            Self::Y => Some(buttons::Y as u16),
            Self::LT | Self::RT => None,
        }
    }
}

/// Target analog axis on the virtual Xbox 360 controller.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
pub enum XboxAxisTarget {
    LeftX,
    LeftY,
    RightX,
    RightY,
}

/// Specifies what the guided setup wizard is currently asking the user to press or push.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type")]
pub enum WizardTarget {
    Button { target: XboxTarget },
    Axis { axis: XboxAxisTarget, positive: bool },
}

/// Response curve shape for analog stick / trigger scaling.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
pub enum ResponseCurve {
    #[default]
    Linear,
    Smooth,
    Aggressive,
}

/// Mapping source for an `XboxTarget` button or trigger.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type")]
pub enum InputBinding {
    /// Pass through the controller's default native input for this target.
    Default,
    /// Target is explicitly disabled (always released / 0).
    Disabled,
    /// Triggered by a single physical button bitmask.
    SingleButton { mask: u32 },
    /// Triggered when both `primary_mask` and `secondary_mask` are held simultaneously.
    Combo {
        primary_mask: u32,
        secondary_mask: u32,
        suppress_sources: bool,
    },
    /// Triggered digitally when an analog axis passes `threshold` (0..=100%) in the given polarity.
    AxisDigital {
        axis: u8,
        positive: bool,
        threshold: u8,
    },
    /// Driven proportionally by an analog axis (ideal for LT/RT mapped to an analog axis).
    AxisAnalog {
        axis: u8,
        invert: bool,
        min: i16,
        max: i16,
        deadzone: u8,
        curve: ResponseCurve,
    },
}

/// Full manual calibration & response configuration for a single analog axis.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AxisConfig {
    /// Source raw axis index (`0..=5`), or `-1` if disabled.
    pub source_axis: i8,
    pub invert: bool,
    /// Deadzone percentage (`0..=50`).
    pub deadzone_pct: u8,
    /// Sensitivity multiplier (`0.25..=2.0`, default `1.0`).
    pub sensitivity: f32,
    pub curve: ResponseCurve,
    pub min: i16,
    pub max: i16,
    pub center: i16,
}

impl AxisConfig {
    pub fn standard(source_axis: i8) -> Self {
        Self {
            source_axis,
            invert: false,
            deadzone_pct: 6,
            sensitivity: 1.0,
            curve: ResponseCurve::Linear,
            min: i16::MIN,
            max: i16::MAX,
            center: 0,
        }
    }
}

/// All 4 analog stick axes on the virtual Xbox 360 controller.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AxesProfile {
    pub left_x: AxisConfig,
    pub left_y: AxisConfig,
    pub right_x: AxisConfig,
    pub right_y: AxisConfig,
}

impl Default for AxesProfile {
    fn default() -> Self {
        Self {
            left_x: AxisConfig::standard(0),
            left_y: AxisConfig::standard(1),
            right_x: AxisConfig::standard(2),
            right_y: AxisConfig::standard(3),
        }
    }
}

/// One step inside a timed sequence macro.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type")]
pub enum MacroStep {
    Press { target: XboxTarget },
    Release { target: XboxTarget },
    Delay { ms: u32 },
}

/// Mouse button for `KeyboardMouseAction::MouseClick`.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum MouseButton {
    Left,
    Right,
    Middle,
    X1,
    X2,
}

/// Win32 SendInput keyboard/mouse automation action.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type")]
pub enum KeyboardMouseAction {
    /// Press/release a key combination using Win32 Virtual-Key codes (`VK_*`).
    KeyCombo {
        keys: Vec<u16>,
        #[serde(default)]
        key_labels: Vec<String>,
    },
    /// Click or hold a mouse button.
    MouseClick {
        button: MouseButton,
        hold_while_pressed: bool,
    },
    /// Relative mouse cursor movement in pixels, optionally repeating every `repeat_interval_ms`.
    MouseMove {
        dx: i32,
        dy: i32,
        repeat_interval_ms: u32,
    },
}

/// Behavior executed when a `MacroRule` trigger activates.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type")]
pub enum MacroKind {
    ComboRemap {
        target: XboxTarget,
    },
    Sequence {
        steps: Vec<MacroStep>,
        repeat_while_held: bool,
    },
    Turbo {
        target: XboxTarget,
        rate_hz: f32,
        toggle_mode: bool,
    },
    ToggleHold {
        target: XboxTarget,
    },
    KeyboardMouse {
        action: KeyboardMouseAction,
    },
}

/// A user-defined macro or automation rule attached to a profile.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct MacroRule {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    /// Physical button bitmask that triggers this macro (may have 1 or 2+ bits set).
    pub trigger_mask: u32,
    /// True when trigger requires multiple buttons simultaneously.
    pub trigger_is_combo: bool,
    /// When true, the physical trigger buttons are suppressed from reaching the virtual Xbox 360 controller.
    pub suppress_trigger: bool,
    pub kind: MacroKind,
}

/// Complete remapping, calibration, and macro profile persisted per gamepad in `%APPDATA%\PadForge\profiles.json`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct GamepadProfile {
    pub id: String,
    pub name: String,
    /// Optional VID/PID hint (e.g. `Some("VID_056E&PID_2225")`) for matching a controller model.
    pub device_vid_pid: Option<String>,
    pub enable_rumble: bool,
    /// Bitmask of broken/stuck physical buttons ignored globally by the engine.
    pub ignored_buttons_mask: u32,
    /// Ignore physical left trigger analog value (e.g. stuck at 255).
    pub ignore_raw_lt: bool,
    /// Ignore physical right trigger analog value (e.g. stuck at 255).
    pub ignore_raw_rt: bool,
    pub bindings: HashMap<XboxTarget, InputBinding>,
    pub axes: AxesProfile,
    pub macros: Vec<MacroRule>,
}

/// Category of physical input detected during a guided wizard capture step.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum DetectedInputKind {
    None,
    SingleButton,
    Combo,
    AxisDigital,
    AxisAnalog,
}

/// Axis source & polarity detected during an analog stick wizard step.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct DetectedAxisInfo {
    pub source_axis: u8,
    pub invert: bool,
}

/// Result returned by `capture_wizard_step`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WizardStepCaptureResult {
    pub detected_kind: DetectedInputKind,
    pub binding: Option<InputBinding>,
    #[serde(default)]
    pub detected_axis: Option<DetectedAxisInfo>,
    pub conflict_with: Option<XboxTarget>,
    pub description_tr: String,
    #[serde(default)]
    pub timed_out: bool,
}

/// Result returned by `stop_macro_record`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct MacroRecordResult {
    pub steps: Vec<MacroStep>,
    pub duration_ms: u32,
    pub message_tr: String,
}

/// System-level driver & privilege status shown subtly in the sidebar footer.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct DriverStatus {
    pub vigem_installed: bool,
    pub vigem_version: Option<String>,
    pub hidhide_installed: bool,
    pub hidhide_cli_path: Option<String>,
    pub hidhide_active_cloaks: usize,
    pub is_elevated: bool,
    pub status_message_tr: String,
}
