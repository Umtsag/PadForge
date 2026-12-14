//! Smart fault-tolerant idle baseline scan & guided wizard capture for PadForge.
//!
//! - **1.5s Idle Baseline Scan**: Automatically detects stuck/constantly-pressed buttons,
//!   stuck LT/RT triggers (e.g. Claw's Tactical Mortal hardware defect LT=255 / RT=255),
//!   and drifting analog axes, returning actionable Turkish feedback.
//! - **Guided Wizard Capture**: Filters out baseline-stuck inputs, captures single button,
//!   simultaneous 2-button combo (auto-enabling `suppress_sources: true`), or axis deflection
//!   with automatic polarity inversion detection, plus duplicate-binding conflict detection.

use crate::input::RawGamepadState;
use crate::protocol::{
    buttons, BaselineScanResult, DetectedAxisInfo, DetectedInputKind, InputBinding, ResponseCurve,
    WizardStepCaptureResult, WizardTarget, XboxTarget,
};
use std::collections::HashMap;
use std::thread;
use std::time::{Duration, Instant};

/// Analyzes a slice of hands-off idle samples collected over ~1.5 seconds.
pub fn analyze_baseline_samples(samples: &[RawGamepadState]) -> BaselineScanResult {
    if samples.is_empty() {
        return BaselineScanResult {
            stuck_buttons: 0,
            stuck_lt: false,
            stuck_rt: false,
            drifting_axes: Vec::new(),
            baseline_axes: [0; 6],
            message_tr: "Örnek alınamadı — gamepad bağlı değil veya yanıt vermiyor.".to_string(),
        };
    }

    let total = samples.len() as f64;
    let stuck_threshold = (total * 0.85).ceil() as usize;

    let mut bit_counts = [0usize; 32];
    let mut lt_high_count = 0usize;
    let mut rt_high_count = 0usize;
    let mut axis_sums = [0i64; 6];
    let mut axis_mins = [i16::MAX; 6];
    let mut axis_maxs = [i16::MIN; 6];

    for sample in samples {
        for (bit_idx, count) in bit_counts.iter_mut().enumerate() {
            if (sample.buttons & (1u32 << bit_idx)) != 0 {
                *count += 1;
            }
        }
        if sample.lt >= 200 {
            lt_high_count += 1;
        }
        if sample.rt >= 200 {
            rt_high_count += 1;
        }
        for i in 0..6 {
            let v = sample.axes[i];
            axis_sums[i] += v as i64;
            if v < axis_mins[i] {
                axis_mins[i] = v;
            }
            if v > axis_maxs[i] {
                axis_maxs[i] = v;
            }
        }
    }

    let mut stuck_buttons = 0u32;
    for (bit_idx, &count) in bit_counts.iter().enumerate() {
        if count >= stuck_threshold {
            stuck_buttons |= 1u32 << bit_idx;
        }
    }

    let stuck_lt = lt_high_count >= stuck_threshold;
    let stuck_rt = rt_high_count >= stuck_threshold;

    let mut baseline_axes = [0i16; 6];
    let mut drifting_axes = Vec::new();
    for i in 0..6 {
        let avg = (axis_sums[i] / (samples.len() as i64)).clamp(i16::MIN as i64, i16::MAX as i64)
            as i16;
        baseline_axes[i] = avg;

        let jitter = (axis_maxs[i] as i32 - axis_mins[i] as i32).abs();
        if i < 4 {
            if avg.abs() > 4500 || jitter > 6500 {
                drifting_axes.push(i as u8);
            }
        } else {
            // Extra axes 4 & 5 often mirror LT/RT on XInput; don't double-report if LT/RT already flagged.
            let mirrored_stuck = (i == 4 && stuck_lt) || (i == 5 && stuck_rt);
            if !mirrored_stuck && jitter > 6500 {
                drifting_axes.push(i as u8);
            }
        }
    }

    let message_tr =
        build_baseline_message_tr(stuck_buttons, stuck_lt, stuck_rt, &drifting_axes);

    BaselineScanResult {
        stuck_buttons,
        stuck_lt,
        stuck_rt,
        drifting_axes,
        baseline_axes,
        message_tr,
    }
}

fn build_baseline_message_tr(
    stuck_buttons: u32,
    stuck_lt: bool,
    stuck_rt: bool,
    drifting_axes: &[u8],
) -> String {
    let mut notes: Vec<String> = Vec::new();

    match (stuck_lt, stuck_rt) {
        (true, true) => notes.push(
            "LT ve RT tetikleri boştayken basılı (255) algılandı → otomatik olarak yoksayma listesine alındı."
                .to_string(),
        ),
        (true, false) => notes.push(
            "LT tetiği boştayken basılı (255) algılandı → otomatik olarak yoksayma listesine alındı."
                .to_string(),
        ),
        (false, true) => notes.push(
            "RT tetiği boştayken basılı (255) algılandı → otomatik olarak yoksayma listesine alındı."
                .to_string(),
        ),
        (false, false) => {}
    }

    if stuck_buttons != 0 {
        notes.push(format!(
            "Takılı tuş algılandı ({}) → otomatik olarak yoksayma listesine alındı.",
            format_button_mask_tr(stuck_buttons)
        ));
    }

    if !drifting_axes.is_empty() {
        let axis_names: Vec<String> = drifting_axes
            .iter()
            .map(|&a| format!("Eksen {}", a + 1))
            .collect();
        notes.push(format!(
            "Analog sapma/drift algılandı ({}) → merkez ve ölü bölge otomatik ayarlandı.",
            axis_names.join(", ")
        ));
    }

    if notes.is_empty() {
        "Tüm tuşlar, tetikler ve analog çubuklar boşta temiz durumda algılandı.".to_string()
    } else {
        notes.join(" ")
    }
}

/// Formats a raw physical button bitmask into a crisp human-readable label (e.g. `"L3 + LB"`).
pub fn format_button_mask_tr(mask: u32) -> String {
    let known: &[(u32, &str)] = &[
        (buttons::LEFT_THUMB, "L3"),
        (buttons::RIGHT_THUMB, "R3"),
        (buttons::LEFT_SHOULDER, "LB"),
        (buttons::RIGHT_SHOULDER, "RB"),
        (buttons::A, "A"),
        (buttons::B, "B"),
        (buttons::X, "X"),
        (buttons::Y, "Y"),
        (buttons::BACK, "Back"),
        (buttons::START, "Start"),
        (buttons::GUIDE, "Guide"),
        (buttons::DPAD_UP, "D-Pad Yukarı"),
        (buttons::DPAD_DOWN, "D-Pad Aşağı"),
        (buttons::DPAD_LEFT, "D-Pad Sol"),
        (buttons::DPAD_RIGHT, "D-Pad Sağ"),
        (buttons::RAW_LT_BIT, "Fiziksel LT"),
        (buttons::RAW_RT_BIT, "Fiziksel RT"),
    ];

    let mut parts: Vec<String> = Vec::new();
    let mut remaining = mask;
    for &(bit, label) in known {
        if (remaining & bit) != 0 {
            parts.push(label.to_string());
            remaining &= !bit;
        }
    }
    if remaining != 0 {
        for bit_idx in 0..32 {
            if (remaining & (1u32 << bit_idx)) != 0 {
                parts.push(format!("Tuş #{}", bit_idx + 1));
            }
        }
    }
    if parts.is_empty() {
        "Bilinmeyen Tuş".to_string()
    } else {
        parts.join(" + ")
    }
}

/// Checks if `candidate` conflicts with an existing binding assigned to a different `XboxTarget`.
pub fn find_binding_conflict(
    current_target: XboxTarget,
    candidate: &InputBinding,
    existing_bindings: Option<&HashMap<XboxTarget, InputBinding>>,
) -> Option<XboxTarget> {
    let map = existing_bindings?;
    for (&target, binding) in map {
        if target == current_target {
            continue;
        }
        let collides = match (candidate, binding) {
            (InputBinding::SingleButton { mask: a }, InputBinding::SingleButton { mask: b }) => {
                *a != 0 && a == b
            }
            (
                InputBinding::Combo {
                    primary_mask: p1,
                    secondary_mask: s1,
                    ..
                },
                InputBinding::Combo {
                    primary_mask: p2,
                    secondary_mask: s2,
                    ..
                },
            ) => (*p1 | *s1) != 0 && (*p1 | *s1) == (*p2 | *s2),
            (
                InputBinding::AxisDigital {
                    axis: a1,
                    positive: pos1,
                    ..
                },
                InputBinding::AxisDigital {
                    axis: a2,
                    positive: pos2,
                    ..
                },
            ) => a1 == a2 && pos1 == pos2,
            _ => false,
        };
        if collides {
            return Some(target);
        }
    }
    None
}

/// Builds a `WizardStepCaptureResult` from a stabilized captured physical button mask.
pub fn build_button_capture_result(
    target: XboxTarget,
    peak_mask: u32,
    existing_bindings: Option<&HashMap<XboxTarget, InputBinding>>,
) -> WizardStepCaptureResult {
    let bit_count = peak_mask.count_ones();
    if bit_count >= 2 {
        // Extract first two pressed bits for the 2-button combo.
        let mut bits = Vec::with_capacity(2);
        for bit_idx in 0..32 {
            let b = 1u32 << bit_idx;
            if (peak_mask & b) != 0 {
                bits.push(b);
                if bits.len() == 2 {
                    break;
                }
            }
        }
        let primary_mask = bits[0];
        let secondary_mask = bits[1];
        let binding = InputBinding::Combo {
            primary_mask,
            secondary_mask,
            suppress_sources: true,
        };
        let conflict = find_binding_conflict(target, &binding, existing_bindings);
        let combo_label = format_button_mask_tr(primary_mask | secondary_mask);
        let mut desc = format!(
            "{} kombinasyonu algılandı (kaynak tuşlar otomatik gizlenecek).",
            combo_label
        );
        if let Some(c) = conflict {
            desc.push_str(&format!(" Uyarı: Bu kombinasyon zaten {:?} hedefine atanmış.", c));
        }

        WizardStepCaptureResult {
            detected_kind: DetectedInputKind::Combo,
            binding: Some(binding),
            detected_axis: None,
            conflict_with: conflict,
            description_tr: desc,
            timed_out: false,
        }
    } else if bit_count == 1 {
        let binding = InputBinding::SingleButton { mask: peak_mask };
        let conflict = find_binding_conflict(target, &binding, existing_bindings);
        let label = format_button_mask_tr(peak_mask);
        let mut desc = format!("{} tuşu başarıyla algılandı.", label);
        if let Some(c) = conflict {
            desc.push_str(&format!(" Uyarı: Bu tuş zaten {:?} hedefine atanmış.", c));
        }

        WizardStepCaptureResult {
            detected_kind: DetectedInputKind::SingleButton,
            binding: Some(binding),
            detected_axis: None,
            conflict_with: conflict,
            description_tr: desc,
            timed_out: false,
        }
    } else {
        WizardStepCaptureResult {
            detected_kind: DetectedInputKind::None,
            binding: None,
            detected_axis: None,
            conflict_with: None,
            description_tr: "Giriş algılanamadı.".to_string(),
            timed_out: true,
        }
    }
}

/// Evaluates an analog stick deflection against baseline axes to determine `source_axis` and `invert`.
pub fn detect_axis_deflection(
    baseline_axes: [i16; 6],
    current_axes: [i16; 6],
    expected_positive: bool,
    min_delta: i32,
) -> Option<DetectedAxisInfo> {
    detect_axis_deflection_filtered(
        baseline_axes,
        current_axes,
        expected_positive,
        min_delta,
        false,
        false,
    )
}

/// Evaluates an analog axis deflection while optionally skipping ignored raw trigger axes (4 = LT, 5 = RT).
pub fn detect_axis_deflection_filtered(
    baseline_axes: [i16; 6],
    current_axes: [i16; 6],
    expected_positive: bool,
    min_delta: i32,
    ignore_raw_lt: bool,
    ignore_raw_rt: bool,
) -> Option<DetectedAxisInfo> {
    let mut best_axis: Option<(usize, i32)> = None;
    for i in 0..6 {
        if (i == 4 && ignore_raw_lt) || (i == 5 && ignore_raw_rt) {
            continue;
        }
        let delta = (current_axes[i] as i32) - (baseline_axes[i] as i32);
        if delta.abs() >= min_delta {
            match best_axis {
                None => best_axis = Some((i, delta)),
                Some((_, best_d)) if delta.abs() > best_d.abs() => best_axis = Some((i, delta)),
                _ => {}
            }
        }
    }
    best_axis.map(|(axis_idx, delta)| {
        let actual_positive = delta > 0;
        let invert = actual_positive != expected_positive;
        DetectedAxisInfo {
            source_axis: axis_idx as u8,
            invert,
        }
    })
}

/// Filters a live `RawGamepadState` for wizard button capture, excluding stuck baseline bits/triggers.
pub fn extract_clean_wizard_buttons(
    raw: &RawGamepadState,
    ignored_buttons_mask: u32,
    ignore_raw_lt: bool,
    ignore_raw_rt: bool,
) -> u32 {
    let mut mask = raw.buttons & !ignored_buttons_mask;
    if !ignore_raw_lt && raw.lt >= 120 {
        mask |= buttons::RAW_LT_BIT;
    }
    if !ignore_raw_rt && raw.rt >= 120 {
        mask |= buttons::RAW_RT_BIT;
    }
    mask
}

/// Runs a live 1.5s (default) idle baseline scan using the provided polling closure.
pub fn run_live_baseline_scan<F>(duration_ms: u32, mut poll_fn: F) -> BaselineScanResult
where
    F: FnMut() -> RawGamepadState,
{
    let clamped_ms = duration_ms.clamp(250, 5000);
    let start = Instant::now();
    let deadline = start + Duration::from_millis(clamped_ms as u64);
    let mut samples = Vec::with_capacity((clamped_ms / 10) as usize + 8);

    while Instant::now() < deadline {
        let s = poll_fn();
        if s.connected {
            samples.push(s);
        }
        thread::sleep(Duration::from_millis(10));
    }

    analyze_baseline_samples(&samples)
}

/// Runs a live guided wizard capture step up to `timeout_ms`, ignoring baseline-stuck inputs.
pub fn run_live_wizard_capture<F>(
    target: &WizardTarget,
    timeout_ms: u32,
    ignored_buttons_mask: u32,
    ignore_raw_lt: bool,
    ignore_raw_rt: bool,
    existing_bindings: Option<&HashMap<XboxTarget, InputBinding>>,
    mut poll_fn: F,
) -> WizardStepCaptureResult
where
    F: FnMut() -> RawGamepadState,
{
    let initial = poll_fn();
    let baseline_axes = initial.axes;
    let initial_clean_btns = extract_clean_wizard_buttons(
        &initial,
        ignored_buttons_mask,
        ignore_raw_lt,
        ignore_raw_rt,
    );

    let deadline = Instant::now() + Duration::from_millis(timeout_ms.clamp(1000, 20000) as u64);

    match target {
        WizardTarget::Axis { positive, .. } => {
            while Instant::now() < deadline {
                let sample = poll_fn();
                if let Some(info) = detect_axis_deflection_filtered(
                    baseline_axes,
                    sample.axes,
                    *positive,
                    12000,
                    ignore_raw_lt,
                    ignore_raw_rt,
                ) {
                    let dir_tr = if *positive { "Pozitif" } else { "Negatif" };
                    let inv_tr = if info.invert {
                        " (otomatik ters çevrildi)"
                    } else {
                        ""
                    };
                    return WizardStepCaptureResult {
                        detected_kind: DetectedInputKind::AxisAnalog,
                        binding: None,
                        description_tr: format!(
                            "Eksen {} ({} yön){} algılandı.",
                            info.source_axis + 1,
                            dir_tr,
                            inv_tr
                        ),
                        detected_axis: Some(info),
                        conflict_with: None,
                        timed_out: false,
                    };
                }
                thread::sleep(Duration::from_millis(8));
            }

            WizardStepCaptureResult {
                detected_kind: DetectedInputKind::None,
                binding: None,
                detected_axis: None,
                conflict_with: None,
                description_tr: "Süre doldu — herhangi bir analog hareketi algılanmadı.".to_string(),
                timed_out: true,
            }
        }
        WizardTarget::Button {
            target: xbox_target,
        } => {
            let mut prev_clean = initial_clean_btns;
            while Instant::now() < deadline {
                let sample = poll_fn();
                let clean = extract_clean_wizard_buttons(
                    &sample,
                    ignored_buttons_mask,
                    ignore_raw_lt,
                    ignore_raw_rt,
                );
                let newly_pressed = clean & !prev_clean;
                prev_clean = clean;

                if newly_pressed != 0 {
                    // Combo stabilization window (220ms) so simultaneous 2-button presses
                    // like L3+LB are cleanly detected as a Combo with suppress_sources=true!
                    let mut peak_mask = clean;
                    let combo_deadline = Instant::now() + Duration::from_millis(220);
                    while Instant::now() < combo_deadline {
                        let s2 = poll_fn();
                        let c2 = extract_clean_wizard_buttons(
                            &s2,
                            ignored_buttons_mask,
                            ignore_raw_lt,
                            ignore_raw_rt,
                        );
                        peak_mask |= c2;
                        if peak_mask.count_ones() >= 2 {
                            // Brief extra debounce (40ms) then commit immediately.
                            thread::sleep(Duration::from_millis(40));
                            break;
                        }
                        thread::sleep(Duration::from_millis(8));
                    }

                    return build_button_capture_result(*xbox_target, peak_mask, existing_bindings);
                }

                // Also allow binding an analog axis deflection to a button/trigger step.
                if let Some(axis_info) = detect_axis_deflection_filtered(
                    baseline_axes,
                    sample.axes,
                    true,
                    18000,
                    ignore_raw_lt,
                    ignore_raw_rt,
                ) {
                    let delta = (sample.axes[axis_info.source_axis as usize] as i32)
                        - (baseline_axes[axis_info.source_axis as usize] as i32);
                    let positive = delta > 0;
                    let is_trigger = matches!(xbox_target, XboxTarget::LT | XboxTarget::RT);
                    let (kind, binding) = if is_trigger {
                        (
                            DetectedInputKind::AxisAnalog,
                            InputBinding::AxisAnalog {
                                axis: axis_info.source_axis,
                                invert: !positive,
                                min: i16::MIN,
                                max: i16::MAX,
                                deadzone: 5,
                                curve: ResponseCurve::Linear,
                            },
                        )
                    } else {
                        (
                            DetectedInputKind::AxisDigital,
                            InputBinding::AxisDigital {
                                axis: axis_info.source_axis,
                                positive,
                                threshold: 50,
                            },
                        )
                    };
                    let conflict = find_binding_conflict(*xbox_target, &binding, existing_bindings);
                    return WizardStepCaptureResult {
                        detected_kind: kind,
                        binding: Some(binding),
                        detected_axis: None,
                        conflict_with: conflict,
                        description_tr: format!(
                            "Eksen {} ({}) algılandı.",
                            axis_info.source_axis + 1,
                            if positive { "+" } else { "-" }
                        ),
                        timed_out: false,
                    };
                }

                thread::sleep(Duration::from_millis(8));
            }

            WizardStepCaptureResult {
                detected_kind: DetectedInputKind::None,
                binding: None,
                detected_axis: None,
                conflict_with: None,
                description_tr: "Süre doldu — herhangi bir tuş basımı algılanmadı.".to_string(),
                timed_out: true,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn baseline_scan_detects_stuck_lt_rt_and_stuck_button_and_drift() {
        let mut samples = Vec::new();
        for i in 0..100 {
            samples.push(RawGamepadState {
                buttons: buttons::BACK, // stuck Back button
                lt: 255,                // broken LT stuck at 255
                rt: 255,                // broken RT stuck at 255
                axes: [120, -90, 9500, (i % 10) as i16, 32767, 32767], // axis 2 drifting at +9500
                pov: None,
                connected: true,
            });
        }

        let res = analyze_baseline_samples(&samples);
        assert!(res.stuck_lt);
        assert!(res.stuck_rt);
        assert_eq!(res.stuck_buttons, buttons::BACK);
        assert_eq!(res.drifting_axes, vec![2]);
        assert!(res.message_tr.contains("LT ve RT"));
    }

    #[test]
    fn wizard_capture_ignores_stuck_lt_rt_and_detects_combo_with_suppress_sources() {
        let raw = RawGamepadState {
            buttons: buttons::LEFT_THUMB | buttons::LEFT_SHOULDER,
            lt: 255, // stuck!
            rt: 255, // stuck!
            axes: [0; 6],
            pov: None,
            connected: true,
        };

        let clean = extract_clean_wizard_buttons(&raw, 0, true, true);
        assert_eq!(clean, buttons::LEFT_THUMB | buttons::LEFT_SHOULDER);

        let mut existing = HashMap::new();
        existing.insert(
            XboxTarget::RT,
            InputBinding::Combo {
                primary_mask: buttons::LEFT_THUMB,
                secondary_mask: buttons::RIGHT_SHOULDER,
                suppress_sources: true,
            },
        );

        let res = build_button_capture_result(XboxTarget::LT, clean, Some(&existing));
        assert_eq!(res.detected_kind, DetectedInputKind::Combo);
        assert_eq!(res.conflict_with, None);
        assert_eq!(
            res.binding,
            Some(InputBinding::Combo {
                primary_mask: buttons::LEFT_THUMB,
                secondary_mask: buttons::LEFT_SHOULDER,
                suppress_sources: true,
            })
        );

        // Now verify conflict detection when capturing the exact same combo on a different target!
        let conflict_res = build_button_capture_result(
            XboxTarget::A,
            buttons::LEFT_THUMB | buttons::RIGHT_SHOULDER,
            Some(&existing),
        );
        assert_eq!(conflict_res.conflict_with, Some(XboxTarget::RT));
    }

    #[test]
    fn axis_capture_detects_source_axis_and_inversion_polarity() {
        let baseline = [100, -100, 0, 0, 0, 0];
        // User asked to push LeftY UP (positive: true), hardware moves negative (-26000) -> invert: true!
        let current = [100, -26000, 0, 0, 0, 0];
        let info = detect_axis_deflection(baseline, current, true, 12000).unwrap();
        assert_eq!(info.source_axis, 1);
        assert!(info.invert);

        // User asked to push LeftX RIGHT (positive: true), hardware moves positive (+28000) -> invert: false!
        let current2 = [28000, -100, 0, 0, 0, 0];
        let info2 = detect_axis_deflection(baseline, current2, true, 12000).unwrap();
        assert_eq!(info2.source_axis, 0);
        assert!(!info2.invert);
    }

    #[test]
    fn axis_capture_skips_ignored_raw_lt_and_rt_axes() {
        let baseline = [0, 0, 0, 0, 32767, 32767];
        // Noisy broken LT (axis 4) and RT (axis 5) fluctuating wildly while user hasn't moved sticks
        let noisy = [0, 0, 0, 0, 0, -10000];
        assert!(
            detect_axis_deflection_filtered(baseline, noisy, true, 12000, true, true).is_none()
        );
        // When user actually moves LeftX, axis 0 is detected cleanly despite noisy triggers
        let stick_moved = [25000, 0, 0, 0, 0, -10000];
        let info =
            detect_axis_deflection_filtered(baseline, stick_moved, true, 12000, true, true)
                .unwrap();
        assert_eq!(info.source_axis, 0);
        assert!(!info.invert);
    }
}
