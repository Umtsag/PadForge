import React, { useEffect, useRef, useState } from "react";
import {
  Activity,
  FlaskConical,
  RotateCcw,
  ShieldAlert,
  Sliders,
  Vibrate,
  Wand2,
} from "lucide-react";
import {
  ALL_XBOX_TARGETS,
  BUTTON_BITS,
  formatButtonMask,
  type GamepadProfile,
  type LiveTelemetry,
  type PhysicalDevice,
} from "../types/protocol";
import { isTauriRuntime, setMockTelemetryOverride } from "../lib/api";
import {
  TARGET_META,
  formatBindingSummary,
  formatErrorMessage,
  isBindingCustomized,
  makeDefaultAxesProfile,
} from "../lib/labels";
import {
  XboxControllerSvg,
  type StudioSelectableTarget,
} from "../components/XboxControllerSvg";
import { AnalogStickRadar } from "../components/AnalogStickRadar";
import { ManualOverrideDrawer } from "../components/ManualOverrideDrawer";

interface StudioPageProps {
  devices: PhysicalDevice[];
  selectedDeviceId: string | null;
  onSelectDeviceId: (id: string) => void;
  profiles: GamepadProfile[];
  telemetry: LiveTelemetry | null;
  onSelectDeviceProfile: (deviceId: string, profileId: string) => Promise<void>;
  onSaveProfile: (profile: GamepadProfile) => Promise<GamepadProfile>;
  onOpenWizard: (deviceId: string) => void;
}

type SimPreset = "auto" | "combo-lt" | "combo-rt" | "both-triggers" | "press-a";

export const StudioPage: React.FC<StudioPageProps> = ({
  devices,
  selectedDeviceId,
  onSelectDeviceId,
  profiles,
  telemetry,
  onSelectDeviceProfile,
  onSaveProfile,
  onOpenWizard,
}) => {
  const device =
    devices.find((d) => d.id === selectedDeviceId) ?? devices[0] ?? null;
  const profile =
    profiles.find((p) => p.id === device?.active_profile_id) ??
    profiles[0] ??
    null;

  const [selectedTarget, setSelectedTarget] =
    useState<StudioSelectableTarget | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [simPreset, setSimPreset] = useState<SimPreset>("auto");
  const [studioError, setStudioError] = useState<string | null>(null);
  const prevDeviceIdRef = useRef<string | null>(device?.id ?? null);

  useEffect(() => {
    const prevId = prevDeviceIdRef.current;
    if (prevId && prevId !== device?.id) {
      setMockTelemetryOverride(prevId, null);
    }
    prevDeviceIdRef.current = device?.id ?? null;
    setDrawerOpen(false);
    setSelectedTarget(null);
    setSimPreset("auto");
    setStudioError(null);
  }, [device?.id]);

  useEffect(() => {
    return () => {
      if (prevDeviceIdRef.current) {
        setMockTelemetryOverride(prevDeviceIdRef.current, null);
      }
    };
  }, []);

  if (!device || !profile) {
    return (
      <div className="mx-auto max-w-xl rounded-xl border border-white/[0.07] bg-[#121215] p-8 text-center">
        <h2 className="text-sm font-semibold text-[#F4F4F5]">
          Bağlı kontrolcü yok
        </h2>
        <p className="mt-1.5 text-xs text-zinc-400">
          Canlı test ve ince ayar için bir gamepad bağlayın.
        </p>
      </div>
    );
  }

  const handleOpenTarget = (t: StudioSelectableTarget) => {
    setSelectedTarget(t);
    setDrawerOpen(true);
  };

  const handleToggleRumble = async () => {
    setStudioError(null);
    try {
      await onSaveProfile({
        ...profile,
        enable_rumble: !profile.enable_rumble,
      });
    } catch (err) {
      setStudioError(formatErrorMessage(err, "Titreşim ayarı kaydedilemedi."));
    }
  };

  const handleResetAll = async () => {
    setStudioError(null);
    const cleanBindings: GamepadProfile["bindings"] = {};
    for (const t of ALL_XBOX_TARGETS) {
      cleanBindings[t] = { type: "Default" };
    }
    try {
      await onSaveProfile({
        ...profile,
        bindings: cleanBindings,
        axes: makeDefaultAxesProfile(),
      });
    } catch (err) {
      setStudioError(formatErrorMessage(err, "Atamalar sıfırlanamadı."));
    }
  };

  const applySimPreset = (preset: SimPreset) => {
    setSimPreset(preset);
    if (preset === "auto") {
      setMockTelemetryOverride(device.id, null);
      return;
    }
    if (preset === "combo-lt") {
      setMockTelemetryOverride(device.id, {
        raw_buttons: BUTTON_BITS.LEFT_THUMB | BUTTON_BITS.LEFT_SHOULDER,
        raw_lt: 255,
        raw_rt: 255,
        out_buttons: 0,
        out_lt: 255,
        out_rt: 0,
        active_macro_ids: ["combo-lt"],
      });
    } else if (preset === "combo-rt") {
      setMockTelemetryOverride(device.id, {
        raw_buttons: BUTTON_BITS.LEFT_THUMB | BUTTON_BITS.RIGHT_SHOULDER,
        raw_lt: 255,
        raw_rt: 255,
        out_buttons: 0,
        out_lt: 0,
        out_rt: 255,
        active_macro_ids: ["combo-rt"],
      });
    } else if (preset === "both-triggers") {
      setMockTelemetryOverride(device.id, {
        raw_buttons:
          BUTTON_BITS.LEFT_THUMB |
          BUTTON_BITS.LEFT_SHOULDER |
          BUTTON_BITS.RIGHT_SHOULDER,
        raw_lt: 255,
        raw_rt: 255,
        out_buttons: 0,
        out_lt: 255,
        out_rt: 255,
        active_macro_ids: ["combo-lt", "combo-rt"],
      });
    } else if (preset === "press-a") {
      setMockTelemetryOverride(device.id, {
        raw_buttons: BUTTON_BITS.A | BUTTON_BITS.X,
        out_buttons: BUTTON_BITS.A | BUTTON_BITS.X,
        out_lt: 0,
        out_rt: 0,
        out_lx: 24500,
        out_ly: 18000,
        raw_axes: [24500, 18000, -14000, 9500, 32767, 32767],
        out_rx: -14000,
        out_ry: 9500,
        active_macro_ids: [],
      });
    }
  };

  const customizedTargets = ALL_XBOX_TARGETS.filter((t) =>
    isBindingCustomized(t, profile.bindings[t]),
  );

  const rawLt = telemetry?.raw_lt ?? 0;
  const rawRt = telemetry?.raw_rt ?? 0;
  const outLt = telemetry?.out_lt ?? 0;
  const outRt = telemetry?.out_rt ?? 0;

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      {/* Compact Header & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-lg font-semibold tracking-tight text-[#F4F4F5]">
          Test & İnce Ayar
        </h1>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={device.id}
            onChange={(e) => onSelectDeviceId(e.target.value)}
            className="rounded-lg border border-white/[0.08] bg-[#0E0E11] px-3 py-1.5 text-xs font-medium text-[#F4F4F5] outline-none focus:border-white/25"
          >
            {devices.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>

          <select
            value={profile.id}
            onChange={(e) => onSelectDeviceProfile(device.id, e.target.value)}
            className="rounded-lg border border-white/[0.08] bg-[#0E0E11] px-3 py-1.5 text-xs font-medium text-[#F4F4F5] outline-none focus:border-white/25"
          >
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={handleToggleRumble}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition active:scale-[0.98] ${
              profile.enable_rumble
                ? "border-white/20 bg-[#18181C] text-[#F4F4F5] hover:bg-white/[0.09]"
                : "border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:bg-white/[0.07] hover:text-zinc-200"
            }`}
          >
            <Vibrate className="h-3.5 w-3.5" />
            <span>Titreşim: {profile.enable_rumble ? "Açık" : "Kapalı"}</span>
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                profile.enable_rumble ? "bg-[#22C55E]" : "bg-zinc-600"
              }`}
            />
          </button>

          <button
            type="button"
            onClick={() => onOpenWizard(device.id)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.07] hover:text-white active:scale-[0.98]"
          >
            <Wand2 className="h-3.5 w-3.5 text-zinc-400" />
            Sihirbaz
          </button>
        </div>
      </div>

      {/* Error Banner */}
      {studioError && (
        <div className="rounded-lg border border-red-500/25 bg-[#1B1214] px-3.5 py-2.5 text-xs text-red-300">
          {studioError}
        </div>
      )}

      {/* Main Stage: Interactive SVG + Stick Radars & Trigger Gauges */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Interactive Xbox 360 SVG Stage */}
        <div className="flex flex-col justify-between rounded-xl border border-white/[0.07] bg-[#121215] p-5 lg:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span
                className={`h-2 w-2 rounded-full ${
                  device.active_enabled ? "bg-[#22C55E]" : "bg-zinc-600"
                }`}
              />
              <span className="text-xs font-medium text-[#F4F4F5] tabular-nums">
                {device.active_enabled
                  ? `Sanal Xbox 360 #${(device.virtual_slot ?? 0) + 1}`
                  : "Önizleme (Pasif)"}
              </span>
            </div>

            <div className="flex items-center gap-3.5 text-[11px] text-zinc-400">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-[#22C55E]" />
                Basılı
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-[#F4F4F5]" />
                Özel
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-[#EF4444]" />
                Devre Dışı
              </span>
            </div>
          </div>

          <div className="my-2">
            <XboxControllerSvg
              telemetry={telemetry}
              bindings={profile.bindings}
              selectedTarget={drawerOpen ? selectedTarget : null}
              ignoreRawLt={profile.ignore_raw_lt}
              ignoreRawRt={profile.ignore_raw_rt}
              interactive={true}
              onSelectTarget={handleOpenTarget}
            />
          </div>

          {/* Customized Bindings Quick Chips */}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] pt-3.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-[11px] font-medium text-zinc-400">
                Özel atamalar:
              </span>
              {customizedTargets.length === 0 ? (
                <span className="text-[11px] text-zinc-500">
                  Tüm tuşlar varsayılan
                </span>
              ) : (
                customizedTargets.map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => handleOpenTarget(t)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#18181C] px-2 py-0.5 text-[11px] font-medium text-zinc-300 transition hover:border-white/25 hover:text-[#F4F4F5] active:scale-[0.98]"
                  >
                    <span className="font-semibold text-[#F4F4F5]">
                      {TARGET_META[t].shortLabel}
                    </span>
                    <span className="text-zinc-500">→</span>
                    <span>{formatBindingSummary(profile.bindings[t])}</span>
                  </button>
                ))
              )}
            </div>

            {customizedTargets.length > 0 && (
              <button
                type="button"
                onClick={handleResetAll}
                className="inline-flex items-center gap-1 text-[11px] text-zinc-400 transition hover:text-red-400 active:scale-[0.98]"
              >
                <RotateCcw className="h-3 w-3" />
                Sıfırla
              </button>
            )}
          </div>
        </div>

        {/* Right Column: 2D Analog Stick Radars + Trigger Gauges */}
        <div className="flex flex-col gap-5 lg:col-span-4">
          {/* 2D Stick Visualizers */}
          <div className="rounded-xl border border-white/[0.07] bg-[#121215] p-4">
            <div className="mb-3 flex items-center justify-between">
              <span className="text-xs font-semibold text-[#F4F4F5]">
                Analog Çubuklar
              </span>
              <span className="text-[11px] text-zinc-500">
                Ayarlamak için tıkla
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <AnalogStickRadar
                title="Sol Analog"
                rawX={telemetry?.raw_axes[0] ?? 0}
                rawY={telemetry?.raw_axes[1] ?? 0}
                outX={telemetry?.out_lx ?? 0}
                outY={telemetry?.out_ly ?? 0}
                deadzonePct={Math.round(
                  (profile.axes.left_x.deadzone_pct +
                    profile.axes.left_y.deadzone_pct) /
                    2,
                )}
                size={122}
                selected={drawerOpen && selectedTarget === "LeftStick"}
                onClick={() => handleOpenTarget("LeftStick")}
              />
              <AnalogStickRadar
                title="Sağ Analog"
                rawX={telemetry?.raw_axes[2] ?? 0}
                rawY={telemetry?.raw_axes[3] ?? 0}
                outX={telemetry?.out_rx ?? 0}
                outY={telemetry?.out_ry ?? 0}
                deadzonePct={Math.round(
                  (profile.axes.right_x.deadzone_pct +
                    profile.axes.right_y.deadzone_pct) /
                    2,
                )}
                size={122}
                selected={drawerOpen && selectedTarget === "RightStick"}
                onClick={() => handleOpenTarget("RightStick")}
              />
            </div>
          </div>

          {/* Trigger Fill Gauges */}
          <div className="flex-1 rounded-xl border border-white/[0.07] bg-[#121215] p-4">
            <div className="mb-3 flex items-center justify-between">
              <span className="text-xs font-semibold text-[#F4F4F5]">
                Tetik Ölçerler
              </span>
              <Sliders className="h-3.5 w-3.5 text-zinc-500" />
            </div>

            <div className="space-y-3">
              {/* LT */}
              <div
                onClick={() => handleOpenTarget("LT")}
                className="cursor-pointer rounded-lg border border-white/[0.07] bg-[#0E0E11] p-3 transition hover:border-white/20 active:scale-[0.99]"
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-[#F4F4F5]">
                    LT (Sol Tetik)
                  </span>
                  <span className="font-mono text-[11px] tabular-nums text-[#F4F4F5]">
                    {outLt} / 255
                  </span>
                </div>
                <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[#18181C]">
                  <div
                    className="h-full rounded-full bg-[#22C55E] transition-all duration-75"
                    style={{ width: `${(outLt / 255) * 100}%` }}
                  />
                </div>
                <div className="mt-2 flex items-center justify-between text-[11px]">
                  <span className="text-zinc-500">
                    Ham:{" "}
                    <span className="font-mono tabular-nums text-zinc-300">
                      {rawLt}
                    </span>
                  </span>
                  {profile.ignore_raw_lt ? (
                    <span className="inline-flex items-center gap-1 font-medium text-[#F59E0B]">
                      <ShieldAlert className="h-3 w-3" />
                      Ham LT yoksayıldı
                    </span>
                  ) : (
                    <span className="text-zinc-500">
                      {formatBindingSummary(profile.bindings.LT)}
                    </span>
                  )}
                </div>
              </div>

              {/* RT */}
              <div
                onClick={() => handleOpenTarget("RT")}
                className="cursor-pointer rounded-lg border border-white/[0.07] bg-[#0E0E11] p-3 transition hover:border-white/20 active:scale-[0.99]"
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-[#F4F4F5]">
                    RT (Sağ Tetik)
                  </span>
                  <span className="font-mono text-[11px] tabular-nums text-[#F4F4F5]">
                    {outRt} / 255
                  </span>
                </div>
                <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[#18181C]">
                  <div
                    className="h-full rounded-full bg-[#22C55E] transition-all duration-75"
                    style={{ width: `${(outRt / 255) * 100}%` }}
                  />
                </div>
                <div className="mt-2 flex items-center justify-between text-[11px]">
                  <span className="text-zinc-500">
                    Ham:{" "}
                    <span className="font-mono tabular-nums text-zinc-300">
                      {rawRt}
                    </span>
                  </span>
                  {profile.ignore_raw_rt ? (
                    <span className="inline-flex items-center gap-1 font-medium text-[#F59E0B]">
                      <ShieldAlert className="h-3 w-3" />
                      Ham RT yoksayıldı
                    </span>
                  ) : (
                    <span className="text-zinc-500">
                      {formatBindingSummary(profile.bindings.RT)}
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Raw vs Virtual Telemetry Strip */}
      <div className="rounded-xl border border-white/[0.07] bg-[#121215] p-4">
        <div className="mb-3 flex items-center gap-2">
          <Activity className="h-3.5 w-3.5 text-zinc-400" />
          <h3 className="text-xs font-semibold text-[#F4F4F5]">
            Ham giriş ve sanal çıktı
          </h3>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {/* Raw Physical */}
          <div className="rounded-lg border border-white/[0.07] bg-[#0E0E11] p-3.5">
            <div className="text-xs font-medium text-zinc-400">
              Fiziksel ham giriş ({device.transport})
            </div>
            <div className="mt-2.5 grid grid-cols-3 gap-2 text-xs">
              <div>
                <div className="text-[11px] text-zinc-500">Basılı tuşlar</div>
                <div className="mt-0.5 truncate font-medium text-zinc-200">
                  {formatButtonMask(telemetry?.raw_buttons ?? 0)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-zinc-500">Ham LT / RT</div>
                <div className="mt-0.5 font-mono tabular-nums text-[#F59E0B]">
                  {rawLt} / {rawRt}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-zinc-500">Ham Sol X/Y</div>
                <div className="mt-0.5 font-mono tabular-nums text-zinc-300">
                  {telemetry?.raw_axes[0] ?? 0}, {telemetry?.raw_axes[1] ?? 0}
                </div>
              </div>
            </div>
          </div>

          {/* Virtual Xbox 360 Output */}
          <div className="rounded-lg border border-white/[0.07] bg-[#0E0E11] p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-medium text-[#F4F4F5]">
                <span className="h-1.5 w-1.5 rounded-full bg-[#22C55E]" />
                Sanal Xbox 360 çıktısı
              </div>
              {telemetry && telemetry.active_macro_ids.length > 0 && (
                <span className="rounded-md border border-white/[0.1] bg-[#18181C] px-2 py-0.5 text-[10px] font-medium text-zinc-200">
                  Makro: {telemetry.active_macro_ids.join(", ")}
                </span>
              )}
            </div>
            <div className="mt-2.5 grid grid-cols-3 gap-2 text-xs">
              <div>
                <div className="text-[11px] text-zinc-500">Çıkış tuşları</div>
                <div className="mt-0.5 truncate font-medium text-[#F4F4F5]">
                  {formatButtonMask(telemetry?.out_buttons ?? 0)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-zinc-500">Çıkış LT / RT</div>
                <div className="mt-0.5 font-mono font-medium tabular-nums text-[#22C55E]">
                  {outLt} / {outRt}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-zinc-500">Çıkış Sol X/Y</div>
                <div className="mt-0.5 font-mono tabular-nums text-[#F4F4F5]">
                  {telemetry?.out_lx ?? 0}, {telemetry?.out_ly ?? 0}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Browser-only Interactive Mock Simulator Strip */}
      {!isTauriRuntime() && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.07] bg-[#121215] px-4 py-2.5">
          <div className="flex items-center gap-2 text-xs text-zinc-400">
            <FlaskConical className="h-3.5 w-3.5 text-zinc-400" />
            <span>Önizleme simülatörü</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: "auto", label: "Otomatik" },
                { id: "combo-lt", label: "L3 + LB → LT" },
                { id: "combo-rt", label: "L3 + RB → RT" },
                { id: "both-triggers", label: "LT + RT" },
                { id: "press-a", label: "A + X + Analog" },
              ] as const
            ).map((btn) => (
              <button
                key={btn.id}
                type="button"
                onClick={() => applySimPreset(btn.id)}
                className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition active:scale-[0.98] ${
                  simPreset === btn.id
                    ? "border-white/30 bg-white/[0.09] text-[#F4F4F5]"
                    : "border-white/[0.07] bg-[#18181C] text-zinc-400 hover:border-white/[0.15] hover:text-zinc-200"
                }`}
              >
                {btn.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Slide-over Manual Override Drawer */}
      <ManualOverrideDrawer
        open={drawerOpen}
        target={selectedTarget}
        deviceId={device.id}
        profile={profile}
        telemetry={telemetry}
        onClose={() => setDrawerOpen(false)}
        onSaveProfile={async (updated) => {
          await onSaveProfile(updated);
        }}
      />
    </div>
  );
};
