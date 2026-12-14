//! Full Macro & Automation State Machine + Live Sequence Recorder for PadForge.
//!
//! Supports all 5 macro rule types at 1000Hz with explicit monotonic millisecond timestamps:
//! 1. `ComboRemap` — multi-button combo -> Xbox target with optional source suppression
//! 2. `Sequence` — timed `Press` / `Release` / `Delay` playback, optional `repeat_while_held`
//! 3. `Turbo` — configurable Hz rapid-fire (`0.5..=60 Hz`), hold or toggle mode
//! 4. `ToggleHold` — press once to latch held, press again to release
//! 5. `KeyboardMouse` — Win32 `SendInput` key combos, mouse clicks/holds, and relative movement

use crate::protocol::{
    KeyboardMouseAction, MacroKind, MacroRecordResult, MacroRule, MacroStep, MouseButton,
    XboxTarget,
};
use crate::remap::{activate_target, ALL_XBOX_TARGETS};
use crate::sendinput::InputInjector;
use crate::vigem::XusbReport;
use std::collections::{HashMap, HashSet};

/// Output produced by one 1ms tick of `MacroEngineState`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MacroTickOutput {
    /// Physical button bits to suppress from normal passthrough.
    pub suppressed_raw_mask: u32,
    /// Virtual Xbox 360 digital buttons forced ON by macros.
    pub forced_buttons: u16,
    /// Virtual Xbox 360 LT forced value (0 or 255).
    pub forced_lt: u8,
    /// Virtual Xbox 360 RT forced value (0 or 255).
    pub forced_rt: u8,
    /// IDs of macros currently firing/latched (shown in live telemetry UI).
    pub active_macro_ids: Vec<String>,
}

impl MacroTickOutput {
    /// Merges macro outputs onto a base `XusbReport`.
    pub fn apply_to_report(&self, report: &mut XusbReport) {
        report.w_buttons |= self.forced_buttons;
        report.b_left_trigger = report.b_left_trigger.max(self.forced_lt);
        report.b_right_trigger = report.b_right_trigger.max(self.forced_rt);
    }
}

#[derive(Debug, Default)]
struct RuleRuntimeState {
    was_triggered: bool,
    // ToggleHold & Turbo toggle latch
    latched: bool,
    // Turbo phase reference timestamp
    turbo_origin_ms: u64,
    // Sequence playback state
    seq_running: bool,
    seq_index: usize,
    seq_wait_until_ms: u64,
    seq_held_targets: HashSet<XboxTarget>,
    // Keyboard/Mouse state
    held_mouse_button: Option<MouseButton>,
    next_mouse_move_ms: u64,
}

/// Per-gamepad macro automation engine.
#[derive(Debug, Default)]
pub struct MacroEngineState {
    states: HashMap<String, RuleRuntimeState>,
}

impl MacroEngineState {
    pub fn new() -> Self {
        Self::default()
    }

    /// Resets all runtime latches/sequences (and releases any held mouse buttons cleanly).
    pub fn reset(&mut self, injector: &dyn InputInjector) {
        for state in self.states.values_mut() {
            if let Some(btn) = state.held_mouse_button.take() {
                injector.mouse_up(btn);
            }
        }
        self.states.clear();
    }

    /// Advances all macro rules for one tick at monotonic time `now_ms`.
    pub fn tick(
        &mut self,
        effective_raw_buttons: u32,
        rules: &[MacroRule],
        now_ms: u64,
        injector: &dyn InputInjector,
    ) -> MacroTickOutput {
        let mut out = MacroTickOutput::default();
        let mut virtual_overlay = XusbReport::default();

        // Prune removed/disabled rule states cleanly (releasing any held OS mouse buttons).
        let active_rule_ids: HashSet<&str> = rules
            .iter()
            .filter(|r| r.enabled)
            .map(|r| r.id.as_str())
            .collect();
        self.states.retain(|id, st| {
            let keep = active_rule_ids.contains(id.as_str());
            if !keep {
                if let Some(btn) = st.held_mouse_button.take() {
                    injector.mouse_up(btn);
                }
            }
            keep
        });

        for rule in rules {
            if !rule.enabled || rule.trigger_mask == 0 {
                continue;
            }

            let triggered = (effective_raw_buttons & rule.trigger_mask) == rule.trigger_mask;
            let state = self.states.entry(rule.id.clone()).or_default();
            let rising_edge = triggered && !state.was_triggered;
            let falling_edge = !triggered && state.was_triggered;
            state.was_triggered = triggered;

            if triggered && rule.suppress_trigger {
                out.suppressed_raw_mask |= rule.trigger_mask;
            }

            let mut rule_active_now = false;

            // If this rule previously held an OS mouse button down, release it immediately
            // whenever the rule was edited away from holding that exact mouse button.
            if let Some(held_btn) = state.held_mouse_button {
                let still_same_hold = matches!(
                    &rule.kind,
                    MacroKind::KeyboardMouse {
                        action: KeyboardMouseAction::MouseClick {
                            button,
                            hold_while_pressed: true,
                        },
                    } if *button == held_btn
                );
                if !still_same_hold {
                    injector.mouse_up(held_btn);
                    state.held_mouse_button = None;
                }
            }

            match &rule.kind {
                MacroKind::ComboRemap { target } => {
                    if triggered {
                        activate_target(&mut virtual_overlay, *target);
                        rule_active_now = true;
                    }
                }
                MacroKind::ToggleHold { target } => {
                    if rising_edge {
                        state.latched = !state.latched;
                    }
                    if state.latched {
                        activate_target(&mut virtual_overlay, *target);
                        rule_active_now = true;
                    }
                }
                MacroKind::Turbo {
                    target,
                    rate_hz,
                    toggle_mode,
                } => {
                    if *toggle_mode {
                        if rising_edge {
                            state.latched = !state.latched;
                            if state.latched {
                                state.turbo_origin_ms = now_ms;
                            }
                        }
                    } else {
                        if rising_edge {
                            state.turbo_origin_ms = now_ms;
                        }
                        state.latched = triggered;
                    }

                    if state.latched {
                        rule_active_now = true;
                        let hz = rate_hz.clamp(0.5, 60.0) as f64;
                        let period_ms = (1000.0 / hz).max(16.0);
                        let half_period = period_ms / 2.0;
                        let elapsed = now_ms.saturating_sub(state.turbo_origin_ms) as f64;
                        let phase = elapsed % period_ms;
                        if phase < half_period {
                            activate_target(&mut virtual_overlay, *target);
                        }
                    }
                }
                MacroKind::Sequence {
                    steps,
                    repeat_while_held,
                } => {
                    if rising_edge && !state.seq_running && !steps.is_empty() {
                        state.seq_running = true;
                        state.seq_index = 0;
                        state.seq_wait_until_ms = now_ms;
                        state.seq_held_targets.clear();
                    }

                    if state.seq_running {
                        advance_sequence(state, steps, *repeat_while_held, triggered, now_ms);
                    }

                    if state.seq_running || !state.seq_held_targets.is_empty() {
                        for &target in &state.seq_held_targets {
                            activate_target(&mut virtual_overlay, target);
                        }
                        rule_active_now = true;
                    }
                }
                MacroKind::KeyboardMouse { action } => match action {
                    KeyboardMouseAction::KeyCombo { keys, .. } => {
                        if rising_edge && !keys.is_empty() {
                            injector.send_key_combo_tap(keys);
                            rule_active_now = true;
                        } else if triggered {
                            rule_active_now = true;
                        }
                    }
                    KeyboardMouseAction::MouseClick {
                        button,
                        hold_while_pressed,
                    } => {
                        if *hold_while_pressed {
                            if rising_edge {
                                injector.mouse_down(*button);
                                state.held_mouse_button = Some(*button);
                            } else if falling_edge {
                                if let Some(b) = state.held_mouse_button.take() {
                                    injector.mouse_up(b);
                                }
                            }
                            if state.held_mouse_button.is_some() {
                                rule_active_now = true;
                            }
                        } else if rising_edge {
                            injector.send_mouse_click(*button);
                            rule_active_now = true;
                        } else if triggered {
                            rule_active_now = true;
                        }
                    }
                    KeyboardMouseAction::MouseMove {
                        dx,
                        dy,
                        repeat_interval_ms,
                    } => {
                        if rising_edge {
                            injector.mouse_move_rel(*dx, *dy);
                            state.next_mouse_move_ms =
                                now_ms.saturating_add((*repeat_interval_ms).max(1) as u64);
                            rule_active_now = true;
                        } else if triggered {
                            rule_active_now = true;
                            if *repeat_interval_ms > 0 && now_ms >= state.next_mouse_move_ms {
                                injector.mouse_move_rel(*dx, *dy);
                                state.next_mouse_move_ms =
                                    now_ms.saturating_add(*repeat_interval_ms as u64);
                            }
                        }
                    }
                },
            }

            if rule_active_now {
                out.active_macro_ids.push(rule.id.clone());
            }
        }

        out.forced_buttons = virtual_overlay.w_buttons;
        out.forced_lt = virtual_overlay.b_left_trigger;
        out.forced_rt = virtual_overlay.b_right_trigger;
        out
    }
}

/// Steps through a timed macro sequence up to `now_ms`.
fn advance_sequence(
    state: &mut RuleRuntimeState,
    steps: &[MacroStep],
    repeat_while_held: bool,
    triggered: bool,
    now_ms: u64,
) {
    // Guard against zero-delay infinite loops when repeat_while_held is true.
    let max_ops = steps.len().saturating_mul(2).max(1);
    let mut ops = 0usize;

    while state.seq_running && now_ms >= state.seq_wait_until_ms && ops < max_ops {
        ops += 1;
        if state.seq_index >= steps.len() {
            state.seq_held_targets.clear();
            if repeat_while_held && triggered && !steps.is_empty() {
                state.seq_index = 0;
                // Ensure at least one tick passes if the sequence contains no Delay steps.
                let has_delay = steps.iter().any(|s| matches!(s, MacroStep::Delay { ms } if *ms > 0));
                if !has_delay {
                    break;
                }
                continue;
            } else {
                state.seq_running = false;
                break;
            }
        }

        match &steps[state.seq_index] {
            MacroStep::Press { target } => {
                state.seq_held_targets.insert(*target);
                state.seq_index += 1;
            }
            MacroStep::Release { target } => {
                state.seq_held_targets.remove(target);
                state.seq_index += 1;
            }
            MacroStep::Delay { ms } => {
                state.seq_index += 1;
                if *ms > 0 {
                    state.seq_wait_until_ms = now_ms.saturating_add(*ms as u64);
                    break;
                }
            }
        }
    }
}

/// Live timed-sequence macro recorder attached to a device during recording.
#[derive(Debug, Clone)]
pub struct MacroRecorder {
    started_at_ms: u64,
    last_event_ms: u64,
    prev_buttons: u16,
    prev_lt: bool,
    prev_rt: bool,
    steps: Vec<MacroStep>,
    initialized: bool,
}

impl MacroRecorder {
    pub fn start(now_ms: u64) -> Self {
        Self {
            started_at_ms: now_ms,
            last_event_ms: now_ms,
            prev_buttons: 0,
            prev_lt: false,
            prev_rt: false,
            steps: Vec::new(),
            initialized: false,
        }
    }

    /// Feeds the current virtual Xbox 360 report into the recorder.
    pub fn record_report(&mut self, report: &XusbReport, now_ms: u64) {
        let lt_now = report.b_left_trigger >= 128;
        let rt_now = report.b_right_trigger >= 128;

        if !self.initialized {
            self.prev_buttons = report.w_buttons;
            self.prev_lt = lt_now;
            self.prev_rt = rt_now;
            self.initialized = true;
            return;
        }

        let mut transitions: Vec<MacroStep> = Vec::new();
        for &target in &ALL_XBOX_TARGETS {
            let (was, now) = match target {
                XboxTarget::LT => (self.prev_lt, lt_now),
                XboxTarget::RT => (self.prev_rt, rt_now),
                other => {
                    let bit = other.xusb_bit().unwrap_or(0);
                    ((self.prev_buttons & bit) != 0, (report.w_buttons & bit) != 0)
                }
            };
            if !was && now {
                transitions.push(MacroStep::Press { target });
            } else if was && !now {
                transitions.push(MacroStep::Release { target });
            }
        }

        if !transitions.is_empty() {
            if !self.steps.is_empty() && now_ms > self.last_event_ms {
                let delta = (now_ms - self.last_event_ms).min(u32::MAX as u64) as u32;
                if delta > 0 {
                    self.steps.push(MacroStep::Delay { ms: delta });
                }
            }
            self.steps.extend(transitions);
            self.last_event_ms = now_ms;
        }

        self.prev_buttons = report.w_buttons;
        self.prev_lt = lt_now;
        self.prev_rt = rt_now;
    }

    /// Finalizes recording, releasing any still-held targets and returning `MacroRecordResult`.
    pub fn finish(mut self, now_ms: u64) -> MacroRecordResult {
        let mut dangling: Vec<MacroStep> = Vec::new();
        for &target in &ALL_XBOX_TARGETS {
            let held = match target {
                XboxTarget::LT => self.prev_lt,
                XboxTarget::RT => self.prev_rt,
                other => {
                    let bit = other.xusb_bit().unwrap_or(0);
                    (self.prev_buttons & bit) != 0
                }
            };
            if held {
                dangling.push(MacroStep::Release { target });
            }
        }

        if !dangling.is_empty() && !self.steps.is_empty() {
            let delta = now_ms.saturating_sub(self.last_event_ms).min(u32::MAX as u64) as u32;
            if delta > 0 {
                self.steps.push(MacroStep::Delay { ms: delta });
            }
            self.steps.extend(dangling);
        }

        let duration_ms = now_ms
            .saturating_sub(self.started_at_ms)
            .min(u32::MAX as u64) as u32;

        let message_tr = if self.steps.is_empty() {
            "Kayıt sırasında hiçbir tuş girişi algılanmadı.".to_string()
        } else {
            format!("{} adımlı kombo dizisi kaydedildi.", self.steps.len())
        };

        MacroRecordResult {
            steps: self.steps,
            duration_ms,
            message_tr,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::buttons;
    use crate::sendinput::NoopInjector;
    use std::sync::Mutex;

    #[derive(Default)]
    struct MockInjector {
        events: Mutex<Vec<String>>,
    }

    impl InputInjector for MockInjector {
        fn key_down(&self, vk: u16) {
            self.events.lock().unwrap().push(format!("KD:{:#04X}", vk));
        }
        fn key_up(&self, vk: u16) {
            self.events.lock().unwrap().push(format!("KU:{:#04X}", vk));
        }
        fn mouse_down(&self, button: MouseButton) {
            self.events.lock().unwrap().push(format!("MD:{:?}", button));
        }
        fn mouse_up(&self, button: MouseButton) {
            self.events.lock().unwrap().push(format!("MU:{:?}", button));
        }
        fn mouse_move_rel(&self, dx: i32, dy: i32) {
            self.events
                .lock()
                .unwrap()
                .push(format!("MM:{},{}", dx, dy));
        }
    }

    #[test]
    fn timed_sequence_macro_plays_with_exact_millisecond_timing() {
        let rule = MacroRule {
            id: "seq-1".into(),
            name: "X then A".into(),
            enabled: true,
            trigger_mask: buttons::Y,
            trigger_is_combo: false,
            suppress_trigger: true,
            kind: MacroKind::Sequence {
                steps: vec![
                    MacroStep::Press {
                        target: XboxTarget::X,
                    },
                    MacroStep::Delay { ms: 50 },
                    MacroStep::Release {
                        target: XboxTarget::X,
                    },
                    MacroStep::Delay { ms: 30 },
                    MacroStep::Press {
                        target: XboxTarget::A,
                    },
                    MacroStep::Delay { ms: 40 },
                    MacroStep::Release {
                        target: XboxTarget::A,
                    },
                ],
                repeat_while_held: false,
            },
        };

        let mut engine = MacroEngineState::new();
        let inj = NoopInjector;

        // t=100ms: trigger rising edge -> X pressed immediately
        let o0 = engine.tick(buttons::Y, &[rule.clone()], 100, &inj);
        assert_eq!(o0.forced_buttons, buttons::X as u16);
        assert_eq!(o0.suppressed_raw_mask, buttons::Y);

        // t=149ms: still holding X
        let o1 = engine.tick(0, &[rule.clone()], 149, &inj);
        assert_eq!(o1.forced_buttons, buttons::X as u16);

        // t=150ms: X released, waiting 30ms before A
        let o2 = engine.tick(0, &[rule.clone()], 150, &inj);
        assert_eq!(o2.forced_buttons, 0);

        // t=180ms: A pressed!
        let o3 = engine.tick(0, &[rule.clone()], 180, &inj);
        assert_eq!(o3.forced_buttons, buttons::A as u16);

        // t=220ms: A released, sequence finished!
        let o4 = engine.tick(0, &[rule.clone()], 220, &inj);
        assert_eq!(o4.forced_buttons, 0);
        assert!(o4.active_macro_ids.is_empty());
    }

    #[test]
    fn turbo_and_toggle_hold_state_machines_work_cleanly() {
        let turbo_rule = MacroRule {
            id: "turbo-a".into(),
            name: "Turbo A 10Hz".into(),
            enabled: true,
            trigger_mask: buttons::A,
            trigger_is_combo: false,
            suppress_trigger: true,
            kind: MacroKind::Turbo {
                target: XboxTarget::A,
                rate_hz: 10.0, // 100ms period -> 50ms ON, 50ms OFF
                toggle_mode: false,
            },
        };
        let toggle_rule = MacroRule {
            id: "toggle-l3".into(),
            name: "Sprint Toggle".into(),
            enabled: true,
            trigger_mask: buttons::RIGHT_THUMB,
            trigger_is_combo: false,
            suppress_trigger: true,
            kind: MacroKind::ToggleHold {
                target: XboxTarget::L3,
            },
        };

        let rules = [turbo_rule, toggle_rule];
        let mut engine = MacroEngineState::new();
        let inj = NoopInjector;

        // Turbo: t=0..49ms ON, t=50..99ms OFF, t=100..149ms ON
        assert_eq!(
            engine.tick(buttons::A, &rules, 0, &inj).forced_buttons,
            buttons::A as u16
        );
        assert_eq!(
            engine.tick(buttons::A, &rules, 40, &inj).forced_buttons,
            buttons::A as u16
        );
        assert_eq!(engine.tick(buttons::A, &rules, 60, &inj).forced_buttons, 0);
        assert_eq!(
            engine.tick(buttons::A, &rules, 110, &inj).forced_buttons,
            buttons::A as u16
        );
        // Release A -> turbo stops
        assert_eq!(engine.tick(0, &rules, 120, &inj).forced_buttons, 0);

        // ToggleHold: press R3 once -> L3 latched ON even after R3 released
        assert_eq!(
            engine
                .tick(buttons::RIGHT_THUMB, &rules, 200, &inj)
                .forced_buttons,
            buttons::LEFT_THUMB as u16
        );
        assert_eq!(
            engine.tick(0, &rules, 250, &inj).forced_buttons,
            buttons::LEFT_THUMB as u16
        );
        // Press R3 second time -> L3 unlatched OFF
        assert_eq!(
            engine
                .tick(buttons::RIGHT_THUMB, &rules, 300, &inj)
                .forced_buttons,
            0
        );
        assert_eq!(engine.tick(0, &rules, 350, &inj).forced_buttons, 0);
    }

    #[test]
    fn keyboard_mouse_macros_emit_exact_sendinput_sequence() {
        let rules = vec![
            MacroRule {
                id: "kb-shot".into(),
                name: "Ctrl+Shift+S".into(),
                enabled: true,
                trigger_mask: buttons::BACK | buttons::START,
                trigger_is_combo: true,
                suppress_trigger: true,
                kind: MacroKind::KeyboardMouse {
                    action: KeyboardMouseAction::KeyCombo {
                        keys: vec![0x11, 0x10, 0x53],
                        key_labels: vec!["Ctrl".into(), "Shift".into(), "S".into()],
                    },
                },
            },
            MacroRule {
                id: "mouse-hold".into(),
                name: "Hold Right Click".into(),
                enabled: true,
                trigger_mask: buttons::B,
                trigger_is_combo: false,
                suppress_trigger: true,
                kind: MacroKind::KeyboardMouse {
                    action: KeyboardMouseAction::MouseClick {
                        button: MouseButton::Right,
                        hold_while_pressed: true,
                    },
                },
            },
        ];

        let mut engine = MacroEngineState::new();
        let inj = MockInjector::default();

        // Press Back+Start
        engine.tick(buttons::BACK | buttons::START, &rules, 10, &inj);
        // Hold B then release B
        engine.tick(buttons::B, &rules, 20, &inj);
        engine.tick(0, &rules, 40, &inj);

        let evs = inj.events.lock().unwrap().clone();
        assert_eq!(
            evs,
            vec![
                "KD:0x11", "KD:0x10", "KD:0x53", "KU:0x53", "KU:0x10", "KU:0x11", "MD:Right",
                "MU:Right"
            ]
        );
    }

    #[test]
    fn macro_recorder_captures_press_delay_release_steps() {
        let mut rec = MacroRecorder::start(1000);
        rec.record_report(&XusbReport::default(), 1000);

        let mut r1 = XusbReport::default();
        r1.w_buttons = buttons::X as u16;
        rec.record_report(&r1, 1050);

        rec.record_report(&XusbReport::default(), 1130);

        let mut r2 = XusbReport::default();
        r2.b_right_trigger = 255;
        rec.record_report(&r2, 1200);

        let result = rec.finish(1260);
        assert_eq!(
            result.steps,
            vec![
                MacroStep::Press {
                    target: XboxTarget::X
                },
                MacroStep::Delay { ms: 80 },
                MacroStep::Release {
                    target: XboxTarget::X
                },
                MacroStep::Delay { ms: 70 },
                MacroStep::Press {
                    target: XboxTarget::RT
                },
                MacroStep::Delay { ms: 60 },
                MacroStep::Release {
                    target: XboxTarget::RT
                },
            ]
        );
        assert_eq!(result.duration_ms, 260);
    }

    #[test]
    fn editing_active_mouse_hold_rule_releases_held_mouse_button_immediately() {
        let mut engine = MacroEngineState::new();
        let inj = MockInjector::default();

        let hold_rule = MacroRule {
            id: "mouse-1".into(),
            name: "Hold Left".into(),
            enabled: true,
            trigger_mask: buttons::A,
            trigger_is_combo: false,
            suppress_trigger: true,
            kind: MacroKind::KeyboardMouse {
                action: KeyboardMouseAction::MouseClick {
                    button: MouseButton::Left,
                    hold_while_pressed: true,
                },
            },
        };

        // Hold A -> Left mouse button pressed down
        engine.tick(buttons::A, std::slice::from_ref(&hold_rule), 10, &inj);

        // User edits same rule ID in-place (changes to non-hold click or different button)
        let edited_rule = MacroRule {
            kind: MacroKind::KeyboardMouse {
                action: KeyboardMouseAction::MouseClick {
                    button: MouseButton::Left,
                    hold_while_pressed: false,
                },
            },
            ..hold_rule
        };
        engine.tick(buttons::A, std::slice::from_ref(&edited_rule), 20, &inj);

        let evs = inj.events.lock().unwrap().clone();
        assert_eq!(evs, vec!["MD:Left", "MU:Left"]);
    }
}
