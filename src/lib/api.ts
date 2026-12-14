import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  ALL_XBOX_TARGETS,
  BUTTON_BITS,
  type AxesProfile,
  type BaselineScanResult,
  type CaptureWizardOptions,
  type DriverStatus,
  type GamepadProfile,
  type InputBinding,
  type LiveTelemetry,
  type MacroRecordResult,
  type PhysicalDevice,
  type WizardStepCaptureResult,
  type WizardTarget,
  type XboxTarget,
} from "../types/protocol";

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
  }
}

/** True when running inside the Tauri desktop WebView; false in standalone Vite browser dev mode. */
export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__);
}

/* -------------------------------------------------------------------------- */
/*  Realistic Dev-Mode Mock Store (active only when running in plain browser) */
/* -------------------------------------------------------------------------- */

function makeDefaultAxes(): AxesProfile {
  return {
    left_x: {
      source_axis: 0,
      invert: false,
      deadzone_pct: 6,
      sensitivity: 1.0,
      curve: "Linear",
      min: -32768,
      max: 32767,
      center: 0,
    },
    left_y: {
      source_axis: 1,
      invert: false,
      deadzone_pct: 6,
      sensitivity: 1.0,
      curve: "Linear",
      min: -32768,
      max: 32767,
      center: 0,
    },
    right_x: {
      source_axis: 2,
      invert: false,
      deadzone_pct: 8,
      sensitivity: 1.0,
      curve: "Smooth",
      min: -32768,
      max: 32767,
      center: 0,
    },
    right_y: {
      source_axis: 3,
      invert: false,
      deadzone_pct: 8,
      sensitivity: 1.0,
      curve: "Smooth",
      min: -32768,
      max: 32767,
      center: 0,
    },
  };
}

function makeDefaultBindings(): Partial<Record<XboxTarget, InputBinding>> {
  const bindings: Partial<Record<XboxTarget, InputBinding>> = {};
  for (const t of ALL_XBOX_TARGETS) {
    bindings[t] = { type: "Default" };
  }
  return bindings;
}

const mockState: {
  devices: PhysicalDevice[];
  profiles: GamepadProfile[];
  autostart: boolean;
  recordingDeviceId: string | null;
  recordingStartedAt: number;
  telemetryOverrides: Record<string, Partial<LiveTelemetry>>;
} = {
  devices: [
    {
      id: "xinput:0",
      vid_pid: "VID_056E&PID_2225",
      name: "Claw's Tactical Mortal",
      transport: "XInput",
      slot_or_index: 0,
      connected: true,
      active_enabled: true,
      virtual_slot: 0,
      active_profile_id: "profile-claws-fix",
      instance_ids: [
        "HID\\VID_056E&PID_2225&IG_00\\7&1A2B3C4D&0&0000",
        "USB\\VID_056E&PID_2225\\6&12345678&0&1",
      ],
      hid_hidden: true,
    },
    {
      id: "dinput:VID_054C&PID_0CE6:1",
      vid_pid: "VID_054C&PID_0CE6",
      name: "DualSense Wireless Controller",
      transport: "DirectInput",
      slot_or_index: 1,
      connected: true,
      active_enabled: false,
      virtual_slot: null,
      active_profile_id: "profile-dinput-universal",
      instance_ids: ["HID\\VID_054C&PID_0CE6\\8&9F8E7D6C&0&0000"],
      hid_hidden: false,
    },
  ],
  profiles: [
    {
      id: "profile-claws-fix",
      name: "Claw's Tactical Mortal (Tetik Düzeltme)",
      device_vid_pid: "VID_056E&PID_2225",
      enable_rumble: true,
      ignored_buttons_mask: 0,
      ignore_raw_lt: true,
      ignore_raw_rt: true,
      bindings: {
        ...makeDefaultBindings(),
        LT: {
          type: "Combo",
          primary_mask: BUTTON_BITS.LEFT_THUMB,
          secondary_mask: BUTTON_BITS.LEFT_SHOULDER,
          suppress_sources: true,
        },
        RT: {
          type: "Combo",
          primary_mask: BUTTON_BITS.LEFT_THUMB,
          secondary_mask: BUTTON_BITS.RIGHT_SHOULDER,
          suppress_sources: true,
        },
      },
      axes: makeDefaultAxes(),
      macros: [
        {
          id: "macro-turbo-a",
          name: "A Tuşu Seri Ateş (15 Hz)",
          enabled: false,
          trigger_mask: BUTTON_BITS.A,
          trigger_is_combo: false,
          suppress_trigger: true,
          kind: {
            type: "Turbo",
            target: "A",
            rate_hz: 15,
            toggle_mode: false,
          },
        },
        {
          id: "macro-sprint-toggle",
          name: "Koşma Kilidi (R3 Toggle)",
          enabled: true,
          trigger_mask: BUTTON_BITS.RIGHT_THUMB,
          trigger_is_combo: false,
          suppress_trigger: true,
          kind: {
            type: "ToggleHold",
            target: "L3",
          },
        },
        {
          id: "macro-screenshot",
          name: "Ekran Görüntüsü (Back + Start)",
          enabled: true,
          trigger_mask: BUTTON_BITS.BACK | BUTTON_BITS.START,
          trigger_is_combo: true,
          suppress_trigger: true,
          kind: {
            type: "KeyboardMouse",
            action: {
              type: "KeyCombo",
              keys: [0x11, 0x10, 0x53],
              key_labels: ["Ctrl", "Shift", "S"],
            },
          },
        },
      ],
    },
    {
      id: "profile-standard-xbox",
      name: "Standart Xbox 360",
      device_vid_pid: null,
      enable_rumble: true,
      ignored_buttons_mask: 0,
      ignore_raw_lt: false,
      ignore_raw_rt: false,
      bindings: makeDefaultBindings(),
      axes: makeDefaultAxes(),
      macros: [],
    },
    {
      id: "profile-dinput-universal",
      name: "Evrensel DirectInput → Xbox 360",
      device_vid_pid: "VID_054C&PID_0CE6",
      enable_rumble: false,
      ignored_buttons_mask: 0,
      ignore_raw_lt: false,
      ignore_raw_rt: false,
      bindings: makeDefaultBindings(),
      axes: makeDefaultAxes(),
      macros: [],
    },
  ],
  autostart: false,
  recordingDeviceId: null,
  recordingStartedAt: 0,
  telemetryOverrides: {},
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function clone<T>(val: T): T {
  return JSON.parse(JSON.stringify(val));
}

function defaultBitForTarget(target: XboxTarget): number {
  switch (target) {
    case "A":
      return BUTTON_BITS.A;
    case "B":
      return BUTTON_BITS.B;
    case "X":
      return BUTTON_BITS.X;
    case "Y":
      return BUTTON_BITS.Y;
    case "LB":
      return BUTTON_BITS.LEFT_SHOULDER;
    case "RB":
      return BUTTON_BITS.RIGHT_SHOULDER;
    case "L3":
      return BUTTON_BITS.LEFT_THUMB;
    case "R3":
      return BUTTON_BITS.RIGHT_THUMB;
    case "Back":
      return BUTTON_BITS.BACK;
    case "Start":
      return BUTTON_BITS.START;
    case "Guide":
      return BUTTON_BITS.GUIDE;
    case "DpadUp":
      return BUTTON_BITS.DPAD_UP;
    case "DpadDown":
      return BUTTON_BITS.DPAD_DOWN;
    case "DpadLeft":
      return BUTTON_BITS.DPAD_LEFT;
    case "DpadRight":
      return BUTTON_BITS.DPAD_RIGHT;
    case "LT":
      return BUTTON_BITS.RAW_LT_BIT;
    case "RT":
      return BUTTON_BITS.RAW_RT_BIT;
  }
}

/** Optional dev-mode helper allowing tests/studio controls to inject synthetic inputs in browser preview. */
export function setMockTelemetryOverride(
  deviceId: string,
  override: Partial<LiveTelemetry> | null,
): void {
  if (override === null) {
    delete mockState.telemetryOverrides[deviceId];
  } else {
    mockState.telemetryOverrides[deviceId] = override;
  }
}

const mockDeviceListeners = new Set<(devices: PhysicalDevice[]) => void>();

/** Optional dev-mode helper allowing browser preview/tests to simulate gamepad plug/unplug. */
export function setMockDeviceConnected(
  deviceId: string,
  connected: boolean,
): void {
  const dev = mockState.devices.find((d) => d.id === deviceId);
  if (!dev) return;
  dev.connected = connected;
  if (!connected) {
    dev.active_enabled = false;
    dev.virtual_slot = null;
    dev.hid_hidden = false;
  }
  const snapshot = clone(
    mockState.devices.filter((d) => d.connected !== false),
  );
  for (const fn of mockDeviceListeners) {
    fn(snapshot);
  }
}

/** Subscribe to real-time backend `"devices_changed"` hotplug events (Tauri) or mock updates (browser). */
export async function onDevicesChanged(
  handler: (devices: PhysicalDevice[]) => void,
): Promise<() => void> {
  if (isTauriRuntime()) {
    const unlisten = await listen<PhysicalDevice[]>(
      "devices_changed",
      (event) => {
        const list = Array.isArray(event.payload) ? event.payload : [];
        handler(list.filter((d) => d.connected !== false));
      },
    );
    return unlisten;
  }
  mockDeviceListeners.add(handler);
  return () => {
    mockDeviceListeners.delete(handler);
  };
}

/* -------------------------------------------------------------------------- */
/*  Public IPC API Wrapper (14 Tauri Commands)                                */
/* -------------------------------------------------------------------------- */

export async function listDevices(): Promise<PhysicalDevice[]> {
  if (isTauriRuntime()) {
    const devs = await invoke<PhysicalDevice[]>("list_devices");
    return devs.filter((d) => d.connected !== false);
  }
  return clone(mockState.devices.filter((d) => d.connected !== false));
}

export async function toggleDeviceActive(
  deviceId: string,
  enabled: boolean,
): Promise<PhysicalDevice> {
  if (isTauriRuntime()) {
    return invoke<PhysicalDevice>("toggle_device_active", { deviceId, enabled });
  }
  const dev = mockState.devices.find((d) => d.id === deviceId);
  if (!dev) throw new Error("Gamepad bulunamadı.");
  dev.active_enabled = enabled;
  if (enabled) {
    const usedSlots = new Set(
      mockState.devices
        .filter((d) => d.id !== deviceId && d.virtual_slot !== null)
        .map((d) => d.virtual_slot as number),
    );
    let slot = 0;
    while (usedSlots.has(slot) && slot < 4) slot++;
    dev.virtual_slot = slot < 4 ? slot : 0;
    dev.hid_hidden = true;
  } else {
    dev.virtual_slot = null;
    dev.hid_hidden = false;
  }
  return clone(dev);
}

export async function listProfiles(): Promise<GamepadProfile[]> {
  if (isTauriRuntime()) {
    return invoke<GamepadProfile[]>("list_profiles");
  }
  return clone(mockState.profiles);
}

export async function saveProfile(
  profile: GamepadProfile,
): Promise<GamepadProfile> {
  if (isTauriRuntime()) {
    return invoke<GamepadProfile>("save_profile", { profile });
  }
  const idx = mockState.profiles.findIndex((p) => p.id === profile.id);
  const copy = clone(profile);
  if (idx >= 0) {
    mockState.profiles[idx] = copy;
  } else {
    mockState.profiles.push(copy);
  }
  return clone(copy);
}

export async function deleteProfile(profileId: string): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>("delete_profile", { profileId });
  }
  mockState.profiles = mockState.profiles.filter((p) => p.id !== profileId);
  for (const dev of mockState.devices) {
    if (dev.active_profile_id === profileId) {
      dev.active_profile_id = mockState.profiles[0]?.id ?? null;
    }
  }
}

export async function selectDeviceProfile(
  deviceId: string,
  profileId: string,
): Promise<PhysicalDevice> {
  if (isTauriRuntime()) {
    return invoke<PhysicalDevice>("select_device_profile", {
      deviceId,
      profileId,
    });
  }
  const dev = mockState.devices.find((d) => d.id === deviceId);
  if (!dev) throw new Error("Gamepad bulunamadı.");
  dev.active_profile_id = profileId;
  return clone(dev);
}

export async function runBaselineScan(
  deviceId: string,
  durationMs = 1500,
): Promise<BaselineScanResult> {
  if (isTauriRuntime()) {
    return invoke<BaselineScanResult>("run_baseline_scan", {
      deviceId,
      durationMs,
    });
  }
  await sleep(Math.min(durationMs, 1500));
  const dev = mockState.devices.find((d) => d.id === deviceId);
  if (dev?.vid_pid === "VID_056E&PID_2225") {
    return {
      stuck_buttons: 0,
      stuck_lt: true,
      stuck_rt: true,
      drifting_axes: [],
      baseline_axes: [180, -120, 420, -210, 32767, 32767],
      message_tr:
        "LT ve RT tetikleri boştayken basılı (255) algılandı → otomatik olarak yoksayma listesine alındı.",
    };
  }
  return {
    stuck_buttons: 0,
    stuck_lt: false,
    stuck_rt: false,
    drifting_axes: [],
    baseline_axes: [0, 0, 0, 0, 0, 0],
    message_tr:
      "Tüm tuşlar, tetikler ve analog çubuklar boşta temiz durumda algılandı.",
  };
}

export async function captureWizardStep(
  deviceId: string,
  target: WizardTarget,
  options: CaptureWizardOptions = {},
): Promise<WizardStepCaptureResult> {
  if (isTauriRuntime()) {
    return invoke<WizardStepCaptureResult>("capture_wizard_step", {
      deviceId,
      target,
      timeoutMs: options.timeoutMs ?? 8000,
      ignoredButtonsMask: options.ignoredButtonsMask ?? 0,
      ignoreRawLt: options.ignoreRawLt ?? false,
      ignoreRawRt: options.ignoreRawRt ?? false,
      existingBindings: options.existingBindings ?? null,
    });
  }

  await sleep(650);
  const dev = mockState.devices.find((d) => d.id === deviceId);

  if (target.type === "Axis") {
    const axisMap = { LeftX: 0, LeftY: 1, RightX: 2, RightY: 3 } as const;
    const axisIdx = axisMap[target.axis];
    return {
      detected_kind: "AxisAnalog",
      binding: null,
      detected_axis: { source_axis: axisIdx, invert: false },
      conflict_with: null,
      description_tr: `Eksen ${axisIdx + 1} (${target.positive ? "Pozitif" : "Negatif"} yön) algılandı.`,
      timed_out: false,
    };
  }

  // Simulate Claw's Tactical Mortal combo remap for broken LT/RT in browser preview
  if (dev?.vid_pid === "VID_056E&PID_2225" && target.target === "LT") {
    return {
      detected_kind: "Combo",
      binding: {
        type: "Combo",
        primary_mask: BUTTON_BITS.LEFT_THUMB,
        secondary_mask: BUTTON_BITS.LEFT_SHOULDER,
        suppress_sources: true,
      },
      detected_axis: null,
      conflict_with: null,
      description_tr:
        "L3 + LB kombinasyonu algılandı (kaynak tuşlar otomatik gizlenecek).",
      timed_out: false,
    };
  }
  if (dev?.vid_pid === "VID_056E&PID_2225" && target.target === "RT") {
    return {
      detected_kind: "Combo",
      binding: {
        type: "Combo",
        primary_mask: BUTTON_BITS.LEFT_THUMB,
        secondary_mask: BUTTON_BITS.RIGHT_SHOULDER,
        suppress_sources: true,
      },
      detected_axis: null,
      conflict_with: null,
      description_tr:
        "L3 + RB kombinasyonu algılandı (kaynak tuşlar otomatik gizlenecek).",
      timed_out: false,
    };
  }

  const mask = defaultBitForTarget(target.target);
  let conflictWith: XboxTarget | null = null;
  if (options.existingBindings) {
    for (const [key, b] of Object.entries(options.existingBindings)) {
      if (
        key !== target.target &&
        b &&
        b.type === "SingleButton" &&
        b.mask === mask
      ) {
        conflictWith = key as XboxTarget;
        break;
      }
    }
  }

  return {
    detected_kind: "SingleButton",
    binding: { type: "SingleButton", mask },
    detected_axis: null,
    conflict_with: conflictWith,
    description_tr: `${target.target} tuşu başarıyla algılandı.`,
    timed_out: false,
  };
}

export async function getLiveTelemetry(
  deviceId?: string | null,
): Promise<LiveTelemetry[]> {
  if (isTauriRuntime()) {
    return invoke<LiveTelemetry[]>("get_live_telemetry", {
      deviceId: deviceId ?? null,
    });
  }

  const t = Date.now() / 1000;
  const targets = deviceId
    ? mockState.devices.filter((d) => d.id === deviceId)
    : mockState.devices;

  return targets.map((dev) => {
    const isClaws = dev.vid_pid === "VID_056E&PID_2225";
    const gentleLx = Math.round(Math.sin(t * 1.1) * 4200);
    const gentleLy = Math.round(Math.cos(t * 0.85) * 3600);
    const gentleRx = Math.round(Math.cos(t * 1.3) * 2800);
    const gentleRy = Math.round(Math.sin(t * 1.0) * 2800);
    const pulseA = Math.sin(t * 2.1) > 0.82;
    const pulseComboLt = isClaws && Math.sin(t * 0.7) > 0.78;

    const rawButtons =
      (pulseA ? BUTTON_BITS.A : 0) |
      (pulseComboLt
        ? BUTTON_BITS.LEFT_THUMB | BUTTON_BITS.LEFT_SHOULDER
        : 0);

    const outButtons = pulseA ? BUTTON_BITS.A : 0;
    const outLt = dev.active_enabled ? (pulseComboLt ? 255 : 0) : isClaws ? 255 : 0;
    const outRt = dev.active_enabled ? 0 : isClaws ? 255 : 0;

    const base: LiveTelemetry = {
      device_id: dev.id,
      raw_buttons: rawButtons,
      raw_lt: isClaws ? 255 : 0,
      raw_rt: isClaws ? 255 : 0,
      raw_axes: [gentleLx, gentleLy, gentleRx, gentleRy, isClaws ? 32767 : 0, isClaws ? 32767 : 0],
      raw_pov: null,
      out_buttons: dev.active_enabled ? outButtons : rawButtons & 0xffff,
      out_lt: outLt,
      out_rt: outRt,
      out_lx: gentleLx,
      out_ly: gentleLy,
      out_rx: gentleRx,
      out_ry: gentleRy,
      virtual_connected: dev.active_enabled,
      active_macro_ids: pulseComboLt ? ["combo-lt"] : [],
    };

    const override = mockState.telemetryOverrides[dev.id];
    return override ? { ...base, ...override } : base;
  });
}

export async function startMacroRecord(deviceId: string): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>("start_macro_record", { deviceId });
  }
  mockState.recordingDeviceId = deviceId;
  mockState.recordingStartedAt = Date.now();
}

export async function stopMacroRecord(
  deviceId: string,
): Promise<MacroRecordResult> {
  if (isTauriRuntime()) {
    return invoke<MacroRecordResult>("stop_macro_record", { deviceId });
  }
  const elapsed = Math.max(
    420,
    Date.now() - (mockState.recordingStartedAt || Date.now() - 500),
  );
  mockState.recordingDeviceId = null;
  return {
    steps: [
      { type: "Press", target: "X" },
      { type: "Delay", ms: 85 },
      { type: "Release", target: "X" },
      { type: "Delay", ms: 120 },
      { type: "Press", target: "A" },
      { type: "Delay", ms: 90 },
      { type: "Release", target: "A" },
    ],
    duration_ms: elapsed,
    message_tr: "7 adımlı kombo dizisi kaydedildi.",
  };
}

export async function getDriverStatus(): Promise<DriverStatus> {
  if (isTauriRuntime()) {
    return invoke<DriverStatus>("get_driver_status");
  }
  const cloaks = mockState.devices.filter((d) => d.hid_hidden).length;
  return {
    vigem_installed: true,
    vigem_version: "1.22.0",
    hidhide_installed: true,
    hidhide_cli_path:
      "C:\\Program Files\\Nefarius Software Solutions\\HidHide\\x64\\HidHideCLI.exe",
    hidhide_active_cloaks: cloaks,
    is_elevated: false,
    status_message_tr: "Sürücüler hazır (ViGEmBus & HidHide aktif).",
  };
}

export async function setAutostart(enabled: boolean): Promise<boolean> {
  if (isTauriRuntime()) {
    return invoke<boolean>("set_autostart", { enabled });
  }
  mockState.autostart = enabled;
  return mockState.autostart;
}

export async function getAutostart(): Promise<boolean> {
  if (isTauriRuntime()) {
    return invoke<boolean>("get_autostart");
  }
  return mockState.autostart;
}
