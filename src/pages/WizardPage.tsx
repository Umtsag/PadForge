import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Radio,
  RotateCcw,
  ShieldAlert,
  SkipForward,
  Sliders,
} from "lucide-react";
import {
  formatButtonMask,
  type BaselineScanResult,
  type GamepadProfile,
  type LiveTelemetry,
  type PhysicalDevice,
  type WizardStepCaptureResult,
  type WizardTarget,
  type XboxTarget,
} from "../types/protocol";
import { captureWizardStep, runBaselineScan } from "../lib/api";
import {
  TARGET_META,
  createBlankProfile,
  duplicateProfile,
  formatBindingSummary,
  formatErrorMessage,
  isBuiltinProfileId,
} from "../lib/labels";
import {
  XboxControllerSvg,
  type StudioSelectableTarget,
} from "../components/XboxControllerSvg";
import { ManualOverrideDrawer } from "../components/ManualOverrideDrawer";

interface WizardPageProps {
  devices: PhysicalDevice[];
  selectedDeviceId: string | null;
  onSelectDeviceId: (id: string) => void;
  profiles: GamepadProfile[];
  telemetry: LiveTelemetry | null;
  onSaveProfile: (profile: GamepadProfile) => Promise<GamepadProfile>;
  onSelectDeviceProfile: (deviceId: string, profileId: string) => Promise<void>;
  onDone: () => void;
}

interface WizardStepDef {
  id: string;
  target: WizardTarget;
  titleTr: string;
  promptTr: string;
  subHintTr?: string;
}

const WIZARD_STEPS: WizardStepDef[] = [
  { id: "A", target: { type: "Button", target: "A" }, titleTr: "A Tuşu", promptTr: "A tuşuna bas" },
  { id: "B", target: { type: "Button", target: "B" }, titleTr: "B Tuşu", promptTr: "B tuşuna bas" },
  { id: "X", target: { type: "Button", target: "X" }, titleTr: "X Tuşu", promptTr: "X tuşuna bas" },
  { id: "Y", target: { type: "Button", target: "Y" }, titleTr: "Y Tuşu", promptTr: "Y tuşuna bas" },
  { id: "LB", target: { type: "Button", target: "LB" }, titleTr: "LB (Sol Omuz)", promptTr: "LB omuz tuşuna bas" },
  { id: "RB", target: { type: "Button", target: "RB" }, titleTr: "RB (Sağ Omuz)", promptTr: "RB omuz tuşuna bas" },
  {
    id: "LT",
    target: { type: "Button", target: "LT" },
    titleTr: "LT (Sol Tetik)",
    promptTr: "LT tetiğine veya kombinasyona bas",
    subHintTr: "İki tuşa aynı anda basarak (örn. L3 + LB) kombinasyon atayabilirsin.",
  },
  {
    id: "RT",
    target: { type: "Button", target: "RT" },
    titleTr: "RT (Sağ Tetik)",
    promptTr: "RT tetiğine veya kombinasyona bas",
    subHintTr: "İki tuşa aynı anda basarak (örn. L3 + RB) kombinasyon atayabilirsin.",
  },
  { id: "L3", target: { type: "Button", target: "L3" }, titleTr: "L3 (Sol Çubuk)", promptTr: "Sol analog çubuğa bas (L3)" },
  { id: "R3", target: { type: "Button", target: "R3" }, titleTr: "R3 (Sağ Çubuk)", promptTr: "Sağ analog çubuğa bas (R3)" },
  { id: "Back", target: { type: "Button", target: "Back" }, titleTr: "Back / Görünüm", promptTr: "Back tuşuna bas" },
  { id: "Start", target: { type: "Button", target: "Start" }, titleTr: "Start / Menü", promptTr: "Start tuşuna bas" },
  { id: "DpadUp", target: { type: "Button", target: "DpadUp" }, titleTr: "D-Pad Yukarı", promptTr: "D-Pad Yukarı yönüne bas" },
  { id: "DpadDown", target: { type: "Button", target: "DpadDown" }, titleTr: "D-Pad Aşağı", promptTr: "D-Pad Aşağı yönüne bas" },
  { id: "DpadLeft", target: { type: "Button", target: "DpadLeft" }, titleTr: "D-Pad Sol", promptTr: "D-Pad Sol yönüne bas" },
  { id: "DpadRight", target: { type: "Button", target: "DpadRight" }, titleTr: "D-Pad Sağ", promptTr: "D-Pad Sağ yönüne bas" },
  { id: "LeftX", target: { type: "Axis", axis: "LeftX", positive: true }, titleTr: "Sol Analog (Sağ)", promptTr: "Sol analoğu sağa it" },
  { id: "LeftY", target: { type: "Axis", axis: "LeftY", positive: true }, titleTr: "Sol Analog (Yukarı)", promptTr: "Sol analoğu yukarı it" },
  { id: "RightX", target: { type: "Axis", axis: "RightX", positive: true }, titleTr: "Sağ Analog (Sağ)", promptTr: "Sağ analoğu sağa it" },
  { id: "RightY", target: { type: "Axis", axis: "RightY", positive: true }, titleTr: "Sağ Analog (Yukarı)", promptTr: "Sağ analoğu yukarı it" },
];

type WizardPhase = "baseline" | "steps" | "review";

function buildWizardDraft(
  device: PhysicalDevice | null,
  profiles: GamepadProfile[],
): { draft: GamepadProfile; hydrated: boolean } {
  const activeProfile =
    (device?.active_profile_id
      ? profiles.find((p) => p.id === device.active_profile_id)
      : null) ?? null;

  if (activeProfile) {
    if (isBuiltinProfileId(activeProfile.id)) {
      const cloned = duplicateProfile(
        activeProfile,
        device ? `${device.name} Özel` : "Özel Profil",
      );
      cloned.device_vid_pid = device?.vid_pid ?? activeProfile.device_vid_pid;
      return { draft: cloned, hydrated: true };
    }
    return {
      draft: JSON.parse(JSON.stringify(activeProfile)) as GamepadProfile,
      hydrated: true,
    };
  }

  return {
    draft: createBlankProfile(
      device ? `${device.name} Özel` : "Yeni Profil",
      device?.vid_pid ?? null,
    ),
    hydrated: false,
  };
}

function clampAxisCenter(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(-16000, Math.min(16000, Math.round(val)));
}

export const WizardPage: React.FC<WizardPageProps> = ({
  devices,
  selectedDeviceId,
  onSelectDeviceId,
  profiles,
  telemetry,
  onSaveProfile,
  onSelectDeviceProfile,
  onDone,
}) => {
  const device =
    devices.find((d) => d.id === selectedDeviceId) ?? devices[0] ?? null;

  const [phase, setPhase] = useState<WizardPhase>("baseline");
  const initialDraftInfo = buildWizardDraft(device, profiles);
  const [draft, setDraft] = useState<GamepadProfile>(
    () => initialDraftInfo.draft,
  );
  const draftHydratedRef = useRef<boolean>(initialDraftInfo.hydrated);
  const draftTouchedRef = useRef<boolean>(false);

  // Phase 0: Baseline scan
  const [scanningBaseline, setScanningBaseline] = useState(false);
  const [baselineProgress, setBaselineProgress] = useState(0);
  const [baselineResult, setBaselineResult] =
    useState<BaselineScanResult | null>(null);
  const baselineEpochRef = useRef(0);
  const baselineTimerRef = useRef<number | null>(null);

  // Phase 1: Guided step-by-step
  const [stepIdx, setStepIdx] = useState(0);
  const [listening, setListening] = useState(false);
  const [lastCapture, setLastCapture] =
    useState<WizardStepCaptureResult | null>(null);
  const captureEpochRef = useRef(0);

  // Phase 2: Review & single-target fix
  const [reviewSelected, setReviewSelected] =
    useState<StudioSelectableTarget | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [singleRescanBusy, setSingleRescanBusy] = useState(false);
  const [singleRescanNote, setSingleRescanNote] = useState<string | null>(null);
  const [savingFinal, setSavingFinal] = useState(false);
  const [wizardError, setWizardError] = useState<string | null>(null);

  const clearBaselineTimer = useCallback(() => {
    if (baselineTimerRef.current !== null) {
      window.clearInterval(baselineTimerRef.current);
      baselineTimerRef.current = null;
    }
  }, []);

  // Run 1.5s baseline scan with epoch cancellation & drift axis auto-calibration
  const startBaselineScan = useCallback(
    async (targetDevice: PhysicalDevice | null = device) => {
      if (!targetDevice) return;
      const epoch = ++baselineEpochRef.current;
      clearBaselineTimer();
      setScanningBaseline(true);
      setBaselineResult(null);
      setBaselineProgress(0);
      setWizardError(null);

      const started = performance.now();
      const duration = 1500;
      baselineTimerRef.current = window.setInterval(() => {
        if (baselineEpochRef.current !== epoch) return;
        const pct = Math.min(
          98,
          ((performance.now() - started) / duration) * 100,
        );
        setBaselineProgress(pct);
      }, 35);

      try {
        const res = await runBaselineScan(targetDevice.id, duration);
        if (baselineEpochRef.current !== epoch) return;
        clearBaselineTimer();
        setBaselineProgress(100);
        setBaselineResult(res);
        setDraft((prev) => {
          const nextAxes = {
            left_x: { ...prev.axes.left_x },
            left_y: { ...prev.axes.left_y },
            right_x: { ...prev.axes.right_x },
            right_y: { ...prev.axes.right_y },
          };
          const axisEntries: [number, keyof typeof nextAxes][] = [
            [0, "left_x"],
            [1, "left_y"],
            [2, "right_x"],
            [3, "right_y"],
          ];
          for (const [idx, key] of axisEntries) {
            const avg = res.baseline_axes?.[idx] ?? 0;
            const isDrifting = res.drifting_axes.includes(idx);
            if (isDrifting) {
              nextAxes[key].center = clampAxisCenter(avg);
              nextAxes[key].deadzone_pct = Math.max(
                nextAxes[key].deadzone_pct,
                12,
              );
            } else if (Math.abs(avg) > 500) {
              nextAxes[key].center = clampAxisCenter(avg);
            }
          }
          return {
            ...prev,
            ignored_buttons_mask: res.stuck_buttons,
            ignore_raw_lt: res.stuck_lt,
            ignore_raw_rt: res.stuck_rt,
            axes: nextAxes,
          };
        });
      } catch (err) {
        if (baselineEpochRef.current !== epoch) return;
        setWizardError(
          formatErrorMessage(err, "Boşta arıza taraması tamamlanamadı."),
        );
      } finally {
        if (baselineEpochRef.current === epoch) {
          clearBaselineTimer();
          setScanningBaseline(false);
        }
      }
    },
    [device, clearBaselineTimer],
  );

  // Unified device-switch reset + automatic fresh baseline scan
  useEffect(() => {
    captureEpochRef.current++;
    baselineEpochRef.current++;
    clearBaselineTimer();
    setListening(false);
    setScanningBaseline(false);
    setDrawerOpen(false);
    setReviewSelected(null);
    setWizardError(null);
    setSingleRescanNote(null);
    setStepIdx(0);
    setLastCapture(null);
    setBaselineResult(null);
    setBaselineProgress(0);
    setPhase("baseline");

    if (!device) {
      draftHydratedRef.current = false;
      draftTouchedRef.current = false;
      return;
    }

    const built = buildWizardDraft(device, profiles);
    setDraft(built.draft);
    draftHydratedRef.current = built.hydrated;
    draftTouchedRef.current = false;

    void startBaselineScan(device);
  }, [device?.id]);

  // Re-hydrate draft if profiles load asynchronously after mount while untouched
  useEffect(() => {
    if (!device || draftHydratedRef.current || draftTouchedRef.current) return;
    const built = buildWizardDraft(device, profiles);
    if (!built.hydrated) return;
    draftHydratedRef.current = true;
    setDraft((prev) => ({
      ...built.draft,
      ignored_buttons_mask: baselineResult
        ? prev.ignored_buttons_mask
        : built.draft.ignored_buttons_mask,
      ignore_raw_lt: baselineResult
        ? prev.ignore_raw_lt
        : built.draft.ignore_raw_lt,
      ignore_raw_rt: baselineResult
        ? prev.ignore_raw_rt
        : built.draft.ignore_raw_rt,
      axes: baselineResult ? prev.axes : built.draft.axes,
    }));
  }, [profiles, device?.id, baselineResult]);

  // Cleanup timers & invalidate in-flight calls on unmount
  useEffect(() => {
    return () => {
      captureEpochRef.current++;
      baselineEpochRef.current++;
      clearBaselineTimer();
    };
  }, [clearBaselineTimer]);

  // Capture current guided step
  const runStepCapture = useCallback(
    async (idx: number) => {
      if (!device) return;
      const step = WIZARD_STEPS[idx];
      if (!step) return;

      const epoch = ++captureEpochRef.current;
      setListening(true);
      setLastCapture(null);
      setWizardError(null);

      try {
        const res = await captureWizardStep(device.id, step.target, {
          timeoutMs: 8000,
          ignoredButtonsMask: draft.ignored_buttons_mask,
          ignoreRawLt: draft.ignore_raw_lt,
          ignoreRawRt: draft.ignore_raw_rt,
          existingBindings: draft.bindings,
        });
        if (captureEpochRef.current !== epoch) return;
        setLastCapture(res);

        if (!res.timed_out) {
          draftTouchedRef.current = true;
          if (step.target.type === "Button" && res.binding) {
            const btnTarget = step.target.target;
            setDraft((prev) => ({
              ...prev,
              bindings: {
                ...prev.bindings,
                [btnTarget]: res.binding!,
              },
            }));
          } else if (step.target.type === "Axis" && res.detected_axis) {
            const axisKey = step.target.axis;
            const det = res.detected_axis;
            setDraft((prev) => {
              const axes = { ...prev.axes };
              if (axisKey === "LeftX") {
                axes.left_x = { ...axes.left_x, source_axis: det.source_axis, invert: det.invert };
              } else if (axisKey === "LeftY") {
                axes.left_y = { ...axes.left_y, source_axis: det.source_axis, invert: det.invert };
              } else if (axisKey === "RightX") {
                axes.right_x = { ...axes.right_x, source_axis: det.source_axis, invert: det.invert };
              } else if (axisKey === "RightY") {
                axes.right_y = { ...axes.right_y, source_axis: det.source_axis, invert: det.invert };
              }
              return { ...prev, axes };
            });
          }
        }
      } catch (err) {
        if (captureEpochRef.current !== epoch) return;
        setWizardError(formatErrorMessage(err, "Giriş yakalanırken hata oluştu."));
      } finally {
        if (captureEpochRef.current === epoch) {
          setListening(false);
        }
      }
    },
    [device, draft.ignored_buttons_mask, draft.ignore_raw_lt, draft.ignore_raw_rt, draft.bindings],
  );

  // Auto-trigger capture when step changes in guided phase
  useEffect(() => {
    if (phase === "steps") {
      void runStepCapture(stepIdx);
    }
    return () => {
      captureEpochRef.current++;
    };
  }, [phase, stepIdx]);

  const currentStep = WIZARD_STEPS[stepIdx];

  const handleSkipDisable = () => {
    captureEpochRef.current++;
    setListening(false);
    draftTouchedRef.current = true;
    if (currentStep.target.type === "Button") {
      const t = currentStep.target.target;
      setDraft((prev) => ({
        ...prev,
        bindings: { ...prev.bindings, [t]: { type: "Disabled" } },
      }));
    }
    if (stepIdx < WIZARD_STEPS.length - 1) {
      setStepIdx((i) => i + 1);
    } else {
      setPhase("review");
    }
  };

  const handleNextStep = () => {
    captureEpochRef.current++;
    setListening(false);
    if (stepIdx < WIZARD_STEPS.length - 1) {
      setStepIdx((i) => i + 1);
    } else {
      setPhase("review");
    }
  };

  const handlePrevStep = () => {
    captureEpochRef.current++;
    setListening(false);
    if (stepIdx > 0) {
      setStepIdx((i) => i - 1);
    } else {
      setPhase("baseline");
    }
  };

  const handleReviewSingleRescan = async (target: XboxTarget) => {
    if (!device || singleRescanBusy) return;
    setSingleRescanBusy(true);
    setWizardError(null);
    setSingleRescanNote(`${TARGET_META[target].labelTr} için giriş bekleniyor...`);
    try {
      const res = await captureWizardStep(
        device.id,
        { type: "Button", target },
        {
          timeoutMs: 8000,
          ignoredButtonsMask: draft.ignored_buttons_mask,
          ignoreRawLt: draft.ignore_raw_lt,
          ignoreRawRt: draft.ignore_raw_rt,
          existingBindings: draft.bindings,
        },
      );
      if (!res.timed_out && res.binding) {
        draftTouchedRef.current = true;
        setDraft((prev) => ({
          ...prev,
          bindings: { ...prev.bindings, [target]: res.binding! },
        }));
      }
      setSingleRescanNote(res.description_tr);
    } catch (err) {
      setSingleRescanNote(formatErrorMessage(err, "Yeniden tarama başarısız."));
    } finally {
      setSingleRescanBusy(false);
    }
  };

  const handleFinalSave = async () => {
    if (!device) return;
    setSavingFinal(true);
    setWizardError(null);
    try {
      const profileToSave: GamepadProfile = isBuiltinProfileId(draft.id)
        ? {
            ...draft,
            id: `profile-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          }
        : draft;
      const saved = await onSaveProfile(profileToSave);
      await onSelectDeviceProfile(device.id, saved.id);
      onDone();
    } catch (err) {
      setWizardError(formatErrorMessage(err, "Profil kaydedilemedi."));
    } finally {
      setSavingFinal(false);
    }
  };

  if (!device) {
    return (
      <div className="mx-auto max-w-xl rounded-xl border border-white/[0.07] bg-[#121215] p-8 text-center">
        <h2 className="text-sm font-semibold text-[#F4F4F5]">
          Bağlı kontrolcü yok
        </h2>
        <p className="mt-1.5 text-xs text-zinc-400">
          Tanıtma sihirbazı için bir gamepad bağlayın.
        </p>
      </div>
    );
  }

  const hasBaselineFaults = Boolean(
    baselineResult &&
      (baselineResult.stuck_lt ||
        baselineResult.stuck_rt ||
        baselineResult.stuck_buttons !== 0),
  );

  const ringRadius = 52;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset =
    ringCircumference - (baselineProgress / 100) * ringCircumference;

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      {/* Compact Header + Device Picker */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-lg font-semibold tracking-tight text-[#F4F4F5]">
          Tanıtma Sihirbazı
        </h1>

        <div className="flex items-center gap-2">
          <span className="text-xs text-zinc-400">Kontrolcü</span>
          <select
            value={device.id}
            onChange={(e) => onSelectDeviceId(e.target.value)}
            className="rounded-lg border border-white/[0.08] bg-[#0E0E11] px-3 py-1.5 text-xs font-medium text-[#F4F4F5] outline-none focus:border-white/25"
          >
            {devices.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} ({d.transport})
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Segmented Phase Stepper */}
      <div className="grid grid-cols-3 gap-1.5 rounded-xl border border-white/[0.07] bg-[#121215] p-1.5">
        {[
          { id: "baseline" as const, num: "1", label: "Boşta Arıza Taraması" },
          { id: "steps" as const, num: "2", label: "Adım Adım Tanıtma" },
          { id: "review" as const, num: "3", label: "Canlı Test & Kayıt" },
        ].map((p) => {
          const active = phase === p.id;
          const completed =
            (p.id === "baseline" && phase !== "baseline") ||
            (p.id === "steps" && phase === "review");
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => setPhase(p.id)}
              className={`flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-medium transition active:scale-[0.98] ${
                active
                  ? "border border-white/[0.12] bg-[#18181C] text-[#F4F4F5]"
                  : completed
                    ? "border border-transparent text-zinc-300 hover:bg-white/[0.04]"
                    : "border border-transparent text-zinc-500 hover:bg-white/[0.03] hover:text-zinc-300"
              }`}
            >
              <span
                className={`flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-medium tabular-nums ${
                  completed
                    ? "bg-[#22C55E] text-[#09090B]"
                    : active
                      ? "bg-[#F4F4F5] text-[#09090B]"
                      : "bg-white/[0.06] text-zinc-400"
                }`}
              >
                {completed ? <Check className="h-3 w-3" /> : p.num}
              </span>
              <span className="truncate">{p.label}</span>
            </button>
          );
        })}
      </div>

      {/* Error Banner */}
      {wizardError && (
        <div className="flex items-center gap-2 rounded-lg border border-red-500/25 bg-[#1B1214] px-3.5 py-2.5 text-xs text-red-300">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#EF4444]" />
          <span>{wizardError}</span>
        </div>
      )}

      {/* ======================== PHASE 0: BASELINE FAULT SCAN ======================== */}
      {phase === "baseline" && (
        <div className="mx-auto max-w-2xl rounded-xl border border-white/[0.07] bg-[#121215] p-8 text-center">
          <div className="mx-auto flex flex-col items-center">
            <div className="relative flex h-32 w-32 items-center justify-center">
              <svg className="h-32 w-32 -rotate-90" viewBox="0 0 124 124">
                <circle
                  cx="62"
                  cy="62"
                  r={ringRadius}
                  fill="none"
                  stroke="rgba(255,255,255,0.07)"
                  strokeWidth="6"
                />
                <circle
                  cx="62"
                  cy="62"
                  r={ringRadius}
                  fill="none"
                  stroke={
                    scanningBaseline
                      ? "#F4F4F5"
                      : hasBaselineFaults
                        ? "#F59E0B"
                        : "#22C55E"
                  }
                  strokeWidth="6"
                  strokeLinecap="round"
                  strokeDasharray={ringCircumference}
                  strokeDashoffset={ringOffset}
                  className="transition-all duration-100"
                />
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center">
                {scanningBaseline ? (
                  <>
                    <span className="font-mono text-xl font-semibold tabular-nums text-[#F4F4F5]">
                      {Math.round(baselineProgress)}%
                    </span>
                    <span className="text-[11px] text-zinc-400">Taranıyor</span>
                  </>
                ) : hasBaselineFaults ? (
                  <ShieldAlert className="h-9 w-9 text-[#F59E0B]" />
                ) : (
                  <CheckCircle2 className="h-9 w-9 text-[#22C55E]" />
                )}
              </div>
            </div>

            <h2 className="mt-5 text-base font-semibold text-[#F4F4F5]">
              {scanningBaseline
                ? "1,5 saniye kontrolcüye dokunmayın"
                : "Boşta arıza taraması tamamlandı"}
            </h2>
            <p className="mt-1.5 max-w-md text-xs text-zinc-400">
              {scanningBaseline
                ? "Takılı tetikler, sürekli basılı tuşlar ve eksen kayması ölçülüyor."
                : baselineResult?.message_tr}
            </p>

            {/* Diagnostic Breakdown */}
            {baselineResult && (
              <div className="mt-5 w-full text-left">
                {baselineResult.stuck_lt ||
                baselineResult.stuck_rt ||
                baselineResult.stuck_buttons !== 0 ||
                baselineResult.drifting_axes.length > 0 ? (
                  <div className="rounded-lg border border-amber-500/25 bg-[#0E0E11] p-3.5">
                    <div className="flex items-center gap-2 text-xs font-medium text-[#F4F4F5]">
                      <span className="h-2 w-2 rounded-full bg-[#F59E0B]" />
                      Arıza koruması devreye alındı
                    </div>
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      {baselineResult.stuck_lt && (
                        <span className="rounded-md border border-amber-500/25 bg-[#18181C] px-2.5 py-1 text-xs font-medium text-amber-300">
                          Ham LT (255 takılı) → Yoksayıldı
                        </span>
                      )}
                      {baselineResult.stuck_rt && (
                        <span className="rounded-md border border-amber-500/25 bg-[#18181C] px-2.5 py-1 text-xs font-medium text-amber-300">
                          Ham RT (255 takılı) → Yoksayıldı
                        </span>
                      )}
                      {baselineResult.stuck_buttons !== 0 && (
                        <span className="rounded-md border border-amber-500/25 bg-[#18181C] px-2.5 py-1 text-xs font-medium text-amber-300">
                          Takılı tuşlar: {formatButtonMask(baselineResult.stuck_buttons)}
                        </span>
                      )}
                      {baselineResult.drifting_axes.map((ax) => (
                        <span
                          key={ax}
                          className="rounded-md border border-white/[0.08] bg-[#18181C] px-2.5 py-1 text-xs font-medium tabular-nums text-zinc-200"
                        >
                          Eksen {ax + 1} kayması
                        </span>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-center gap-2 rounded-lg border border-white/[0.07] bg-[#0E0E11] p-3 text-xs text-zinc-300">
                    <span className="h-2 w-2 rounded-full bg-[#22C55E]" />
                    Tüm tuşlar, tetikler ve eksenler boşta temiz.
                  </div>
                )}
              </div>
            )}

            <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={() => void startBaselineScan(device)}
                disabled={scanningBaseline}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.03] px-3.5 py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.07] hover:text-white active:scale-[0.98] disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Taramayı Tekrarla
              </button>

              <button
                type="button"
                disabled={scanningBaseline}
                onClick={() => {
                  setStepIdx(0);
                  setPhase("steps");
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#F4F4F5] px-5 py-2 text-xs font-medium text-[#09090B] transition hover:bg-white active:scale-[0.98] disabled:opacity-50"
              >
                Adım Adım Tanıtmaya Başla
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ======================== PHASE 1: GUIDED STEP-BY-STEP ======================== */}
      {phase === "steps" && currentStep && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Left: Controller Preview */}
          <div className="flex flex-col justify-between rounded-xl border border-white/[0.07] bg-[#121215] p-5 lg:col-span-7">
            <div className="flex items-center justify-between gap-2">
              <span className="rounded-md border border-white/[0.08] bg-[#18181C] px-2.5 py-1 text-xs font-medium tabular-nums text-[#F4F4F5]">
                Adım {stepIdx + 1} / {WIZARD_STEPS.length}
              </span>
              <span className="text-xs text-zinc-400">
                Hedef:{" "}
                <strong className="font-medium text-[#F4F4F5]">
                  {currentStep.titleTr}
                </strong>
              </span>
            </div>

            <div className="my-3">
              <XboxControllerSvg
                telemetry={telemetry}
                bindings={draft.bindings}
                highlightWizardTarget={currentStep.target}
                ignoreRawLt={draft.ignore_raw_lt}
                ignoreRawRt={draft.ignore_raw_rt}
                interactive={false}
              />
            </div>

            {/* Compact step progress dots */}
            <div className="flex flex-wrap items-center justify-center gap-1.5 pt-1">
              {WIZARD_STEPS.map((s, idx) => {
                const isCurr = idx === stepIdx;
                const isDone = idx < stepIdx;
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setStepIdx(idx)}
                    title={s.titleTr}
                    className={`h-1.5 rounded-full transition-all ${
                      isCurr
                        ? "w-6 bg-[#F4F4F5]"
                        : isDone
                          ? "w-1.5 bg-zinc-400 hover:bg-zinc-200"
                          : "w-1.5 bg-white/[0.12] hover:bg-white/[0.25]"
                    }`}
                  />
                );
              })}
            </div>
          </div>

          {/* Right: Live Prompt & Controls */}
          <div className="flex flex-col justify-between rounded-xl border border-white/[0.07] bg-[#121215] p-5 lg:col-span-5">
            <div className="space-y-4">
              <div>
                <div className="inline-flex items-center gap-2 rounded-md border border-white/[0.08] bg-[#18181C] px-2.5 py-1 text-[11px] font-medium text-zinc-200">
                  <Radio
                    className={`h-3.5 w-3.5 ${
                      listening ? "animate-pulse text-[#22C55E]" : "text-zinc-400"
                    }`}
                  />
                  {listening ? "Giriş bekleniyor..." : "Tarama sonucu hazır"}
                </div>
                <h2 className="mt-3.5 text-xl font-semibold tracking-tight text-[#F4F4F5]">
                  {currentStep.promptTr}
                </h2>
                {currentStep.subHintTr && (
                  <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
                    {currentStep.subHintTr}
                  </p>
                )}
              </div>

              {/* Extra context if LT or RT was auto-ignored */}
              {currentStep.target.type === "Button" &&
                ((currentStep.target.target === "LT" && draft.ignore_raw_lt) ||
                  (currentStep.target.target === "RT" && draft.ignore_raw_rt)) && (
                  <div className="flex items-start gap-2 rounded-lg border border-amber-500/25 bg-[#0E0E11] p-3 text-xs text-zinc-300">
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#F59E0B]" />
                    <span>
                      Arızalı ham {currentStep.target.target} tetiği yoksayılıyor.
                      Yerine tek tuş veya iki tuş kombinasyonu (örn. L3 + LB) atayın.
                    </span>
                  </div>
                )}

              {/* Live Detection Result Card */}
              <div className="rounded-lg border border-white/[0.07] bg-[#0E0E11] p-3.5">
                <div className="text-xs font-medium text-zinc-400">
                  Algılanan giriş
                </div>
                {listening ? (
                  <div className="mt-2 flex items-center gap-2.5 text-xs text-zinc-300">
                    <span className="h-2 w-2 animate-pulse rounded-full bg-[#22C55E]" />
                    Kontrolcüde ilgili tuşa veya kombinasyona basın...
                  </div>
                ) : lastCapture ? (
                  <div className="mt-2 space-y-2">
                    <div
                      className={`text-sm font-medium ${
                        lastCapture.timed_out
                          ? "text-[#F59E0B]"
                          : "text-[#22C55E]"
                      }`}
                    >
                      {lastCapture.description_tr}
                    </div>
                    {currentStep.target.type === "Button" && (
                      <div className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-[#18181C] px-2.5 py-1 text-xs text-zinc-300">
                        <span>Atanan:</span>
                        <span className="font-medium text-[#F4F4F5]">
                          {formatBindingSummary(
                            draft.bindings[currentStep.target.target],
                          )}
                        </span>
                      </div>
                    )}
                    {lastCapture.conflict_with && (
                      <div className="flex items-start gap-2 rounded-lg border border-amber-500/25 bg-[#18181C] p-2.5 text-xs text-zinc-200">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#F59E0B]" />
                        <span>
                          Çakışma: bu giriş{" "}
                          <strong className="font-medium text-[#F4F4F5]">
                            {TARGET_META[lastCapture.conflict_with].labelTr}
                          </strong>{" "}
                          tuşuna da atanmış.
                        </span>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="mt-2 text-xs text-zinc-500">
                    Giriş algılandığında burada görünür.
                  </div>
                )}
              </div>
            </div>

            {/* Action Buttons */}
            <div className="mt-6 space-y-2.5 border-t border-white/[0.07] pt-4">
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={handlePrevStep}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.07] hover:text-white active:scale-[0.98]"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Geri
                </button>

                <button
                  type="button"
                  onClick={() => void runStepCapture(stepIdx)}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.07] hover:text-white active:scale-[0.98]"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Tekrar
                </button>

                <button
                  type="button"
                  onClick={handleSkipDisable}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-xs font-medium text-red-400 transition hover:bg-red-500/20 active:scale-[0.98]"
                >
                  <SkipForward className="h-3.5 w-3.5" />
                  Atla
                </button>
              </div>

              <button
                type="button"
                onClick={handleNextStep}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#F4F4F5] py-2.5 text-xs font-medium text-[#09090B] transition hover:bg-white active:scale-[0.98]"
              >
                {stepIdx === WIZARD_STEPS.length - 1
                  ? "Canlı Teste Geç"
                  : "Sonraki Adım"}
                <ArrowRight className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                onClick={() => setPhase("review")}
                className="w-full py-1 text-center text-[11px] font-medium text-zinc-400 transition hover:text-[#F4F4F5]"
              >
                Doğrudan Canlı Test & Kayıt ekranına geç →
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ======================== PHASE 2: LIVE TEST & SINGLE-BUTTON FIX ======================== */}
      {phase === "review" && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="rounded-xl border border-white/[0.07] bg-[#121215] p-5 lg:col-span-8">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#F4F4F5]">
                Canlı Test & Tek Tuş Düzeltme
              </h2>
              <span className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-[#18181C] px-2.5 py-1 text-[11px] font-medium text-zinc-200">
                <span className="h-1.5 w-1.5 rounded-full bg-[#22C55E]" />
                Canlı Önizleme
              </span>
            </div>

            <XboxControllerSvg
              telemetry={telemetry}
              bindings={draft.bindings}
              selectedTarget={reviewSelected}
              ignoreRawLt={draft.ignore_raw_lt}
              ignoreRawRt={draft.ignore_raw_rt}
              interactive={true}
              onSelectTarget={(t) => {
                setReviewSelected(t);
                setSingleRescanNote(null);
              }}
            />

            {/* Instant Action Bar when user clicks any control on the SVG */}
            {reviewSelected && (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/[0.1] bg-[#18181C] px-4 py-3">
                <div>
                  <div className="text-xs font-medium text-[#F4F4F5]">
                    {reviewSelected === "LeftStick"
                      ? "Sol Analog Çubuğu"
                      : reviewSelected === "RightStick"
                        ? "Sağ Analog Çubuğu"
                        : TARGET_META[reviewSelected].labelTr}
                  </div>
                  <div className="mt-0.5 text-[11px] text-zinc-400">
                    {singleRescanNote ??
                      (reviewSelected !== "LeftStick" &&
                      reviewSelected !== "RightStick"
                        ? `Mevcut atama: ${formatBindingSummary(draft.bindings[reviewSelected])}`
                        : "Ölü bölge, ters çevirme veya eğri ayarı")}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {reviewSelected !== "LeftStick" &&
                    reviewSelected !== "RightStick" && (
                      <button
                        type="button"
                        disabled={singleRescanBusy}
                        onClick={() =>
                          void handleReviewSingleRescan(reviewSelected)
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.08] hover:text-white active:scale-[0.98] disabled:opacity-50"
                      >
                        <Radio
                          className={`h-3.5 w-3.5 ${
                            singleRescanBusy
                              ? "animate-pulse text-[#22C55E]"
                              : "text-zinc-400"
                          }`}
                        />
                        Yeniden Tarat
                      </button>
                    )}

                  <button
                    type="button"
                    onClick={() => setDrawerOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-[#F4F4F5] transition hover:bg-white/[0.08] active:scale-[0.98]"
                  >
                    <Sliders className="h-3.5 w-3.5" />
                    Manuel Ayar
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Right: Summary & Final Save */}
          <div className="flex flex-col justify-between rounded-xl border border-white/[0.07] bg-[#121215] p-5 lg:col-span-4">
            <div className="space-y-4">
              <h3 className="text-sm font-semibold text-[#F4F4F5]">
                Profil Özeti
              </h3>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-zinc-400">
                  Profil adı
                </label>
                <input
                  type="text"
                  value={draft.name}
                  onChange={(e) => {
                    draftTouchedRef.current = true;
                    setDraft((prev) => ({ ...prev, name: e.target.value }));
                  }}
                  className="w-full rounded-lg border border-white/[0.08] bg-[#0E0E11] px-3 py-2 text-xs text-[#F4F4F5] outline-none focus:border-white/25"
                />
              </div>

              <div className="space-y-2.5 rounded-lg border border-white/[0.07] bg-[#0E0E11] p-3.5 text-xs">
                <div className="flex items-center justify-between text-zinc-400">
                  <span>Ham LT koruması</span>
                  <span
                    className={
                      draft.ignore_raw_lt
                        ? "font-medium text-[#F59E0B]"
                        : "text-zinc-500"
                    }
                  >
                    {draft.ignore_raw_lt ? "Yoksayıldı" : "Normal"}
                  </span>
                </div>
                <div className="flex items-center justify-between text-zinc-400">
                  <span>Ham RT koruması</span>
                  <span
                    className={
                      draft.ignore_raw_rt
                        ? "font-medium text-[#F59E0B]"
                        : "text-zinc-500"
                    }
                  >
                    {draft.ignore_raw_rt ? "Yoksayıldı" : "Normal"}
                  </span>
                </div>
                <div className="flex items-center justify-between text-zinc-400">
                  <span>LT ataması</span>
                  <span className="font-medium text-[#F4F4F5]">
                    {formatBindingSummary(draft.bindings.LT)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-zinc-400">
                  <span>RT ataması</span>
                  <span className="font-medium text-[#F4F4F5]">
                    {formatBindingSummary(draft.bindings.RT)}
                  </span>
                </div>
              </div>
            </div>

            <div className="mt-6 space-y-2 border-t border-white/[0.07] pt-4">
              <button
                type="button"
                disabled={savingFinal || !draft.name.trim()}
                onClick={handleFinalSave}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#F4F4F5] py-2.5 text-xs font-medium text-[#09090B] transition hover:bg-white active:scale-[0.98] disabled:opacity-50"
              >
                <Check className="h-3.5 w-3.5" />
                {savingFinal ? "Kaydediliyor..." : "Profili Kaydet ve Uygula"}
              </button>
              <button
                type="button"
                onClick={() => setPhase("steps")}
                className="w-full rounded-lg border border-white/[0.08] bg-white/[0.03] py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.07] hover:text-white active:scale-[0.98]"
              >
                Adım Adım Tanıtmaya Dön
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Manual Override Drawer in Final Review */}
      <ManualOverrideDrawer
        open={drawerOpen}
        target={reviewSelected}
        deviceId={device.id}
        profile={draft}
        telemetry={telemetry}
        onClose={() => setDrawerOpen(false)}
        onSaveProfile={(updated) => {
          draftTouchedRef.current = true;
          setDraft(updated);
          setDrawerOpen(false);
        }}
      />
    </div>
  );
};
