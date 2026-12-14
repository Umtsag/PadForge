//! 1000Hz pure remapping, stuck-input filtering, combo suppression, and analog math engine.
//!
//! Designed to run allocation-free on every 1ms tick and be 100% deterministic in unit tests.

use crate::input::{canonicalize_raw_state, RawGamepadState};
use crate::protocol::{
    buttons, AxisConfig, DeviceTransport, GamepadProfile, InputBinding, ResponseCurve, XboxTarget,
};
use crate::vigem::XusbReport;

/// All 17 Xbox 360 digital/trigger targets evaluated on every tick.
pub const ALL_XBOX_TARGETS: [XboxTarget; 17] = [
    XboxTarget::A,
    XboxTarget::B,
    XboxTarget::X,
    XboxTarget::Y,
    XboxTarget::LB,
    XboxTarget::RB,
    XboxTarget::LT,
    XboxTarget::RT,
    XboxTarget::L3,
    XboxTarget::R3,
    XboxTarget::Back,
    XboxTarget::Start,
    XboxTarget::Guide,
    XboxTarget::DpadUp,
    XboxTarget::DpadDown,
    XboxTarget::DpadLeft,
    XboxTarget::DpadRight,
];

/// Output of `evaluate_remap` prior to merging timed/turbo/toggle macro overrides.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct RemapResult {
    pub report: XusbReport,
    /// Filtered physical button mask (after removing `ignored_buttons_mask` and adding active trigger bits).
    pub effective_raw_buttons: u32,
    /// Bitmask of physical buttons suppressed by active combos/macros.
    pub suppressed_raw_mask: u32,
}

/// Applies calibration (`min`, `center`, `max`), deadzone rescaling, response curve,
/// sensitivity, and polarity inversion to a single raw axis value.
pub fn apply_axis_config(raw_axes: &[i16; 6], cfg: &AxisConfig) -> i16 {
    if cfg.source_axis < 0 || (cfg.source_axis as usize) >= raw_axes.len() {
        return 0;
    }
    let raw = raw_axes[cfg.source_axis as usize];
    compute_axis_value(raw, cfg)
}

/// Pure single-axis transformation exposed for unit testing.
pub fn compute_axis_value(raw: i16, cfg: &AxisConfig) -> i16 {
    let raw_f = raw as f32;
    let center_f = cfg.center as f32;
    let min_f = cfg.min as f32;
    let max_f = cfg.max as f32;

    let norm = if raw_f >= center_f {
        let span = (max_f - center_f).max(1.0);
        ((raw_f - center_f) / span).clamp(0.0, 1.0)
    } else {
        let span = (center_f - min_f).max(1.0);
        -((center_f - raw_f) / span).clamp(0.0, 1.0)
    };

    let sign = if norm < 0.0 { -1.0f32 } else { 1.0f32 };
    let mag = norm.abs();

    let dz = (cfg.deadzone_pct.min(50) as f32) / 100.0;
    if mag <= dz {
        return 0;
    }

    // Smoothly rescale [dz..=1.0] -> [0.0..=1.0] so there is zero jump at the deadzone edge.
    let rescaled = ((mag - dz) / (1.0 - dz)).clamp(0.0, 1.0);
    let curved = apply_response_curve(rescaled, cfg.curve);
    let sens = cfg.sensitivity.clamp(0.25, 2.0);
    let scaled = (curved * sens).clamp(0.0, 1.0);

    let mut final_val = sign * scaled;
    if cfg.invert {
        final_val = -final_val;
    }

    if final_val >= 0.0 {
        (final_val * 32767.0).round().clamp(0.0, 32767.0) as i16
    } else {
        (final_val * 32768.0).round().clamp(-32768.0, 0.0) as i16
    }
}

/// Applies a monotonic response curve to a normalized magnitude in `0.0..=1.0`.
pub fn apply_response_curve(x: f32, curve: ResponseCurve) -> f32 {
    let clamped = x.clamp(0.0, 1.0);
    match curve {
        ResponseCurve::Linear => clamped,
        ResponseCurve::Smooth => clamped.powf(1.8),
        ResponseCurve::Aggressive => clamped.powf(0.6),
    }
}

/// Transforms an analog axis value into a `0..=255` trigger output for `InputBinding::AxisAnalog`.
pub fn compute_trigger_axis_value(
    raw: i16,
    invert: bool,
    min: i16,
    max: i16,
    deadzone_pct: u8,
    curve: ResponseCurve,
) -> u8 {
    let lo = min as f32;
    let hi = max as f32;
    let span = (hi - lo).abs().max(1.0);
    let mut frac = if hi >= lo {
        ((raw as f32 - lo) / span).clamp(0.0, 1.0)
    } else {
        ((lo - raw as f32) / span).clamp(0.0, 1.0)
    };

    if invert {
        frac = 1.0 - frac;
    }

    let dz = (deadzone_pct.min(50) as f32) / 100.0;
    if frac <= dz {
        return 0;
    }
    let rescaled = ((frac - dz) / (1.0 - dz)).clamp(0.0, 1.0);
    let curved = apply_response_curve(rescaled, curve);
    (curved * 255.0).round().clamp(0.0, 255.0) as u8
}

/// Computes the filtered canonical button mask (removing broken/stuck buttons and adding digital trigger bits).
pub fn filter_raw_buttons(raw: &RawGamepadState, profile: &GamepadProfile) -> (u32, u8, u8) {
    let lt = if profile.ignore_raw_lt { 0 } else { raw.lt };
    let rt = if profile.ignore_raw_rt { 0 } else { raw.rt };

    let mut mask = raw.buttons & !profile.ignored_buttons_mask;
    if lt >= 40 {
        mask |= buttons::RAW_LT_BIT;
    }
    if rt >= 40 {
        mask |= buttons::RAW_RT_BIT;
    }
    (mask, lt, rt)
}

/// Canonicalizes `raw` for the device's transport into unified XUSB/XInput button bitmask space,
/// then applies `ignored_buttons_mask`, `ignore_raw_lt`/`ignore_raw_rt`, and digital trigger bits.
pub fn filter_raw_buttons_for_device(
    raw: &RawGamepadState,
    transport: DeviceTransport,
    vid_pid: &str,
    profile: &GamepadProfile,
) -> (u32, u8, u8) {
    let canonical = canonicalize_raw_state(raw, transport, vid_pid);
    filter_raw_buttons(&canonical, profile)
}

/// Helper to apply a digital activation to an `XboxTarget` on an `XusbReport`.
pub fn activate_target(report: &mut XusbReport, target: XboxTarget) {
    match target {
        XboxTarget::LT => report.b_left_trigger = 255,
        XboxTarget::RT => report.b_right_trigger = 255,
        other => {
            if let Some(bit) = other.xusb_bit() {
                report.w_buttons |= bit;
            }
        }
    }
}

/// Evaluates all bindings, stuck-input filters, combo source suppressions, and analog stick configs.
///
/// `macro_suppressed_raw_mask` holds any physical trigger buttons suppressed by active `MacroRule`s.
pub fn evaluate_remap(
    raw: &RawGamepadState,
    transport: DeviceTransport,
    vid_pid: &str,
    profile: &GamepadProfile,
    macro_suppressed_raw_mask: u32,
) -> RemapResult {
    let (effective_raw_buttons, filtered_lt, filtered_rt) =
        filter_raw_buttons_for_device(raw, transport, vid_pid, profile);

    let mut report = XusbReport::default();
    let mut suppressed_mask = macro_suppressed_raw_mask;

    // Pass 1: Evaluate all Combo bindings first so their source keys are suppressed
    // before any Default or SingleButton bindings see them (enabling simultaneous L3+LB->LT & L3+RB->RT).
    for &target in &ALL_XBOX_TARGETS {
        if let Some(InputBinding::Combo {
            primary_mask,
            secondary_mask,
            suppress_sources,
        }) = profile.bindings.get(&target)
        {
            let combo_mask = *primary_mask | *secondary_mask;
            if combo_mask != 0 && (effective_raw_buttons & combo_mask) == combo_mask {
                activate_target(&mut report, target);
                if *suppress_sources {
                    suppressed_mask |= combo_mask;
                }
            }
        }
    }

    // Remaining non-suppressed canonical inputs (unified XUSB bitmask space for both XInput & DirectInput).
    let pass_raw_buttons = effective_raw_buttons & !suppressed_mask;

    let default_lt = if (suppressed_mask & buttons::RAW_LT_BIT) != 0 {
        0
    } else {
        filtered_lt
    };
    let default_rt = if (suppressed_mask & buttons::RAW_RT_BIT) != 0 {
        0
    } else {
        filtered_rt
    };
    let default_buttons = (pass_raw_buttons & 0xFFFF) as u16;

    // Pass 2: Evaluate all targets (Default, Disabled, SingleButton, AxisDigital, AxisAnalog).
    for &target in &ALL_XBOX_TARGETS {
        let binding = profile
            .bindings
            .get(&target)
            .unwrap_or(&InputBinding::Default);

        match binding {
            InputBinding::Default => match target {
                XboxTarget::LT => {
                    report.b_left_trigger = report.b_left_trigger.max(default_lt);
                }
                XboxTarget::RT => {
                    report.b_right_trigger = report.b_right_trigger.max(default_rt);
                }
                other => {
                    if let Some(bit) = other.xusb_bit() {
                        if (default_buttons & bit) != 0 {
                            report.w_buttons |= bit;
                        }
                    }
                }
            },
            InputBinding::Disabled => {}
            InputBinding::SingleButton { mask } => {
                if *mask != 0 && (pass_raw_buttons & *mask) == *mask {
                    activate_target(&mut report, target);
                }
            }
            InputBinding::Combo { .. } => {
                // Already handled in Pass 1.
            }
            InputBinding::AxisDigital {
                axis,
                positive,
                threshold,
            } => {
                if let Some(&axis_val) = raw.axes.get(*axis as usize) {
                    let thresh = ((*threshold as f32).clamp(1.0, 100.0) / 100.0) * 32767.0;
                    let triggered = if *positive {
                        (axis_val as f32) >= thresh
                    } else {
                        -(axis_val as f32) >= thresh
                    };
                    if triggered {
                        activate_target(&mut report, target);
                    }
                }
            }
            InputBinding::AxisAnalog {
                axis,
                invert,
                min,
                max,
                deadzone,
                curve,
            } => {
                if let Some(&axis_val) = raw.axes.get(*axis as usize) {
                    let val = compute_trigger_axis_value(
                        axis_val, *invert, *min, *max, *deadzone, *curve,
                    );
                    match target {
                        XboxTarget::LT => {
                            report.b_left_trigger = report.b_left_trigger.max(val);
                        }
                        XboxTarget::RT => {
                            report.b_right_trigger = report.b_right_trigger.max(val);
                        }
                        other => {
                            if val >= 128 {
                                activate_target(&mut report, other);
                            }
                        }
                    }
                }
            }
        }
    }

    // Pass 3: Analog sticks (Left X/Y, Right X/Y).
    report.s_thumb_lx = apply_axis_config(&raw.axes, &profile.axes.left_x);
    report.s_thumb_ly = apply_axis_config(&raw.axes, &profile.axes.left_y);
    report.s_thumb_rx = apply_axis_config(&raw.axes, &profile.axes.right_x);
    report.s_thumb_ry = apply_axis_config(&raw.axes, &profile.axes.right_y);

    RemapResult {
        report,
        effective_raw_buttons,
        suppressed_raw_mask: suppressed_mask,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profiles::claws_tactical_mortal_profile;
    use crate::protocol::AxesProfile;
    use std::collections::HashMap;

    #[test]
    fn claws_combo_l3_lb_and_l3_rb_suppresses_sources_and_supports_simultaneous_lt_rt() {
        let profile = claws_tactical_mortal_profile();

        // 1. Idle with stuck LT=255, RT=255 -> outputs MUST be completely 0!
        let idle_raw = RawGamepadState {
            buttons: 0,
            lt: 255,
            rt: 255,
            axes: [0; 6],
            pov: None,
            connected: true,
        };
        let idle_res = evaluate_remap(
            &idle_raw,
            DeviceTransport::XInput,
            "VID_056E&PID_2225",
            &profile,
            0,
        );
        assert_eq!(idle_res.report.b_left_trigger, 0);
        assert_eq!(idle_res.report.b_right_trigger, 0);
        assert_eq!(idle_res.report.w_buttons, 0);

        // 2. L3 + LB -> LT=255, zero leak of L3 or LB!
        let lt_raw = RawGamepadState {
            buttons: buttons::LEFT_THUMB | buttons::LEFT_SHOULDER,
            lt: 255,
            rt: 255,
            ..idle_raw
        };
        let lt_res = evaluate_remap(
            &lt_raw,
            DeviceTransport::XInput,
            "VID_056E&PID_2225",
            &profile,
            0,
        );
        assert_eq!(lt_res.report.b_left_trigger, 255);
        assert_eq!(lt_res.report.b_right_trigger, 0);
        assert_eq!(lt_res.report.w_buttons, 0);

        // 3. L3 + RB -> RT=255, zero leak of L3 or RB!
        let rt_raw = RawGamepadState {
            buttons: buttons::LEFT_THUMB | buttons::RIGHT_SHOULDER,
            ..idle_raw
        };
        let rt_res = evaluate_remap(
            &rt_raw,
            DeviceTransport::XInput,
            "VID_056E&PID_2225",
            &profile,
            0,
        );
        assert_eq!(rt_res.report.b_left_trigger, 0);
        assert_eq!(rt_res.report.b_right_trigger, 255);
        assert_eq!(rt_res.report.w_buttons, 0);

        // 4. Simultaneous L3 + LB + RB (+ A) -> BOTH LT=255 and RT=255, ONLY A passes through!
        let both_raw = RawGamepadState {
            buttons: buttons::LEFT_THUMB
                | buttons::LEFT_SHOULDER
                | buttons::RIGHT_SHOULDER
                | buttons::A,
            ..idle_raw
        };
        let both_res = evaluate_remap(
            &both_raw,
            DeviceTransport::XInput,
            "VID_056E&PID_2225",
            &profile,
            0,
        );
        assert_eq!(both_res.report.b_left_trigger, 255);
        assert_eq!(both_res.report.b_right_trigger, 255);
        assert_eq!(both_res.report.w_buttons, buttons::A as u16);

        // 5. LB alone (without L3) -> LB passes through normally!
        let lb_only = RawGamepadState {
            buttons: buttons::LEFT_SHOULDER,
            ..idle_raw
        };
        let lb_res = evaluate_remap(
            &lb_only,
            DeviceTransport::XInput,
            "VID_056E&PID_2225",
            &profile,
            0,
        );
        assert_eq!(lb_res.report.w_buttons, buttons::LEFT_SHOULDER as u16);
        assert_eq!(lb_res.report.b_left_trigger, 0);
        assert_eq!(lb_res.report.b_right_trigger, 0);
    }

    #[test]
    fn analog_deadzone_invert_and_response_curves_behave_accurately() {
        let mut cfg = AxisConfig::standard(0);
        cfg.deadzone_pct = 10;
        cfg.curve = ResponseCurve::Linear;

        // Inside deadzone -> 0
        assert_eq!(compute_axis_value(2000, &cfg), 0);
        assert_eq!(compute_axis_value(-3000, &cfg), 0);

        // Full deflection -> full output
        assert_eq!(compute_axis_value(32767, &cfg), 32767);
        assert_eq!(compute_axis_value(-32768, &cfg), -32768);

        // Mid-point comparison across curves: Smooth < Linear < Aggressive
        let mid_raw = 19660; // ~60%
        let lin = compute_axis_value(mid_raw, &cfg);

        cfg.curve = ResponseCurve::Smooth;
        let smooth = compute_axis_value(mid_raw, &cfg);

        cfg.curve = ResponseCurve::Aggressive;
        let aggr = compute_axis_value(mid_raw, &cfg);

        assert!(smooth < lin, "expected smooth ({}) < linear ({})", smooth, lin);
        assert!(
            aggr > lin,
            "expected aggressive ({}) > linear ({})",
            aggr,
            lin
        );

        // Invert flips polarity cleanly
        cfg.curve = ResponseCurve::Linear;
        cfg.invert = true;
        assert_eq!(compute_axis_value(32767, &cfg), -32768);
        assert_eq!(compute_axis_value(-32768, &cfg), 32767);
    }

    #[test]
    fn directinput_remap_produces_valid_xbox360_report() {
        let profile = GamepadProfile {
            id: "test-di".into(),
            name: "DirectInput".into(),
            device_vid_pid: Some("VID_054C&PID_0CE6".into()),
            enable_rumble: false,
            ignored_buttons_mask: 0,
            ignore_raw_lt: false,
            ignore_raw_rt: false,
            bindings: HashMap::new(),
            axes: AxesProfile::default(),
            macros: vec![],
        };

        let raw = RawGamepadState {
            buttons: (1 << 1) | (1 << 5) | (1 << 6), // Cross (A) + R1 (RB) + L2 (LT)
            lt: 0,
            rt: 0,
            axes: [16384, -16384, 0, 0, -32768, -32768],
            pov: Some(0), // Dpad Up
            connected: true,
        };

        let res = evaluate_remap(
            &raw,
            DeviceTransport::DirectInput,
            "VID_054C&PID_0CE6",
            &profile,
            0,
        );
        assert_eq!(
            res.report.w_buttons,
            (buttons::A | buttons::RIGHT_SHOULDER | buttons::DPAD_UP) as u16
        );
        assert_eq!(res.report.b_left_trigger, 255);
        assert_eq!(res.report.b_right_trigger, 0);
        assert!(res.report.s_thumb_lx > 10000);
        assert!(res.report.s_thumb_ly < -10000);
    }

    #[test]
    fn directinput_ignored_mask_single_combo_and_macros_share_canonical_bitmask_space() {
        use crate::macros::MacroEngineState;
        use crate::protocol::{MacroKind, MacroRule};
        use crate::sendinput::NoopInjector;

        let mut bindings = HashMap::new();
        // Bind X -> SingleButton(A), LT -> Combo(L3 + LB, suppress_sources: true)
        bindings.insert(
            XboxTarget::X,
            InputBinding::SingleButton { mask: buttons::A },
        );
        bindings.insert(
            XboxTarget::LT,
            InputBinding::Combo {
                primary_mask: buttons::LEFT_THUMB,
                secondary_mask: buttons::LEFT_SHOULDER,
                suppress_sources: true,
            },
        );

        let macro_rule = MacroRule {
            id: "di-macro-b".into(),
            name: "R3 -> Y".into(),
            enabled: true,
            trigger_mask: buttons::RIGHT_THUMB,
            trigger_is_combo: false,
            suppress_trigger: true,
            kind: MacroKind::ComboRemap {
                target: XboxTarget::Y,
            },
        };

        let profile = GamepadProfile {
            id: "test-di-canon".into(),
            name: "DirectInput Canonical".into(),
            device_vid_pid: Some("VID_054C&PID_0CE6".into()),
            enable_rumble: false,
            // Ignore canonical Square (X) — must NOT kill D-Pad Up!
            ignored_buttons_mask: buttons::X,
            ignore_raw_lt: false,
            ignore_raw_rt: false,
            bindings,
            axes: AxesProfile::default(),
            macros: vec![macro_rule],
        };

        // Sony DualSense raw bits: Square=bit0 (ignored!), Cross=bit1 (A -> also bound to X),
        // L1=bit4 (LB), L3=bit10, R3=bit11 (macro -> Y), POV=0 (D-Pad Up!)
        let raw = RawGamepadState {
            buttons: (1 << 0) | (1 << 1) | (1 << 4) | (1 << 10) | (1 << 11),
            lt: 0,
            rt: 0,
            axes: [0, 0, 0, 0, -32768, -32768],
            pov: Some(0),
            connected: true,
        };

        let (effective_raw, _, _) = filter_raw_buttons_for_device(
            &raw,
            DeviceTransport::DirectInput,
            "VID_054C&PID_0CE6",
            &profile,
        );
        let mut macro_state = MacroEngineState::new();
        let macro_out = macro_state.tick(effective_raw, &profile.macros, 100, &NoopInjector);
        assert_eq!(macro_out.active_macro_ids, vec!["di-macro-b"]);
        assert_eq!(macro_out.suppressed_raw_mask, buttons::RIGHT_THUMB);

        let mut remap = evaluate_remap(
            &raw,
            DeviceTransport::DirectInput,
            "VID_054C&PID_0CE6",
            &profile,
            macro_out.suppressed_raw_mask,
        );
        macro_out.apply_to_report(&mut remap.report);

        // Expected outputs:
        // - DPAD_UP preserved (ignoring Square/X did NOT clobber DPAD_UP!)
        // - A (Default) + X (SingleButton(A)) active from Cross
        // - LT=255 from L3+LB combo with L3 & LB suppressed
        // - Y active from R3 macro with R3 suppressed
        assert_eq!(remap.report.b_left_trigger, 255);
        assert_eq!(
            remap.report.w_buttons,
            (buttons::DPAD_UP | buttons::A | buttons::X | buttons::Y) as u16
        );
    }
}
