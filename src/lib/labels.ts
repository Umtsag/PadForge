import {
  ALL_XBOX_TARGETS,
  BUTTON_BITS,
  formatButtonMask,
  type AxesProfile,
  type AxisConfig,
  type GamepadProfile,
  type InputBinding,
  type MacroRule,
  type MouseButton,
  type ResponseCurve,
  type XboxAxisTarget,
  type XboxTarget,
} from "../types/protocol";

export interface TargetMeta {
  target: XboxTarget;
  shortLabel: string;
  labelTr: string;
  promptTr: string;
  isTrigger?: boolean;
  bit?: number;
}

export const TARGET_META: Record<XboxTarget, TargetMeta> = {
  A: {
    target: "A",
    shortLabel: "A",
    labelTr: "A Tuşu",
    promptTr: "A tuşuna bas",
    bit: BUTTON_BITS.A,
  },
  B: {
    target: "B",
    shortLabel: "B",
    labelTr: "B Tuşu",
    promptTr: "B tuşuna bas",
    bit: BUTTON_BITS.B,
  },
  X: {
    target: "X",
    shortLabel: "X",
    labelTr: "X Tuşu",
    promptTr: "X tuşuna bas",
    bit: BUTTON_BITS.X,
  },
  Y: {
    target: "Y",
    shortLabel: "Y",
    labelTr: "Y Tuşu",
    promptTr: "Y tuşuna bas",
    bit: BUTTON_BITS.Y,
  },
  LB: {
    target: "LB",
    shortLabel: "LB",
    labelTr: "LB (Sol Omuz)",
    promptTr: "LB omuz tuşuna bas",
    bit: BUTTON_BITS.LEFT_SHOULDER,
  },
  RB: {
    target: "RB",
    shortLabel: "RB",
    labelTr: "RB (Sağ Omuz)",
    promptTr: "RB omuz tuşuna bas",
    bit: BUTTON_BITS.RIGHT_SHOULDER,
  },
  LT: {
    target: "LT",
    shortLabel: "LT",
    labelTr: "LT (Sol Tetik)",
    promptTr: "LT tetiğine bas (veya makro tuşuna / kombinasyona bas)",
    isTrigger: true,
    bit: BUTTON_BITS.RAW_LT_BIT,
  },
  RT: {
    target: "RT",
    shortLabel: "RT",
    labelTr: "RT (Sağ Tetik)",
    promptTr: "RT tetiğine bas (veya makro tuşuna / kombinasyona bas)",
    isTrigger: true,
    bit: BUTTON_BITS.RAW_RT_BIT,
  },
  L3: {
    target: "L3",
    shortLabel: "L3",
    labelTr: "L3 (Sol Çubuk Basma)",
    promptTr: "Sol analog çubuğa bas (L3)",
    bit: BUTTON_BITS.LEFT_THUMB,
  },
  R3: {
    target: "R3",
    shortLabel: "R3",
    labelTr: "R3 (Sağ Çubuk Basma)",
    promptTr: "Sağ analog çubuğa bas (R3)",
    bit: BUTTON_BITS.RIGHT_THUMB,
  },
  Back: {
    target: "Back",
    shortLabel: "Back",
    labelTr: "Back / Görünüm",
    promptTr: "Back (Seçim / Görünüm) tuşuna bas",
    bit: BUTTON_BITS.BACK,
  },
  Start: {
    target: "Start",
    shortLabel: "Start",
    labelTr: "Start / Menü",
    promptTr: "Start (Menü) tuşuna bas",
    bit: BUTTON_BITS.START,
  },
  Guide: {
    target: "Guide",
    shortLabel: "Guide",
    labelTr: "Xbox Guide",
    promptTr: "Orta Xbox Guide tuşuna bas",
    bit: BUTTON_BITS.GUIDE,
  },
  DpadUp: {
    target: "DpadUp",
    shortLabel: "D-↑",
    labelTr: "D-Pad Yukarı",
    promptTr: "D-Pad Yukarı yönüne bas",
    bit: BUTTON_BITS.DPAD_UP,
  },
  DpadDown: {
    target: "DpadDown",
    shortLabel: "D-↓",
    labelTr: "D-Pad Aşağı",
    promptTr: "D-Pad Aşağı yönüne bas",
    bit: BUTTON_BITS.DPAD_DOWN,
  },
  DpadLeft: {
    target: "DpadLeft",
    shortLabel: "D-←",
    labelTr: "D-Pad Sol",
    promptTr: "D-Pad Sol yönüne bas",
    bit: BUTTON_BITS.DPAD_LEFT,
  },
  DpadRight: {
    target: "DpadRight",
    shortLabel: "D-→",
    labelTr: "D-Pad Sağ",
    promptTr: "D-Pad Sağ yönüne bas",
    bit: BUTTON_BITS.DPAD_RIGHT,
  },
};

export const PHYSICAL_BUTTON_OPTIONS: { label: string; bit: number }[] = [
  { label: "A", bit: BUTTON_BITS.A },
  { label: "B", bit: BUTTON_BITS.B },
  { label: "X", bit: BUTTON_BITS.X },
  { label: "Y", bit: BUTTON_BITS.Y },
  { label: "LB", bit: BUTTON_BITS.LEFT_SHOULDER },
  { label: "RB", bit: BUTTON_BITS.RIGHT_SHOULDER },
  { label: "L3", bit: BUTTON_BITS.LEFT_THUMB },
  { label: "R3", bit: BUTTON_BITS.RIGHT_THUMB },
  { label: "Back", bit: BUTTON_BITS.BACK },
  { label: "Start", bit: BUTTON_BITS.START },
  { label: "Guide", bit: BUTTON_BITS.GUIDE },
  { label: "D-Pad ↑", bit: BUTTON_BITS.DPAD_UP },
  { label: "D-Pad ↓", bit: BUTTON_BITS.DPAD_DOWN },
  { label: "D-Pad ←", bit: BUTTON_BITS.DPAD_LEFT },
  { label: "D-Pad →", bit: BUTTON_BITS.DPAD_RIGHT },
  { label: "Ham LT", bit: BUTTON_BITS.RAW_LT_BIT },
  { label: "Ham RT", bit: BUTTON_BITS.RAW_RT_BIT },
];

export const RAW_AXIS_LABELS = [
  "Eksen 1 (Sol X)",
  "Eksen 2 (Sol Y)",
  "Eksen 3 (Sağ X)",
  "Eksen 4 (Sağ Y)",
  "Eksen 5 (LT / Z)",
  "Eksen 6 (RT / Rz)",
];

export const XBOX_AXIS_LABELS: Record<XboxAxisTarget, string> = {
  LeftX: "Sol Analog (Yatay)",
  LeftY: "Sol Analog (Dikey)",
  RightX: "Sağ Analog (Yatay)",
  RightY: "Sağ Analog (Dikey)",
};

export const CURVE_LABELS: Record<ResponseCurve, { label: string; desc: string }> = {
  Linear: {
    label: "Doğrusal",
    desc: "Bire bir tepki, dengeli kontrol",
  },
  Smooth: {
    label: "Yumuşak",
    desc: "Merkezde hassas nişan, kenarda hızlı",
  },
  Aggressive: {
    label: "Agresif",
    desc: "Anında hızlı tepki, kısa hareket yolu",
  },
};

export const MOUSE_BUTTON_LABELS: Record<MouseButton, string> = {
  Left: "Sol Tık",
  Right: "Sağ Tık",
  Middle: "Orta Tık",
  X1: "Yan Tuş 1 (Geri)",
  X2: "Yan Tuş 2 (İleri)",
};

export const VK_KEY_PRESETS: { code: number; label: string; isModifier?: boolean }[] = [
  { code: 0x11, label: "Ctrl", isModifier: true },
  { code: 0x10, label: "Shift", isModifier: true },
  { code: 0x12, label: "Alt", isModifier: true },
  { code: 0x5b, label: "Win", isModifier: true },
  { code: 0x20, label: "Space" },
  { code: 0x0d, label: "Enter" },
  { code: 0x1b, label: "Esc" },
  { code: 0x09, label: "Tab" },
  { code: 0x2c, label: "PrtScr" },
  { code: 0x41, label: "A" },
  { code: 0x43, label: "C" },
  { code: 0x44, label: "D" },
  { code: 0x45, label: "E" },
  { code: 0x46, label: "F" },
  { code: 0x47, label: "G" },
  { code: 0x4d, label: "M" },
  { code: 0x50, label: "P" },
  { code: 0x51, label: "Q" },
  { code: 0x52, label: "R" },
  { code: 0x53, label: "S" },
  { code: 0x56, label: "V" },
  { code: 0x57, label: "W" },
  { code: 0x58, label: "X" },
  { code: 0x5a, label: "Z" },
  { code: 0x70, label: "F1" },
  { code: 0x71, label: "F2" },
  { code: 0x72, label: "F3" },
  { code: 0x73, label: "F4" },
  { code: 0x74, label: "F5" },
  { code: 0x7a, label: "F11" },
  { code: 0x7b, label: "F12" },
];

export const BUILTIN_PROFILE_IDS = new Set<string>([
  "profile-claws-fix",
  "profile-standard-xbox",
  "profile-dinput-universal",
]);

export function isBuiltinProfileId(id: string): boolean {
  return BUILTIN_PROFILE_IDS.has(id);
}

/** Extracts a readable error string from Tauri v2 plain-string rejections or Error instances. */
export function formatErrorMessage(err: unknown, fallback: string): string {
  if (typeof err === "string" && err.trim().length > 0) return err.trim();
  if (err instanceof Error && err.message.trim().length > 0) return err.message.trim();
  if (
    err &&
    typeof err === "object" &&
    "message" in err &&
    typeof (err as { message?: unknown }).message === "string" &&
    (err as { message: string }).message.trim().length > 0
  ) {
    return (err as { message: string }).message.trim();
  }
  return fallback;
}

/** Normalizes AxisDigital threshold to integer percentage 1..=100 (handling legacy 0..1 floats). */
export function normalizeAxisThresholdPct(threshold: number): number {
  if (!Number.isFinite(threshold)) return 45;
  if (threshold > 0 && threshold <= 1) {
    return Math.max(1, Math.min(100, Math.round(threshold * 100)));
  }
  return Math.max(1, Math.min(100, Math.round(threshold)));
}

export function formatBindingSummary(binding?: InputBinding): string {
  if (!binding || binding.type === "Default") return "Varsayılan";
  switch (binding.type) {
    case "Disabled":
      return "Devre Dışı";
    case "SingleButton":
      return formatButtonMask(binding.mask);
    case "Combo": {
      const a = formatButtonMask(binding.primary_mask);
      const b = formatButtonMask(binding.secondary_mask);
      return `${a} + ${b}${binding.suppress_sources ? " (Gizli)" : ""}`;
    }
    case "AxisDigital":
      return `Eksen ${binding.axis + 1} (${binding.positive ? "+" : "-"} ≥%${normalizeAxisThresholdPct(binding.threshold)})`;
    case "AxisAnalog":
      return `Analog Eksen ${binding.axis + 1}${binding.invert ? " (Ters)" : ""}`;
  }
}

export function formatMacroKindLabel(rule: MacroRule): string {
  switch (rule.kind.type) {
    case "ComboRemap":
      return "Kombinasyon";
    case "Sequence":
      return "Kombo Dizisi";
    case "Turbo":
      return "Turbo / Seri Ateş";
    case "ToggleHold":
      return "Basılı Tutma Kilidi";
    case "KeyboardMouse":
      return "Klavye & Mouse";
  }
}

export function formatMacroActionSummary(rule: MacroRule): string {
  switch (rule.kind.type) {
    case "ComboRemap":
      return `Hedef: ${TARGET_META[rule.kind.target].labelTr}`;
    case "Sequence":
      return `${rule.kind.steps.length} adım${rule.kind.repeat_while_held ? " • Basılı tutuldukça tekrarla" : ""}`;
    case "Turbo":
      return `${TARGET_META[rule.kind.target].shortLabel} • ${rule.kind.rate_hz} Hz (${rule.kind.toggle_mode ? "Aç-Kapa" : "Basılı Tut"})`;
    case "ToggleHold":
      return `${TARGET_META[rule.kind.target].labelTr} kilitli basılı tut`;
    case "KeyboardMouse": {
      const act = rule.kind.action;
      if (act.type === "KeyCombo") {
        return act.key_labels.length > 0 ? act.key_labels.join(" + ") : "Tuş seçilmedi";
      }
      if (act.type === "MouseClick") {
        return `Mouse ${MOUSE_BUTTON_LABELS[act.button]}${act.hold_while_pressed ? " (Basılı Tut)" : ""}`;
      }
      return `Mouse Hareket (X:${act.dx}, Y:${act.dy} / ${act.repeat_interval_ms}ms)`;
    }
  }
}

export function countBits(mask: number): number {
  let n = mask >>> 0;
  let c = 0;
  while (n) {
    c += n & 1;
    n >>>= 1;
  }
  return c;
}

export function makeDefaultAxisConfig(sourceAxis: number): AxisConfig {
  return {
    source_axis: sourceAxis,
    invert: false,
    deadzone_pct: 6,
    sensitivity: 1.0,
    curve: "Linear",
    min: -32768,
    max: 32767,
    center: 0,
  };
}

export function makeDefaultAxesProfile(): AxesProfile {
  return {
    left_x: makeDefaultAxisConfig(0),
    left_y: makeDefaultAxisConfig(1),
    right_x: makeDefaultAxisConfig(2),
    right_y: makeDefaultAxisConfig(3),
  };
}

export function createBlankProfile(
  name: string,
  vidPid: string | null,
): GamepadProfile {
  const bindings: Partial<Record<XboxTarget, InputBinding>> = {};
  for (const t of ALL_XBOX_TARGETS) {
    bindings[t] = { type: "Default" };
  }
  return {
    id: `profile-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name,
    device_vid_pid: vidPid,
    enable_rumble: true,
    ignored_buttons_mask: 0,
    ignore_raw_lt: false,
    ignore_raw_rt: false,
    bindings,
    axes: makeDefaultAxesProfile(),
    macros: [],
  };
}

export function duplicateProfile(
  source: GamepadProfile,
  newName: string,
): GamepadProfile {
  const copy = JSON.parse(JSON.stringify(source)) as GamepadProfile;
  copy.id = `profile-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  copy.name = newName;
  return copy;
}

export function isBindingCustomized(
  target: XboxTarget,
  binding?: InputBinding,
): boolean {
  if (!binding || binding.type === "Default") return false;
  if (
    binding.type === "SingleButton" &&
    target !== "LT" &&
    target !== "RT" &&
    TARGET_META[target].bit !== undefined &&
    binding.mask === TARGET_META[target].bit
  ) {
    return false;
  }
  return true;
}
