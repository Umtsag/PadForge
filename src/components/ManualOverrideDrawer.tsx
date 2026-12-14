import React, { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Radio,
  RotateCcw,
  ShieldAlert,
  Sliders,
  X,
} from "lucide-react";
import {
  BUTTON_BITS,
  type AxisConfig,
  type GamepadProfile,
  type InputBinding,
  type LiveTelemetry,
  type ResponseCurve,
  type XboxTarget,
} from "../types/protocol";
import { captureWizardStep } from "../lib/api";
import {
  CURVE_LABELS,
  PHYSICAL_BUTTON_OPTIONS,
  RAW_AXIS_LABELS,
  TARGET_META,
  formatBindingSummary,
  formatErrorMessage,
  makeDefaultAxisConfig,
  normalizeAxisThresholdPct,
} from "../lib/labels";
import { type StudioSelectableTarget } from "./XboxControllerSvg";
import { AnalogStickRadar } from "./AnalogStickRadar";

interface ManualOverrideDrawerProps {
  open: boolean;
  target: StudioSelectableTarget | null;
  deviceId: string | null;
  profile: GamepadProfile | null;
  telemetry?: LiveTelemetry | null;
  onClose: () => void;
  onSaveProfile: (updated: GamepadProfile) => Promise<void> | void;
}

type BindingMode =
  | "Default"
  | "Disabled"
  | "SingleButton"
  | "Combo"
  | "AxisDigital"
  | "AxisAnalog";

const CURVES: ResponseCurve[] = ["Linear", "Smooth", "Aggressive"];

function clampInt16(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(-32768, Math.min(32767, Math.round(value)));
}

function parseInt16Input(raw: string, fallback: number): number {
  if (raw.trim() === "" || raw.trim() === "-") return fallback;
  const parsed = Number(raw);
  return clampInt16(parsed, fallback);
}

const CurveMiniSvg: React.FC<{ curve: ResponseCurve; active: boolean }> = ({
  curve,
  active,
}) => {
  const path =
    curve === "Linear"
      ? "M 4 28 L 36 4"
      : curve === "Smooth"
        ? "M 4 28 C 18 28, 28 18, 36 4"
        : "M 4 28 C 10 12, 20 5, 36 4";
  return (
    <svg width="40" height="32" viewBox="0 0 40 32" className="mx-auto">
      <line
        x1="4"
        y1="28"
        x2="36"
        y2="28"
        stroke="rgba(255,255,255,0.1)"
        strokeWidth="1"
      />
      <line
        x1="4"
        y1="4"
        x2="4"
        y2="28"
        stroke="rgba(255,255,255,0.1)"
        strokeWidth="1"
      />
      <path
        d={path}
        fill="none"
        stroke={active ? "#F4F4F5" : "#71717A"}
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
};

export const ManualOverrideDrawer: React.FC<ManualOverrideDrawerProps> = ({
  open,
  target,
  deviceId,
  profile,
  telemetry,
  onClose,
  onSaveProfile,
}) => {
  const [binding, setBinding] = useState<InputBinding>({ type: "Default" });
  const [ignoreRawTrigger, setIgnoreRawTrigger] = useState(false);

  const [axisTab, setAxisTab] = useState<"x" | "y">("x");
  const [axisX, setAxisX] = useState<AxisConfig>(makeDefaultAxisConfig(0));
  const [axisY, setAxisY] = useState<AxisConfig>(makeDefaultAxisConfig(1));

  const [scanning, setScanning] = useState(false);
  const [scanMessage, setScanMessage] = useState<string | null>(null);
  const [scanConflict, setScanConflict] = useState<XboxTarget | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const rescanEpochRef = useRef(0);

  const isStick = target === "LeftStick" || target === "RightStick";
  const xboxTarget = !isStick ? (target as XboxTarget | null) : null;

  useEffect(() => {
    rescanEpochRef.current++;
    if (!open || !target || !profile) return;
    setScanMessage(null);
    setScanConflict(null);
    setSaveError(null);
    setScanning(false);

    if (target === "LeftStick") {
      setAxisX({ ...profile.axes.left_x });
      setAxisY({ ...profile.axes.left_y });
      setAxisTab("x");
    } else if (target === "RightStick") {
      setAxisX({ ...profile.axes.right_x });
      setAxisY({ ...profile.axes.right_y });
      setAxisTab("x");
    } else {
      const current = profile.bindings[target] ?? { type: "Default" };
      const cloned = JSON.parse(JSON.stringify(current)) as InputBinding;
      if (cloned.type === "AxisDigital") {
        cloned.threshold = normalizeAxisThresholdPct(cloned.threshold);
      }
      setBinding(cloned);
      if (target === "LT") setIgnoreRawTrigger(profile.ignore_raw_lt);
      else if (target === "RT") setIgnoreRawTrigger(profile.ignore_raw_rt);
      else setIgnoreRawTrigger(false);
    }
  }, [open, target, profile?.id]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        rescanEpochRef.current++;
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  useEffect(() => {
    return () => {
      rescanEpochRef.current++;
    };
  }, []);

  if (!open || !target || !profile) return null;

  const currentAxis = axisTab === "x" ? axisX : axisY;
  const setCurrentAxis = (updater: (prev: AxisConfig) => AxisConfig) => {
    if (axisTab === "x") setAxisX(updater);
    else setAxisY(updater);
  };

  const switchBindingMode = (mode: BindingMode) => {
    setScanMessage(null);
    setScanConflict(null);
    switch (mode) {
      case "Default":
        setBinding({ type: "Default" });
        break;
      case "Disabled":
        setBinding({ type: "Disabled" });
        break;
      case "SingleButton":
        setBinding({
          type: "SingleButton",
          mask:
            xboxTarget && TARGET_META[xboxTarget].bit
              ? (TARGET_META[xboxTarget].bit as number)
              : BUTTON_BITS.A,
        });
        break;
      case "Combo":
        setBinding({
          type: "Combo",
          primary_mask: BUTTON_BITS.LEFT_THUMB,
          secondary_mask:
            xboxTarget === "RT"
              ? BUTTON_BITS.RIGHT_SHOULDER
              : BUTTON_BITS.LEFT_SHOULDER,
          suppress_sources: true,
        });
        break;
      case "AxisDigital":
        setBinding({
          type: "AxisDigital",
          axis: xboxTarget === "RT" ? 5 : 4,
          positive: true,
          threshold: 45,
        });
        break;
      case "AxisAnalog":
        setBinding({
          type: "AxisAnalog",
          axis: xboxTarget === "RT" ? 5 : 4,
          invert: false,
          min: 0,
          max: 32767,
          deadzone: 4,
          curve: "Linear",
        });
        break;
    }
  };

  const handleSingleRescan = async () => {
    if (!deviceId || !xboxTarget || scanning) return;
    const epoch = ++rescanEpochRef.current;
    setScanning(true);
    setScanMessage("Gamepad girişi bekleniyor...");
    setScanConflict(null);
    try {
      const res = await captureWizardStep(
        deviceId,
        { type: "Button", target: xboxTarget },
        {
          timeoutMs: 8000,
          ignoredButtonsMask: profile.ignored_buttons_mask,
          ignoreRawLt: profile.ignore_raw_lt,
          ignoreRawRt: profile.ignore_raw_rt,
          existingBindings: profile.bindings,
        },
      );
      if (rescanEpochRef.current !== epoch) return;
      if (res.timed_out || !res.binding) {
        setScanMessage(
          res.description_tr || "Süre doldu — giriş algılanamadı.",
        );
      } else {
        const captured =
          res.binding.type === "AxisDigital"
            ? {
                ...res.binding,
                threshold: normalizeAxisThresholdPct(res.binding.threshold),
              }
            : res.binding;
        setBinding(captured);
        setScanMessage(res.description_tr);
        setScanConflict(res.conflict_with);
      }
    } catch (err) {
      if (rescanEpochRef.current !== epoch) return;
      setScanMessage(formatErrorMessage(err, "Tarama sırasında hata oluştu."));
    } finally {
      if (rescanEpochRef.current === epoch) {
        setScanning(false);
      }
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      const updated: GamepadProfile = JSON.parse(
        JSON.stringify(profile),
      ) as GamepadProfile;
      if (target === "LeftStick" || target === "RightStick") {
        const sanitizedX: AxisConfig = {
          ...axisX,
          min: clampInt16(axisX.min, -32768),
          center: clampInt16(axisX.center, 0),
          max: clampInt16(axisX.max, 32767),
        };
        const sanitizedY: AxisConfig = {
          ...axisY,
          min: clampInt16(axisY.min, -32768),
          center: clampInt16(axisY.center, 0),
          max: clampInt16(axisY.max, 32767),
        };
        if (target === "LeftStick") {
          updated.axes.left_x = sanitizedX;
          updated.axes.left_y = sanitizedY;
        } else {
          updated.axes.right_x = sanitizedX;
          updated.axes.right_y = sanitizedY;
        }
      } else {
        let sanitizedBinding = binding;
        if (binding.type === "AxisDigital") {
          sanitizedBinding = {
            ...binding,
            threshold: normalizeAxisThresholdPct(binding.threshold),
          };
        } else if (binding.type === "AxisAnalog") {
          sanitizedBinding = {
            ...binding,
            min: clampInt16(binding.min, 0),
            max: clampInt16(binding.max, 32767),
            deadzone: Math.max(0, Math.min(50, Math.round(binding.deadzone))),
          };
        }
        updated.bindings[target] = sanitizedBinding;
        if (target === "LT") updated.ignore_raw_lt = ignoreRawTrigger;
        if (target === "RT") updated.ignore_raw_rt = ignoreRawTrigger;
      }
      await onSaveProfile(updated);
      rescanEpochRef.current++;
      onClose();
    } catch (err) {
      setSaveError(formatErrorMessage(err, "Değişiklikler kaydedilemedi."));
    } finally {
      setSaving(false);
    }
  };

  const applyDeadzoneCurveToBoth = () => {
    const dz = currentAxis.deadzone_pct;
    const curve = currentAxis.curve;
    const sens = currentAxis.sensitivity;
    setAxisX((prev) => ({
      ...prev,
      deadzone_pct: dz,
      curve,
      sensitivity: sens,
    }));
    setAxisY((prev) => ({
      ...prev,
      deadzone_pct: dz,
      curve,
      sensitivity: sens,
    }));
  };

  const title =
    target === "LeftStick"
      ? "Sol Analog Çubuğu"
      : target === "RightStick"
        ? "Sağ Analog Çubuğu"
        : TARGET_META[target].labelTr;

  const modes: { id: BindingMode; label: string }[] = [
    { id: "Default", label: "Varsayılan" },
    { id: "Disabled", label: "Devre Dışı" },
    { id: "SingleButton", label: "Tek Tuş" },
    { id: "Combo", label: "2'li Kombinasyon" },
    { id: "AxisDigital", label: "Eksen (Dijital)" },
    ...(xboxTarget === "LT" || xboxTarget === "RT"
      ? [{ id: "AxisAnalog" as const, label: "Eksen (Analog)" }]
      : []),
  ];

  return (
    <div
      className="fixed inset-x-0 top-8 bottom-0 z-50 flex justify-end bg-black/55"
      onClick={() => {
        rescanEpochRef.current++;
        onClose();
      }}
    >
      <div
        className="lg-glass lg-glass-text flex h-full w-full max-w-[440px] flex-col border-l border-white/[0.08]"
        data-refract="0.85"
        data-refract-bezel="12"
        data-refract-blur="8"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/[0.07] px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.04] text-zinc-300">
              <Sliders className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold tracking-tight text-[#F4F4F5]">
                {title}
              </h2>
              <p className="text-xs text-zinc-400">Manuel ince ayar</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-white/[0.07] hover:text-[#F4F4F5] active:scale-[0.98]"
            aria-label="Kapat"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {!isStick && xboxTarget && (
            <>
              {/* Quick Single-Button Rescan */}
              <div className="rounded-xl border border-white/[0.07] bg-[#0E0E11]/85 p-3.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs text-zinc-400">Mevcut atama</div>
                    <div className="mt-0.5 truncate text-sm font-medium text-[#F4F4F5]">
                      {formatBindingSummary(binding)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleSingleRescan}
                    disabled={scanning || !deviceId}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.04] px-3 py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.08] hover:text-white active:scale-[0.98] disabled:opacity-50"
                  >
                    <Radio
                      className={`h-3.5 w-3.5 ${
                        scanning ? "animate-pulse text-[#22C55E]" : "text-zinc-400"
                      }`}
                    />
                    {scanning ? "Dinleniyor..." : "Yeniden Tarat"}
                  </button>
                </div>

                {scanMessage && (
                  <div className="mt-3 rounded-lg border border-white/[0.08] bg-[#18181C] px-3 py-2 text-xs text-zinc-200">
                    {scanMessage}
                  </div>
                )}

                {scanConflict && (
                  <div className="mt-2.5 flex items-start gap-2 rounded-lg border border-amber-500/25 bg-[#18181C] px-3 py-2 text-xs text-zinc-200">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#F59E0B]" />
                    <span>
                      Çakışma: bu giriş{" "}
                      <strong className="font-medium text-[#F4F4F5]">
                        {TARGET_META[scanConflict].labelTr}
                      </strong>{" "}
                      için de atanmış.
                    </span>
                  </div>
                )}
              </div>

              {/* Raw Stuck Trigger Protection (LT / RT only) */}
              {(xboxTarget === "LT" || xboxTarget === "RT") && (
                <label className="flex cursor-pointer items-start justify-between gap-3 rounded-xl border border-amber-500/25 bg-[#0E0E11]/85 p-3.5">
                  <div className="flex items-start gap-2.5">
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#F59E0B]" />
                    <div>
                      <div className="text-xs font-medium text-[#F4F4F5]">
                        Ham fiziksel {xboxTarget} tetiğini yoksay
                      </div>
                      <p className="mt-0.5 text-[11px] leading-relaxed text-zinc-400">
                        Takılı kalan fiziksel tetik sinyalini kapatır.
                      </p>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={ignoreRawTrigger}
                    onChange={(e) => setIgnoreRawTrigger(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded accent-amber-500"
                  />
                </label>
              )}

              {/* Input Mode Picker */}
              <div>
                <label className="mb-2 block text-xs font-medium text-zinc-400">
                  Giriş modu
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  {modes.map((m) => {
                    const active = binding.type === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => switchBindingMode(m.id)}
                        className={`rounded-lg border px-3 py-2 text-left text-xs font-medium transition active:scale-[0.98] ${
                          active
                            ? "border-white/30 bg-white/[0.09] text-[#F4F4F5]"
                            : "border-white/[0.07] bg-[#0E0E11]/75 text-zinc-400 hover:border-white/[0.15] hover:text-zinc-200"
                        }`}
                      >
                        {m.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* SingleButton Settings */}
              {binding.type === "SingleButton" && (
                <div>
                  <label className="mb-2 block text-xs font-medium text-zinc-400">
                    Kaynak fiziksel tuş
                  </label>
                  <div className="grid grid-cols-4 gap-1.5">
                    {PHYSICAL_BUTTON_OPTIONS.map((opt) => {
                      const active = binding.mask === opt.bit;
                      return (
                        <button
                          key={opt.bit}
                          type="button"
                          onClick={() =>
                            setBinding({ type: "SingleButton", mask: opt.bit })
                          }
                          className={`rounded-lg border px-2 py-2 text-xs font-medium transition active:scale-[0.98] ${
                            active
                              ? "border-white/30 bg-white/[0.09] text-[#F4F4F5]"
                              : "border-white/[0.07] bg-[#0E0E11]/75 text-zinc-400 hover:border-white/[0.15] hover:text-zinc-200"
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Combo Settings */}
              {binding.type === "Combo" && (
                <div className="space-y-4">
                  <div>
                    <label className="mb-2 block text-xs font-medium text-zinc-400">
                      1. Tuş (Birincil)
                    </label>
                    <div className="grid grid-cols-4 gap-1.5">
                      {PHYSICAL_BUTTON_OPTIONS.map((opt) => {
                        const active = binding.primary_mask === opt.bit;
                        return (
                          <button
                            key={opt.bit}
                            type="button"
                            onClick={() =>
                              setBinding({ ...binding, primary_mask: opt.bit })
                            }
                            className={`rounded-lg border px-2 py-1.5 text-xs font-medium transition active:scale-[0.98] ${
                              active
                                ? "border-white/30 bg-white/[0.09] text-[#F4F4F5]"
                                : "border-white/[0.07] bg-[#0E0E11]/75 text-zinc-400 hover:border-white/[0.15] hover:text-zinc-200"
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <label className="mb-2 block text-xs font-medium text-zinc-400">
                      2. Tuş (İkincil)
                    </label>
                    <div className="grid grid-cols-4 gap-1.5">
                      {PHYSICAL_BUTTON_OPTIONS.map((opt) => {
                        const active = binding.secondary_mask === opt.bit;
                        return (
                          <button
                            key={opt.bit}
                            type="button"
                            onClick={() =>
                              setBinding({
                                ...binding,
                                secondary_mask: opt.bit,
                              })
                            }
                            className={`rounded-lg border px-2 py-1.5 text-xs font-medium transition active:scale-[0.98] ${
                              active
                                ? "border-white/30 bg-white/[0.09] text-[#F4F4F5]"
                                : "border-white/[0.07] bg-[#0E0E11]/75 text-zinc-400 hover:border-white/[0.15] hover:text-zinc-200"
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <label className="flex cursor-pointer items-start justify-between gap-3 rounded-xl border border-white/[0.07] bg-[#0E0E11]/85 p-3.5">
                    <div>
                      <div className="text-xs font-medium text-[#F4F4F5]">
                        Kaynak tuşları gizle
                      </div>
                      <p className="mt-0.5 text-[11px] text-zinc-400">
                        Kombinasyon aktifken oyuna yalnızca hedef tuş gider.
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={binding.suppress_sources}
                      onChange={(e) =>
                        setBinding({
                          ...binding,
                          suppress_sources: e.target.checked,
                        })
                      }
                      className="mt-0.5 h-4 w-4 rounded accent-zinc-200"
                    />
                  </label>
                </div>
              )}

              {/* AxisDigital Settings */}
              {binding.type === "AxisDigital" && (
                <div className="space-y-4 rounded-xl border border-white/[0.07] bg-[#0E0E11]/85 p-4">
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-zinc-400">
                      Kaynak eksen
                    </label>
                    <select
                      value={binding.axis}
                      onChange={(e) =>
                        setBinding({ ...binding, axis: Number(e.target.value) })
                      }
                      className="w-full rounded-lg border border-white/[0.08] bg-[#0E0E11] px-3 py-2 text-xs text-[#F4F4F5] outline-none focus:border-white/25"
                    >
                      {RAW_AXIS_LABELS.map((lbl, idx) => (
                        <option key={idx} value={idx}>
                          {lbl}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => setBinding({ ...binding, positive: true })}
                      className={`rounded-lg border px-3 py-2 text-xs font-medium transition active:scale-[0.98] ${
                        binding.positive
                          ? "border-white/30 bg-white/[0.09] text-[#F4F4F5]"
                          : "border-white/[0.07] bg-[#121215] text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      Pozitif Yön (+)
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setBinding({ ...binding, positive: false })
                      }
                      className={`rounded-lg border px-3 py-2 text-xs font-medium transition active:scale-[0.98] ${
                        !binding.positive
                          ? "border-white/30 bg-white/[0.09] text-[#F4F4F5]"
                          : "border-white/[0.07] bg-[#121215] text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      Negatif Yön (-)
                    </button>
                  </div>

                  <div>
                    <div className="mb-1.5 flex items-center justify-between text-xs">
                      <span className="text-zinc-400">Tetikleme eşiği</span>
                      <span className="font-mono font-medium tabular-nums text-[#F4F4F5]">
                        %{normalizeAxisThresholdPct(binding.threshold)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={10}
                      max={95}
                      value={normalizeAxisThresholdPct(binding.threshold)}
                      onChange={(e) =>
                        setBinding({
                          ...binding,
                          threshold: normalizeAxisThresholdPct(
                            Number(e.target.value),
                          ),
                        })
                      }
                      className="w-full"
                    />
                  </div>
                </div>
              )}

              {/* AxisAnalog Settings */}
              {binding.type === "AxisAnalog" && (
                <div className="space-y-4 rounded-xl border border-white/[0.07] bg-[#0E0E11]/85 p-4">
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-zinc-400">
                      Kaynak analog eksen
                    </label>
                    <select
                      value={binding.axis}
                      onChange={(e) =>
                        setBinding({ ...binding, axis: Number(e.target.value) })
                      }
                      className="w-full rounded-lg border border-white/[0.08] bg-[#0E0E11] px-3 py-2 text-xs text-[#F4F4F5] outline-none focus:border-white/25"
                    >
                      {RAW_AXIS_LABELS.map((lbl, idx) => (
                        <option key={idx} value={idx}>
                          {lbl}
                        </option>
                      ))}
                    </select>
                  </div>

                  <label className="flex cursor-pointer items-center justify-between text-xs text-zinc-300">
                    <span>Ekseni ters çevir</span>
                    <input
                      type="checkbox"
                      checked={binding.invert}
                      onChange={(e) =>
                        setBinding({ ...binding, invert: e.target.checked })
                      }
                      className="h-4 w-4 rounded accent-zinc-200"
                    />
                  </label>

                  <div>
                    <div className="mb-1.5 flex items-center justify-between text-xs">
                      <span className="text-zinc-400">Ölü bölge</span>
                      <span className="font-mono font-medium tabular-nums text-[#F4F4F5]">
                        %{binding.deadzone}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={40}
                      value={binding.deadzone}
                      onChange={(e) =>
                        setBinding({
                          ...binding,
                          deadzone: Number(e.target.value),
                        })
                      }
                      className="w-full"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="mb-1 block text-[11px] text-zinc-400">
                        Min değer
                      </label>
                      <input
                        type="number"
                        min={-32768}
                        max={32767}
                        value={binding.min}
                        onChange={(e) =>
                          setBinding({
                            ...binding,
                            min: parseInt16Input(e.target.value, binding.min),
                          })
                        }
                        className="w-full rounded-lg border border-white/[0.08] bg-[#0E0E11] px-2.5 py-1.5 font-mono text-xs tabular-nums text-[#F4F4F5] outline-none focus:border-white/25"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-zinc-400">
                        Max değer
                      </label>
                      <input
                        type="number"
                        min={-32768}
                        max={32767}
                        value={binding.max}
                        onChange={(e) =>
                          setBinding({
                            ...binding,
                            max: parseInt16Input(e.target.value, binding.max),
                          })
                        }
                        className="w-full rounded-lg border border-white/[0.08] bg-[#0E0E11] px-2.5 py-1.5 font-mono text-xs tabular-nums text-[#F4F4F5] outline-none focus:border-white/25"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="mb-2 block text-xs font-medium text-zinc-400">
                      Tepki eğrisi
                    </label>
                    <div className="grid grid-cols-3 gap-2">
                      {CURVES.map((c) => {
                        const active = binding.curve === c;
                        return (
                          <button
                            key={c}
                            type="button"
                            onClick={() => setBinding({ ...binding, curve: c })}
                            className={`rounded-lg border p-2.5 text-center transition active:scale-[0.98] ${
                              active
                                ? "border-white/30 bg-white/[0.09] text-[#F4F4F5]"
                                : "border-white/[0.07] bg-[#121215] text-zinc-400 hover:border-white/[0.15] hover:text-zinc-200"
                            }`}
                          >
                            <CurveMiniSvg curve={c} active={active} />
                            <div className="mt-1.5 text-[11px] font-medium">
                              {CURVE_LABELS[c].label}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </>
          )}

          {/* ======================== ANALOG STICK SETTINGS ======================== */}
          {isStick && (
            <>
              <div className="flex justify-center">
                <div className="w-56">
                  <AnalogStickRadar
                    title={
                      target === "LeftStick"
                        ? "Canlı Sol Analog"
                        : "Canlı Sağ Analog"
                    }
                    rawX={
                      axisX.source_axis >= 0
                        ? (telemetry?.raw_axes[axisX.source_axis] ?? 0)
                        : 0
                    }
                    rawY={
                      axisY.source_axis >= 0
                        ? (telemetry?.raw_axes[axisY.source_axis] ?? 0)
                        : 0
                    }
                    outX={
                      target === "LeftStick"
                        ? (telemetry?.out_lx ?? 0)
                        : (telemetry?.out_rx ?? 0)
                    }
                    outY={
                      target === "LeftStick"
                        ? (telemetry?.out_ly ?? 0)
                        : (telemetry?.out_ry ?? 0)
                    }
                    deadzonePct={Math.round(
                      (axisX.deadzone_pct + axisY.deadzone_pct) / 2,
                    )}
                    size={152}
                  />
                </div>
              </div>

              {/* X / Y Axis Tabs */}
              <div className="grid grid-cols-2 gap-1 rounded-lg border border-white/[0.07] bg-[#0E0E11] p-1">
                <button
                  type="button"
                  onClick={() => setAxisTab("x")}
                  className={`rounded-md py-1.5 text-xs font-medium transition active:scale-[0.98] ${
                    axisTab === "x"
                      ? "bg-[#18181C] text-[#F4F4F5]"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  Yatay Eksen (X)
                </button>
                <button
                  type="button"
                  onClick={() => setAxisTab("y")}
                  className={`rounded-md py-1.5 text-xs font-medium transition active:scale-[0.98] ${
                    axisTab === "y"
                      ? "bg-[#18181C] text-[#F4F4F5]"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  Dikey Eksen (Y)
                </button>
              </div>

              <div className="space-y-4 rounded-xl border border-white/[0.07] bg-[#0E0E11]/85 p-4">
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-400">
                    Fiziksel kaynak eksen
                  </label>
                  <select
                    value={currentAxis.source_axis}
                    onChange={(e) =>
                      setCurrentAxis((prev) => ({
                        ...prev,
                        source_axis: Number(e.target.value),
                      }))
                    }
                    className="w-full rounded-lg border border-white/[0.08] bg-[#0E0E11] px-3 py-2 text-xs text-[#F4F4F5] outline-none focus:border-white/25"
                  >
                    {RAW_AXIS_LABELS.map((lbl, idx) => (
                      <option key={idx} value={idx}>
                        {lbl}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Deadzone */}
                <div>
                  <div className="mb-1.5 flex items-center justify-between text-xs">
                    <span className="text-zinc-400">Ölü bölge</span>
                    <span className="font-mono font-medium tabular-nums text-[#F4F4F5]">
                      %{currentAxis.deadzone_pct}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={45}
                    value={currentAxis.deadzone_pct}
                    onChange={(e) =>
                      setCurrentAxis((prev) => ({
                        ...prev,
                        deadzone_pct: Number(e.target.value),
                      }))
                    }
                    className="w-full"
                  />
                </div>

                {/* Sensitivity */}
                <div>
                  <div className="mb-1.5 flex items-center justify-between text-xs">
                    <span className="text-zinc-400">Hassasiyet</span>
                    <span className="font-mono font-medium tabular-nums text-[#F4F4F5]">
                      {currentAxis.sensitivity.toFixed(2)}x
                    </span>
                  </div>
                  <input
                    type="range"
                    min={50}
                    max={200}
                    step={5}
                    value={Math.round(currentAxis.sensitivity * 100)}
                    onChange={(e) =>
                      setCurrentAxis((prev) => ({
                        ...prev,
                        sensitivity: Number(e.target.value) / 100,
                      }))
                    }
                    className="w-full"
                  />
                </div>

                {/* Invert */}
                <label className="flex cursor-pointer items-center justify-between rounded-lg border border-white/[0.07] bg-[#121215] px-3 py-2.5 text-xs text-zinc-200">
                  <span>Ekseni ters çevir</span>
                  <input
                    type="checkbox"
                    checked={currentAxis.invert}
                    onChange={(e) =>
                      setCurrentAxis((prev) => ({
                        ...prev,
                        invert: e.target.checked,
                      }))
                    }
                    className="h-4 w-4 rounded accent-zinc-200"
                  />
                </label>

                {/* Response Curve */}
                <div>
                  <label className="mb-2 block text-xs font-medium text-zinc-400">
                    Tepki eğrisi
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {CURVES.map((c) => {
                      const active = currentAxis.curve === c;
                      return (
                        <button
                          key={c}
                          type="button"
                          onClick={() =>
                            setCurrentAxis((prev) => ({ ...prev, curve: c }))
                          }
                          className={`rounded-lg border p-2.5 text-center transition active:scale-[0.98] ${
                            active
                              ? "border-white/30 bg-white/[0.09] text-[#F4F4F5]"
                              : "border-white/[0.07] bg-[#121215] text-zinc-400 hover:border-white/[0.15] hover:text-zinc-200"
                          }`}
                        >
                          <CurveMiniSvg curve={c} active={active} />
                          <div className="mt-1.5 text-[11px] font-medium">
                            {CURVE_LABELS[c].label}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={applyDeadzoneCurveToBoth}
                  className="w-full rounded-lg border border-white/[0.08] bg-white/[0.03] py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.07] hover:text-white active:scale-[0.98]"
                >
                  Ölü bölge, hassasiyet ve eğriyi X + Y eksenine uygula
                </button>

                {/* Min / Center / Max */}
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="text-xs font-medium text-zinc-400">
                      Kalibrasyon sınırları
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setCurrentAxis((prev) => ({
                          ...prev,
                          min: -32768,
                          center: 0,
                          max: 32767,
                        }))
                      }
                      className="inline-flex items-center gap-1 text-[11px] text-zinc-400 transition hover:text-[#F4F4F5]"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Sıfırla
                    </button>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="mb-1 block text-[11px] text-zinc-500">
                        Min
                      </label>
                      <input
                        type="number"
                        min={-32768}
                        max={32767}
                        value={currentAxis.min}
                        onChange={(e) =>
                          setCurrentAxis((prev) => ({
                            ...prev,
                            min: parseInt16Input(e.target.value, prev.min),
                          }))
                        }
                        className="w-full rounded-lg border border-white/[0.08] bg-[#0E0E11] px-2 py-1.5 font-mono text-xs tabular-nums text-[#F4F4F5] outline-none focus:border-white/25"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-zinc-500">
                        Merkez
                      </label>
                      <input
                        type="number"
                        min={-32768}
                        max={32767}
                        value={currentAxis.center}
                        onChange={(e) =>
                          setCurrentAxis((prev) => ({
                            ...prev,
                            center: parseInt16Input(e.target.value, prev.center),
                          }))
                        }
                        className="w-full rounded-lg border border-white/[0.08] bg-[#0E0E11] px-2 py-1.5 font-mono text-xs tabular-nums text-[#F4F4F5] outline-none focus:border-white/25"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-zinc-500">
                        Max
                      </label>
                      <input
                        type="number"
                        min={-32768}
                        max={32767}
                        value={currentAxis.max}
                        onChange={(e) =>
                          setCurrentAxis((prev) => ({
                            ...prev,
                            max: parseInt16Input(e.target.value, prev.max),
                          }))
                        }
                        className="w-full rounded-lg border border-white/[0.08] bg-[#0E0E11] px-2 py-1.5 font-mono text-xs tabular-nums text-[#F4F4F5] outline-none focus:border-white/25"
                      />
                    </div>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>

        {saveError && (
          <div className="border-t border-red-500/25 bg-[#1B1214] px-5 py-2.5 text-xs text-red-300">
            {saveError}
          </div>
        )}

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-white/[0.07] bg-[#09090B]/70 px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/[0.08] bg-white/[0.03] px-3.5 py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.07] hover:text-white active:scale-[0.98]"
          >
            İptal
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#F4F4F5] px-4 py-2 text-xs font-medium text-[#09090B] transition hover:bg-white active:scale-[0.98] disabled:opacity-50"
          >
            <Check className="h-3.5 w-3.5" />
            {saving ? "Kaydediliyor..." : "Kaydet"}
          </button>
        </div>
      </div>
    </div>
  );
};
