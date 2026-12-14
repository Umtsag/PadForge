//! 1000Hz multi-gamepad orchestration engine for PadForge.
//!
//! Coordinates:
//! - Up to 4 simultaneous active gamepads, each with its own profile & virtual Xbox 360 slot
//! - Dedicated 1000Hz polling thread (`timeBeginPeriod(1)`)
//! - Immediate hotplug disconnect detection, virtual Xbox 360 unplug, HidHide unhide, and
//!   `"devices_changed"` event emission
//! - Automatic ViGEmBus virtual Xbox 360 plug/unplug + rumble forwarding
//! - Zero-friction automatic HidHide cloaking on enable and guaranteed unhide on disable / exit
//! - Live telemetry snapshots, baseline scan, guided wizard capture, and live macro recording
//! - Windows per-user autostart (`HKCU\Software\Microsoft\Windows\CurrentVersion\Run`)

use crate::calibration::{run_live_baseline_scan, run_live_wizard_capture};
use crate::hidhide::{is_process_elevated, HidHideManager};
use crate::input::{canonicalize_raw_state, DiscoveredDevice, InputBackend, RawGamepadState};
use crate::macros::{MacroEngineState, MacroRecorder};
use crate::profiles::ProfileManager;
use crate::protocol::{
    BaselineScanResult, DriverStatus, GamepadProfile, InputBinding, LiveTelemetry,
    MacroRecordResult, PhysicalDevice, WizardStepCaptureResult, WizardTarget, XboxTarget,
};
use crate::remap::{evaluate_remap, filter_raw_buttons_for_device};
use crate::sendinput::{InputInjector, Win32SendInputInjector};
use crate::vigem::{self, VirtualGamepadTarget, VirtualXbox360};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

const MAX_ACTIVE_GAMEPADS: usize = 4;
/// How long to keep a just-unplugged virtual Xbox 360 XInput UserIndex excluded while Windows XUSB tears it down.
const VIRTUAL_UNPLUG_COOLDOWN: Duration = Duration::from_millis(1500);
/// Brief grace window ONLY after an elevated HidHide devnode restart so a cycling pad isn't dropped mid-refresh.
const HIDHIDE_REFRESH_GRACE: Duration = Duration::from_millis(1200);

/// Callback invoked whenever the connected physical gamepad list changes (wired to Tauri `"devices_changed"`).
pub type DevicesChangedCallback = Arc<dyn Fn(Vec<PhysicalDevice>) + Send + Sync>;

struct ActiveSlotRuntime {
    virtual_pad: Box<dyn VirtualGamepadTarget>,
    macro_state: MacroEngineState,
    /// Assigned fallback display slot (`0..=3`) if ViGEm `UserIndex` is still enumerating.
    fallback_slot: u8,
    last_rumble_sent: (u8, u8),
}

struct SharedState {
    devices: Vec<PhysicalDevice>,
    profiles: ProfileManager,
    active_slots: HashMap<String, ActiveSlotRuntime>,
    /// Exact ViGEmBus XInput `UserIndex` slots currently owned by PadForge (excluded from discovery!).
    excluded_virtual_xinput_slots: HashSet<u8>,
    /// Recently unplugged ViGEmBus XInput `UserIndex` slots kept excluded until Windows finishes teardown.
    recently_unplugged_virtual_slots: HashMap<u8, Instant>,
    /// Brief HidHide devnode-restart grace window per `device_id` (only set when elevated refresh runs).
    hidhide_grace_until: HashMap<String, Instant>,
    recorders: HashMap<String, MacroRecorder>,
}

/// Side effects produced by `reconcile_discovered_devices` that must be executed outside `shared` lock.
struct ReconcileOutcome {
    removed_runtimes: Vec<(String, ActiveSlotRuntime)>,
    unhide_device_ids: Vec<String>,
    removed_device_ids: Vec<String>,
    devices_changed: bool,
    connected_devices: Vec<PhysicalDevice>,
}

/// Core thread-safe engine owned by Tauri managed state.
pub struct PadForgeEngine {
    shared: Arc<Mutex<SharedState>>,
    hidhide: Arc<Mutex<HidHideManager>>,
    latest_raw: Arc<RwLock<HashMap<String, RawGamepadState>>>,
    latest_telemetry: Arc<RwLock<HashMap<String, LiveTelemetry>>>,
    devices_changed_cb: Arc<Mutex<Option<DevicesChangedCallback>>>,
    stop_flag: Arc<AtomicBool>,
    rescan_requested: Arc<AtomicBool>,
    worker_thread: Mutex<Option<JoinHandle<()>>>,
    start_instant: Instant,
}

impl PadForgeEngine {
    /// Initializes profiles, HidHide manager, runs an immediate discovery pass, and spawns the 1000Hz loop.
    pub fn start() -> Arc<Self> {
        let profiles = ProfileManager::load_default();
        let hidhide = HidHideManager::new();
        let mut backend = InputBackend::new();

        // Initial synchronous discovery so first `list_devices` call sees all attached gamepads immediately.
        let initial_discovered = backend.discover_devices(&HashSet::new());
        let mut initial_devices = Vec::with_capacity(initial_discovered.len());
        for d in initial_discovered {
            let profile_id =
                profiles.resolve_profile_id_for_device(&d.id, &d.vid_pid, d.transport);
            initial_devices.push(PhysicalDevice {
                id: d.id,
                vid_pid: d.vid_pid,
                name: d.name,
                transport: d.transport,
                slot_or_index: d.slot_or_index,
                connected: true,
                active_enabled: false,
                virtual_slot: None,
                active_profile_id: Some(profile_id),
                instance_ids: d.instance_ids,
                hid_hidden: false,
                warning_tr: None,
            });
        }

        let start_instant = Instant::now();
        let shared = Arc::new(Mutex::new(SharedState {
            devices: initial_devices,
            profiles,
            active_slots: HashMap::new(),
            excluded_virtual_xinput_slots: HashSet::new(),
            recently_unplugged_virtual_slots: HashMap::new(),
            hidhide_grace_until: HashMap::new(),
            recorders: HashMap::new(),
        }));
        let hidhide = Arc::new(Mutex::new(hidhide));
        let latest_raw = Arc::new(RwLock::new(HashMap::new()));
        let latest_telemetry = Arc::new(RwLock::new(HashMap::new()));
        let devices_changed_cb: Arc<Mutex<Option<DevicesChangedCallback>>> =
            Arc::new(Mutex::new(None));
        let stop_flag = Arc::new(AtomicBool::new(false));
        let rescan_requested = Arc::new(AtomicBool::new(false));

        let engine = Arc::new(Self {
            shared: Arc::clone(&shared),
            hidhide: Arc::clone(&hidhide),
            latest_raw: Arc::clone(&latest_raw),
            latest_telemetry: Arc::clone(&latest_telemetry),
            devices_changed_cb: Arc::clone(&devices_changed_cb),
            stop_flag: Arc::clone(&stop_flag),
            rescan_requested: Arc::clone(&rescan_requested),
            worker_thread: Mutex::new(None),
            start_instant,
        });

        let handle = thread::Builder::new()
            .name("padforge-1000hz-engine".to_string())
            .spawn(move || {
                run_1000hz_loop(
                    backend,
                    shared,
                    hidhide,
                    latest_raw,
                    latest_telemetry,
                    devices_changed_cb,
                    stop_flag,
                    rescan_requested,
                    start_instant,
                );
            })
            .ok();

        *engine.worker_thread.lock().unwrap() = handle;
        engine
    }

    /// Registers a listener invoked whenever connected physical devices change (used to emit Tauri `"devices_changed"`).
    pub fn set_devices_changed_callback<F>(&self, cb: F)
    where
        F: Fn(Vec<PhysicalDevice>) + Send + Sync + 'static,
    {
        if let Ok(mut guard) = self.devices_changed_cb.lock() {
            *guard = Some(Arc::new(cb));
        }
    }

    fn emit_devices_changed(&self, devices: Vec<PhysicalDevice>) {
        notify_devices_changed(&self.devices_changed_cb, devices);
    }

    fn now_ms(&self) -> u64 {
        self.start_instant.elapsed().as_millis() as u64
    }

    /// Returns ONLY currently connected physical gamepads and triggers a fresh background rescan.
    pub fn list_devices(&self) -> Result<Vec<PhysicalDevice>, String> {
        self.rescan_requested.store(true, Ordering::Release);
        let guard = self
            .shared
            .lock()
            .map_err(|_| "Motor kilidi alınamadı.".to_string())?;
        Ok(guard
            .devices
            .iter()
            .filter(|d| d.connected)
            .cloned()
            .collect())
    }

    /// Enables or disables PadForge virtualization + automatic HidHide cloaking for a gamepad.
    pub fn toggle_device_active(
        &self,
        device_id: &str,
        enabled: bool,
    ) -> Result<PhysicalDevice, String> {
        if enabled {
            // 1. Validate device exists & enforce max 4 simultaneous active gamepads.
            let (instance_ids, fallback_slot) = {
                let guard = self
                    .shared
                    .lock()
                    .map_err(|_| "Motor kilidi alınamadı.".to_string())?;
                let dev = guard
                    .devices
                    .iter()
                    .find(|d| d.id == device_id && d.connected)
                    .ok_or_else(|| "Seçilen gamepad bulunamadı veya bağlı değil.".to_string())?;
                if dev.active_enabled && guard.active_slots.contains_key(device_id) {
                    return Ok(dev.clone());
                }
                if guard.active_slots.len() >= MAX_ACTIVE_GAMEPADS {
                    return Err(
                        "Aynı anda en fazla 4 adet sanal Xbox 360 kontrolcüsü aktif edilebilir."
                            .to_string(),
                    );
                }
                let used: HashSet<u8> = guard
                    .active_slots
                    .values()
                    .map(|s| s.virtual_pad.user_index().unwrap_or(s.fallback_slot))
                    .collect();
                let slot = (0u8..4).find(|s| !used.contains(s)).unwrap_or(0);
                (dev.instance_ids.clone(), slot)
            };

            // 2. Plug in a dedicated virtual Xbox 360 Wired target via ViGEmBus.
            let virtual_pad = VirtualXbox360::connect()?;
            let assigned_user_index = virtual_pad.user_index();

            // 3. Automatically hide physical HID\ + USB\ instance paths via HidHide.
            let hid_res = {
                let mut hh = self
                    .hidhide
                    .lock()
                    .map_err(|_| "HidHide kilidi alınamadı.".to_string())?;
                hh.hide_device(device_id, &instance_ids)
            };

            // 4. Register active runtime & exact ViGEm UserIndex exclusion — roll back cleanly
            // if the physical device disconnected while connect() / HidHideCLI were running!
            let register_res: Result<(PhysicalDevice, Vec<PhysicalDevice>), String> = {
                let mut guard = self
                    .shared
                    .lock()
                    .map_err(|_| "Motor kilidi alınamadı.".to_string())?;

                if let Some(dev_pos) = guard
                    .devices
                    .iter()
                    .position(|d| d.id == device_id && d.connected)
                {
                    if let Some(ui) = assigned_user_index {
                        guard.excluded_virtual_xinput_slots.insert(ui);
                        guard.recently_unplugged_virtual_slots.remove(&ui);
                    }
                    if hid_res.cloaked && is_process_elevated() {
                        guard
                            .hidhide_grace_until
                            .insert(device_id.to_string(), Instant::now() + HIDHIDE_REFRESH_GRACE);
                    }

                    let effective_slot = assigned_user_index.unwrap_or(fallback_slot);
                    guard.active_slots.insert(
                        device_id.to_string(),
                        ActiveSlotRuntime {
                            virtual_pad: Box::new(virtual_pad),
                            macro_state: MacroEngineState::new(),
                            fallback_slot: effective_slot,
                            last_rumble_sent: (0, 0),
                        },
                    );

                    let updated = {
                        let dev = &mut guard.devices[dev_pos];
                        dev.active_enabled = true;
                        dev.virtual_slot = Some(effective_slot);
                        dev.hid_hidden = hid_res.cloaked;
                        dev.warning_tr = hid_res.warning_tr.clone();
                        dev.clone()
                    };

                    let connected: Vec<PhysicalDevice> = guard
                        .devices
                        .iter()
                        .filter(|d| d.connected)
                        .cloned()
                        .collect();
                    Ok((updated, connected))
                } else {
                    // Device disappeared mid-activation: keep virtual slot in cooldown while unplugging.
                    if let Some(ui) = assigned_user_index {
                        guard
                            .recently_unplugged_virtual_slots
                            .insert(ui, Instant::now() + VIRTUAL_UNPLUG_COOLDOWN);
                    }
                    drop(guard);
                    drop(virtual_pad);
                    if hid_res.cloaked {
                        if let Ok(mut hh) = self.hidhide.lock() {
                            hh.unhide_device(device_id);
                        }
                    }
                    Err("Gamepad aktif edilirken listeden kaldırıldı.".to_string())
                }
            };

            let (updated_dev, all_connected) = register_res?;
            self.emit_devices_changed(all_connected);
            Ok(updated_dev)
        } else {
            // 1. Remove active runtime under short lock and drop it outside lock to unplug cleanly.
            let (removed_runtime, updated_device, all_connected) = {
                let mut guard = self
                    .shared
                    .lock()
                    .map_err(|_| "Motor kilidi alınamadı.".to_string())?;

                guard.hidhide_grace_until.remove(device_id);
                let removed = guard.active_slots.remove(device_id);
                if let Some(ref rt) = removed {
                    if let Some(ui) = rt.virtual_pad.user_index() {
                        guard.excluded_virtual_xinput_slots.remove(&ui);
                        // Keep virtual slot excluded briefly until Windows XUSB finishes unplugging it!
                        guard
                            .recently_unplugged_virtual_slots
                            .insert(ui, Instant::now() + VIRTUAL_UNPLUG_COOLDOWN);
                    }
                }

                let updated = {
                    let dev = guard
                        .devices
                        .iter_mut()
                        .find(|d| d.id == device_id)
                        .ok_or_else(|| "Seçilen gamepad bulunamadı.".to_string())?;
                    dev.active_enabled = false;
                    dev.virtual_slot = None;
                    dev.hid_hidden = false;
                    dev.warning_tr = None;
                    dev.clone()
                };
                let connected: Vec<PhysicalDevice> = guard
                    .devices
                    .iter()
                    .filter(|d| d.connected)
                    .cloned()
                    .collect();
                (removed, updated, connected)
            };

            // Unplug virtual Xbox 360 pad + release any held mouse macro buttons.
            if let Some(mut rt) = removed_runtime {
                let inj = Win32SendInputInjector;
                rt.macro_state.reset(&inj);
                drop(rt);
            }

            // 2. Immediately unhide physical instance paths via HidHide so pad returns to factory default!
            if let Ok(mut hh) = self.hidhide.lock() {
                hh.unhide_device(device_id);
            }

            self.emit_devices_changed(all_connected);
            Ok(updated_device)
        }
    }

    pub fn list_profiles(&self) -> Result<Vec<GamepadProfile>, String> {
        let guard = self
            .shared
            .lock()
            .map_err(|_| "Motor kilidi alınamadı.".to_string())?;
        Ok(guard.profiles.list_profiles())
    }

    pub fn save_profile(&self, profile: GamepadProfile) -> Result<GamepadProfile, String> {
        let mut guard = self
            .shared
            .lock()
            .map_err(|_| "Motor kilidi alınamadı.".to_string())?;
        let saved = guard.profiles.save_profile(profile)?;

        // Reset live macro runtime state on any active device using this profile so edits
        // (e.g. changing a MouseClick hold rule) never leave OS buttons stuck down.
        let affected_device_ids: Vec<String> = guard
            .devices
            .iter()
            .filter(|d| d.active_profile_id.as_deref() == Some(saved.id.as_str()))
            .map(|d| d.id.clone())
            .collect();
        if !affected_device_ids.is_empty() {
            let inj = Win32SendInputInjector;
            for dev_id in affected_device_ids {
                if let Some(rt) = guard.active_slots.get_mut(&dev_id) {
                    rt.macro_state.reset(&inj);
                }
            }
        }

        Ok(saved)
    }

    pub fn delete_profile(&self, profile_id: &str) -> Result<(), String> {
        let all_connected = {
            let mut guard = self
                .shared
                .lock()
                .map_err(|_| "Motor kilidi alınamadı.".to_string())?;
            guard.profiles.delete_profile(profile_id)?;

            // Re-assign any device that was pointing at the deleted profile.
            let fallback_id = guard
                .profiles
                .list_profiles()
                .first()
                .map(|p| p.id.clone());
            for dev in &mut guard.devices {
                if dev.active_profile_id.as_deref() == Some(profile_id) {
                    dev.active_profile_id = fallback_id.clone();
                }
            }
            guard
                .devices
                .iter()
                .filter(|d| d.connected)
                .cloned()
                .collect::<Vec<_>>()
        };

        self.emit_devices_changed(all_connected);
        Ok(())
    }

    pub fn select_device_profile(
        &self,
        device_id: &str,
        profile_id: &str,
    ) -> Result<PhysicalDevice, String> {
        let (updated_dev, all_connected) = {
            let mut guard = self
                .shared
                .lock()
                .map_err(|_| "Motor kilidi alınamadı.".to_string())?;
            guard
                .profiles
                .assign_device_profile(device_id, profile_id)?;

            if let Some(rt) = guard.active_slots.get_mut(device_id) {
                let inj = Win32SendInputInjector;
                rt.macro_state.reset(&inj);
            }

            let updated = {
                let dev = guard
                    .devices
                    .iter_mut()
                    .find(|d| d.id == device_id)
                    .ok_or_else(|| "Seçilen gamepad bulunamadı.".to_string())?;
                dev.active_profile_id = Some(profile_id.to_string());
                dev.clone()
            };
            let connected: Vec<PhysicalDevice> = guard
                .devices
                .iter()
                .filter(|d| d.connected)
                .cloned()
                .collect();
            (updated, connected)
        };

        self.emit_devices_changed(all_connected);
        Ok(updated_dev)
    }

    /// Runs a 1.5s hands-off idle baseline scan using live 1000Hz canonical raw frames.
    pub fn run_baseline_scan(
        &self,
        device_id: &str,
        duration_ms: Option<u32>,
    ) -> Result<BaselineScanResult, String> {
        let dur = duration_ms.unwrap_or(1500);
        let (transport, vid_pid) = self
            .shared
            .lock()
            .ok()
            .and_then(|g| {
                g.devices
                    .iter()
                    .find(|d| d.id == device_id)
                    .map(|d| (d.transport, d.vid_pid.clone()))
            })
            .unwrap_or((crate::protocol::DeviceTransport::XInput, String::new()));
        let raw_map = Arc::clone(&self.latest_raw);
        let dev_id = device_id.to_string();

        let result = run_live_baseline_scan(dur, || {
            let raw = raw_map
                .read()
                .ok()
                .and_then(|m| m.get(&dev_id).copied())
                .unwrap_or_default();
            canonicalize_raw_state(&raw, transport, &vid_pid)
        });
        Ok(result)
    }

    /// Captures a single button, 2-button combo, or analog axis deflection for the guided wizard.
    #[allow(clippy::too_many_arguments)]
    pub fn capture_wizard_step(
        &self,
        device_id: &str,
        target: &WizardTarget,
        timeout_ms: Option<u32>,
        ignored_buttons_mask: Option<u32>,
        ignore_raw_lt: Option<bool>,
        ignore_raw_rt: Option<bool>,
        existing_bindings: Option<&HashMap<XboxTarget, InputBinding>>,
    ) -> Result<WizardStepCaptureResult, String> {
        let (transport, vid_pid) = self
            .shared
            .lock()
            .ok()
            .and_then(|g| {
                g.devices
                    .iter()
                    .find(|d| d.id == device_id)
                    .map(|d| (d.transport, d.vid_pid.clone()))
            })
            .unwrap_or((crate::protocol::DeviceTransport::XInput, String::new()));
        let raw_map = Arc::clone(&self.latest_raw);
        let dev_id = device_id.to_string();

        let res = run_live_wizard_capture(
            target,
            timeout_ms.unwrap_or(8000),
            ignored_buttons_mask.unwrap_or(0),
            ignore_raw_lt.unwrap_or(false),
            ignore_raw_rt.unwrap_or(false),
            existing_bindings,
            || {
                let raw = raw_map
                    .read()
                    .ok()
                    .and_then(|m| m.get(&dev_id).copied())
                    .unwrap_or_default();
                canonicalize_raw_state(&raw, transport, &vid_pid)
            },
        );
        Ok(res)
    }

    /// Returns latest live telemetry snapshots for one or all detected gamepads.
    pub fn get_live_telemetry(
        &self,
        device_id: Option<&str>,
    ) -> Result<Vec<LiveTelemetry>, String> {
        let map = self
            .latest_telemetry
            .read()
            .map_err(|_| "Telemetri kilidi alınamadı.".to_string())?;
        if let Some(id) = device_id {
            Ok(map.get(id).cloned().into_iter().collect())
        } else {
            Ok(map.values().cloned().collect())
        }
    }

    pub fn start_macro_record(&self, device_id: &str) -> Result<(), String> {
        let now = self.now_ms();
        let mut guard = self
            .shared
            .lock()
            .map_err(|_| "Motor kilidi alınamadı.".to_string())?;
        guard
            .recorders
            .insert(device_id.to_string(), MacroRecorder::start(now));
        Ok(())
    }

    pub fn stop_macro_record(&self, device_id: &str) -> Result<MacroRecordResult, String> {
        let now = self.now_ms();
        let mut guard = self
            .shared
            .lock()
            .map_err(|_| "Motor kilidi alınamadı.".to_string())?;
        let recorder = guard
            .recorders
            .remove(device_id)
            .ok_or_else(|| "Bu gamepad için aktif bir makro kaydı yok.".to_string())?;
        Ok(recorder.finish(now))
    }

    /// Returns ViGEmBus, HidHide, and Windows privilege status for the subtle sidebar footer badge.
    pub fn get_driver_status(&self) -> Result<DriverStatus, String> {
        let vigem_info = vigem::check_driver_info();
        let hh_info = {
            let mut hh = self
                .hidhide
                .lock()
                .map_err(|_| "HidHide kilidi alınamadı.".to_string())?;
            hh.refresh_detection();
            hh.status()
        };

        let status_message_tr = match (vigem_info.installed, hh_info.installed) {
            (true, true) => "Sürücüler hazır (ViGEmBus & HidHide aktif).".to_string(),
            (true, false) => {
                "ViGEmBus hazır — HidHide bulunamadı (çift giriş gizleme devre dışı).".to_string()
            }
            (false, true) => {
                "ViGEmBus sürücüsü eksik — sanal Xbox 360 için kurulum gerekli.".to_string()
            }
            (false, false) => {
                "ViGEmBus ve HidHide sürücüleri eksik — lütfen kurulum aracını çalıştırın."
                    .to_string()
            }
        };

        Ok(DriverStatus {
            vigem_installed: vigem_info.installed,
            vigem_version: vigem_info.version,
            hidhide_installed: hh_info.installed,
            hidhide_cli_path: hh_info.cli_path,
            hidhide_active_cloaks: hh_info.active_cloaks,
            is_elevated: hh_info.is_elevated,
            status_message_tr,
        })
    }

    /// Cleanly stops the 1000Hz loop, unplugs all virtual Xbox 360 controllers,
    /// and unhides EVERY physical gamepad instance path from HidHide.
    pub fn shutdown(&self) {
        self.stop_flag.store(true, Ordering::Release);

        if let Ok(mut th) = self.worker_thread.lock() {
            if let Some(handle) = th.take() {
                let _ = handle.join();
            }
        }

        // Unplug all active virtual Xbox 360 pads & reset macro injectors.
        let drained: Vec<ActiveSlotRuntime> = if let Ok(mut guard) = self.shared.lock() {
            for dev in &mut guard.devices {
                dev.active_enabled = false;
                dev.virtual_slot = None;
                dev.hid_hidden = false;
            }
            guard.excluded_virtual_xinput_slots.clear();
            guard.recently_unplugged_virtual_slots.clear();
            guard.hidhide_grace_until.clear();
            guard.active_slots.drain().map(|(_, v)| v).collect()
        } else {
            Vec::new()
        };

        let inj = Win32SendInputInjector;
        for mut rt in drained {
            rt.macro_state.reset(&inj);
            drop(rt);
        }

        // Guaranteed HidHide restore so physical pads NEVER stay stranded hidden!
        if let Ok(mut hh) = self.hidhide.lock() {
            hh.unhide_all();
        }
    }
}

impl Drop for PadForgeEngine {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn notify_devices_changed(
    cb_slot: &Arc<Mutex<Option<DevicesChangedCallback>>>,
    devices: Vec<PhysicalDevice>,
) {
    let cb = cb_slot.lock().ok().and_then(|g| g.clone());
    if let Some(callback) = cb {
        callback(devices);
    }
}

/// Applies side effects of `ReconcileOutcome` outside the `shared` mutex:
/// unplugs disconnected virtual Xbox 360 targets, unhides HidHide paths, scrubs telemetry,
/// and fires `"devices_changed"` when the connected set changed.
fn execute_reconcile_side_effects(
    outcome: ReconcileOutcome,
    hidhide: &Arc<Mutex<HidHideManager>>,
    latest_raw: &Arc<RwLock<HashMap<String, RawGamepadState>>>,
    latest_telemetry: &Arc<RwLock<HashMap<String, LiveTelemetry>>>,
    devices_changed_cb: &Arc<Mutex<Option<DevicesChangedCallback>>>,
    injector: &dyn InputInjector,
) {
    // 1. Unplug any virtual Xbox 360 controllers belonging to unplugged physical gamepads.
    for (_dev_id, mut rt) in outcome.removed_runtimes {
        rt.macro_state.reset(injector);
        drop(rt);
    }

    // 2. Immediately unhide HidHide instance paths for unplugged active devices so they never stay hidden!
    if !outcome.unhide_device_ids.is_empty() {
        if let Ok(mut hh) = hidhide.lock() {
            for dev_id in &outcome.unhide_device_ids {
                hh.unhide_device(dev_id);
            }
        }
    }

    // 3. Remove disconnected devices from live raw & telemetry caches.
    if !outcome.removed_device_ids.is_empty() {
        if let Ok(mut raw_w) = latest_raw.write() {
            for id in &outcome.removed_device_ids {
                raw_w.remove(id);
            }
        }
        if let Ok(mut tel_w) = latest_telemetry.write() {
            for id in &outcome.removed_device_ids {
                tel_w.remove(id);
            }
        }
    }

    // 4. Emit Tauri `"devices_changed"` event with the fresh connected list.
    if outcome.devices_changed {
        notify_devices_changed(devices_changed_cb, outcome.connected_devices);
    }
}

/// Dedicated 1000Hz background loop with 1ms Windows multimedia timer resolution.
#[allow(clippy::too_many_arguments)]
fn run_1000hz_loop(
    mut backend: InputBackend,
    shared: Arc<Mutex<SharedState>>,
    hidhide: Arc<Mutex<HidHideManager>>,
    latest_raw: Arc<RwLock<HashMap<String, RawGamepadState>>>,
    latest_telemetry: Arc<RwLock<HashMap<String, LiveTelemetry>>>,
    devices_changed_cb: Arc<Mutex<Option<DevicesChangedCallback>>>,
    stop_flag: Arc<AtomicBool>,
    rescan_requested: Arc<AtomicBool>,
    start_instant: Instant,
) {
    #[cfg(windows)]
    unsafe {
        windows_sys::Win32::Media::timeBeginPeriod(1);
    }

    let injector = Win32SendInputInjector;
    let mut last_discovery = Instant::now();
    let discovery_interval = Duration::from_millis(700);

    while !stop_flag.load(Ordering::Acquire) {
        let tick_start = Instant::now();
        let now_ms = start_instant.elapsed().as_millis() as u64;

        // 1. Periodic hot-plug device discovery (~700ms) OR immediate rescan upon disconnect/request.
        let force_scan = rescan_requested.swap(false, Ordering::AcqRel);
        if force_scan || last_discovery.elapsed() >= discovery_interval {
            last_discovery = Instant::now();
            let now = Instant::now();

            let mut virtual_slot_changed = false;
            let excluded = {
                if let Ok(mut guard) = shared.lock() {
                    // Refresh any late-arriving ViGEm UserIndex values before scanning.
                    let mut newly_found = Vec::new();
                    for (dev_id, rt) in guard.active_slots.iter_mut() {
                        if let Some(ui) = rt.virtual_pad.refresh_user_index() {
                            newly_found.push((dev_id.clone(), ui));
                        }
                    }
                    for (dev_id, ui) in newly_found {
                        guard.excluded_virtual_xinput_slots.insert(ui);
                        guard.recently_unplugged_virtual_slots.remove(&ui);
                        if let Some(d) = guard.devices.iter_mut().find(|x| x.id == dev_id) {
                            if d.virtual_slot != Some(ui) {
                                d.virtual_slot = Some(ui);
                                virtual_slot_changed = true;
                            }
                        }
                    }

                    // Prune recently-unplugged virtual slots once expired OR once Windows confirms slot is gone.
                    guard
                        .recently_unplugged_virtual_slots
                        .retain(|&slot, &mut until| {
                            now < until && backend.is_xinput_slot_connected(slot)
                        });

                    compute_excluded_xinput_slots(&guard, now)
                } else {
                    HashSet::new()
                }
            };

            let discovered = backend.discover_devices(&excluded);
            let outcome = {
                if let Ok(mut guard) = shared.lock() {
                    let mut out = reconcile_discovered_devices(&mut guard, discovered, now);
                    if virtual_slot_changed {
                        out.devices_changed = true;
                    }
                    Some(out)
                } else {
                    None
                }
            };

            if let Some(outcome) = outcome {
                execute_reconcile_side_effects(
                    outcome,
                    &hidhide,
                    &latest_raw,
                    &latest_telemetry,
                    &devices_changed_cb,
                    &injector,
                );
            }
        }

        // 2. Snapshot device list for polling outside lock.
        let devices_snapshot: Vec<PhysicalDevice> = match shared.lock() {
            Ok(guard) => guard.devices.clone(),
            Err(_) => break,
        };

        // 3. Poll every connected physical gamepad via InputBackend (exclusive to this thread).
        let mut polled_raw: Vec<(PhysicalDevice, RawGamepadState)> =
            Vec::with_capacity(devices_snapshot.len());
        let mut any_disconnected = false;
        for dev in devices_snapshot {
            let raw = backend.poll_device(&dev);
            if !raw.connected {
                any_disconnected = true;
            }
            polled_raw.push((dev, raw));
        }

        // Trigger immediate hotplug disconnect cleanup on the very next millisecond!
        if any_disconnected {
            let now = Instant::now();
            let outside_grace = shared
                .lock()
                .map(|g| {
                    polled_raw.iter().any(|(d, r)| {
                        !r.connected
                            && g.hidhide_grace_until
                                .get(&d.id)
                                .map(|&until| now >= until)
                                .unwrap_or(true)
                    })
                })
                .unwrap_or(true);
            if outside_grace {
                rescan_requested.store(true, Ordering::Release);
            }
        }

        // Publish raw snapshots for calibration / wizard / telemetry consumers.
        if let Ok(mut raw_w) = latest_raw.write() {
            raw_w.clear();
            for (dev, raw) in &polled_raw {
                if raw.connected {
                    raw_w.insert(dev.id.clone(), *raw);
                }
            }
        }

        // 4. Evaluate remap + macros, submit ViGEmBus XUSB reports, and forward rumble.
        let mut telemetry_batch: Vec<(String, LiveTelemetry)> =
            Vec::with_capacity(polled_raw.len());
        let mut rumble_commands: Vec<(PhysicalDevice, u8, u8)> = Vec::new();

        if let Ok(mut guard) = shared.lock() {
            for (dev, raw) in &polled_raw {
                if !raw.connected {
                    continue;
                }

                let profile = dev
                    .active_profile_id
                    .as_deref()
                    .and_then(|pid| guard.profiles.get_profile(pid))
                    .cloned()
                    .unwrap_or_else(crate::profiles::standard_xbox_profile);

                let (effective_raw, _, _) =
                    filter_raw_buttons_for_device(raw, dev.transport, &dev.vid_pid, &profile);

                let (final_report, active_macro_ids, virtual_connected) =
                    if let Some(rt) = guard.active_slots.get_mut(&dev.id) {
                        let macro_out = rt.macro_state.tick(
                            effective_raw,
                            &profile.macros,
                            now_ms,
                            &injector,
                        );
                        let mut remap = evaluate_remap(
                            raw,
                            dev.transport,
                            &dev.vid_pid,
                            &profile,
                            macro_out.suppressed_raw_mask,
                        );
                        macro_out.apply_to_report(&mut remap.report);

                        let _ = rt.virtual_pad.submit_report(remap.report, false);

                        // Forward game rumble feedback to physical XInput controller when enabled,
                        // and immediately zero any active vibration if the user disabled rumble.
                        let pending_rumble = rt.virtual_pad.take_rumble();
                        if !profile.enable_rumble {
                            if rt.last_rumble_sent != (0, 0) {
                                rt.last_rumble_sent = (0, 0);
                                rumble_commands.push((dev.clone(), 0, 0));
                            }
                        } else if let Some((large, small)) = pending_rumble {
                            if rt.last_rumble_sent != (large, small) {
                                rt.last_rumble_sent = (large, small);
                                rumble_commands.push((dev.clone(), large, small));
                            }
                        }

                        (remap.report, macro_out.active_macro_ids, true)
                    } else {
                        // Preview remapped output for Controller Studio even while inactive.
                        let remap =
                            evaluate_remap(raw, dev.transport, &dev.vid_pid, &profile, 0);
                        (remap.report, Vec::new(), false)
                    };

                if let Some(recorder) = guard.recorders.get_mut(&dev.id) {
                    recorder.record_report(&final_report, now_ms);
                }

                let canonical_raw = canonicalize_raw_state(raw, dev.transport, &dev.vid_pid);
                telemetry_batch.push((
                    dev.id.clone(),
                    LiveTelemetry {
                        device_id: dev.id.clone(),
                        raw_buttons: canonical_raw.buttons,
                        raw_lt: canonical_raw.lt,
                        raw_rt: canonical_raw.rt,
                        raw_axes: canonical_raw.axes,
                        raw_pov: canonical_raw.pov,
                        out_buttons: final_report.w_buttons,
                        out_lt: final_report.b_left_trigger,
                        out_rt: final_report.b_right_trigger,
                        out_lx: final_report.s_thumb_lx,
                        out_ly: final_report.s_thumb_ly,
                        out_rx: final_report.s_thumb_rx,
                        out_ry: final_report.s_thumb_ry,
                        virtual_connected,
                        active_macro_ids,
                    },
                ));
            }
        }

        // Send rumble commands outside lock.
        for (dev, large, small) in rumble_commands {
            backend.set_rumble(&dev, large, small);
        }

        // Publish telemetry batch.
        if let Ok(mut tel_w) = latest_telemetry.write() {
            tel_w.clear();
            for (id, t) in telemetry_batch {
                tel_w.insert(id, t);
            }
        }

        // Pace to ~1000Hz (1ms tick).
        let elapsed = tick_start.elapsed();
        if elapsed < Duration::from_micros(900) {
            thread::sleep(Duration::from_millis(1));
        }
    }

    // Zero out rumble on physical XInput slots upon exit.
    if let Ok(guard) = shared.lock() {
        for dev in &guard.devices {
            backend.set_rumble(dev, 0, 0);
        }
    }

    #[cfg(windows)]
    unsafe {
        windows_sys::Win32::Media::timeEndPeriod(1);
    }
}

/// Computes all XInput slots currently belonging to PadForge's virtual ViGEm controllers
/// (both active and recently-unplugged teardown slots).
fn compute_excluded_xinput_slots(state: &SharedState, now: Instant) -> HashSet<u8> {
    let mut excluded = state.excluded_virtual_xinput_slots.clone();
    for (&slot, &until) in &state.recently_unplugged_virtual_slots {
        if now < until {
            excluded.insert(slot);
        }
    }
    excluded
}

/// Reconciles newly discovered physical gamepads against `SharedState`:
/// - Unplugged devices (active OR inactive) are removed immediately (unless within an elevated HidHide devnode-restart grace window).
/// - Active unplugged devices have their virtual Xbox 360 runtime torn down, their virtual XInput slot placed in cooldown exclusion,
///   and their HidHide instance paths queued for immediate unhide.
/// - Newly plugged devices are added with their resolved default/saved profile.
fn reconcile_discovered_devices(
    state: &mut SharedState,
    discovered: Vec<DiscoveredDevice>,
    now: Instant,
) -> ReconcileOutcome {
    let discovered_ids: HashSet<&str> = discovered.iter().map(|d| d.id.as_str()).collect();
    let mut removed_runtimes: Vec<(String, ActiveSlotRuntime)> = Vec::new();
    let mut unhide_device_ids: Vec<String> = Vec::new();
    let mut removed_device_ids: Vec<String> = Vec::new();
    let mut devices_changed = false;

    // 1. Identify and tear down disconnected devices.
    let mut retained_devices: Vec<PhysicalDevice> = Vec::with_capacity(state.devices.len());
    for existing in state.devices.drain(..) {
        if discovered_ids.contains(existing.id.as_str()) {
            retained_devices.push(existing);
            continue;
        }

        // Only keep briefly if an elevated HidHide devnode restart is actively in progress.
        let in_grace = state
            .hidhide_grace_until
            .get(&existing.id)
            .map(|&until| now < until)
            .unwrap_or(false);
        if in_grace {
            retained_devices.push(existing);
            continue;
        }

        // Physically unplugged -> full immediate cleanup!
        devices_changed = true;
        let dev_id = existing.id;
        state.hidhide_grace_until.remove(&dev_id);
        state.recorders.remove(&dev_id);
        removed_device_ids.push(dev_id.clone());

        if let Some(rt) = state.active_slots.remove(&dev_id) {
            if let Some(ui) = rt.virtual_pad.user_index() {
                state.excluded_virtual_xinput_slots.remove(&ui);
                // Protect against Windows XUSB briefly still reporting our unplugging virtual pad.
                state
                    .recently_unplugged_virtual_slots
                    .insert(ui, now + VIRTUAL_UNPLUG_COOLDOWN);
            }
            removed_runtimes.push((dev_id.clone(), rt));
            unhide_device_ids.push(dev_id);
        } else if existing.hid_hidden {
            unhide_device_ids.push(dev_id);
        }
    }
    state.devices = retained_devices;

    // Prune expired HidHide grace timers.
    state.hidhide_grace_until.retain(|_, &mut until| now < until);

    // 2. Update existing connected devices or add newly plugged devices.
    for disc in discovered {
        if let Some(existing) = state.devices.iter_mut().find(|d| d.id == disc.id) {
            // Protect an active physical gamepad's real VID/PID & name from transient generic/virtual mismatches.
            let preserve_active_identity = existing.active_enabled
                && !existing.vid_pid.starts_with("XINPUT_SLOT_")
                && existing.vid_pid != "VID_045E&PID_028E"
                && (disc.vid_pid == "VID_045E&PID_028E"
                    || crate::input::is_generic_device_name(&disc.name));

            if !preserve_active_identity {
                if !existing.connected
                    || existing.vid_pid != disc.vid_pid
                    || existing.name != disc.name
                    || existing.slot_or_index != disc.slot_or_index
                {
                    devices_changed = true;
                }
                existing.vid_pid = disc.vid_pid;
                existing.name = disc.name;
                if !disc.instance_ids.is_empty() {
                    existing.instance_ids = disc.instance_ids;
                }
            } else if !existing.connected || existing.slot_or_index != disc.slot_or_index {
                devices_changed = true;
            }
            existing.connected = true;
            existing.slot_or_index = disc.slot_or_index;
        } else {
            let profile_id = state.profiles.resolve_profile_id_for_device(
                &disc.id,
                &disc.vid_pid,
                disc.transport,
            );
            state.devices.push(PhysicalDevice {
                id: disc.id,
                vid_pid: disc.vid_pid,
                name: disc.name,
                transport: disc.transport,
                slot_or_index: disc.slot_or_index,
                connected: true,
                active_enabled: false,
                virtual_slot: None,
                active_profile_id: Some(profile_id),
                instance_ids: disc.instance_ids,
                hid_hidden: false,
                warning_tr: None,
            });
            devices_changed = true;
        }
    }

    // Defense-in-depth: prune any orphaned active_slots whose device_id is no longer in state.devices.
    let present_ids: HashSet<&str> = state.devices.iter().map(|d| d.id.as_str()).collect();
    let orphan_ids: Vec<String> = state
        .active_slots
        .keys()
        .filter(|id| !present_ids.contains(id.as_str()))
        .cloned()
        .collect();
    for orphan_id in orphan_ids {
        if let Some(rt) = state.active_slots.remove(&orphan_id) {
            if let Some(ui) = rt.virtual_pad.user_index() {
                state.excluded_virtual_xinput_slots.remove(&ui);
                state
                    .recently_unplugged_virtual_slots
                    .insert(ui, now + VIRTUAL_UNPLUG_COOLDOWN);
            }
            removed_runtimes.push((orphan_id.clone(), rt));
            unhide_device_ids.push(orphan_id);
        }
    }

    let connected_devices: Vec<PhysicalDevice> = state
        .devices
        .iter()
        .filter(|d| d.connected)
        .cloned()
        .collect();

    ReconcileOutcome {
        removed_runtimes,
        unhide_device_ids,
        removed_device_ids,
        devices_changed,
        connected_devices,
    }
}

/* -------------------------------------------------------------------------- */
/*  Windows Per-User Autostart (HKCU\...\CurrentVersion\Run)                  */
/* -------------------------------------------------------------------------- */

#[cfg(windows)]
const RUN_SUBKEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
#[cfg(windows)]
const AUTOSTART_VALUE_NAME: &str = "PadForge";

#[cfg(windows)]
pub fn get_windows_autostart() -> Result<bool, String> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ,
    };

    let subkey_w: Vec<u16> = RUN_SUBKEY.encode_utf16().chain(Some(0)).collect();
    let val_w: Vec<u16> = AUTOSTART_VALUE_NAME
        .encode_utf16()
        .chain(Some(0))
        .collect();

    unsafe {
        let mut hkey: HKEY = null_mut();
        let open_res = RegOpenKeyExW(
            HKEY_CURRENT_USER,
            subkey_w.as_ptr(),
            0,
            KEY_READ,
            &mut hkey,
        );
        if open_res != ERROR_SUCCESS {
            return Ok(false);
        }
        let mut data_type = 0u32;
        let mut data_len = 0u32;
        let query_res = RegQueryValueExW(
            hkey,
            val_w.as_ptr(),
            null(),
            &mut data_type,
            null_mut(),
            &mut data_len,
        );
        RegCloseKey(hkey);
        Ok(query_res == ERROR_SUCCESS && data_len > 2)
    }
}

#[cfg(windows)]
pub fn set_windows_autostart(enabled: bool) -> Result<bool, String> {
    use std::ptr::null_mut;
    use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegDeleteValueW, RegOpenKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER,
        KEY_SET_VALUE, REG_SZ,
    };

    let subkey_w: Vec<u16> = RUN_SUBKEY.encode_utf16().chain(Some(0)).collect();
    let val_w: Vec<u16> = AUTOSTART_VALUE_NAME
        .encode_utf16()
        .chain(Some(0))
        .collect();

    unsafe {
        let mut hkey: HKEY = null_mut();
        let open_res = RegOpenKeyExW(
            HKEY_CURRENT_USER,
            subkey_w.as_ptr(),
            0,
            KEY_SET_VALUE,
            &mut hkey,
        );
        if open_res != ERROR_SUCCESS {
            return Err(format!(
                "Windows başlangıç kayıt defteri anahtarı açılamadı (hata: {}).",
                open_res
            ));
        }

        let res = if enabled {
            match std::env::current_exe() {
                Ok(exe) => {
                    let cmd = format!("\"{}\"", exe.to_string_lossy());
                    let cmd_w: Vec<u16> = cmd.encode_utf16().chain(Some(0)).collect();
                    let set_res = RegSetValueExW(
                        hkey,
                        val_w.as_ptr(),
                        0,
                        REG_SZ,
                        cmd_w.as_ptr() as *const u8,
                        (cmd_w.len() * 2) as u32,
                    );
                    if set_res == ERROR_SUCCESS {
                        Ok(true)
                    } else {
                        Err(format!(
                            "Otomatik başlatma kaydedilemedi (hata: {}).",
                            set_res
                        ))
                    }
                }
                Err(e) => Err(format!("PadForge yolu alınamadı: {}", e)),
            }
        } else {
            let del_res = RegDeleteValueW(hkey, val_w.as_ptr());
            if del_res == ERROR_SUCCESS || del_res == ERROR_FILE_NOT_FOUND {
                Ok(false)
            } else {
                Err(format!(
                    "Otomatik başlatma kaldırılamadı (hata: {}).",
                    del_res
                ))
            }
        };

        RegCloseKey(hkey);
        res
    }
}

#[cfg(not(windows))]
pub fn get_windows_autostart() -> Result<bool, String> {
    Ok(false)
}

#[cfg(not(windows))]
pub fn set_windows_autostart(enabled: bool) -> Result<bool, String> {
    Ok(enabled)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hidhide::HidHideCommandRunner;
    use crate::protocol::DeviceTransport;
    use crate::sendinput::NoopInjector;
    use crate::vigem::XusbReport;
    use std::path::{Path, PathBuf};

    struct MockVirtualPad {
        slot: Option<u8>,
        unplugged: Arc<AtomicBool>,
    }

    impl VirtualGamepadTarget for MockVirtualPad {
        fn user_index(&self) -> Option<u8> {
            self.slot
        }
        fn refresh_user_index(&mut self) -> Option<u8> {
            self.slot
        }
        fn submit_report(&mut self, _report: XusbReport, _force: bool) -> Result<(), String> {
            Ok(())
        }
        fn take_rumble(&self) -> Option<(u8, u8)> {
            None
        }
    }

    impl Drop for MockVirtualPad {
        fn drop(&mut self) {
            self.unplugged.store(true, Ordering::Release);
        }
    }

    struct MockHidHideRunner {
        calls: Arc<Mutex<Vec<Vec<String>>>>,
    }

    impl HidHideCommandRunner for MockHidHideRunner {
        fn run_cli(&self, _cli_path: &Path, args: &[String]) -> Result<String, String> {
            self.calls.lock().unwrap().push(args.to_vec());
            Ok(String::new())
        }
        fn current_exe_path(&self) -> Result<PathBuf, String> {
            Ok(PathBuf::from(r"C:\Apps\PadForge\PadForge.exe"))
        }
        fn refresh_instances(&self, _instance_ids: &[String]) {}
    }

    fn make_test_shared_state() -> SharedState {
        let tmp = std::env::temp_dir().join(format!(
            "padforge-engine-test-{}.json",
            uuid::Uuid::new_v4()
        ));
        SharedState {
            devices: Vec::new(),
            profiles: ProfileManager::load_from_path(tmp),
            active_slots: HashMap::new(),
            excluded_virtual_xinput_slots: HashSet::new(),
            recently_unplugged_virtual_slots: HashMap::new(),
            hidhide_grace_until: HashMap::new(),
            recorders: HashMap::new(),
        }
    }

    #[test]
    fn unplugged_active_gamepad_unplugs_vigem_unhides_hidhide_and_emits_devices_changed() {
        let mut state = make_test_shared_state();
        let hh_calls = Arc::new(Mutex::new(Vec::new()));
        let hidhide = Arc::new(Mutex::new(HidHideManager::with_runner(
            Some(PathBuf::from(r"C:\HidHide\HidHideCLI.exe")),
            Box::new(MockHidHideRunner {
                calls: Arc::clone(&hh_calls),
            }),
        )));
        let latest_raw = Arc::new(RwLock::new(HashMap::new()));
        let latest_telemetry = Arc::new(RwLock::new(HashMap::new()));
        let emitted: Arc<Mutex<Vec<Vec<PhysicalDevice>>>> = Arc::new(Mutex::new(Vec::new()));
        let emitted_clone = Arc::clone(&emitted);
        let cb: Arc<Mutex<Option<DevicesChangedCallback>>> = Arc::new(Mutex::new(Some(Arc::new(
            move |devs| {
                emitted_clone.lock().unwrap().push(devs);
            },
        ))));

        let instance_path = r"HID\VID_056E&PID_2225&IG_00\7&1A2B3C4D&0&0000".to_string();
        let disc = DiscoveredDevice {
            id: "xinput:0".into(),
            vid_pid: "VID_056E&PID_2225".into(),
            name: "Claw's Tactical Mortal".into(),
            transport: DeviceTransport::XInput,
            slot_or_index: 0,
            instance_ids: vec![instance_path.clone()],
        };

        let t0 = Instant::now();
        // 1. Initial plug-in -> device appears and emits devices_changed
        let out1 = reconcile_discovered_devices(&mut state, vec![disc.clone()], t0);
        assert!(out1.devices_changed);
        assert_eq!(out1.connected_devices.len(), 1);
        execute_reconcile_side_effects(
            out1,
            &hidhide,
            &latest_raw,
            &latest_telemetry,
            &cb,
            &NoopInjector,
        );

        // 2. Simulate activating the gamepad (virtual Xbox 360 on UserIndex 1 + HidHide cloaked)
        let unplugged_flag = Arc::new(AtomicBool::new(false));
        let hide_res = hidhide
            .lock()
            .unwrap()
            .hide_device("xinput:0", &[instance_path.clone()]);
        assert!(hide_res.cloaked);

        state.devices[0].active_enabled = true;
        state.devices[0].virtual_slot = Some(1);
        state.devices[0].hid_hidden = true;
        state.excluded_virtual_xinput_slots.insert(1);
        state.active_slots.insert(
            "xinput:0".into(),
            ActiveSlotRuntime {
                virtual_pad: Box::new(MockVirtualPad {
                    slot: Some(1),
                    unplugged: Arc::clone(&unplugged_flag),
                }),
                macro_state: MacroEngineState::new(),
                fallback_slot: 1,
                last_rumble_sent: (0, 0),
            },
        );
        latest_raw
            .write()
            .unwrap()
            .insert("xinput:0".into(), RawGamepadState { connected: true, ..Default::default() });

        // 3. Physical gamepad is UNPLUGGED (`discovered = vec![]`)!
        let t1 = t0 + Duration::from_millis(50);
        let out2 = reconcile_discovered_devices(&mut state, vec![], t1);

        // Active session removed, connected list immediately empty, virtual slot placed in teardown cooldown!
        assert!(out2.devices_changed);
        assert!(out2.connected_devices.is_empty());
        assert!(state.devices.is_empty());
        assert!(state.active_slots.is_empty());
        assert!(!state.excluded_virtual_xinput_slots.contains(&1));
        assert!(
            compute_excluded_xinput_slots(&state, t1).contains(&1),
            "recently unplugged virtual slot 1 must stay excluded during Windows XUSB teardown"
        );

        execute_reconcile_side_effects(
            out2,
            &hidhide,
            &latest_raw,
            &latest_telemetry,
            &cb,
            &NoopInjector,
        );

        // Virtual Xbox 360 was unplugged via Drop!
        assert!(
            unplugged_flag.load(Ordering::Acquire),
            "virtual Xbox 360 target must be unplugged on physical disconnect"
        );
        // HidHide unhid the physical instance path and turned cloak off!
        assert!(!hidhide.lock().unwrap().is_device_hidden("xinput:0"));
        let calls = hh_calls.lock().unwrap().clone();
        assert!(calls.contains(&vec!["--dev-unhide".to_string(), instance_path]));
        assert_eq!(calls.last().unwrap(), &vec!["--cloak-off".to_string()]);
        // Raw telemetry cache scrubbed!
        assert!(!latest_raw.read().unwrap().contains_key("xinput:0"));
        // devices_changed emitted twice: [1 device] then [0 devices]
        let evs = emitted.lock().unwrap();
        assert_eq!(evs.len(), 2);
        assert_eq!(evs[0].len(), 1);
        assert_eq!(evs[1].len(), 0);
        drop(evs);

        // 4. After cooldown expires, slot 1 is no longer excluded, and replugging works cleanly!
        let t2 = t1 + VIRTUAL_UNPLUG_COOLDOWN + Duration::from_millis(50);
        assert!(!compute_excluded_xinput_slots(&state, t2).contains(&1));
        let out3 = reconcile_discovered_devices(&mut state, vec![disc], t2);
        assert!(out3.devices_changed);
        assert_eq!(out3.connected_devices.len(), 1);
        assert!(!out3.connected_devices[0].active_enabled);
    }

    #[test]
    fn unplugged_inactive_gamepad_disappears_immediately_without_false_events() {
        let mut state = make_test_shared_state();
        let disc = DiscoveredDevice {
            id: "dinput:VID_054C&PID_0CE6:0".into(),
            vid_pid: "VID_054C&PID_0CE6".into(),
            name: "DualSense Wireless Controller".into(),
            transport: DeviceTransport::DirectInput,
            slot_or_index: 0,
            instance_ids: vec![],
        };

        let t0 = Instant::now();
        let out1 = reconcile_discovered_devices(&mut state, vec![disc.clone()], t0);
        assert!(out1.devices_changed);
        assert_eq!(out1.connected_devices.len(), 1);

        // Same device still connected -> no spurious devices_changed event
        let out_same = reconcile_discovered_devices(&mut state, vec![disc], t0 + Duration::from_millis(500));
        assert!(!out_same.devices_changed);
        assert_eq!(out_same.connected_devices.len(), 1);

        // Unplugged -> immediately disappears and triggers devices_changed
        let out2 = reconcile_discovered_devices(&mut state, vec![], t0 + Duration::from_millis(800));
        assert!(out2.devices_changed);
        assert!(out2.connected_devices.is_empty());
        assert!(state.devices.is_empty());
    }
}
