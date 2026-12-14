//! Multi-gamepad discovery & 1000Hz raw polling for Windows.
//!
//! Combines:
//! - **XInput** via dynamic `xinput1_4.dll` (ordinal `#100` `XInputGetStateEx` for Guide button
//!   support, plus `XInputSetState` for rumble feedback forwarding).
//! - **DirectInput / Generic USB HID** via `winmm.dll` (`joyGetNumDevs`, `joyGetDevCapsW`,
//!   `joyGetPosEx`) for up to 32 buttons, 6 axes, and POV hat.
//! - **SetupAPI / PnP** metadata enrichment to obtain exact `VID_XXXX&PID_YYYY`, friendly
//!   `BusReportedDeviceDesc`, and both `HID\...` and `USB\...` device instance paths for HidHide.
//!
//! Strictly excludes keyboards, mice, headsets, system controllers, and PadForge's own
//! ViGEmBus virtual Xbox 360 controllers (via exact ViGEm `UserIndex` & PnP parent tracking).

use crate::protocol::{buttons, DeviceTransport, PhysicalDevice};
use std::collections::{HashMap, HashSet};

/// Raw hardware snapshot polled at up to 1000Hz from a physical gamepad.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct RawGamepadState {
    /// Raw button bitmask (XInput uses `protocol::buttons` bits 0..15; DirectInput uses bits 0..31).
    pub buttons: u32,
    /// Physical left trigger (`0..=255`).
    pub lt: u8,
    /// Physical right trigger (`0..=255`).
    pub rt: u8,
    /// Normalized raw axes `[lx, ly, rx, ry, extra1, extra2]` in `-32768..=32767`.
    pub axes: [i16; 6],
    /// DirectInput POV hat angle in hundredths of a degree (`0..=35900`), or `None` if centered.
    pub pov: Option<u16>,
    /// True if the controller responded to the last poll.
    pub connected: bool,
}

/// Discovered physical gamepad metadata before merging with runtime active/profile state.
#[derive(Debug, Clone)]
pub struct DiscoveredDevice {
    pub id: String,
    pub vid_pid: String,
    pub name: String,
    pub transport: DeviceTransport,
    pub slot_or_index: u32,
    pub instance_ids: Vec<String>,
}

/// Metadata collected from Windows PnP/SetupAPI for a single physical gamepad instance.
#[derive(Debug, Clone, Default)]
pub struct PnpGamepadInfo {
    /// Unique physical PnP device root key (e.g. `USB\VID_...&PID_...\<port>` or `HID\...`).
    pub device_key: String,
    pub vid_pid: String,
    pub friendly_name: Option<String>,
    pub name_priority: u8,
    pub hid_instances: Vec<String>,
    pub usb_instances: Vec<String>,
    pub is_xinput_capable: bool,
    pub ig_index: Option<u8>,
    pub is_vigem_virtual: bool,
}

/// Raw PnP node snapshot collected in Pass 1 so we can walk ancestor chains cleanly
/// and test ViGEm virtual device exclusion without live Windows hardware.
#[derive(Debug, Clone, Default)]
pub struct RawPnpNode {
    pub instance_id: String,
    pub parent_id: String,
    pub bus_desc: Option<String>,
    pub friendly: Option<String>,
    pub dev_desc: Option<String>,
    pub mfg: String,
    pub hw_id: String,
}

/// Snapshot of a responsive WinMM joystick used by `assemble_discovered_devices`.
#[derive(Debug, Clone)]
pub struct WinMmSnapshot {
    pub joy_id: u32,
    pub vid: u16,
    pub pid: u16,
    pub name: String,
}

impl PnpGamepadInfo {
    pub fn all_instance_ids(&self) -> Vec<String> {
        let mut out = Vec::with_capacity(self.hid_instances.len() + self.usb_instances.len());
        for p in &self.hid_instances {
            out.push(p.clone());
        }
        for p in &self.usb_instances {
            out.push(p.clone());
        }
        out
    }
}

/// Extracts `VID_XXXX&PID_YYYY` (uppercase) from a PnP instance ID or hardware ID string.
pub fn extract_vid_pid(input: &str) -> Option<String> {
    let upper = input.to_ascii_uppercase();
    let vid_pos = upper.find("VID_")?;
    let vid_slice = upper.get(vid_pos + 4..vid_pos + 8)?;
    if !vid_slice.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let pid_pos = upper.find("PID_")?;
    let pid_slice = upper.get(pid_pos + 4..pid_pos + 8)?;
    if !pid_slice.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    Some(format!("VID_{}&PID_{}", vid_slice, pid_slice))
}

/// Normalizes an unsigned WinMM joystick axis value `[min..=max]` to `i16` (`-32768..=32767`).
pub fn normalize_winmm_axis(raw: u32, min: u32, max: u32, invert: bool) -> i16 {
    let (lo, hi) = if max > min { (min, max) } else { (0, 65535) };
    let clamped = raw.clamp(lo, hi);
    let span = (hi - lo) as f64;
    let frac = (clamped - lo) as f64 / span; // 0.0 ..= 1.0
    let mut signed = frac * 2.0 - 1.0; // -1.0 ..= 1.0
    if invert {
        signed = -signed;
    }
    (signed * 32767.0).round().clamp(-32768.0, 32767.0) as i16
}

/// Converts a DirectInput / WinMM POV hat angle (`0..=35900`) into Xbox 360 D-Pad bits.
pub fn pov_to_dpad_mask(pov: Option<u16>) -> u16 {
    let Some(angle) = pov else {
        return 0;
    };
    if angle >= 36000 {
        return 0;
    }
    // 8-way compass sectors (each 45 degrees = 4500 hundredths)
    let mut mask = 0u16;
    if angle >= 33750 || angle <= 2250 {
        mask |= buttons::DPAD_UP as u16;
    } else if angle < 6750 {
        mask |= (buttons::DPAD_UP | buttons::DPAD_RIGHT) as u16;
    } else if angle <= 11250 {
        mask |= buttons::DPAD_RIGHT as u16;
    } else if angle < 15750 {
        mask |= (buttons::DPAD_DOWN | buttons::DPAD_RIGHT) as u16;
    } else if angle <= 20250 {
        mask |= buttons::DPAD_DOWN as u16;
    } else if angle < 24750 {
        mask |= (buttons::DPAD_DOWN | buttons::DPAD_LEFT) as u16;
    } else if angle <= 29250 {
        mask |= buttons::DPAD_LEFT as u16;
    } else {
        mask |= (buttons::DPAD_UP | buttons::DPAD_LEFT) as u16;
    }
    mask
}

/// Default DirectInput / Generic USB HID -> Xbox 360 button & trigger mapping.
///
/// Supports:
/// - Sony DualSense / DualShock 4 (`VID_054C`): Square=0, Cross=1, Circle=2, Triangle=3, L1=4, R1=5,
///   L2=6, R2=7, Share/Create=8, Options=9, L3=10, R3=11, PS=12.
/// - Generic 12-button USB DirectInput gamepads (A/Cross=0 or 1, B=1/2, X=2/0, Y=3, LB=4, RB=5,
///   LT=6, RT=7, Back=8, Start=9, L3=10, R3=11, Guide=12).
pub fn map_directinput_to_xusb_defaults(
    raw_buttons: u32,
    pov: Option<u16>,
    raw_axes: [i16; 6],
    vid_pid: &str,
) -> (u16, u8, u8) {
    let mut out_buttons = pov_to_dpad_mask(pov);
    let is_sony = vid_pid.to_ascii_uppercase().starts_with("VID_054C");

    let has = |bit_idx: u32| -> bool { (raw_buttons & (1u32 << bit_idx)) != 0 };

    if is_sony {
        // DualShock 4 / DualSense HID button order
        if has(0) {
            out_buttons |= buttons::X as u16; // Square
        }
        if has(1) {
            out_buttons |= buttons::A as u16; // Cross
        }
        if has(2) {
            out_buttons |= buttons::B as u16; // Circle
        }
        if has(3) {
            out_buttons |= buttons::Y as u16; // Triangle
        }
        if has(4) {
            out_buttons |= buttons::LEFT_SHOULDER as u16;
        }
        if has(5) {
            out_buttons |= buttons::RIGHT_SHOULDER as u16;
        }
        if has(8) {
            out_buttons |= buttons::BACK as u16;
        }
        if has(9) {
            out_buttons |= buttons::START as u16;
        }
        if has(10) {
            out_buttons |= buttons::LEFT_THUMB as u16;
        }
        if has(11) {
            out_buttons |= buttons::RIGHT_THUMB as u16;
        }
        if has(12) {
            out_buttons |= buttons::GUIDE as u16;
        }
    } else {
        // Generic USB HID / DirectInput gamepad order
        if has(0) {
            out_buttons |= buttons::A as u16;
        }
        if has(1) {
            out_buttons |= buttons::B as u16;
        }
        if has(2) {
            out_buttons |= buttons::X as u16;
        }
        if has(3) {
            out_buttons |= buttons::Y as u16;
        }
        if has(4) {
            out_buttons |= buttons::LEFT_SHOULDER as u16;
        }
        if has(5) {
            out_buttons |= buttons::RIGHT_SHOULDER as u16;
        }
        if has(8) {
            out_buttons |= buttons::BACK as u16;
        }
        if has(9) {
            out_buttons |= buttons::START as u16;
        }
        if has(10) {
            out_buttons |= buttons::LEFT_THUMB as u16;
        }
        if has(11) {
            out_buttons |= buttons::RIGHT_THUMB as u16;
        }
        if has(12) {
            out_buttons |= buttons::GUIDE as u16;
        }
    }

    // Triggers: digital bits 6/7 OR analog extra axes 4/5 with proper rest deadband
    // (avoiding 0 -> 127 discontinuities on ±1 WinMM midpoint jitter around 0).
    let mut lt: u8 = if has(6) { 255 } else { 0 };
    let mut rt: u8 = if has(7) { 255 } else { 0 };

    let scale_trigger_axis = |raw_val: i16| -> u8 {
        if is_sony {
            // DualShock 4 / DualSense analog L2/R2 rest at -32768 and sweep -32768..=+32767.
            // Ignore small jitter around exact 0 (synthetic idle / unused axis) and resting <= -30000.
            if raw_val > -30000 && raw_val.abs() > 256 {
                (((raw_val as i32) + 30000) * 255 / 62767).clamp(0, 255) as u8
            } else {
                0
            }
        } else {
            // Generic DirectInput U/V axes commonly rest centered around 0; smoothly scale positive deflection.
            const DEADBAND: i32 = 2048;
            if (raw_val as i32) > DEADBAND {
                (((raw_val as i32 - DEADBAND) * 255) / (32767 - DEADBAND)).clamp(0, 255) as u8
            } else {
                0
            }
        }
    };

    if lt == 0 {
        lt = scale_trigger_axis(raw_axes[4]);
    }
    if rt == 0 {
        rt = scale_trigger_axis(raw_axes[5]);
    }

    (out_buttons, lt, rt)
}

/// Translates any transport's `RawGamepadState` into PadForge's canonical XUSB/XInput
/// button bitmask & trigger space so baseline scan, wizard capture, `ignored_buttons_mask`,
/// `SingleButton`/`Combo` remapping, and `MacroRule`s all share ONE consistent bitmask space.
///
/// Extra DirectInput buttons beyond the standard 13 (`bits 13..=26`) are preserved in bits
/// `18..=31` (above `RAW_LT_BIT = 1<<16` and `RAW_RT_BIT = 1<<17`) without colliding with XUSB bits.
pub fn canonicalize_raw_state(
    raw: &RawGamepadState,
    transport: DeviceTransport,
    vid_pid: &str,
) -> RawGamepadState {
    match transport {
        DeviceTransport::XInput => *raw,
        DeviceTransport::DirectInput | DeviceTransport::Hid => {
            let (xusb_btns, lt, rt) =
                map_directinput_to_xusb_defaults(raw.buttons, raw.pov, raw.axes, vid_pid);
            let extra_high = ((raw.buttons >> 13) & 0x3FFF) << 18;
            RawGamepadState {
                buttons: (xusb_btns as u32) | extra_high,
                lt,
                rt,
                axes: raw.axes,
                pov: raw.pov,
                connected: raw.connected,
            }
        }
    }
}

/// Returns true if a Windows driver label is a generic/localized placeholder
/// (English or Turkish) that must NEVER override a real USB bus-reported model name.
pub fn is_generic_device_name(name: &str) -> bool {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return true;
    }
    let lower = trimmed.to_lowercase();
    lower.contains("hid-compliant")
        || lower.contains("uyumlu oyun denetleyicisi")
        || lower.contains("uyumlu i̇ac")
        || lower.contains("uyumlu iac")
        || lower.contains("iac uyumlu")
        || lower.contains("i̇ac uyumlu")
        || lower.contains("usb input device")
        || lower.contains("usb giriş aygıtı")
        || lower.contains("usb giris aygiti")
        || lower.contains("xbox 360 controller")
        || lower.contains("xbox 360 denetleyicisi")
        || lower.contains("xbox 360 for windows")
        || lower.contains("xinput compatible hid")
        || lower.contains("microsoft pc-joystick")
        || lower == "controller"
        || lower == "gamepad"
        || lower == "game controller"
}

/// Friendly name fallback for well-known VID/PIDs when Windows only exposes a generic XInput/HID label.
pub fn known_friendly_name(vid_pid: &str, pnp_name: Option<&str>, fallback: &str) -> String {
    let vp = vid_pid.to_ascii_uppercase();
    if vp == "VID_056E&PID_2225" {
        return "Claw's Tactical Mortal".to_string();
    }
    if let Some(name) = pnp_name {
        let trimmed = name.trim();
        if trimmed.to_lowercase().contains("tactical mortal") {
            return "Claw's Tactical Mortal".to_string();
        }
        if !is_generic_device_name(trimmed) {
            return trimmed.to_string();
        }
    }
    if vp == "VID_054C&PID_0CE6" {
        return "DualSense Wireless Controller".to_string();
    }
    if vp == "VID_054C&PID_09CC" || vp == "VID_054C&PID_05C4" {
        return "DualShock 4 Wireless Controller".to_string();
    }
    if vp == "VID_045E&PID_028E" {
        return "Xbox 360 Controller".to_string();
    }
    if let Some(name) = pnp_name {
        let trimmed = name.trim();
        if !trimmed.is_empty() && !is_generic_device_name(trimmed) {
            return trimmed.to_string();
        }
    }
    fallback.to_string()
}

/// Checks whether a PnP device description/hardware string represents a non-gamepad peripheral
/// (keyboard, mouse, headset, audio, system control) that MUST NEVER be listed.
pub fn is_excluded_non_gamepad(text: &str) -> bool {
    let lower = text.to_lowercase();
    lower.contains("keyboard")
        || lower.contains("klavye")
        || lower.contains("mouse")
        || lower.contains("fare")
        || lower.contains("headset")
        || lower.contains("audio")
        || lower.contains("microphone")
        || lower.contains("speaker")
        || lower.contains("kulaklık")
        || lower.contains("system control")
        || lower.contains("consumer control")
        || lower.contains("touchpad")
        || lower.contains("fingerprint")
}

/// Checks whether a PnP instance ID, parent ID, or description belongs to a ViGEmBus virtual pad.
pub fn is_vigem_virtual_marker(text: &str) -> bool {
    let upper = text.to_ascii_uppercase();
    upper.contains("VIGEM")
        || upper.contains("NEFARIUS")
        || upper.contains("ROOT\\SYSTEM")
        || upper.contains("VIRTUAL GAMEPAD")
        || upper.contains("VIRTUAL XBOX")
}

/// Extracts the XInput `&IG_XX` interface index (e.g. `0` from `&IG_00`) if present.
fn extract_ig_index(upper_id: &str) -> Option<u8> {
    let pos = upper_id.find("&IG_")?;
    let hex = upper_id.get(pos + 4..pos + 6)?;
    u8::from_str_radix(hex, 16).ok()
}

/// Builds per-physical-device `PnpGamepadInfo` entries from raw PnP nodes.
///
/// Walks the full PnP parent chain (up to 8 ancestors) so virtual ViGEmBus children such as
/// `HID\VID_045E&PID_028E&IG_00\...` -> `USB\VID_045E&PID_028E\...` -> `ROOT\SYSTEM\...` / `VIGEMBUS`
/// are excluded completely, while keeping distinct physical controllers with the SAME `VID_XXXX&PID_YYYY`
/// (e.g. two identical XInput pads on different USB ports, or multi-slot wireless receivers)
/// separated with their own isolated `instance_ids` so HidHide never hides sibling controllers.
pub fn build_pnp_gamepad_entries(nodes: &[RawPnpNode]) -> Vec<PnpGamepadInfo> {
    // Pass 1: Build parent & metadata lookup across ALL present PnP nodes for ancestor walking.
    let mut node_meta: HashMap<String, (String, String)> = HashMap::with_capacity(nodes.len());
    for n in nodes {
        let key = n.instance_id.to_ascii_uppercase();
        let parent = n.parent_id.to_ascii_uppercase();
        let meta = format!(
            "{} {} {} {} {}",
            n.instance_id,
            n.parent_id,
            n.mfg,
            n.hw_id,
            n.dev_desc.as_deref().unwrap_or("")
        );
        node_meta.insert(key, (parent, meta));
    }

    let is_under_vigem = |start_id_upper: &str| -> bool {
        let mut cursor = start_id_upper.to_string();
        for _ in 0..8 {
            if is_vigem_virtual_marker(&cursor) {
                return true;
            }
            let Some((parent, meta)) = node_meta.get(&cursor) else {
                break;
            };
            if is_vigem_virtual_marker(meta) {
                return true;
            }
            if parent.is_empty() || parent == &cursor {
                break;
            }
            cursor = parent.clone();
        }
        false
    };

    // Walk up the parent chain to find the physical USB root for this VID/PID (if any).
    let find_physical_root = |start_id_upper: &str, vid_pid: &str| -> String {
        let mut best = start_id_upper.to_string();
        let mut cursor = start_id_upper.to_string();
        for _ in 0..8 {
            let Some((parent, _)) = node_meta.get(&cursor) else {
                break;
            };
            if parent.is_empty() || parent == &cursor {
                break;
            }
            if extract_vid_pid(parent).as_deref() == Some(vid_pid) {
                best = parent.clone();
            }
            cursor = parent.clone();
        }
        best
    };

    // Pass 1b: Detect multi-IG wireless receivers (multiple distinct &IG_XX under one USB root)
    // and collect USB root friendly names.
    let mut ig_children_per_root: HashMap<String, HashSet<u8>> = HashMap::new();
    let mut root_names: HashMap<String, (String, u8)> = HashMap::new();

    for n in nodes {
        let upper_id = n.instance_id.to_ascii_uppercase();
        let is_hid = upper_id.starts_with("HID\\");
        let is_usb = upper_id.starts_with("USB\\");
        if !is_hid && !is_usb {
            continue;
        }
        let Some(vid_pid) = extract_vid_pid(&upper_id) else {
            continue;
        };
        if is_under_vigem(&upper_id) {
            continue;
        }
        let root_key = find_physical_root(&upper_id, &vid_pid);
        if is_hid {
            if let Some(ig) = extract_ig_index(&upper_id) {
                ig_children_per_root
                    .entry(root_key.clone())
                    .or_default()
                    .insert(ig);
            }
        }
        if is_usb {
            let candidates: [(u8, Option<&str>); 3] = [
                (4, n.bus_desc.as_deref()),
                (2, n.friendly.as_deref()),
                (1, n.dev_desc.as_deref()),
            ];
            for (base_prio, cand_opt) in candidates {
                let Some(cand) = cand_opt.map(str::trim).filter(|s| !s.is_empty()) else {
                    continue;
                };
                let prio = if is_generic_device_name(cand) {
                    0
                } else {
                    base_prio
                };
                let entry = root_names.entry(root_key.clone());
                match entry {
                    std::collections::hash_map::Entry::Vacant(v) => {
                        v.insert((cand.to_string(), prio));
                    }
                    std::collections::hash_map::Entry::Occupied(mut o) => {
                        if prio > o.get().1 {
                            *o.get_mut() = (cand.to_string(), prio);
                        }
                    }
                }
            }
        }
    }

    // Pass 2: Aggregate physical HID\ and USB\ gamepad nodes per unique physical device key.
    let mut map: HashMap<String, PnpGamepadInfo> = HashMap::new();
    for n in nodes {
        let upper_id = n.instance_id.to_ascii_uppercase();
        let is_hid = upper_id.starts_with("HID\\");
        let is_usb = upper_id.starts_with("USB\\");
        if !is_hid && !is_usb {
            continue;
        }

        let Some(vid_pid) = extract_vid_pid(&upper_id) else {
            continue;
        };

        if is_under_vigem(&upper_id) {
            continue;
        }

        if let Some(desc) = n.dev_desc.as_deref() {
            if is_excluded_non_gamepad(desc) {
                continue;
            }
        }
        if let Some(fr) = n.friendly.as_deref() {
            if is_excluded_non_gamepad(fr) {
                continue;
            }
        }
        if is_excluded_non_gamepad(&n.hw_id) {
            continue;
        }

        let root_key = find_physical_root(&upper_id, &vid_pid);
        let multi_ig = ig_children_per_root
            .get(&root_key)
            .map(|s| s.len() > 1)
            .unwrap_or(false);

        // On a multi-slot wireless receiver, skip attaching the shared USB hub node to individual
        // slots so HidHide only hides the specific controller's HID\...&IG_XX node.
        if multi_ig && is_usb {
            continue;
        }

        let ig_index = extract_ig_index(&upper_id);
        let device_key = if multi_ig {
            if let Some(ig) = ig_index {
                format!("{}#IG_{:02X}", root_key, ig)
            } else {
                root_key.clone()
            }
        } else {
            root_key.clone()
        };

        let entry = map
            .entry(device_key.clone())
            .or_insert_with(|| {
                let mut info = PnpGamepadInfo {
                    device_key: device_key.clone(),
                    vid_pid: vid_pid.clone(),
                    ig_index,
                    ..Default::default()
                };
                if let Some((root_name, root_prio)) = root_names.get(&root_key) {
                    info.friendly_name = Some(root_name.clone());
                    info.name_priority = *root_prio;
                }
                info
            });

        if upper_id.contains("&IG_") {
            entry.is_xinput_capable = true;
            if entry.ig_index.is_none() {
                entry.ig_index = ig_index;
            }
        }

        if is_hid {
            if !entry.hid_instances.contains(&n.instance_id) {
                entry.hid_instances.push(n.instance_id.clone());
            }
        } else if is_usb && !entry.usb_instances.contains(&n.instance_id) {
            entry.usb_instances.push(n.instance_id.clone());
        }

        let candidates: [(u8, Option<&str>); 3] = [
            (if is_usb { 4 } else { 3 }, n.bus_desc.as_deref()),
            (2, n.friendly.as_deref()),
            (1, n.dev_desc.as_deref()),
        ];

        for (base_prio, cand_opt) in candidates {
            let Some(cand) = cand_opt.map(str::trim).filter(|s| !s.is_empty()) else {
                continue;
            };
            let prio = if is_generic_device_name(cand) {
                0
            } else {
                base_prio
            };
            if entry.friendly_name.is_none() || prio > entry.name_priority {
                entry.friendly_name = Some(cand.to_string());
                entry.name_priority = prio;
            }
        }
    }

    let mut entries: Vec<PnpGamepadInfo> = map.into_values().collect();
    entries.sort_by(|a, b| {
        a.ig_index
            .unwrap_or(u8::MAX)
            .cmp(&b.ig_index.unwrap_or(u8::MAX))
            .then_with(|| a.device_key.cmp(&b.device_key))
    });
    entries
}

/// Pure discovery & deduplication logic shared by live Windows scanning and unit tests.
///
/// Guarantees:
/// - Active/recently-unplugged ViGEm virtual XInput slots are excluded from XInput discovery.
/// - Distinct physical XInput controllers (even with identical VID/PID) each receive their own
///   isolated `PnpGamepadInfo` & HidHide `instance_ids`.
/// - WinMM/DirectInput NEVER exposes virtual ViGEmBus Xbox 360 pads (`045E:028E`) OR any
///   XInput-capable (`&IG_`) controller already handled by the XInput backend.
pub fn assemble_discovered_devices(
    responsive_xinput_slots: &[u32],
    winmm_joysticks: &[WinMmSnapshot],
    pnp_entries: &[PnpGamepadInfo],
    excluded_virtual_xinput_slots: &HashSet<u8>,
) -> Vec<DiscoveredDevice> {
    let mut discovered: Vec<DiscoveredDevice> = Vec::new();
    let mut xinput_pnp_candidates: Vec<&PnpGamepadInfo> = pnp_entries
        .iter()
        .filter(|p| p.is_xinput_capable && !p.is_vigem_virtual)
        .collect();
    xinput_pnp_candidates.sort_by(|a, b| {
        a.ig_index
            .unwrap_or(u8::MAX)
            .cmp(&b.ig_index.unwrap_or(u8::MAX))
            .then_with(|| a.device_key.cmp(&b.device_key))
    });

    let mut claimed_device_keys: HashSet<&str> = HashSet::new();
    let mut claimed_xinput_vid_pids: HashSet<String> = HashSet::new();
    let mut xinput_candidate_idx = 0usize;

    // 1. Physical XInput slots 0..4, skipping active/teardown ViGEm virtual UserIndex slots.
    for &slot in responsive_xinput_slots {
        if slot >= 4 || excluded_virtual_xinput_slots.contains(&(slot as u8)) {
            continue;
        }

        let pnp_info = xinput_pnp_candidates.get(xinput_candidate_idx).copied();
        xinput_candidate_idx += 1;

        let (vid_pid, name, instance_ids) = if let Some(info) = pnp_info {
            claimed_device_keys.insert(info.device_key.as_str());
            claimed_xinput_vid_pids.insert(info.vid_pid.clone());
            let friendly = known_friendly_name(
                &info.vid_pid,
                info.friendly_name.as_deref(),
                &format!("XInput Gamepad #{}", slot + 1),
            );
            (info.vid_pid.clone(), friendly, info.all_instance_ids())
        } else {
            (
                format!("XINPUT_SLOT_{}", slot),
                format!("Xbox Uyumlu Gamepad #{}", slot + 1),
                Vec::new(),
            )
        };

        discovered.push(DiscoveredDevice {
            id: format!("xinput:{}", slot),
            vid_pid,
            name,
            transport: DeviceTransport::XInput,
            slot_or_index: slot,
            instance_ids,
        });
    }

    // 2. Genuine non-XInput DirectInput / Generic USB HID gamepads via WinMM.
    for joy in winmm_joysticks {
        // Xbox 360 Wired (045E:028E — both ViGEm virtual targets and real Xbox 360 pads)
        // is ALWAYS XInput and must NEVER appear as a ghost DirectInput controller.
        if joy.vid == 0x045E && joy.pid == 0x028E {
            continue;
        }

        let vid_pid = format!("VID_{:04X}&PID_{:04X}", joy.vid, joy.pid);

        // Skip any device already claimed by XInput or exposing an XInput &IG_ HID interface.
        if claimed_xinput_vid_pids.contains(&vid_pid) {
            continue;
        }
        let matching_pnp: Vec<&PnpGamepadInfo> = pnp_entries
            .iter()
            .filter(|p| p.vid_pid == vid_pid)
            .collect();
        if matching_pnp
            .iter()
            .any(|p| p.is_xinput_capable || p.is_vigem_virtual)
        {
            continue;
        }

        if is_excluded_non_gamepad(&joy.name) || is_vigem_virtual_marker(&joy.name) {
            continue;
        }

        // Claim the next unclaimed physical PnP entry for this exact VID/PID.
        let pnp_match = matching_pnp
            .iter()
            .copied()
            .find(|p| !claimed_device_keys.contains(p.device_key.as_str()))
            .or_else(|| matching_pnp.first().copied());

        let (name, instance_ids) = if let Some(pnp) = pnp_match {
            claimed_device_keys.insert(pnp.device_key.as_str());
            let fallback = if joy.name.is_empty() || is_generic_device_name(&joy.name) {
                format!("USB Gamepad #{}", joy.joy_id + 1)
            } else {
                joy.name.clone()
            };
            let friendly = known_friendly_name(&vid_pid, pnp.friendly_name.as_deref(), &fallback);
            (friendly, pnp.all_instance_ids())
        } else {
            let fallback = format!("USB Gamepad #{}", joy.joy_id + 1);
            (
                known_friendly_name(&vid_pid, Some(&joy.name), &fallback),
                Vec::new(),
            )
        };

        discovered.push(DiscoveredDevice {
            id: format!("dinput:{}:{}", vid_pid, joy.joy_id),
            vid_pid,
            name,
            transport: DeviceTransport::DirectInput,
            slot_or_index: joy.joy_id,
            instance_ids,
        });
    }

    discovered
}

#[cfg(windows)]
mod win_backend {
    use super::*;
    use std::mem::{size_of, zeroed};
    use std::ptr::{null, null_mut};
    use windows_sys::core::GUID;
    use windows_sys::Win32::Devices::DeviceAndDriverInstallation::{
        SetupDiDestroyDeviceInfoList, SetupDiEnumDeviceInfo, SetupDiGetClassDevsW,
        SetupDiGetDeviceInstanceIdW, SetupDiGetDevicePropertyW, SetupDiGetDeviceRegistryPropertyW,
        DIGCF_ALLCLASSES, DIGCF_PRESENT, HDEVINFO, SPDRP_DEVICEDESC, SPDRP_FRIENDLYNAME,
        SPDRP_HARDWAREID, SPDRP_MFG, SP_DEVINFO_DATA,
    };
    use windows_sys::Win32::Devices::Properties::{
        DEVPKEY_Device_BusReportedDeviceDesc, DEVPKEY_Device_Parent, DEVPROPKEY,
    };
    use windows_sys::Win32::Foundation::{ERROR_SUCCESS, HMODULE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Media::Multimedia::{
        joyGetDevCapsW, joyGetNumDevs, joyGetPosEx, JOYCAPSW, JOYINFOEX,
    };
    use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};

    const JOY_RETURNALL: u32 = 0x0000_00FF;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct XInputGamepad {
        w_buttons: u16,
        b_left_trigger: u8,
        b_right_trigger: u8,
        s_thumb_lx: i16,
        s_thumb_ly: i16,
        s_thumb_rx: i16,
        s_thumb_ry: i16,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct XInputState {
        dw_packet_number: u32,
        gamepad: XInputGamepad,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct XInputVibration {
        w_left_motor_speed: u16,
        w_right_motor_speed: u16,
    }

    type FnXInputGetState = unsafe extern "system" fn(u32, *mut XInputState) -> u32;
    type FnXInputSetState = unsafe extern "system" fn(u32, *mut XInputVibration) -> u32;

    /// Dynamic XInput loader supporting ordinal `#100` (`XInputGetStateEx`) for Guide button.
    pub struct XInputLoader {
        _module: HMODULE,
        get_state_ex: Option<FnXInputGetState>,
        get_state: Option<FnXInputGetState>,
        set_state: Option<FnXInputSetState>,
    }

    unsafe impl Send for XInputLoader {}
    unsafe impl Sync for XInputLoader {}

    impl XInputLoader {
        pub fn load() -> Self {
            let dlls = ["xinput1_4.dll", "xinput1_3.dll", "xinput9_1_0.dll"];
            for dll in dlls {
                let wide: Vec<u16> = dll.encode_utf16().chain(Some(0)).collect();
                let module = unsafe { LoadLibraryW(wide.as_ptr()) };
                if !module.is_null() {
                    unsafe {
                        // Ordinal #100 is XInputGetStateEx (exposes Guide button 0x0400).
                        let ord_100 = GetProcAddress(module, 100usize as *const u8);
                        let get_state_ex = ord_100.map(|f| std::mem::transmute(f));

                        let get_state_sym =
                            GetProcAddress(module, c"XInputGetState".as_ptr() as *const u8);
                        let get_state = get_state_sym.map(|f| std::mem::transmute(f));

                        let set_state_sym =
                            GetProcAddress(module, c"XInputSetState".as_ptr() as *const u8);
                        let set_state = set_state_sym.map(|f| std::mem::transmute(f));

                        return Self {
                            _module: module,
                            get_state_ex,
                            get_state,
                            set_state,
                        };
                    }
                }
            }
            Self {
                _module: null_mut(),
                get_state_ex: None,
                get_state: None,
                set_state: None,
            }
        }

        pub fn poll_slot(&self, slot: u32) -> Option<RawGamepadState> {
            let func = self.get_state_ex.or(self.get_state)?;
            let mut state = XInputState::default();
            let res = unsafe { func(slot, &mut state) };
            if res != ERROR_SUCCESS {
                return None;
            }
            let gp = state.gamepad;
            Some(RawGamepadState {
                buttons: gp.w_buttons as u32,
                lt: gp.b_left_trigger,
                rt: gp.b_right_trigger,
                axes: [
                    gp.s_thumb_lx,
                    gp.s_thumb_ly,
                    gp.s_thumb_rx,
                    gp.s_thumb_ry,
                    ((gp.b_left_trigger as i32) * 32767 / 255) as i16,
                    ((gp.b_right_trigger as i32) * 32767 / 255) as i16,
                ],
                pov: None,
                connected: true,
            })
        }

        pub fn set_rumble(&self, slot: u32, large_motor: u8, small_motor: u8) {
            let Some(func) = self.set_state else {
                return;
            };
            let mut vib = XInputVibration {
                w_left_motor_speed: (large_motor as u16) * 257,
                w_right_motor_speed: (small_motor as u16) * 257,
            };
            unsafe {
                func(slot, &mut vib);
            }
        }
    }

    /// Reads a UTF-16 registry string property via `SetupDiGetDeviceRegistryPropertyW`.
    unsafe fn read_reg_string(
        dev_info: HDEVINFO,
        dev_data: *mut SP_DEVINFO_DATA,
        prop: u32,
    ) -> Option<String> {
        let mut buf = [0u16; 512];
        let mut req_size = 0u32;
        let ok = SetupDiGetDeviceRegistryPropertyW(
            dev_info,
            dev_data,
            prop,
            null_mut(),
            buf.as_mut_ptr() as *mut u8,
            (buf.len() * 2) as u32,
            &mut req_size,
        );
        if ok == 0 {
            return None;
        }
        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        let s = String::from_utf16_lossy(&buf[..end]).trim().to_string();
        if s.is_empty() {
            None
        } else {
            Some(s)
        }
    }

    /// Reads a UTF-16 `DEVPROPKEY` string property via `SetupDiGetDevicePropertyW`.
    unsafe fn read_dev_prop_string(
        dev_info: HDEVINFO,
        dev_data: *mut SP_DEVINFO_DATA,
        key: &DEVPROPKEY,
    ) -> Option<String> {
        let mut prop_type = 0u32;
        let mut buf = [0u16; 512];
        let mut req_size = 0u32;
        let ok = SetupDiGetDevicePropertyW(
            dev_info,
            dev_data,
            key,
            &mut prop_type,
            buf.as_mut_ptr() as *mut u8,
            (buf.len() * 2) as u32,
            &mut req_size,
            0,
        );
        if ok == 0 {
            return None;
        }
        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        let s = String::from_utf16_lossy(&buf[..end]).trim().to_string();
        if s.is_empty() {
            None
        } else {
            Some(s)
        }
    }

    /// Scans present PnP devices (walking full parent chains to exclude ViGEmBus virtual children)
    /// and returns per-physical-device `PnpGamepadInfo` entries for HidHide & friendly naming.
    pub fn scan_pnp_gamepads() -> Vec<PnpGamepadInfo> {
        let mut raw_nodes: Vec<RawPnpNode> = Vec::new();

        unsafe {
            let dev_info = SetupDiGetClassDevsW(
                null::<GUID>(),
                null(),
                null_mut(),
                DIGCF_PRESENT | DIGCF_ALLCLASSES,
            );
            if dev_info == INVALID_HANDLE_VALUE as isize {
                return Vec::new();
            }

            let mut idx = 0u32;
            loop {
                let mut dev_data: SP_DEVINFO_DATA = zeroed();
                dev_data.cbSize = size_of::<SP_DEVINFO_DATA>() as u32;
                if SetupDiEnumDeviceInfo(dev_info, idx, &mut dev_data) == 0 {
                    break;
                }
                idx += 1;

                let mut id_buf = [0u16; 512];
                if SetupDiGetDeviceInstanceIdW(
                    dev_info,
                    &dev_data,
                    id_buf.as_mut_ptr(),
                    id_buf.len() as u32,
                    null_mut(),
                ) == 0
                {
                    continue;
                }
                let end = id_buf.iter().position(|&c| c == 0).unwrap_or(id_buf.len());
                let instance_id = String::from_utf16_lossy(&id_buf[..end]);
                let upper_id = instance_id.to_ascii_uppercase();

                // Collect HID\, USB\, ROOT\, and VIGEMBUS\ nodes so ancestor chain checks always resolve.
                let is_relevant = upper_id.starts_with("HID\\")
                    || upper_id.starts_with("USB\\")
                    || upper_id.starts_with("ROOT\\")
                    || upper_id.contains("VIGEM");
                if !is_relevant {
                    continue;
                }

                let bus_desc = read_dev_prop_string(
                    dev_info,
                    &mut dev_data,
                    &DEVPKEY_Device_BusReportedDeviceDesc,
                );
                let parent_id =
                    read_dev_prop_string(dev_info, &mut dev_data, &DEVPKEY_Device_Parent)
                        .unwrap_or_default();
                let friendly = read_reg_string(dev_info, &mut dev_data, SPDRP_FRIENDLYNAME);
                let dev_desc = read_reg_string(dev_info, &mut dev_data, SPDRP_DEVICEDESC);
                let mfg = read_reg_string(dev_info, &mut dev_data, SPDRP_MFG).unwrap_or_default();
                let hw_id =
                    read_reg_string(dev_info, &mut dev_data, SPDRP_HARDWAREID).unwrap_or_default();

                raw_nodes.push(RawPnpNode {
                    instance_id,
                    parent_id,
                    bus_desc,
                    friendly,
                    dev_desc,
                    mfg,
                    hw_id,
                });
            }

            SetupDiDestroyDeviceInfoList(dev_info);
        }

        build_pnp_gamepad_entries(&raw_nodes)
    }

    const JOYCAPS_HASU: u32 = 0x0004;
    const JOYCAPS_HASV: u32 = 0x0008;

    /// Cached capabilities for a WinMM joystick index so 1000Hz polling doesn't re-query caps.
    #[derive(Clone, Copy)]
    pub struct WinMmCaps {
        pub vid: u16,
        pub pid: u16,
        pub has_u: bool,
        pub has_v: bool,
        pub x_min: u32,
        pub x_max: u32,
        pub y_min: u32,
        pub y_max: u32,
        pub z_min: u32,
        pub z_max: u32,
        pub r_min: u32,
        pub r_max: u32,
        pub u_min: u32,
        pub u_max: u32,
        pub v_min: u32,
        pub v_max: u32,
    }

    pub fn query_winmm_caps(joy_id: u32) -> Option<(WinMmCaps, String)> {
        unsafe {
            let mut caps: JOYCAPSW = zeroed();
            if joyGetDevCapsW(joy_id as usize, &mut caps, size_of::<JOYCAPSW>() as u32) != 0 {
                return None;
            }
            let sz_pname = caps.szPname;
            let name_end = sz_pname
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(sz_pname.len());
            let name = String::from_utf16_lossy(&sz_pname[..name_end])
                .trim()
                .to_string();

            Some((
                WinMmCaps {
                    vid: caps.wMid,
                    pid: caps.wPid,
                    has_u: (caps.wCaps & JOYCAPS_HASU) != 0,
                    has_v: (caps.wCaps & JOYCAPS_HASV) != 0,
                    x_min: caps.wXmin,
                    x_max: caps.wXmax,
                    y_min: caps.wYmin,
                    y_max: caps.wYmax,
                    z_min: caps.wZmin,
                    z_max: caps.wZmax,
                    r_min: caps.wRmin,
                    r_max: caps.wRmax,
                    u_min: caps.wUmin,
                    u_max: caps.wUmax,
                    v_min: caps.wVmin,
                    v_max: caps.wVmax,
                },
                name,
            ))
        }
    }

    pub fn poll_winmm_joystick(joy_id: u32, caps: &WinMmCaps) -> Option<RawGamepadState> {
        unsafe {
            let mut info: JOYINFOEX = zeroed();
            info.dwSize = size_of::<JOYINFOEX>() as u32;
            info.dwFlags = JOY_RETURNALL;
            if joyGetPosEx(joy_id, &mut info) != 0 {
                return None;
            }

            let lx = normalize_winmm_axis(info.dwXpos, caps.x_min, caps.x_max, false);
            // WinMM Y=0 is UP, Y=65535 is DOWN -> invert to match Xbox (+32767 = UP)
            let ly = normalize_winmm_axis(info.dwYpos, caps.y_min, caps.y_max, true);
            let rx = normalize_winmm_axis(info.dwZpos, caps.z_min, caps.z_max, false);
            let ry = normalize_winmm_axis(info.dwRpos, caps.r_min, caps.r_max, true);
            let extra1 = if caps.has_u {
                normalize_winmm_axis(info.dwUpos, caps.u_min, caps.u_max, false)
            } else {
                i16::MIN
            };
            let extra2 = if caps.has_v {
                normalize_winmm_axis(info.dwVpos, caps.v_min, caps.v_max, false)
            } else {
                i16::MIN
            };

            let pov = if info.dwPOV < 36000 {
                Some(info.dwPOV as u16)
            } else {
                None
            };

            Some(RawGamepadState {
                buttons: info.dwButtons,
                lt: 0,
                rt: 0,
                axes: [lx, ly, rx, ry, extra1, extra2],
                pov,
                connected: true,
            })
        }
    }

    /// Live hardware input manager holding the loaded XInput DLL and cached WinMM capabilities.
    pub struct InputBackend {
        xinput: XInputLoader,
        winmm_caps_cache: HashMap<u32, WinMmCaps>,
    }

    impl InputBackend {
        pub fn new() -> Self {
            Self {
                xinput: XInputLoader::load(),
                winmm_caps_cache: HashMap::new(),
            }
        }

        /// Discovers all connected physical gamepads (XInput + DirectInput/HID),
        /// excluding our own active ViGEm virtual Xbox 360 slots and non-gamepad devices.
        pub fn discover_devices(
            &mut self,
            excluded_virtual_xinput_slots: &HashSet<u8>,
        ) -> Vec<DiscoveredDevice> {
            let pnp_entries = scan_pnp_gamepads();

            let mut responsive_xinput_slots = Vec::new();
            for slot in 0u32..4 {
                if excluded_virtual_xinput_slots.contains(&(slot as u8)) {
                    continue;
                }
                if self.xinput.poll_slot(slot).is_some() {
                    responsive_xinput_slots.push(slot);
                }
            }

            let num_devs = unsafe { joyGetNumDevs() }.min(16);
            let mut active_winmm_ids: HashSet<u32> = HashSet::new();
            let mut winmm_snapshots: Vec<WinMmSnapshot> = Vec::new();

            for joy_id in 0..num_devs {
                let Some((caps, winmm_name)) = query_winmm_caps(joy_id) else {
                    continue;
                };
                if poll_winmm_joystick(joy_id, &caps).is_none() {
                    continue;
                }
                active_winmm_ids.insert(joy_id);
                self.winmm_caps_cache.insert(joy_id, caps);
                winmm_snapshots.push(WinMmSnapshot {
                    joy_id,
                    vid: caps.vid,
                    pid: caps.pid,
                    name: winmm_name,
                });
            }

            // Drop cached WinMM capabilities for any unplugged joystick indices.
            self.winmm_caps_cache
                .retain(|joy_id, _| active_winmm_ids.contains(joy_id));

            assemble_discovered_devices(
                &responsive_xinput_slots,
                &winmm_snapshots,
                &pnp_entries,
                excluded_virtual_xinput_slots,
            )
        }

        /// Returns true if an XInput slot (`0..=3`) currently responds with `ERROR_SUCCESS`.
        pub fn is_xinput_slot_connected(&self, slot: u8) -> bool {
            self.xinput.poll_slot(slot as u32).is_some()
        }

        /// Polls the latest raw hardware state for a known physical device at 1000Hz.
        pub fn poll_device(&mut self, device: &PhysicalDevice) -> RawGamepadState {
            match device.transport {
                DeviceTransport::XInput => self
                    .xinput
                    .poll_slot(device.slot_or_index)
                    .unwrap_or_default(),
                DeviceTransport::DirectInput | DeviceTransport::Hid => {
                    let caps = match self.winmm_caps_cache.get(&device.slot_or_index).copied() {
                        Some(c) => c,
                        None => match query_winmm_caps(device.slot_or_index) {
                            Some((c, _)) => {
                                self.winmm_caps_cache.insert(device.slot_or_index, c);
                                c
                            }
                            None => return RawGamepadState::default(),
                        },
                    };
                    poll_winmm_joystick(device.slot_or_index, &caps).unwrap_or_default()
                }
            }
        }

        /// Forwards ViGEmBus rumble feedback to a physical XInput controller.
        pub fn set_rumble(&self, device: &PhysicalDevice, large_motor: u8, small_motor: u8) {
            if device.transport == DeviceTransport::XInput {
                self.xinput
                    .set_rumble(device.slot_or_index, large_motor, small_motor);
            }
        }
    }

    impl Default for InputBackend {
        fn default() -> Self {
            Self::new()
        }
    }
}

#[cfg(not(windows))]
mod stub_backend {
    use super::*;

    pub struct InputBackend;

    impl InputBackend {
        pub fn new() -> Self {
            Self
        }

        pub fn discover_devices(
            &mut self,
            _excluded_virtual_xinput_slots: &HashSet<u8>,
        ) -> Vec<DiscoveredDevice> {
            Vec::new()
        }

        pub fn poll_device(&mut self, _device: &PhysicalDevice) -> RawGamepadState {
            RawGamepadState::default()
        }

        pub fn set_rumble(&self, _device: &PhysicalDevice, _large_motor: u8, _small_motor: u8) {}

        pub fn is_xinput_slot_connected(&self, _slot: u8) -> bool {
            false
        }
    }
}

#[cfg(windows)]
pub use win_backend::InputBackend;
#[cfg(not(windows))]
pub use stub_backend::InputBackend;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_vid_pid_from_hid_and_usb_instance_paths() {
        assert_eq!(
            extract_vid_pid(r"HID\VID_056E&PID_2225&IG_00\7&1A2B3C4D&0&0000"),
            Some("VID_056E&PID_2225".to_string())
        );
        assert_eq!(
            extract_vid_pid(r"usb\vid_054c&pid_0ce6\6&1234&0&2"),
            Some("VID_054C&PID_0CE6".to_string())
        );
        assert_eq!(extract_vid_pid(r"ROOT\SYSTEM\0000"), None);
    }

    #[test]
    fn excludes_keyboards_mice_headsets_and_vigem_markers() {
        assert!(is_excluded_non_gamepad("HID Keyboard Device"));
        assert!(is_excluded_non_gamepad("Razer Gaming Mouse"));
        assert!(is_excluded_non_gamepad("HyperX Cloud Headset Audio"));
        assert!(is_excluded_non_gamepad("HID-compliant consumer control device"));
        assert!(!is_excluded_non_gamepad("Claw's Tactical Mortal"));
        assert!(!is_excluded_non_gamepad("DualSense Wireless Controller"));

        assert!(is_vigem_virtual_marker(r"ROOT\SYSTEM\0002"));
        assert!(is_vigem_virtual_marker("Nefarius Virtual Gamepad Emulation Bus"));
        assert!(!is_vigem_virtual_marker(r"USB\VID_045E&PID_028E\123456"));
    }

    #[test]
    fn pov_angles_map_to_8_way_xbox_dpad() {
        assert_eq!(pov_to_dpad_mask(None), 0);
        assert_eq!(pov_to_dpad_mask(Some(65535)), 0);
        assert_eq!(pov_to_dpad_mask(Some(0)), buttons::DPAD_UP as u16);
        assert_eq!(
            pov_to_dpad_mask(Some(4500)),
            (buttons::DPAD_UP | buttons::DPAD_RIGHT) as u16
        );
        assert_eq!(pov_to_dpad_mask(Some(9000)), buttons::DPAD_RIGHT as u16);
        assert_eq!(pov_to_dpad_mask(Some(18000)), buttons::DPAD_DOWN as u16);
        assert_eq!(
            pov_to_dpad_mask(Some(22500)),
            (buttons::DPAD_DOWN | buttons::DPAD_LEFT) as u16
        );
        assert_eq!(pov_to_dpad_mask(Some(27000)), buttons::DPAD_LEFT as u16);
    }

    #[test]
    fn directinput_maps_sony_and_generic_controllers_to_xbox360() {
        // Sony DualSense: Cross (bit 1) -> A, Square (bit 0) -> X, L1 (bit 4) -> LB, L2 (bit 6) -> LT=255, POV Right
        let (btns, lt, rt) = map_directinput_to_xusb_defaults(
            (1 << 1) | (1 << 0) | (1 << 4) | (1 << 6),
            Some(9000),
            [0; 6],
            "VID_054C&PID_0CE6",
        );
        assert_eq!(
            btns,
            (buttons::A | buttons::X | buttons::LEFT_SHOULDER | buttons::DPAD_RIGHT) as u16
        );
        assert_eq!(lt, 255);
        assert_eq!(rt, 0);

        // Generic DirectInput: bit 0 -> A, bit 1 -> B, bit 7 -> RT=255
        let (btns2, lt2, rt2) =
            map_directinput_to_xusb_defaults((1 << 0) | (1 << 1) | (1 << 7), None, [0; 6], "VID_0079&PID_0006");
        assert_eq!(btns2, (buttons::A | buttons::B) as u16);
        assert_eq!(lt2, 0);
        assert_eq!(rt2, 255);
    }

    #[test]
    fn active_claws_with_vigem_virtual_xbox360_produces_exactly_one_device_and_correct_name() {
        // Simulates the exact Turkish Windows PnP tree when Claw's Tactical Mortal (056E:2225)
        // is active and ViGEmBus has plugged in virtual Xbox 360 (045E:028E) on XInput Slot #1.
        let pnp_nodes = vec![
            // ViGEmBus root enumerator
            RawPnpNode {
                instance_id: r"ROOT\SYSTEM\0002".into(),
                parent_id: r"HTREE\ROOT\0".into(),
                dev_desc: Some("Nefarius Virtual Gamepad Emulation Bus".into()),
                mfg: "Nefarius Software Solutions e.U.".into(),
                hw_id: r"Root\ViGEmBus".into(),
                ..Default::default()
            },
            // ViGEm virtual Xbox 360 USB child (parent = ROOT\SYSTEM\0002)
            RawPnpNode {
                instance_id: r"USB\VID_045E&PID_028E\1&1A2B3C4D&0&01".into(),
                parent_id: r"ROOT\SYSTEM\0002".into(),
                dev_desc: Some("Windows için Xbox 360 Denetleyicisi".into()),
                mfg: "Microsoft".into(),
                ..Default::default()
            },
            // ViGEm virtual Xbox 360 HID child (parent = USB\VID_045E&PID_028E\... — two hops from ViGEm!)
            RawPnpNode {
                instance_id: r"HID\VID_045E&PID_028E&IG_00\2&98765432&0&0000".into(),
                parent_id: r"USB\VID_045E&PID_028E\1&1A2B3C4D&0&01".into(),
                dev_desc: Some("İAC uyumlu oyun denetleyicisi".into()),
                ..Default::default()
            },
            // Real physical Claw's Tactical Mortal USB parent with BusReportedDeviceDesc
            RawPnpNode {
                instance_id: r"USB\VID_056E&PID_2225\6&12345678&0&1".into(),
                parent_id: r"USB\ROOT_HUB30\4&11111111&0&0".into(),
                bus_desc: Some("TACTICAL MORTAL".into()),
                dev_desc: Some("USB Giriş Aygıtı".into()),
                ..Default::default()
            },
            // Real physical Claw's Tactical Mortal HID XInput child with localized Turkish generic name
            RawPnpNode {
                instance_id: r"HID\VID_056E&PID_2225&IG_00\7&ABCDEF01&0&0000".into(),
                parent_id: r"USB\VID_056E&PID_2225\6&12345678&0&1".into(),
                dev_desc: Some("İAC uyumlu oyun denetleyicisi".into()),
                ..Default::default()
            },
        ];

        let pnp_entries = build_pnp_gamepad_entries(&pnp_nodes);
        // ViGEm virtual 045E:028E MUST be excluded completely via ancestor chain walk!
        assert!(!pnp_entries.iter().any(|p| p.vid_pid == "VID_045E&PID_028E"));
        let claws_pnp = pnp_entries
            .iter()
            .find(|p| p.vid_pid == "VID_056E&PID_2225")
            .expect("Claw's PnP entry must exist");
        assert_eq!(claws_pnp.friendly_name.as_deref(), Some("TACTICAL MORTAL"));

        // Both physical Claw's (joy 0) AND ViGEm virtual Xbox 360 (joy 1) appear in WinMM!
        let winmm_joys = vec![
            WinMmSnapshot {
                joy_id: 0,
                vid: 0x056E,
                pid: 0x2225,
                name: "Microsoft PC-joystick driver".into(),
            },
            WinMmSnapshot {
                joy_id: 1,
                vid: 0x045E,
                pid: 0x028E,
                name: "Microsoft PC-joystick driver".into(),
            },
        ];

        let mut excluded_xinput = HashSet::new();
        excluded_xinput.insert(1u8); // ViGEm virtual Xbox 360 is on XInput UserIndex 1

        let devices =
            assemble_discovered_devices(&[0, 1], &winmm_joys, &pnp_entries, &excluded_xinput);

        // MUST produce EXACTLY 1 physical device (zero ghost DirectInput Slot #2!)
        assert_eq!(devices.len(), 1);
        assert_eq!(devices[0].id, "xinput:0");
        assert_eq!(devices[0].vid_pid, "VID_056E&PID_2225");
        assert_eq!(devices[0].name, "Claw's Tactical Mortal");
        assert_eq!(devices[0].transport, DeviceTransport::XInput);
        assert_eq!(devices[0].instance_ids.len(), 2);
    }

    #[test]
    fn genuine_non_xinput_directinput_pads_coexist_cleanly_with_xinput_and_vigem() {
        let pnp_nodes = vec![
            RawPnpNode {
                instance_id: r"USB\VID_056E&PID_2225\6&1234&0&1".into(),
                parent_id: r"USB\ROOT_HUB30\4&1111&0&0".into(),
                bus_desc: Some("TACTICAL MORTAL".into()),
                ..Default::default()
            },
            RawPnpNode {
                instance_id: r"HID\VID_056E&PID_2225&IG_00\7&ABCD&0&0000".into(),
                parent_id: r"USB\VID_056E&PID_2225\6&1234&0&1".into(),
                dev_desc: Some("İAC uyumlu oyun denetleyicisi".into()),
                ..Default::default()
            },
            // True non-XInput DualSense (no &IG_ interface)
            RawPnpNode {
                instance_id: r"USB\VID_054C&PID_0CE6\6&5678&0&2".into(),
                parent_id: r"USB\ROOT_HUB30\4&1111&0&0".into(),
                bus_desc: Some("DualSense Wireless Controller".into()),
                ..Default::default()
            },
            RawPnpNode {
                instance_id: r"HID\VID_054C&PID_0CE6\8&9999&0&0000".into(),
                parent_id: r"USB\VID_054C&PID_0CE6\6&5678&0&2".into(),
                dev_desc: Some("İAC uyumlu oyun denetleyicisi".into()),
                ..Default::default()
            },
            // Generic USB DirectInput gamepad (0079:0006)
            RawPnpNode {
                instance_id: r"HID\VID_0079&PID_0006\8&3333&0&0000".into(),
                parent_id: r"USB\VID_0079&PID_0006\6&2222&0&3".into(),
                bus_desc: Some("Generic USB Joystick".into()),
                ..Default::default()
            },
        ];

        let pnp_entries = build_pnp_gamepad_entries(&pnp_nodes);
        let winmm_joys = vec![
            WinMmSnapshot {
                joy_id: 0,
                vid: 0x056E,
                pid: 0x2225,
                name: "Microsoft PC-joystick driver".into(),
            },
            WinMmSnapshot {
                joy_id: 1,
                vid: 0x045E,
                pid: 0x028E,
                name: "Microsoft PC-joystick driver".into(),
            },
            WinMmSnapshot {
                joy_id: 2,
                vid: 0x054C,
                pid: 0x0CE6,
                name: "Microsoft PC-joystick driver".into(),
            },
            WinMmSnapshot {
                joy_id: 3,
                vid: 0x0079,
                pid: 0x0006,
                name: "Generic USB Joystick".into(),
            },
        ];

        let mut excluded = HashSet::new();
        excluded.insert(1u8);

        let devices = assemble_discovered_devices(&[0, 1], &winmm_joys, &pnp_entries, &excluded);
        assert_eq!(devices.len(), 3);
        assert_eq!(devices[0].name, "Claw's Tactical Mortal");
        assert_eq!(devices[0].transport, DeviceTransport::XInput);
        assert_eq!(devices[1].name, "DualSense Wireless Controller");
        assert_eq!(devices[1].transport, DeviceTransport::DirectInput);
        assert_eq!(devices[2].name, "Generic USB Joystick");
        assert_eq!(devices[2].transport, DeviceTransport::DirectInput);
    }

    #[test]
    fn turkish_generic_hid_labels_are_detected_and_never_override_real_names() {
        assert!(is_generic_device_name("İAC uyumlu oyun denetleyicisi"));
        assert!(is_generic_device_name("HID-compliant game controller"));
        assert!(is_generic_device_name("USB Giriş Aygıtı"));
        assert!(is_generic_device_name("Windows için Xbox 360 Denetleyicisi"));
        assert!(!is_generic_device_name("TACTICAL MORTAL"));
        assert!(!is_generic_device_name("Claw's Tactical Mortal"));
        assert_eq!(
            known_friendly_name("VID_056E&PID_2225", Some("İAC uyumlu oyun denetleyicisi"), "Fallback"),
            "Claw's Tactical Mortal"
        );
    }

    #[test]
    fn two_identical_xinput_controllers_keep_isolated_pnp_identities_and_instance_ids() {
        let pnp_nodes = vec![
            // Physical Pad 1 on USB port 1
            RawPnpNode {
                instance_id: r"USB\VID_056E&PID_2225\6&11111111&0&1".into(),
                parent_id: r"USB\ROOT_HUB30\4&0000&0&0".into(),
                bus_desc: Some("TACTICAL MORTAL".into()),
                ..Default::default()
            },
            RawPnpNode {
                instance_id: r"HID\VID_056E&PID_2225&IG_00\7&AAAA&0&0000".into(),
                parent_id: r"USB\VID_056E&PID_2225\6&11111111&0&1".into(),
                dev_desc: Some("İAC uyumlu oyun denetleyicisi".into()),
                ..Default::default()
            },
            // Physical Pad 2 (identical VID/PID) on USB port 2
            RawPnpNode {
                instance_id: r"USB\VID_056E&PID_2225\6&22222222&0&2".into(),
                parent_id: r"USB\ROOT_HUB30\4&0000&0&0".into(),
                bus_desc: Some("TACTICAL MORTAL".into()),
                ..Default::default()
            },
            RawPnpNode {
                instance_id: r"HID\VID_056E&PID_2225&IG_00\7&BBBB&0&0000".into(),
                parent_id: r"USB\VID_056E&PID_2225\6&22222222&0&2".into(),
                dev_desc: Some("İAC uyumlu oyun denetleyicisi".into()),
                ..Default::default()
            },
        ];

        let entries = build_pnp_gamepad_entries(&pnp_nodes);
        assert_eq!(entries.len(), 2);

        let devices = assemble_discovered_devices(&[0, 1], &[], &entries, &HashSet::new());
        assert_eq!(devices.len(), 2);
        assert_eq!(devices[0].vid_pid, "VID_056E&PID_2225");
        assert_eq!(devices[1].vid_pid, "VID_056E&PID_2225");
        assert_eq!(devices[0].name, "Claw's Tactical Mortal");
        assert_eq!(devices[1].name, "Claw's Tactical Mortal");
        assert_eq!(devices[0].instance_ids.len(), 2);
        assert_eq!(devices[1].instance_ids.len(), 2);
        // Zero overlap between Pad 1 and Pad 2 HidHide instance IDs!
        for id in &devices[0].instance_ids {
            assert!(!devices[1].instance_ids.contains(id));
        }
    }

    #[test]
    fn directinput_trigger_midpoint_jitter_does_not_jump_to_half_pull() {
        let (_, lt_pos, rt_neg) =
            map_directinput_to_xusb_defaults(0, None, [0, 0, 0, 0, 1, -1], "VID_0079&PID_0006");
        assert_eq!(lt_pos, 0);
        assert_eq!(rt_neg, 0);

        let (_, lt_sony_jitter, rt_sony_jitter) =
            map_directinput_to_xusb_defaults(0, None, [0, 0, 0, 0, 1, -1], "VID_054C&PID_0CE6");
        assert_eq!(lt_sony_jitter, 0);
        assert_eq!(rt_sony_jitter, 0);
    }
}
