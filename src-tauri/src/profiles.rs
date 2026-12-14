//! Per-gamepad profile persistence (`%APPDATA%\PadForge\profiles.json`) and built-in templates.
//!
//! Manual profile switching only (no active-window polling).

use crate::protocol::{
    buttons, AxesProfile, DeviceTransport, GamepadProfile, InputBinding, XboxTarget,
};
use crate::remap::ALL_XBOX_TARGETS;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

/// On-disk JSON store format saved to `%APPDATA%\PadForge\profiles.json`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ProfileStoreData {
    pub profiles: Vec<GamepadProfile>,
    /// Remembers which profile ID the user manually selected for each `device_id` (or VID/PID).
    #[serde(default)]
    pub device_profiles: HashMap<String, String>,
}

/// Builds a default bindings map where all 17 Xbox 360 targets pass through (`InputBinding::Default`).
pub fn default_bindings_map() -> HashMap<XboxTarget, InputBinding> {
    let mut map = HashMap::with_capacity(ALL_XBOX_TARGETS.len());
    for &target in &ALL_XBOX_TARGETS {
        map.insert(target, InputBinding::Default);
    }
    map
}

/// Built-in Claw's Tactical Mortal fix template (`VID_056E&PID_2225`):
/// ignores broken/stuck LT & RT (255) and maps L3+LB -> LT and L3+RB -> RT with source suppression.
pub fn claws_tactical_mortal_profile() -> GamepadProfile {
    let mut bindings = default_bindings_map();
    bindings.insert(
        XboxTarget::LT,
        InputBinding::Combo {
            primary_mask: buttons::LEFT_THUMB,
            secondary_mask: buttons::LEFT_SHOULDER,
            suppress_sources: true,
        },
    );
    bindings.insert(
        XboxTarget::RT,
        InputBinding::Combo {
            primary_mask: buttons::LEFT_THUMB,
            secondary_mask: buttons::RIGHT_SHOULDER,
            suppress_sources: true,
        },
    );

    GamepadProfile {
        id: "profile-claws-fix".to_string(),
        name: "Claw's Tactical Mortal (Tetik Düzeltme)".to_string(),
        device_vid_pid: Some("VID_056E&PID_2225".to_string()),
        enable_rumble: true,
        ignored_buttons_mask: 0,
        ignore_raw_lt: true,
        ignore_raw_rt: true,
        bindings,
        axes: AxesProfile::default(),
        macros: Vec::new(),
    }
}

/// Clean default Xbox 360 passthrough template.
pub fn standard_xbox_profile() -> GamepadProfile {
    GamepadProfile {
        id: "profile-standard-xbox".to_string(),
        name: "Standart Xbox 360".to_string(),
        device_vid_pid: None,
        enable_rumble: true,
        ignored_buttons_mask: 0,
        ignore_raw_lt: false,
        ignore_raw_rt: false,
        bindings: default_bindings_map(),
        axes: AxesProfile::default(),
        macros: Vec::new(),
    }
}

/// Clean universal DirectInput / Generic USB HID -> Xbox 360 template.
pub fn universal_directinput_profile() -> GamepadProfile {
    GamepadProfile {
        id: "profile-dinput-universal".to_string(),
        name: "Evrensel DirectInput → Xbox 360".to_string(),
        device_vid_pid: None,
        enable_rumble: false,
        ignored_buttons_mask: 0,
        ignore_raw_lt: false,
        ignore_raw_rt: false,
        bindings: default_bindings_map(),
        axes: AxesProfile::default(),
        macros: Vec::new(),
    }
}

/// Returns the default `%APPDATA%\PadForge\profiles.json` file path.
pub fn default_profiles_path() -> PathBuf {
    if let Ok(appdata) = std::env::var("APPDATA") {
        PathBuf::from(appdata).join("PadForge").join("profiles.json")
    } else {
        PathBuf::from("PadForge").join("profiles.json")
    }
}

/// Manages profiles in memory and persists changes atomically to disk.
#[derive(Debug, Clone)]
pub struct ProfileManager {
    path: PathBuf,
    data: ProfileStoreData,
}

impl ProfileManager {
    /// Loads `%APPDATA%\PadForge\profiles.json`, seeding smart built-in templates on first run.
    pub fn load_default() -> Self {
        Self::load_from_path(default_profiles_path())
    }

    /// Loads profiles from a custom path (used by `load_default` and unit tests).
    pub fn load_from_path(path: PathBuf) -> Self {
        let mut data = match fs::read_to_string(&path) {
            Ok(raw) => parse_store_json(&raw).unwrap_or_else(seed_default_store),
            Err(_) => seed_default_store(),
        };

        if data.profiles.is_empty() {
            data = seed_default_store();
        }

        let mgr = Self { path, data };
        // Ensure initial file is created if missing so user can inspect/backup it cleanly.
        if !mgr.path.exists() {
            let _ = mgr.persist();
        }
        mgr
    }

    pub fn list_profiles(&self) -> Vec<GamepadProfile> {
        self.data.profiles.clone()
    }

    pub fn get_profile(&self, profile_id: &str) -> Option<&GamepadProfile> {
        self.data.profiles.iter().find(|p| p.id == profile_id)
    }

    /// Inserts or updates a profile and writes `profiles.json`.
    pub fn save_profile(&mut self, mut profile: GamepadProfile) -> Result<GamepadProfile, String> {
        if profile.id.trim().is_empty() {
            profile.id = format!("profile-{}", uuid::Uuid::new_v4());
        }
        if profile.name.trim().is_empty() {
            profile.name = "Adsız Profil".to_string();
        }

        if let Some(existing) = self.data.profiles.iter_mut().find(|p| p.id == profile.id) {
            *existing = profile.clone();
        } else {
            self.data.profiles.push(profile.clone());
        }

        self.persist()?;
        Ok(profile)
    }

    /// Deletes a profile by ID (preserving at least one fallback profile).
    pub fn delete_profile(&mut self, profile_id: &str) -> Result<(), String> {
        if self.data.profiles.len() <= 1 {
            return Err("En az bir profil bulunmalıdır — son profil silinemez.".to_string());
        }

        let before = self.data.profiles.len();
        self.data.profiles.retain(|p| p.id != profile_id);
        if self.data.profiles.len() == before {
            return Err("Silinecek profil bulunamadı.".to_string());
        }

        let fallback_id = self.data.profiles[0].id.clone();
        for assigned in self.data.device_profiles.values_mut() {
            if assigned == profile_id {
                *assigned = fallback_id.clone();
            }
        }

        self.persist()
    }

    /// Manually assigns a profile to a specific gamepad and persists the assignment.
    pub fn assign_device_profile(
        &mut self,
        device_id: &str,
        profile_id: &str,
    ) -> Result<(), String> {
        if self.get_profile(profile_id).is_none() {
            return Err("Seçilen profil bulunamadı.".to_string());
        }
        self.data
            .device_profiles
            .insert(device_id.to_string(), profile_id.to_string());
        self.persist()
    }

    /// Resolves the active profile ID for a gamepad:
    /// 1. User's previously saved manual selection for `device_id`
    /// 2. Exact `device_vid_pid` match (e.g. Claw's Tactical Mortal `VID_056E&PID_2225`)
    /// 3. Transport-appropriate built-in template (DirectInput vs Standard Xbox 360)
    /// 4. First available profile
    pub fn resolve_profile_id_for_device(
        &self,
        device_id: &str,
        vid_pid: &str,
        transport: DeviceTransport,
    ) -> String {
        if let Some(saved_id) = self.data.device_profiles.get(device_id) {
            if self.get_profile(saved_id).is_some() {
                return saved_id.clone();
            }
        }

        let vp_upper = vid_pid.to_ascii_uppercase();
        if let Some(matched) = self.data.profiles.iter().find(|p| {
            p.device_vid_pid
                .as_deref()
                .map(|v| v.eq_ignore_ascii_case(&vp_upper))
                .unwrap_or(false)
        }) {
            return matched.id.clone();
        }

        if matches!(transport, DeviceTransport::DirectInput | DeviceTransport::Hid) {
            if let Some(di) = self.get_profile("profile-dinput-universal") {
                return di.id.clone();
            }
        }

        if let Some(std_xbox) = self.get_profile("profile-standard-xbox") {
            return std_xbox.id.clone();
        }

        self.data.profiles[0].id.clone()
    }

    /// Writes `profiles.json` cleanly via temp-file swap.
    pub fn persist(&self) -> Result<(), String> {
        save_to_path(&self.path, &self.data)
    }
}

fn seed_default_store() -> ProfileStoreData {
    ProfileStoreData {
        profiles: vec![
            claws_tactical_mortal_profile(),
            standard_xbox_profile(),
            universal_directinput_profile(),
        ],
        device_profiles: HashMap::new(),
    }
}

fn parse_store_json(raw: &str) -> Option<ProfileStoreData> {
    if let Ok(store) = serde_json::from_str::<ProfileStoreData>(raw) {
        return Some(store);
    }
    // Backward-compatible fallback if user placed a bare JSON array of GamepadProfile.
    if let Ok(profiles) = serde_json::from_str::<Vec<GamepadProfile>>(raw) {
        return Some(ProfileStoreData {
            profiles,
            device_profiles: HashMap::new(),
        });
    }
    None
}

fn save_to_path(path: &Path, data: &ProfileStoreData) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Profil klasörü oluşturulamadı: {}", e))?;
    }
    let json = serde_json::to_string_pretty(data)
        .map_err(|e| format!("Profil JSON dönüştürme hatası: {}", e))?;

    let tmp_path = path.with_extension("json.tmp");
    fs::write(&tmp_path, &json).map_err(|e| format!("Geçici profil dosyası yazılamadı: {}", e))?;
    if fs::rename(&tmp_path, path).is_err() {
        // Fallback for Windows overwrite semantics if target exists.
        fs::write(path, &json).map_err(|e| format!("Profil dosyası kaydedilemedi: {}", e))?;
        let _ = fs::remove_file(&tmp_path);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{MacroKind, MacroRule};

    #[test]
    fn profile_json_roundtrip_and_vid_pid_template_selection() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "padforge-profile-test-{}",
            uuid::Uuid::new_v4()
        ));
        let path = tmp_dir.join("profiles.json");

        let mut mgr = ProfileManager::load_from_path(path.clone());
        assert_eq!(mgr.list_profiles().len(), 3);

        // Claw's Tactical Mortal auto-selects the built-in fix template!
        assert_eq!(
            mgr.resolve_profile_id_for_device("xinput:0", "VID_056E&PID_2225", DeviceTransport::XInput),
            "profile-claws-fix"
        );
        // Unknown DirectInput pad auto-selects universal DirectInput template
        assert_eq!(
            mgr.resolve_profile_id_for_device("dinput:VID_054C&PID_0CE6:0", "VID_054C&PID_0CE6", DeviceTransport::DirectInput),
            "profile-dinput-universal"
        );

        // Save a custom profile with macro & reload from disk
        let mut custom = standard_xbox_profile();
        custom.id = "profile-custom-1".into();
        custom.name = "FPS Özel Profili".into();
        custom.macros.push(MacroRule {
            id: "m1".into(),
            name: "Turbo X".into(),
            enabled: true,
            trigger_mask: buttons::X,
            trigger_is_combo: false,
            suppress_trigger: true,
            kind: MacroKind::Turbo {
                target: XboxTarget::X,
                rate_hz: 12.0,
                toggle_mode: false,
            },
        });

        mgr.save_profile(custom.clone()).unwrap();
        mgr.assign_device_profile("xinput:0", "profile-custom-1")
            .unwrap();

        let reloaded = ProfileManager::load_from_path(path.clone());
        let fetched = reloaded.get_profile("profile-custom-1").unwrap();
        assert_eq!(fetched, &custom);
        assert_eq!(
            reloaded.resolve_profile_id_for_device(
                "xinput:0",
                "VID_056E&PID_2225",
                DeviceTransport::XInput
            ),
            "profile-custom-1"
        );

        let _ = fs::remove_dir_all(&tmp_dir);
    }
}
