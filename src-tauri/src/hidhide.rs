//! Zero-friction automatic HidHide management for PadForge.
//!
//! Responsibilities:
//! - Locate `HidHideCLI.exe` automatically on Windows.
//! - Whitelist `PadForge.exe` (`--inv-off`, `--app-reg`) so PadForge keeps reading hidden pads.
//! - Hide both `HID\...` and `USB\...` instance paths when a gamepad is toggled ON (`--dev-hide`, `--cloak-on`).
//! - Automatically unhide every instance path we hid when toggled OFF, on shutdown, or on `Drop`
//!   so physical gamepads are NEVER left stranded hidden.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Command;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Status snapshot of HidHide installation and cloaking state.
#[derive(Debug, Clone)]
pub struct HidHideInfo {
    pub installed: bool,
    pub cli_path: Option<String>,
    pub active_cloaks: usize,
    pub is_elevated: bool,
}

/// Result of a hide/unhide operation.
#[derive(Debug, Clone)]
pub struct HidHideActionResult {
    pub cloaked: bool,
    pub warning_tr: Option<String>,
}

/// Abstraction over invoking `HidHideCLI.exe` so lifecycle logic is 100% unit-testable.
pub trait HidHideCommandRunner: Send + Sync {
    fn run_cli(&self, cli_path: &Path, args: &[String]) -> Result<String, String>;
    fn current_exe_path(&self) -> Result<PathBuf, String>;
    fn refresh_instances(&self, instance_ids: &[String]);
}

/// Real Windows `HidHideCLI.exe` runner.
pub struct SystemHidHideRunner;

impl HidHideCommandRunner for SystemHidHideRunner {
    fn run_cli(&self, cli_path: &Path, args: &[String]) -> Result<String, String> {
        let mut cmd = Command::new(cli_path);
        cmd.args(args);
        #[cfg(windows)]
        {
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let output = cmd
            .output()
            .map_err(|e| format!("HidHideCLI çalıştırılamadı: {}", e))?;

        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();

        if output.status.success() {
            Ok(stdout)
        } else {
            let detail = if !stderr.is_empty() {
                stderr
            } else if !stdout.is_empty() {
                stdout
            } else {
                format!("çıkış kodu: {:?}", output.status.code())
            };
            Err(format!("HidHideCLI hatası ({:?}): {}", args, detail))
        }
    }

    fn current_exe_path(&self) -> Result<PathBuf, String> {
        std::env::current_exe().map_err(|e| format!("PadForge exe yolu alınamadı: {}", e))
    }

    fn refresh_instances(&self, instance_ids: &[String]) {
        // Device cycling requires elevation; skip gracefully if non-admin.
        if !is_process_elevated() {
            return;
        }
        #[cfg(windows)]
        {
            for id in instance_ids {
                // Only cycle HID\ nodes (cycling USB\ hubs can disconnect sibling devices briefly).
                if id.to_ascii_uppercase().starts_with("HID\\") {
                    let _ = restart_devnode_windows(id);
                }
            }
        }
        #[cfg(not(windows))]
        {
            let _ = instance_ids;
        }
    }
}

/// Manages HidHide cloaking state and guarantees automatic cleanup on deactivate and `Drop`.
pub struct HidHideManager {
    cli_path: Option<PathBuf>,
    runner: Box<dyn HidHideCommandRunner>,
    /// Tracks exact instance IDs hidden by PadForge per `device_id`.
    hidden_by_device: HashMap<String, Vec<String>>,
    /// True if PadForge enabled `--cloak-on` during this session.
    cloak_enabled_by_us: bool,
    /// True once `--inv-off` and `--app-reg` succeeded for the current executable.
    app_whitelisted: bool,
}

impl HidHideManager {
    /// Creates a manager using auto-discovered `HidHideCLI.exe` on Windows.
    pub fn new() -> Self {
        Self {
            cli_path: detect_hidhide_cli(),
            runner: Box::new(SystemHidHideRunner),
            hidden_by_device: HashMap::new(),
            cloak_enabled_by_us: false,
            app_whitelisted: false,
        }
    }

    /// Creates a manager with an injected CLI path and command runner (used in unit tests).
    #[cfg(test)]
    pub fn with_runner(cli_path: Option<PathBuf>, runner: Box<dyn HidHideCommandRunner>) -> Self {
        Self {
            cli_path,
            runner,
            hidden_by_device: HashMap::new(),
            cloak_enabled_by_us: false,
            app_whitelisted: false,
        }
    }

    /// Re-checks `HidHideCLI.exe` availability if it was not found initially.
    pub fn refresh_detection(&mut self) {
        if self.cli_path.is_none() {
            self.cli_path = detect_hidhide_cli();
        }
    }

    /// Returns current HidHide status for the UI driver badge.
    pub fn status(&self) -> HidHideInfo {
        HidHideInfo {
            installed: self.cli_path.is_some(),
            cli_path: self
                .cli_path
                .as_ref()
                .map(|p| p.to_string_lossy().to_string()),
            active_cloaks: self.hidden_by_device.len(),
            is_elevated: is_process_elevated(),
        }
    }

    /// Returns true if PadForge is currently hiding the specified `device_id`.
    pub fn is_device_hidden(&self, device_id: &str) -> bool {
        self.hidden_by_device
            .get(device_id)
            .map(|v| !v.is_empty())
            .unwrap_or(false)
    }

    /// Whitelists PadForge and hides all `HID\` and `USB\` instance paths for `device_id`.
    ///
    /// Handles missing HidHide or non-admin limitations gracefully without crashing the virtual pad.
    pub fn hide_device(&mut self, device_id: &str, instance_ids: &[String]) -> HidHideActionResult {
        self.refresh_detection();
        let cli = match &self.cli_path {
            Some(p) => p.clone(),
            None => {
                return HidHideActionResult {
                    cloaked: false,
                    warning_tr: Some(
                        "HidHide yüklü değil — çift giriş önleme devre dışı (sanal Xbox 360 yine de çalışır)."
                            .to_string(),
                    ),
                };
            }
        };

        let cleaned_ids = normalize_instance_ids(instance_ids);
        if cleaned_ids.is_empty() {
            return HidHideActionResult {
                cloaked: false,
                warning_tr: Some(
                    "Bu gamepad için gizlenecek HID/USB örnek yolu bulunamadı.".to_string(),
                ),
            };
        }

        // 1. Register PadForge.exe in HidHide whitelist (--inv-off, --app-reg)
        if !self.app_whitelisted {
            if let Err(err) = self
                .runner
                .run_cli(&cli, &[String::from("--inv-off")])
            {
                return HidHideActionResult {
                    cloaked: false,
                    warning_tr: Some(format!(
                        "HidHide yapılandırılamadı (yönetici izni gerekebilir): {}",
                        err
                    )),
                };
            }

            let exe_path = match self.runner.current_exe_path() {
                Ok(p) => p,
                Err(err) => {
                    return HidHideActionResult {
                        cloaked: false,
                        warning_tr: Some(format!(
                            "HidHide beyaz liste kaydı yapılamadı: {}",
                            err
                        )),
                    };
                }
            };
            let exe_str = exe_path.to_string_lossy().to_string();
            if let Err(err) = self
                .runner
                .run_cli(&cli, &[String::from("--app-reg"), exe_str])
            {
                // Ignore only if HidHide reports the executable is already whitelisted;
                // otherwise abort before hiding/cloaking so PadForge never cloaks itself!
                if !err.to_ascii_lowercase().contains("already") {
                    return HidHideActionResult {
                        cloaked: false,
                        warning_tr: Some(format!(
                            "PadForge HidHide beyaz listesine eklenemedi (gizleme iptal edildi): {}",
                            err
                        )),
                    };
                }
            }
            self.app_whitelisted = true;
        }

        // 2. Hide both HID\ and USB\ instance paths for this gamepad.
        let mut hidden_now: Vec<String> = Vec::new();
        let mut last_err: Option<String> = None;

        for inst in &cleaned_ids {
            match self
                .runner
                .run_cli(&cli, &[String::from("--dev-hide"), inst.clone()])
            {
                Ok(_) => hidden_now.push(inst.clone()),
                Err(e) => {
                    // HidHideCLI returns non-zero if a path is already hidden; still track if needed.
                    if e.to_ascii_lowercase().contains("already") {
                        hidden_now.push(inst.clone());
                    } else {
                        last_err = Some(e);
                    }
                }
            }
        }

        if hidden_now.is_empty() {
            return HidHideActionResult {
                cloaked: false,
                warning_tr: Some(last_err.unwrap_or_else(|| {
                    "HidHide aygıt gizleme işlemi başarısız oldu.".to_string()
                })),
            };
        }

        // 3. Turn HidHide cloak ON.
        if let Err(e) = self
            .runner
            .run_cli(&cli, &[String::from("--cloak-on")])
        {
            // Rollback paths we just hid so nothing is left half-configured.
            for inst in &hidden_now {
                let _ = self
                    .runner
                    .run_cli(&cli, &[String::from("--dev-unhide"), inst.clone()]);
            }
            return HidHideActionResult {
                cloaked: false,
                warning_tr: Some(format!("HidHide gizleme etkinleştirilemedi: {}", e)),
            };
        }

        self.cloak_enabled_by_us = true;
        self.hidden_by_device
            .insert(device_id.to_string(), hidden_now.clone());

        // 4. Refresh HID devnodes if process is elevated (no-op otherwise).
        self.runner.refresh_instances(&hidden_now);

        HidHideActionResult {
            cloaked: true,
            warning_tr: None,
        }
    }

    /// Unhides all instance paths that PadForge hid for `device_id`.
    /// Immediately restores the physical gamepad to factory default visibility.
    pub fn unhide_device(&mut self, device_id: &str) {
        let Some(paths) = self.hidden_by_device.remove(device_id) else {
            return;
        };

        let Some(cli) = self.cli_path.clone() else {
            return;
        };

        // Never unhide a path still actively claimed by another enabled gamepad.
        let still_needed: HashSet<&str> = self
            .hidden_by_device
            .values()
            .flat_map(|v| v.iter().map(|s| s.as_str()))
            .collect();

        let mut unhidden_paths = Vec::new();
        for inst in paths {
            if !still_needed.contains(inst.as_str()) {
                let _ = self
                    .runner
                    .run_cli(&cli, &[String::from("--dev-unhide"), inst.clone()]);
                unhidden_paths.push(inst);
            }
        }

        if self.hidden_by_device.is_empty() && self.cloak_enabled_by_us {
            let _ = self
                .runner
                .run_cli(&cli, &[String::from("--cloak-off")]);
            self.cloak_enabled_by_us = false;
        }

        if !unhidden_paths.is_empty() {
            self.runner.refresh_instances(&unhidden_paths);
        }
    }

    /// Unhides EVERY device instance path that PadForge hid during this session.
    /// Called on clean application exit and automatically from `Drop`.
    pub fn unhide_all(&mut self) {
        if self.hidden_by_device.is_empty() && !self.cloak_enabled_by_us {
            return;
        }

        let all_ids: Vec<String> = self.hidden_by_device.keys().cloned().collect();
        for dev_id in all_ids {
            self.unhide_device(&dev_id);
        }

        // Defense-in-depth: ensure cloak-off if we turned it on.
        if self.cloak_enabled_by_us {
            if let Some(cli) = self.cli_path.clone() {
                let _ = self
                    .runner
                    .run_cli(&cli, &[String::from("--cloak-off")]);
            }
            self.cloak_enabled_by_us = false;
        }
    }
}

impl Default for HidHideManager {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for HidHideManager {
    fn drop(&mut self) {
        self.unhide_all();
    }
}

/// Deduplicates and normalizes `HID\` and `USB\` instance IDs (ignoring empty strings).
fn normalize_instance_ids(instance_ids: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in instance_ids {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let key = trimmed.to_ascii_uppercase();
        if seen.insert(key) {
            out.push(trimmed.to_string());
        }
    }
    out
}

/// Searches standard Nefarius installation directories and `PATH` for `HidHideCLI.exe`.
pub fn detect_hidhide_cli() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = vec![
        PathBuf::from(r"C:\Program Files\Nefarius Software Solutions\HidHide\x64\HidHideCLI.exe"),
        PathBuf::from(r"C:\Program Files\Nefarius Software Solutions\HidHide\HidHideCLI.exe"),
        PathBuf::from(
            r"C:\Program Files (x86)\Nefarius Software Solutions\HidHide\x64\HidHideCLI.exe",
        ),
    ];

    if let Ok(pf) = std::env::var("ProgramFiles") {
        candidates.push(
            PathBuf::from(&pf)
                .join("Nefarius Software Solutions")
                .join("HidHide")
                .join("x64")
                .join("HidHideCLI.exe"),
        );
    }

    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            candidates.push(dir.join("HidHideCLI.exe"));
        }
    }

    candidates.into_iter().find(|p| p.is_file())
}

/// Checks whether the current Windows process holds an elevated Administrator token.
#[cfg(windows)]
pub fn is_process_elevated() -> bool {
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::ptr::null_mut;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::Security::{
        GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    unsafe {
        let mut token: HANDLE = null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return false;
        }
        let mut elevation = TOKEN_ELEVATION { TokenIsElevated: 0 };
        let mut ret_len: u32 = 0;
        let ok = GetTokenInformation(
            token,
            TokenElevation,
            &mut elevation as *mut _ as *mut c_void,
            size_of::<TOKEN_ELEVATION>() as u32,
            &mut ret_len,
        );
        CloseHandle(token);
        ok != 0 && elevation.TokenIsElevated != 0
    }
}

#[cfg(not(windows))]
pub fn is_process_elevated() -> bool {
    false
}

/// Triggers a soft PnP property-change restart on a single HID device instance when elevated,
/// allowing HidHide cloaking changes to take effect immediately.
#[cfg(windows)]
fn restart_devnode_windows(instance_id: &str) -> Result<(), String> {
    use std::mem::{size_of, zeroed};
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Devices::DeviceAndDriverInstallation::{
        SetupDiCallClassInstaller, SetupDiCreateDeviceInfoList, SetupDiDestroyDeviceInfoList,
        SetupDiOpenDeviceInfoW, SetupDiSetClassInstallParamsW, DICS_FLAG_GLOBAL, DICS_PROPCHANGE,
        DIF_PROPERTYCHANGE, SP_CLASSINSTALL_HEADER, SP_DEVINFO_DATA, SP_PROPCHANGE_PARAMS,
    };
    use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;

    let wide: Vec<u16> = instance_id.encode_utf16().chain(Some(0)).collect();
    unsafe {
        let dev_info = SetupDiCreateDeviceInfoList(null(), null_mut());
        if dev_info == INVALID_HANDLE_VALUE as isize {
            return Err("SetupDiCreateDeviceInfoList başarısız.".into());
        }

        let mut dev_data: SP_DEVINFO_DATA = zeroed();
        dev_data.cbSize = size_of::<SP_DEVINFO_DATA>() as u32;

        let opened = SetupDiOpenDeviceInfoW(dev_info, wide.as_ptr(), null_mut(), 0, &mut dev_data);
        if opened == 0 {
            SetupDiDestroyDeviceInfoList(dev_info);
            return Err("SetupDiOpenDeviceInfoW başarısız.".into());
        }

        let params = SP_PROPCHANGE_PARAMS {
            ClassInstallHeader: SP_CLASSINSTALL_HEADER {
                cbSize: size_of::<SP_CLASSINSTALL_HEADER>() as u32,
                InstallFunction: DIF_PROPERTYCHANGE,
            },
            StateChange: DICS_PROPCHANGE,
            Scope: DICS_FLAG_GLOBAL,
            HwProfile: 0,
        };

        let set_ok = SetupDiSetClassInstallParamsW(
            dev_info,
            &dev_data,
            &params.ClassInstallHeader,
            size_of::<SP_PROPCHANGE_PARAMS>() as u32,
        );
        if set_ok != 0 {
            let _ = SetupDiCallClassInstaller(DIF_PROPERTYCHANGE, dev_info, &dev_data);
        }

        SetupDiDestroyDeviceInfoList(dev_info);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    struct MockRunner {
        calls: Arc<Mutex<Vec<Vec<String>>>>,
    }

    impl HidHideCommandRunner for MockRunner {
        fn run_cli(&self, _cli_path: &Path, args: &[String]) -> Result<String, String> {
            self.calls.lock().unwrap().push(args.to_vec());
            Ok(String::new())
        }

        fn current_exe_path(&self) -> Result<PathBuf, String> {
            Ok(PathBuf::from(r"C:\Apps\PadForge\PadForge.exe"))
        }

        fn refresh_instances(&self, _instance_ids: &[String]) {}
    }

    #[test]
    fn hide_and_unhide_registers_app_hides_hid_and_usb_and_restores_cleanly() {
        let calls = Arc::new(Mutex::new(Vec::new()));
        let mut mgr = HidHideManager::with_runner(
            Some(PathBuf::from(r"C:\HidHide\HidHideCLI.exe")),
            Box::new(MockRunner {
                calls: Arc::clone(&calls),
            }),
        );

        let instances = vec![
            r"HID\VID_056E&PID_2225&IG_00\7&1A2B3C4D&0&0000".to_string(),
            r"USB\VID_056E&PID_2225\6&12345678&0&1".to_string(),
        ];

        let res = mgr.hide_device("xinput:0", &instances);
        assert!(res.cloaked);
        assert!(res.warning_tr.is_none());
        assert!(mgr.is_device_hidden("xinput:0"));

        mgr.unhide_device("xinput:0");
        assert!(!mgr.is_device_hidden("xinput:0"));

        let recorded = calls.lock().unwrap().clone();
        assert_eq!(
            recorded,
            vec![
                vec!["--inv-off"],
                vec!["--app-reg", r"C:\Apps\PadForge\PadForge.exe"],
                vec![
                    "--dev-hide",
                    r"HID\VID_056E&PID_2225&IG_00\7&1A2B3C4D&0&0000"
                ],
                vec!["--dev-hide", r"USB\VID_056E&PID_2225\6&12345678&0&1"],
                vec!["--cloak-on"],
                vec![
                    "--dev-unhide",
                    r"HID\VID_056E&PID_2225&IG_00\7&1A2B3C4D&0&0000"
                ],
                vec!["--dev-unhide", r"USB\VID_056E&PID_2225\6&12345678&0&1"],
                vec!["--cloak-off"],
            ]
        );
    }

    #[test]
    fn drop_automatically_unhides_all_active_devices() {
        let calls = Arc::new(Mutex::new(Vec::new()));
        {
            let mut mgr = HidHideManager::with_runner(
                Some(PathBuf::from(r"C:\HidHide\HidHideCLI.exe")),
                Box::new(MockRunner {
                    calls: Arc::clone(&calls),
                }),
            );
            let res = mgr.hide_device("xinput:0", &[r"HID\VID_056E&PID_2225\001".to_string()]);
            assert!(res.cloaked);
            // Manager drops here WITHOUT explicit unhide_device call!
        }

        let recorded = calls.lock().unwrap().clone();
        assert!(recorded.contains(&vec![
            "--dev-unhide".to_string(),
            r"HID\VID_056E&PID_2225\001".to_string()
        ]));
        assert_eq!(recorded.last().unwrap(), &vec!["--cloak-off".to_string()]);
    }

    #[test]
    fn app_reg_failure_aborts_before_hiding_or_cloaking() {
        struct FailingAppRegRunner {
            calls: Arc<Mutex<Vec<Vec<String>>>>,
        }
        impl HidHideCommandRunner for FailingAppRegRunner {
            fn run_cli(&self, _cli_path: &Path, args: &[String]) -> Result<String, String> {
                self.calls.lock().unwrap().push(args.to_vec());
                if args.first().map(String::as_str) == Some("--app-reg") {
                    return Err("access denied".to_string());
                }
                Ok(String::new())
            }
            fn current_exe_path(&self) -> Result<PathBuf, String> {
                Ok(PathBuf::from(r"C:\Apps\PadForge\PadForge.exe"))
            }
            fn refresh_instances(&self, _instance_ids: &[String]) {}
        }

        let calls = Arc::new(Mutex::new(Vec::new()));
        let mut mgr = HidHideManager::with_runner(
            Some(PathBuf::from(r"C:\HidHide\HidHideCLI.exe")),
            Box::new(FailingAppRegRunner {
                calls: Arc::clone(&calls),
            }),
        );

        let res = mgr.hide_device("xinput:0", &[r"HID\VID_056E&PID_2225\001".to_string()]);
        assert!(!res.cloaked);
        assert!(res.warning_tr.is_some());
        assert!(!mgr.is_device_hidden("xinput:0"));

        let recorded = calls.lock().unwrap().clone();
        assert!(!recorded.iter().any(|c| c[0] == "--dev-hide"));
        assert!(!recorded.iter().any(|c| c[0] == "--cloak-on"));
    }
}
