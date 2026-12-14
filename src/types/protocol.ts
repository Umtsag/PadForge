/**
 * PadForge shared IPC & domain protocol contract.
 * 1:1 mirror of `src-tauri/src/protocol.rs`.
 */

export const BUTTON_BITS = {
  DPAD_UP: 0x0001,
  DPAD_DOWN: 0x0002,
  DPAD_LEFT: 0x0004,
  DPAD_RIGHT: 0x0008,
  START: 0x0010,
  BACK: 0x0020,
  LEFT_THUMB: 0x0040, // L3
  RIGHT_THUMB: 0x0080, // R3
  LEFT_SHOULDER: 0x0100, // LB
  RIGHT_SHOULDER: 0x0200, // RB
  GUIDE: 0x0400,
  A: 0x1000,
  B: 0x2000,
  X: 0x4000,
  Y: 0x8000,
  RAW_LT_BIT: 0x0001_0000,
  RAW_RT_BIT: 0x0002_0000,
} as const;

export type DeviceTransport = "XInput" | "DirectInput" | "Hid";

export interface PhysicalDevice {
  id: string;
  vid_pid: string;
  name: string;
  transport: DeviceTransport;
  slot_or_index: number;
  connected: boolean;
  active_enabled: boolean;
  virtual_slot: number | null;
  active_profile_id: string | null;
  instance_ids: string[];
  hid_hidden: boolean;
  warning_tr?: string | null;
}

export interface LiveTelemetry {
  device_id: string;
  raw_buttons: number;
  raw_lt: number;
  raw_rt: number;
  raw_axes: [number, number, number, number, number, number];
  raw_pov: number | null;
  out_buttons: number;
  out_lt: number;
  out_rt: number;
  out_lx: number;
  out_ly: number;
  out_rx: number;
  out_ry: number;
  virtual_connected: boolean;
  active_macro_ids: string[];
}

export interface BaselineScanResult {
  stuck_buttons: number;
  stuck_lt: boolean;
  stuck_rt: boolean;
  drifting_axes: number[];
  baseline_axes: [number, number, number, number, number, number];
  message_tr: string;
}

export type XboxTarget =
  | "A"
  | "B"
  | "X"
  | "Y"
  | "LB"
  | "RB"
  | "LT"
  | "RT"
  | "L3"
  | "R3"
  | "Back"
  | "Start"
  | "Guide"
  | "DpadUp"
  | "DpadDown"
  | "DpadLeft"
  | "DpadRight";

export const ALL_XBOX_TARGETS: XboxTarget[] = [
  "A",
  "B",
  "X",
  "Y",
  "LB",
  "RB",
  "LT",
  "RT",
  "L3",
  "R3",
  "Back",
  "Start",
  "Guide",
  "DpadUp",
  "DpadDown",
  "DpadLeft",
  "DpadRight",
];

export type XboxAxisTarget = "LeftX" | "LeftY" | "RightX" | "RightY";

export type WizardTarget =
  | { type: "Button"; target: XboxTarget }
  | { type: "Axis"; axis: XboxAxisTarget; positive: boolean };

export type ResponseCurve = "Linear" | "Smooth" | "Aggressive";

export type InputBinding =
  | { type: "Default" }
  | { type: "Disabled" }
  | { type: "SingleButton"; mask: number }
  | {
      type: "Combo";
      primary_mask: number;
      secondary_mask: number;
      suppress_sources: boolean;
    }
  | {
      type: "AxisDigital";
      axis: number;
      positive: boolean;
      threshold: number;
    }
  | {
      type: "AxisAnalog";
      axis: number;
      invert: boolean;
      min: number;
      max: number;
      deadzone: number;
      curve: ResponseCurve;
    };

export interface AxisConfig {
  source_axis: number;
  invert: boolean;
  deadzone_pct: number;
  sensitivity: number;
  curve: ResponseCurve;
  min: number;
  max: number;
  center: number;
}

export interface AxesProfile {
  left_x: AxisConfig;
  left_y: AxisConfig;
  right_x: AxisConfig;
  right_y: AxisConfig;
}

export type MacroStep =
  | { type: "Press"; target: XboxTarget }
  | { type: "Release"; target: XboxTarget }
  | { type: "Delay"; ms: number };

export type MouseButton = "Left" | "Right" | "Middle" | "X1" | "X2";

export type KeyboardMouseAction =
  | { type: "KeyCombo"; keys: number[]; key_labels: string[] }
  | { type: "MouseClick"; button: MouseButton; hold_while_pressed: boolean }
  | { type: "MouseMove"; dx: number; dy: number; repeat_interval_ms: number };

export type MacroKind =
  | { type: "ComboRemap"; target: XboxTarget }
  | { type: "Sequence"; steps: MacroStep[]; repeat_while_held: boolean }
  | { type: "Turbo"; target: XboxTarget; rate_hz: number; toggle_mode: boolean }
  | { type: "ToggleHold"; target: XboxTarget }
  | { type: "KeyboardMouse"; action: KeyboardMouseAction };

export interface MacroRule {
  id: string;
  name: string;
  enabled: boolean;
  trigger_mask: number;
  trigger_is_combo: boolean;
  suppress_trigger: boolean;
  kind: MacroKind;
}

export interface GamepadProfile {
  id: string;
  name: string;
  device_vid_pid: string | null;
  enable_rumble: boolean;
  ignored_buttons_mask: number;
  ignore_raw_lt: boolean;
  ignore_raw_rt: boolean;
  bindings: Partial<Record<XboxTarget, InputBinding>>;
  axes: AxesProfile;
  macros: MacroRule[];
}

export type DetectedInputKind =
  | "None"
  | "SingleButton"
  | "Combo"
  | "AxisDigital"
  | "AxisAnalog";

export interface DetectedAxisInfo {
  source_axis: number;
  invert: boolean;
}

export interface WizardStepCaptureResult {
  detected_kind: DetectedInputKind;
  binding: InputBinding | null;
  detected_axis: DetectedAxisInfo | null;
  conflict_with: XboxTarget | null;
  description_tr: string;
  timed_out: boolean;
}

export interface MacroRecordResult {
  steps: MacroStep[];
  duration_ms: number;
  message_tr: string;
}

export interface DriverStatus {
  vigem_installed: boolean;
  vigem_version: string | null;
  hidhide_installed: boolean;
  hidhide_cli_path: string | null;
  hidhide_active_cloaks: number;
  is_elevated: boolean;
  status_message_tr: string;
}

export interface CaptureWizardOptions {
  timeoutMs?: number;
  ignoredButtonsMask?: number;
  ignoreRawLt?: boolean;
  ignoreRawRt?: boolean;
  existingBindings?: Partial<Record<XboxTarget, InputBinding>>;
}

/**
 * Helper to format a physical button bitmask into readable Turkish button labels.
 */
export function formatButtonMask(mask: number): string {
  const names: string[] = [];
  if (mask & BUTTON_BITS.LEFT_THUMB) names.push("L3");
  if (mask & BUTTON_BITS.RIGHT_THUMB) names.push("R3");
  if (mask & BUTTON_BITS.LEFT_SHOULDER) names.push("LB");
  if (mask & BUTTON_BITS.RIGHT_SHOULDER) names.push("RB");
  if (mask & BUTTON_BITS.A) names.push("A");
  if (mask & BUTTON_BITS.B) names.push("B");
  if (mask & BUTTON_BITS.X) names.push("X");
  if (mask & BUTTON_BITS.Y) names.push("Y");
  if (mask & BUTTON_BITS.START) names.push("Start");
  if (mask & BUTTON_BITS.BACK) names.push("Back");
  if (mask & BUTTON_BITS.GUIDE) names.push("Guide");
  if (mask & BUTTON_BITS.DPAD_UP) names.push("D-Pad Yukarı");
  if (mask & BUTTON_BITS.DPAD_DOWN) names.push("D-Pad Aşağı");
  if (mask & BUTTON_BITS.DPAD_LEFT) names.push("D-Pad Sol");
  if (mask & BUTTON_BITS.DPAD_RIGHT) names.push("D-Pad Sağ");
  if (mask & BUTTON_BITS.RAW_LT_BIT) names.push("Ham LT");
  if (mask & BUTTON_BITS.RAW_RT_BIT) names.push("Ham RT");
  if (names.length === 0) {
    return mask === 0 ? "Yok" : `Tuş 0x${mask.toString(16).toUpperCase()}`;
  }
  return names.join(" + ");
}
