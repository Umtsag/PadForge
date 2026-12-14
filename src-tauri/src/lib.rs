//! PadForge Tauri v2 application entry point, IPC command handlers, and system tray lifecycle.

pub mod calibration;
pub mod engine;
pub mod hidhide;
pub mod input;
pub mod macros;
pub mod profiles;
pub mod protocol;
pub mod remap;
pub mod sendinput;
pub mod vigem;

use engine::{get_windows_autostart, set_windows_autostart, PadForgeEngine};
use protocol::{
    BaselineScanResult, DriverStatus, GamepadProfile, InputBinding, LiveTelemetry,
    MacroRecordResult, PhysicalDevice, WizardStepCaptureResult, WizardTarget, XboxTarget,
};
use std::collections::HashMap;
use std::sync::Arc;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton as TrayMouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, RunEvent, State, WindowEvent};

/* -------------------------------------------------------------------------- */
/*  14 Shared IPC Tauri v2 Commands (matching protocol.rs & src/lib/api.ts)   */
/* -------------------------------------------------------------------------- */

#[tauri::command]
fn list_devices(engine: State<'_, Arc<PadForgeEngine>>) -> Result<Vec<PhysicalDevice>, String> {
    engine.list_devices()
}

#[tauri::command]
async fn toggle_device_active(
    engine: State<'_, Arc<PadForgeEngine>>,
    device_id: String,
    enabled: bool,
) -> Result<PhysicalDevice, String> {
    let eng = Arc::clone(engine.inner());
    tauri::async_runtime::spawn_blocking(move || eng.toggle_device_active(&device_id, enabled))
        .await
        .map_err(|e| format!("Görev yürütme hatası: {}", e))?
}

#[tauri::command]
fn list_profiles(engine: State<'_, Arc<PadForgeEngine>>) -> Result<Vec<GamepadProfile>, String> {
    engine.list_profiles()
}

#[tauri::command]
fn save_profile(
    engine: State<'_, Arc<PadForgeEngine>>,
    profile: GamepadProfile,
) -> Result<GamepadProfile, String> {
    engine.save_profile(profile)
}

#[tauri::command]
fn delete_profile(
    engine: State<'_, Arc<PadForgeEngine>>,
    profile_id: String,
) -> Result<(), String> {
    engine.delete_profile(&profile_id)
}

#[tauri::command]
fn select_device_profile(
    engine: State<'_, Arc<PadForgeEngine>>,
    device_id: String,
    profile_id: String,
) -> Result<PhysicalDevice, String> {
    engine.select_device_profile(&device_id, &profile_id)
}

#[tauri::command]
async fn run_baseline_scan(
    engine: State<'_, Arc<PadForgeEngine>>,
    device_id: String,
    duration_ms: Option<u32>,
) -> Result<BaselineScanResult, String> {
    let eng = Arc::clone(engine.inner());
    tauri::async_runtime::spawn_blocking(move || eng.run_baseline_scan(&device_id, duration_ms))
        .await
        .map_err(|e| format!("Tarama görevi hatası: {}", e))?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn capture_wizard_step(
    engine: State<'_, Arc<PadForgeEngine>>,
    device_id: String,
    target: WizardTarget,
    timeout_ms: Option<u32>,
    ignored_buttons_mask: Option<u32>,
    ignore_raw_lt: Option<bool>,
    ignore_raw_rt: Option<bool>,
    existing_bindings: Option<HashMap<XboxTarget, InputBinding>>,
) -> Result<WizardStepCaptureResult, String> {
    let eng = Arc::clone(engine.inner());
    tauri::async_runtime::spawn_blocking(move || {
        eng.capture_wizard_step(
            &device_id,
            &target,
            timeout_ms,
            ignored_buttons_mask,
            ignore_raw_lt,
            ignore_raw_rt,
            existing_bindings.as_ref(),
        )
    })
    .await
    .map_err(|e| format!("Sihirbaz yakalama görevi hatası: {}", e))?
}

#[tauri::command]
fn get_live_telemetry(
    engine: State<'_, Arc<PadForgeEngine>>,
    device_id: Option<String>,
) -> Result<Vec<LiveTelemetry>, String> {
    engine.get_live_telemetry(device_id.as_deref())
}

#[tauri::command]
fn start_macro_record(
    engine: State<'_, Arc<PadForgeEngine>>,
    device_id: String,
) -> Result<(), String> {
    engine.start_macro_record(&device_id)
}

#[tauri::command]
fn stop_macro_record(
    engine: State<'_, Arc<PadForgeEngine>>,
    device_id: String,
) -> Result<MacroRecordResult, String> {
    engine.stop_macro_record(&device_id)
}

#[tauri::command]
fn get_driver_status(engine: State<'_, Arc<PadForgeEngine>>) -> Result<DriverStatus, String> {
    engine.get_driver_status()
}

#[tauri::command]
fn set_autostart(enabled: bool) -> Result<bool, String> {
    set_windows_autostart(enabled)
}

#[tauri::command]
fn get_autostart() -> Result<bool, String> {
    get_windows_autostart()
}

/* -------------------------------------------------------------------------- */
/*  Tauri App Builder, System Tray, Minimize-to-Tray & Guaranteed Cleanup     */
/* -------------------------------------------------------------------------- */

fn restore_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let engine = PadForgeEngine::start();
    let engine_for_exit = Arc::clone(&engine);

    let app = tauri::Builder::default()
        .manage(engine)
        .setup(|app| {
            // Wire hotplug "devices_changed" Tauri event emission into the 1000Hz engine.
            if let Some(eng) = app.try_state::<Arc<PadForgeEngine>>() {
                let emit_handle = app.handle().clone();
                eng.set_devices_changed_callback(move |devices| {
                    let _ = emit_handle.emit("devices_changed", &devices);
                });
            }

            let show_item =
                MenuItem::with_id(app, "show", "PadForge'u Göster", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(
                app,
                "quit",
                "Çıkış (Gamepadleri Geri Yükle)",
                true,
                None::<&str>,
            )?;
            let menu = Menu::with_items(app, &[&show_item, &quit_item])?;

            let mut tray_builder = TrayIconBuilder::with_id("padforge-tray")
                .menu(&menu)
                .tooltip("PadForge — 1000Hz Gamepad Stüdyosu")
                .show_menu_on_left_click(false)
                .on_menu_event(|app_handle, event| match event.id.as_ref() {
                    "show" => restore_main_window(app_handle),
                    "quit" => {
                        if let Some(eng) = app_handle.try_state::<Arc<PadForgeEngine>>() {
                            eng.shutdown();
                        }
                        app_handle.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: TrayMouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        restore_main_window(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }

            let _tray = tray_builder.build(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            // Minimize to system tray instead of killing active virtual Xbox 360 pads.
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            list_devices,
            toggle_device_active,
            list_profiles,
            save_profile,
            delete_profile,
            select_device_profile,
            run_baseline_scan,
            capture_wizard_step,
            get_live_telemetry,
            start_macro_record,
            stop_macro_record,
            get_driver_status,
            set_autostart,
            get_autostart,
        ])
        .build(tauri::generate_context!())
        .expect("PadForge Tauri uygulaması başlatılamadı");

    app.run(move |_app_handle, event| {
        if let RunEvent::Exit = event {
            // Guaranteed final cleanup: unplugs all ViGEm virtual Xbox 360 pads
            // and unhides all physical gamepads in HidHide!
            engine_for_exit.shutdown();
        }
    });
}
