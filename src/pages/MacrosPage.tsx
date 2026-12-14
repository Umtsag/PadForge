import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  CircleDot,
  Clock,
  Copy,
  Flame,
  Keyboard,
  Layers,
  Lock,
  MousePointer2,
  Pencil,
  Plus,
  Square,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import {
  ALL_XBOX_TARGETS,
  BUTTON_BITS,
  formatButtonMask,
  type GamepadProfile,
  type KeyboardMouseAction,
  type LiveTelemetry,
  type MacroKind,
  type MacroRule,
  type MacroStep,
  type MouseButton,
  type PhysicalDevice,
  type XboxTarget,
} from "../types/protocol";
import { startMacroRecord, stopMacroRecord } from "../lib/api";
import {
  MOUSE_BUTTON_LABELS,
  PHYSICAL_BUTTON_OPTIONS,
  TARGET_META,
  VK_KEY_PRESETS,
  countBits,
  formatErrorMessage,
  formatMacroActionSummary,
  formatMacroKindLabel,
} from "../lib/labels";

interface MacrosPageProps {
  devices: PhysicalDevice[];
  selectedDeviceId: string | null;
  onSelectDeviceId: (id: string) => void;
  profiles: GamepadProfile[];
  telemetry: LiveTelemetry | null;
  onSelectDeviceProfile: (deviceId: string, profileId: string) => Promise<void>;
  onSaveProfile: (profile: GamepadProfile) => Promise<GamepadProfile>;
}

type MacroKindType = MacroKind["type"];

function clampIntInput(
  raw: string,
  min: number,
  max: number,
  fallback: number,
): number {
  if (raw.trim() === "" || raw.trim() === "-") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.round(parsed)));
}

const MACRO_TYPE_CARDS: {
  type: MacroKindType;
  title: string;
  desc: string;
  icon: React.FC<{ className?: string }>;
}[] = [
  {
    type: "ComboRemap",
    title: "Tuş Kombinasyonu",
    desc: "İki tuş → hedef tuş/tetik",
    icon: Layers,
  },
  {
    type: "Sequence",
    title: "Zamanlı Kombo",
    desc: "Canlı kayıt veya ms adımları",
    icon: Clock,
  },
  {
    type: "Turbo",
    title: "Turbo / Seri Ateş",
    desc: "Ayarlanabilir Hz seri basma",
    icon: Flame,
  },
  {
    type: "ToggleHold",
    title: "Basılı Tutma Kilidi",
    desc: "Tek basışla kilitle / bırak",
    icon: Lock,
  },
  {
    type: "KeyboardMouse",
    title: "Klavye & Mouse",
    desc: "Kısayol, tıklama veya imleç",
    icon: Keyboard,
  },
];

function createDefaultRule(kindType: MacroKindType = "ComboRemap"): MacroRule {
  const id = `macro-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  let kind: MacroKind;
  let name = "Yeni Makro Kuralı";
  let triggerMask: number = BUTTON_BITS.LEFT_THUMB | BUTTON_BITS.LEFT_SHOULDER;

  switch (kindType) {
    case "ComboRemap":
      kind = { type: "ComboRemap", target: "LT" };
      name = "Yeni Kombinasyon (L3 + LB → LT)";
      break;
    case "Sequence":
      kind = {
        type: "Sequence",
        steps: [
          { type: "Press", target: "X" },
          { type: "Delay", ms: 80 },
          { type: "Release", target: "X" },
          { type: "Delay", ms: 100 },
          { type: "Press", target: "A" },
          { type: "Delay", ms: 80 },
          { type: "Release", target: "A" },
        ],
        repeat_while_held: false,
      };
      name = "Yeni Kombo Dizisi";
      triggerMask = BUTTON_BITS.RIGHT_THUMB;
      break;
    case "Turbo":
      kind = { type: "Turbo", target: "A", rate_hz: 15, toggle_mode: false };
      name = "A Tuşu Seri Ateş";
      triggerMask = BUTTON_BITS.A;
      break;
    case "ToggleHold":
      kind = { type: "ToggleHold", target: "L3" };
      name = "Koşma Kilidi";
      triggerMask = BUTTON_BITS.RIGHT_THUMB;
      break;
    case "KeyboardMouse":
      kind = {
        type: "KeyboardMouse",
        action: {
          type: "KeyCombo",
          keys: [0x11, 0x10, 0x53],
          key_labels: ["Ctrl", "Shift", "S"],
        },
      };
      name = "Klavye Kısayolu";
      triggerMask = BUTTON_BITS.BACK | BUTTON_BITS.START;
      break;
  }

  return {
    id,
    name,
    enabled: true,
    trigger_mask: triggerMask,
    trigger_is_combo: countBits(triggerMask) >= 2,
    suppress_trigger: true,
    kind,
  };
}

export const MacrosPage: React.FC<MacrosPageProps> = ({
  devices,
  selectedDeviceId,
  onSelectDeviceId,
  profiles,
  telemetry,
  onSelectDeviceProfile,
  onSaveProfile,
}) => {
  const device =
    devices.find((d) => d.id === selectedDeviceId) ?? devices[0] ?? null;
  const profile =
    profiles.find((p) => p.id === device?.active_profile_id) ??
    profiles[0] ??
    null;

  const [editingRule, setEditingRule] = useState<MacroRule | null>(null);
  const [isNewRule, setIsNewRule] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);
  const [builderError, setBuilderError] = useState<string | null>(null);

  // Live sequence recorder state
  const [recording, setRecording] = useState(false);
  const [recordElapsedMs, setRecordElapsedMs] = useState(0);
  const [recordNote, setRecordNote] = useState<string | null>(null);
  const recordingDeviceIdRef = useRef<string | null>(null);

  // Stable UI keys for reorderable/deletable sequence steps
  const nextStepKeyRef = useRef(1);
  const allocStepKey = useCallback(
    () => `step-${nextStepKeyRef.current++}`,
    [],
  );
  const [sequenceStepKeys, setSequenceStepKeys] = useState<string[]>([]);

  // Keyboard listener for KeyCombo builder
  const [capturingKey, setCapturingKey] = useState(false);

  const cancelActiveRecording = useCallback(() => {
    const recDevId = recordingDeviceIdRef.current;
    if (recDevId) {
      recordingDeviceIdRef.current = null;
      setRecording(false);
      void stopMacroRecord(recDevId).catch(() => {});
    } else {
      setRecording(false);
    }
  }, []);

  const closeBuilder = useCallback(() => {
    cancelActiveRecording();
    setCapturingKey(false);
    setBuilderError(null);
    setEditingRule(null);
  }, [cancelActiveRecording]);

  useEffect(() => {
    if (!recording) return;
    const started = Date.now();
    const id = window.setInterval(() => {
      setRecordElapsedMs(Date.now() - started);
    }, 80);
    return () => window.clearInterval(id);
  }, [recording]);

  useEffect(() => {
    if (!capturingKey || !editingRule) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setCapturingKey(false);
        return;
      }
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        setCapturingKey(false);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      const keyCode = e.keyCode || e.which;
      if (!keyCode || keyCode === 229) return;
      const label =
        e.key === " "
          ? "Space"
          : e.key === "Control"
            ? "Ctrl"
            : e.key === "Meta"
              ? "Win"
              : e.key.length === 1
                ? e.key.toUpperCase()
                : e.key;
      setEditingRule((prev) => {
        if (
          !prev ||
          prev.kind.type !== "KeyboardMouse" ||
          prev.kind.action.type !== "KeyCombo"
        ) {
          return prev;
        }
        if (prev.kind.action.keys.includes(keyCode)) return prev;
        return {
          ...prev,
          kind: {
            type: "KeyboardMouse",
            action: {
              type: "KeyCombo",
              keys: [...prev.kind.action.keys, keyCode],
              key_labels: [...prev.kind.action.key_labels, label],
            },
          },
        };
      });
      setCapturingKey(false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [capturingKey, editingRule]);

  // Escape closes rule builder drawer when not capturing a key
  useEffect(() => {
    if (!editingRule || capturingKey) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeBuilder();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editingRule, capturingKey, closeBuilder]);

  // Always reset drawer & stop backend recorder whenever device switches or unplugs
  useEffect(() => {
    cancelActiveRecording();
    setCapturingKey(false);
    setRecordNote(null);
    setBuilderError(null);
    setPageError(null);
    setEditingRule(null);
  }, [device?.id, cancelActiveRecording]);

  // Stop any active backend recorder on unmount
  useEffect(() => {
    return () => {
      cancelActiveRecording();
    };
  }, [cancelActiveRecording]);

  if (!device || !profile) {
    return (
      <div className="mx-auto max-w-xl rounded-xl border border-white/[0.07] bg-[#121215] p-8 text-center">
        <h2 className="text-sm font-semibold text-[#F4F4F5]">
          Bağlı kontrolcü yok
        </h2>
        <p className="mt-1.5 text-xs text-zinc-400">
          Makro kuralları oluşturmak için bir gamepad bağlayın.
        </p>
      </div>
    );
  }

  const openCreateBuilder = (kindType: MacroKindType = "ComboRemap") => {
    cancelActiveRecording();
    const created = createDefaultRule(kindType);
    setEditingRule(created);
    setSequenceStepKeys(
      created.kind.type === "Sequence"
        ? created.kind.steps.map(() => allocStepKey())
        : [],
    );
    setIsNewRule(true);
    setRecordNote(null);
    setBuilderError(null);
    setCapturingKey(false);
  };

  const openEditBuilder = (rule: MacroRule) => {
    cancelActiveRecording();
    const cloned = JSON.parse(JSON.stringify(rule)) as MacroRule;
    setEditingRule(cloned);
    setSequenceStepKeys(
      cloned.kind.type === "Sequence"
        ? cloned.kind.steps.map(() => allocStepKey())
        : [],
    );
    setIsNewRule(false);
    setRecordNote(null);
    setBuilderError(null);
    setCapturingKey(false);
  };

  const handleToggleRuleEnabled = async (ruleId: string) => {
    setPageError(null);
    try {
      const updated: GamepadProfile = {
        ...profile,
        macros: profile.macros.map((m) =>
          m.id === ruleId ? { ...m, enabled: !m.enabled } : m,
        ),
      };
      await onSaveProfile(updated);
    } catch (err) {
      setPageError(formatErrorMessage(err, "Kural durumu güncellenemedi."));
    }
  };

  const handleDuplicateRule = async (rule: MacroRule) => {
    setPageError(null);
    try {
      const copy: MacroRule = JSON.parse(JSON.stringify(rule)) as MacroRule;
      copy.id = `macro-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      copy.name = `${rule.name} (Kopya)`;
      await onSaveProfile({
        ...profile,
        macros: [...profile.macros, copy],
      });
    } catch (err) {
      setPageError(formatErrorMessage(err, "Kural kopyalanamadı."));
    }
  };

  const handleDeleteRule = async (ruleId: string) => {
    setPageError(null);
    try {
      await onSaveProfile({
        ...profile,
        macros: profile.macros.filter((m) => m.id !== ruleId),
      });
      if (editingRule?.id === ruleId) {
        closeBuilder();
      }
    } catch (err) {
      setPageError(formatErrorMessage(err, "Kural silinemedi."));
    }
  };

  const handleSaveRule = async () => {
    if (!editingRule || !editingRule.name.trim()) return;
    cancelActiveRecording();
    setCapturingKey(false);
    setSaving(true);
    setBuilderError(null);
    try {
      let sanitizedKind: MacroKind = editingRule.kind;
      if (sanitizedKind.type === "Sequence") {
        sanitizedKind = {
          ...sanitizedKind,
          steps: sanitizedKind.steps.map((s) =>
            s.type === "Delay"
              ? {
                  type: "Delay",
                  ms: Number.isFinite(s.ms)
                    ? Math.max(1, Math.min(60000, Math.round(s.ms)))
                    : 80,
                }
              : s,
          ),
        };
      } else if (sanitizedKind.type === "Turbo") {
        sanitizedKind = {
          ...sanitizedKind,
          rate_hz: Number.isFinite(sanitizedKind.rate_hz)
            ? Math.max(1, Math.min(60, Math.round(sanitizedKind.rate_hz)))
            : 15,
        };
      } else if (
        sanitizedKind.type === "KeyboardMouse" &&
        sanitizedKind.action.type === "MouseMove"
      ) {
        const act = sanitizedKind.action;
        sanitizedKind = {
          type: "KeyboardMouse",
          action: {
            type: "MouseMove",
            dx: Number.isFinite(act.dx)
              ? Math.max(-5000, Math.min(5000, Math.round(act.dx)))
              : 0,
            dy: Number.isFinite(act.dy)
              ? Math.max(-5000, Math.min(5000, Math.round(act.dy)))
              : 0,
            repeat_interval_ms: Number.isFinite(act.repeat_interval_ms)
              ? Math.max(4, Math.min(5000, Math.round(act.repeat_interval_ms)))
              : 16,
          },
        };
      }

      const normalized: MacroRule = {
        ...editingRule,
        name: editingRule.name.trim(),
        trigger_is_combo: countBits(editingRule.trigger_mask) >= 2,
        kind: sanitizedKind,
      };
      const exists = profile.macros.some((m) => m.id === normalized.id);
      const nextMacros = exists
        ? profile.macros.map((m) => (m.id === normalized.id ? normalized : m))
        : [...profile.macros, normalized];
      await onSaveProfile({ ...profile, macros: nextMacros });
      setEditingRule(null);
      setIsNewRule(false);
    } catch (err) {
      setBuilderError(formatErrorMessage(err, "Makro kuralı kaydedilemedi."));
    } finally {
      setSaving(false);
    }
  };

  const toggleTriggerBit = (bit: number) => {
    if (!editingRule) return;
    const nextMask = (editingRule.trigger_mask ^ bit) >>> 0;
    setEditingRule({
      ...editingRule,
      trigger_mask: nextMask,
      trigger_is_combo: countBits(nextMask) >= 2,
    });
  };

  const switchRuleKind = (nextType: MacroKindType) => {
    if (!editingRule || editingRule.kind.type === nextType) return;
    cancelActiveRecording();
    setCapturingKey(false);
    setBuilderError(null);
    const template = createDefaultRule(nextType);
    setEditingRule({
      ...editingRule,
      kind: template.kind,
    });
    setSequenceStepKeys(
      template.kind.type === "Sequence"
        ? template.kind.steps.map(() => allocStepKey())
        : [],
    );
    setRecordNote(null);
  };

  const handleToggleSequenceRecord = async () => {
    if (!editingRule || editingRule.kind.type !== "Sequence") return;
    setBuilderError(null);
    try {
      if (!recording) {
        setRecordNote(null);
        setRecordElapsedMs(0);
        await startMacroRecord(device.id);
        recordingDeviceIdRef.current = device.id;
        setRecording(true);
      } else {
        const recDevId = recordingDeviceIdRef.current ?? device.id;
        recordingDeviceIdRef.current = null;
        setRecording(false);
        const res = await stopMacroRecord(recDevId);
        setSequenceStepKeys(res.steps.map(() => allocStepKey()));
        setEditingRule((prev) => {
          if (!prev || prev.kind.type !== "Sequence") return prev;
          return {
            ...prev,
            kind: { ...prev.kind, steps: res.steps },
          };
        });
        setRecordNote(res.message_tr);
      }
    } catch (err) {
      recordingDeviceIdRef.current = null;
      setRecording(false);
      setBuilderError(formatErrorMessage(err, "Canlı kayıt işlemi başarısız."));
    }
  };

  const updateSequenceSteps = (updater: (steps: MacroStep[]) => MacroStep[]) => {
    setEditingRule((prev) => {
      if (!prev || prev.kind.type !== "Sequence") return prev;
      return {
        ...prev,
        kind: { ...prev.kind, steps: updater(prev.kind.steps) },
      };
    });
  };

  const updateKmAction = (action: KeyboardMouseAction) => {
    setEditingRule((prev) => {
      if (!prev || prev.kind.type !== "KeyboardMouse") return prev;
      return {
        ...prev,
        kind: { type: "KeyboardMouse", action },
      };
    });
  };

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      {/* Compact Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-lg font-semibold tracking-tight text-[#F4F4F5]">
          Makro & Otomasyon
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
            onClick={() => openCreateBuilder("ComboRemap")}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#F4F4F5] px-3.5 py-1.5 text-xs font-medium text-[#09090B] transition hover:bg-white active:scale-[0.98]"
          >
            <Plus className="h-3.5 w-3.5" />
            Yeni Kural
          </button>
        </div>
      </div>

      {/* Page Error Banner */}
      {pageError && (
        <div className="rounded-lg border border-red-500/25 bg-[#1B1214] px-3.5 py-2.5 text-xs text-red-300">
          {pageError}
        </div>
      )}

      {/* Quick Create 5-Type Template Strip */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
        {MACRO_TYPE_CARDS.map((card) => {
          const Icon = card.icon;
          return (
            <button
              key={card.type}
              type="button"
              onClick={() => openCreateBuilder(card.type)}
              className="group flex flex-col items-start rounded-xl border border-white/[0.07] bg-[#121215] p-3.5 text-left transition hover:border-white/[0.16] hover:bg-[#18181C] active:scale-[0.98]"
            >
              <div className="flex w-full items-center justify-between">
                <Icon className="h-4 w-4 text-zinc-400 transition group-hover:text-[#F4F4F5]" />
                <Plus className="h-3.5 w-3.5 text-zinc-500 transition group-hover:text-[#F4F4F5]" />
              </div>
              <div className="mt-2.5 text-xs font-medium text-[#F4F4F5]">
                {card.title}
              </div>
              <p className="mt-0.5 text-[11px] leading-snug text-zinc-400">
                {card.desc}
              </p>
            </button>
          );
        })}
      </div>

      {/* Rule List */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-medium text-zinc-400 tabular-nums">
            Profil kuralları ({profile.macros.length})
          </h2>
          <span className="text-xs text-zinc-500 tabular-nums">
            {profile.macros.filter((m) => m.enabled).length} aktif
          </span>
        </div>

        {profile.macros.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-xl border border-white/[0.07] bg-[#121215] px-6 py-10 text-center">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-white/[0.07] bg-[#18181C] text-zinc-400">
              <Zap className="h-4.5 w-4.5" />
            </div>
            <h3 className="mt-3 text-sm font-medium text-[#F4F4F5]">
              Kural yok
            </h3>
            <p className="mt-1 text-xs text-zinc-400">
              Yukarıdaki türlerden birini seçerek ilk makro kuralını ekleyin.
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {profile.macros.map((rule) => {
              const isLiveRunning =
                telemetry?.active_macro_ids.includes(rule.id) ?? false;
              return (
                <div
                  key={rule.id}
                  className={`flex flex-wrap items-center justify-between gap-4 rounded-xl border bg-[#121215] px-4 py-3.5 transition ${
                    isLiveRunning
                      ? "border-white/25"
                      : rule.enabled
                        ? "border-white/[0.07] hover:border-white/[0.14]"
                        : "border-white/[0.06] opacity-60"
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {isLiveRunning && (
                        <span className="h-1.5 w-1.5 rounded-full bg-[#22C55E]" />
                      )}
                      <span className="inline-flex items-center rounded-md border border-white/[0.08] bg-[#18181C] px-2 py-0.5 text-[11px] font-medium text-zinc-300">
                        {formatMacroKindLabel(rule)}
                      </span>
                      <h3 className="truncate text-sm font-medium text-[#F4F4F5]">
                        {rule.name}
                      </h3>
                      {rule.suppress_trigger && (
                        <span className="rounded-md border border-white/[0.06] bg-[#0E0E11] px-2 py-0.5 text-[10px] font-medium text-zinc-400">
                          Kaynak gizli
                        </span>
                      )}
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-zinc-400">
                      <span className="rounded-md border border-white/[0.08] bg-[#0E0E11] px-2 py-0.5 font-mono text-[11px] font-medium text-[#F4F4F5]">
                        {formatButtonMask(rule.trigger_mask)}
                      </span>
                      <span className="text-zinc-500">→</span>
                      <span className="font-medium text-zinc-200">
                        {formatMacroActionSummary(rule)}
                      </span>
                    </div>
                  </div>

                  {/* Rule Controls */}
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={rule.enabled}
                      onClick={() => handleToggleRuleEnabled(rule.id)}
                      className={`relative inline-flex h-5.5 w-10 items-center rounded-full border transition active:scale-[0.98] ${
                        rule.enabled
                          ? "border-white/20 bg-[#F4F4F5]"
                          : "border-white/[0.1] bg-[#18181C]"
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 transform rounded-full transition ${
                          rule.enabled
                            ? "translate-x-5 bg-[#09090B]"
                            : "translate-x-1 bg-zinc-400"
                        }`}
                      />
                    </button>

                    <button
                      type="button"
                      onClick={() => openEditBuilder(rule)}
                      title="Düzenle"
                      className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.03] text-zinc-300 transition hover:bg-white/[0.07] hover:text-white active:scale-[0.98]"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>

                    <button
                      type="button"
                      onClick={() => handleDuplicateRule(rule)}
                      title="Kopyala"
                      className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.03] text-zinc-300 transition hover:bg-white/[0.07] hover:text-white active:scale-[0.98]"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>

                    <button
                      type="button"
                      onClick={() => handleDeleteRule(rule.id)}
                      title="Sil"
                      className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.03] text-zinc-400 transition hover:border-red-500/25 hover:bg-red-500/10 hover:text-red-400 active:scale-[0.98]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ======================== VISUAL RULE BUILDER DRAWER ======================== */}
      {editingRule && (
        <div
          className="fixed inset-x-0 top-8 bottom-0 z-50 flex justify-end bg-black/60"
          onClick={closeBuilder}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="lg-glass lg-glass-text flex h-full w-full max-w-[520px] flex-col border-l border-white/[0.08]"
            data-refract="0.85"
            data-refract-bezel="12"
            data-refract-blur="8"
          >
            {/* Header */}
            <div className="flex items-center justify-between border-b border-white/[0.07] px-5 py-4">
              <h2 className="text-sm font-semibold text-[#F4F4F5]">
                {isNewRule ? "Yeni Makro Kuralı" : "Kuralı Düzenle"}
              </h2>
              <button
                type="button"
                onClick={closeBuilder}
                className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-white/[0.07] hover:text-[#F4F4F5] active:scale-[0.98]"
                aria-label="Kapat"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
              {/* Rule Name */}
              <div>
                <label className="mb-1.5 block text-xs font-medium text-zinc-400">
                  Kural adı
                </label>
                <input
                  type="text"
                  value={editingRule.name}
                  onChange={(e) =>
                    setEditingRule({ ...editingRule, name: e.target.value })
                  }
                  className="w-full rounded-lg border border-white/[0.08] bg-[#0E0E11] px-3 py-2 text-xs text-[#F4F4F5] outline-none focus:border-white/25"
                />
              </div>

              {/* Rule Kind Selector */}
              <div>
                <label className="mb-2 block text-xs font-medium text-zinc-400">
                  Otomasyon türü
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  {MACRO_TYPE_CARDS.map((card, idx) => {
                    const active = editingRule.kind.type === card.type;
                    const Icon = card.icon;
                    return (
                      <button
                        key={card.type}
                        type="button"
                        onClick={() => switchRuleKind(card.type)}
                        className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-left text-xs font-medium transition active:scale-[0.98] ${
                          idx === MACRO_TYPE_CARDS.length - 1 ? "col-span-2" : ""
                        } ${
                          active
                            ? "border-white/30 bg-white/[0.09] text-[#F4F4F5]"
                            : "border-white/[0.07] bg-[#0E0E11]/75 text-zinc-400 hover:border-white/[0.15] hover:text-zinc-200"
                        }`}
                      >
                        <Icon
                          className={`h-3.5 w-3.5 shrink-0 ${
                            active ? "text-[#F4F4F5]" : "text-zinc-400"
                          }`}
                        />
                        <span>{card.title}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Trigger Button(s) Picker */}
              <div className="rounded-xl border border-white/[0.07] bg-[#0E0E11]/85 p-3.5">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#F4F4F5]">
                    Tetikleyici tuş / kombinasyon
                  </span>
                  <span className="rounded-md border border-white/[0.08] bg-[#18181C] px-2 py-0.5 font-mono text-[11px] font-medium text-[#F4F4F5]">
                    {formatButtonMask(editingRule.trigger_mask)}
                  </span>
                </div>

                <div className="grid grid-cols-4 gap-1.5">
                  {PHYSICAL_BUTTON_OPTIONS.map((opt) => {
                    const active = Boolean(editingRule.trigger_mask & opt.bit);
                    return (
                      <button
                        key={opt.bit}
                        type="button"
                        onClick={() => toggleTriggerBit(opt.bit)}
                        className={`rounded-lg border px-2 py-1.5 text-xs font-medium transition active:scale-[0.98] ${
                          active
                            ? "border-white/30 bg-white/[0.09] text-[#F4F4F5]"
                            : "border-white/[0.07] bg-[#121215] text-zinc-400 hover:border-white/[0.15] hover:text-zinc-200"
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>

                <label className="mt-3 flex cursor-pointer items-center justify-between border-t border-white/[0.07] pt-3 text-xs text-zinc-300">
                  <span>Kaynak tuşları oyundan gizle</span>
                  <input
                    type="checkbox"
                    checked={editingRule.suppress_trigger}
                    onChange={(e) =>
                      setEditingRule({
                        ...editingRule,
                        suppress_trigger: e.target.checked,
                      })
                    }
                    className="h-4 w-4 rounded accent-zinc-200"
                  />
                </label>
              </div>

              {/* ---------------- KIND 1: ComboRemap ---------------- */}
              {editingRule.kind.type === "ComboRemap" && (
                <div className="rounded-xl border border-white/[0.07] bg-[#0E0E11]/85 p-3.5">
                  <label className="mb-2 block text-xs font-medium text-[#F4F4F5]">
                    Hedef Xbox 360 tuşu / tetiği
                  </label>
                  <div className="grid grid-cols-4 gap-1.5">
                    {ALL_XBOX_TARGETS.map((t) => {
                      const active =
                        editingRule.kind.type === "ComboRemap" &&
                        editingRule.kind.target === t;
                      return (
                        <button
                          key={t}
                          type="button"
                          onClick={() =>
                            setEditingRule({
                              ...editingRule,
                              kind: { type: "ComboRemap", target: t },
                            })
                          }
                          className={`rounded-lg border px-2 py-1.5 text-xs font-medium transition active:scale-[0.98] ${
                            active
                              ? "border-white/30 bg-white/[0.09] text-[#F4F4F5]"
                              : "border-white/[0.07] bg-[#121215] text-zinc-400 hover:border-white/[0.15] hover:text-zinc-200"
                          }`}
                        >
                          {TARGET_META[t].shortLabel}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* ---------------- KIND 2: Sequence ---------------- */}
              {editingRule.kind.type === "Sequence" && (
                <div className="space-y-3.5 rounded-xl border border-white/[0.07] bg-[#0E0E11]/85 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-medium text-[#F4F4F5] tabular-nums">
                      Kombo adımları ({editingRule.kind.steps.length})
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleToggleSequenceRecord()}
                      className={`inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition active:scale-[0.98] ${
                        recording
                          ? "bg-[#EF4444] text-white hover:bg-red-600"
                          : "border border-white/[0.08] bg-white/[0.04] text-[#F4F4F5] hover:bg-white/[0.08]"
                      }`}
                    >
                      {recording ? (
                        <>
                          <Square className="h-3 w-3 fill-current" />
                          <span className="tabular-nums">
                            Durdur ({(recordElapsedMs / 1000).toFixed(1)} sn)
                          </span>
                        </>
                      ) : (
                        <>
                          <CircleDot className="h-3.5 w-3.5 text-[#EF4444]" />
                          Canlı Kayıt
                        </>
                      )}
                    </button>
                  </div>

                  {recordNote && (
                    <div className="rounded-lg border border-white/[0.08] bg-[#18181C] px-3 py-2 text-xs text-zinc-200">
                      {recordNote}
                    </div>
                  )}

                  {/* Step List */}
                  <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
                    {editingRule.kind.steps.map((step, idx, allSteps) => (
                      <div
                        key={sequenceStepKeys[idx] ?? `step-fallback-${idx}`}
                        className="flex items-center gap-2 rounded-lg border border-white/[0.06] bg-[#121215] px-2.5 py-1.5 text-xs"
                      >
                        <span className="w-5 font-mono text-[10px] tabular-nums text-zinc-500">
                          {idx + 1}.
                        </span>

                        {step.type === "Delay" ? (
                          <div className="flex flex-1 items-center gap-2">
                            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-medium text-[#F59E0B]">
                              Bekle
                            </span>
                            <input
                              type="number"
                              min={5}
                              max={5000}
                              value={step.ms}
                              onChange={(e) => {
                                const ms = clampIntInput(
                                  e.target.value,
                                  1,
                                  60000,
                                  step.ms,
                                );
                                updateSequenceSteps((steps) =>
                                  steps.map((s, i) =>
                                    i === idx ? { type: "Delay", ms } : s,
                                  ),
                                );
                              }}
                              className="w-20 rounded-md border border-white/[0.08] bg-[#0E0E11] px-2 py-1 font-mono text-xs tabular-nums text-[#F4F4F5] outline-none focus:border-white/25"
                            />
                            <span className="text-zinc-400">ms</span>
                          </div>
                        ) : (
                          <div className="flex flex-1 items-center gap-2">
                            <span
                              className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${
                                step.type === "Press"
                                  ? "bg-white/[0.1] text-[#F4F4F5]"
                                  : "bg-white/[0.04] text-zinc-300"
                              }`}
                            >
                              {step.type === "Press" ? "Bas" : "Bırak"}
                            </span>
                            <select
                              value={step.target}
                              onChange={(e) => {
                                const target = e.target.value as XboxTarget;
                                updateSequenceSteps((steps) =>
                                  steps.map((s, i) =>
                                    i === idx
                                      ? { type: step.type, target }
                                      : s,
                                  ),
                                );
                              }}
                              className="rounded-md border border-white/[0.08] bg-[#0E0E11] px-2 py-1 text-xs text-[#F4F4F5] outline-none focus:border-white/25"
                            >
                              {ALL_XBOX_TARGETS.map((t) => (
                                <option key={t} value={t}>
                                  {TARGET_META[t].labelTr}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}

                        <div className="flex items-center gap-0.5">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => {
                              setSequenceStepKeys((keys) => {
                                const arr = [...keys];
                                [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]];
                                return arr;
                              });
                              updateSequenceSteps((steps) => {
                                const arr = [...steps];
                                [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]];
                                return arr;
                              });
                            }}
                            className="rounded p-1 text-zinc-400 transition hover:bg-white/[0.06] hover:text-[#F4F4F5] disabled:opacity-30"
                          >
                            <ArrowUp className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === allSteps.length - 1}
                            onClick={() => {
                              setSequenceStepKeys((keys) => {
                                const arr = [...keys];
                                [arr[idx + 1], arr[idx]] = [arr[idx], arr[idx + 1]];
                                return arr;
                              });
                              updateSequenceSteps((steps) => {
                                const arr = [...steps];
                                [arr[idx + 1], arr[idx]] = [arr[idx], arr[idx + 1]];
                                return arr;
                              });
                            }}
                            className="rounded p-1 text-zinc-400 transition hover:bg-white/[0.06] hover:text-[#F4F4F5] disabled:opacity-30"
                          >
                            <ArrowDown className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSequenceStepKeys((keys) =>
                                keys.filter((_, i) => i !== idx),
                              );
                              updateSequenceSteps((steps) =>
                                steps.filter((_, i) => i !== idx),
                              );
                            }}
                            className="rounded p-1 text-zinc-400 transition hover:bg-red-500/15 hover:text-red-400"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Quick Add Step Buttons */}
                  <div className="grid grid-cols-3 gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setSequenceStepKeys((k) => [...k, allocStepKey()]);
                        updateSequenceSteps((s) => [
                          ...s,
                          { type: "Press", target: "A" },
                        ]);
                      }}
                      className="rounded-lg border border-white/[0.08] bg-white/[0.03] py-1.5 text-[11px] font-medium text-zinc-200 transition hover:bg-white/[0.07] hover:text-white active:scale-[0.98]"
                    >
                      + Bas
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSequenceStepKeys((k) => [...k, allocStepKey()]);
                        updateSequenceSteps((s) => [
                          ...s,
                          { type: "Release", target: "A" },
                        ]);
                      }}
                      className="rounded-lg border border-white/[0.08] bg-white/[0.03] py-1.5 text-[11px] font-medium text-zinc-200 transition hover:bg-white/[0.07] hover:text-white active:scale-[0.98]"
                    >
                      + Bırak
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSequenceStepKeys((k) => [...k, allocStepKey()]);
                        updateSequenceSteps((s) => [
                          ...s,
                          { type: "Delay", ms: 80 },
                        ]);
                      }}
                      className="rounded-lg border border-white/[0.08] bg-white/[0.03] py-1.5 text-[11px] font-medium text-zinc-200 transition hover:bg-white/[0.07] hover:text-white active:scale-[0.98]"
                    >
                      + Gecikme
                    </button>
                  </div>

                  <label className="flex cursor-pointer items-center justify-between border-t border-white/[0.07] pt-3 text-xs text-zinc-300">
                    <span>Basılı tutuldukça tekrarla</span>
                    <input
                      type="checkbox"
                      checked={editingRule.kind.repeat_while_held}
                      onChange={(e) =>
                        setEditingRule({
                          ...editingRule,
                          kind: {
                            ...editingRule.kind,
                            type: "Sequence",
                            steps:
                              editingRule.kind.type === "Sequence"
                                ? editingRule.kind.steps
                                : [],
                            repeat_while_held: e.target.checked,
                          },
                        })
                      }
                      className="h-4 w-4 rounded accent-zinc-200"
                    />
                  </label>
                </div>
              )}

              {/* ---------------- KIND 3: Turbo ---------------- */}
              {editingRule.kind.type === "Turbo" && (
                <div className="space-y-4 rounded-xl border border-white/[0.07] bg-[#0E0E11]/85 p-3.5">
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-zinc-400">
                      Hedef tuş
                    </label>
                    <select
                      value={editingRule.kind.target}
                      onChange={(e) => {
                        if (editingRule.kind.type !== "Turbo") return;
                        setEditingRule({
                          ...editingRule,
                          kind: {
                            ...editingRule.kind,
                            target: e.target.value as XboxTarget,
                          },
                        });
                      }}
                      className="w-full rounded-lg border border-white/[0.08] bg-[#0E0E11] px-3 py-2 text-xs text-[#F4F4F5] outline-none focus:border-white/25"
                    >
                      {ALL_XBOX_TARGETS.map((t) => (
                        <option key={t} value={t}>
                          {TARGET_META[t].labelTr}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <div className="mb-1.5 flex items-center justify-between text-xs">
                      <span className="text-zinc-400">Seri ateş hızı</span>
                      <span className="font-mono font-medium tabular-nums text-[#F4F4F5]">
                        {editingRule.kind.rate_hz} Hz (~
                        {Math.round(1000 / editingRule.kind.rate_hz)} ms)
                      </span>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={30}
                      value={editingRule.kind.rate_hz}
                      onChange={(e) => {
                        if (editingRule.kind.type !== "Turbo") return;
                        setEditingRule({
                          ...editingRule,
                          kind: {
                            ...editingRule.kind,
                            rate_hz: Number(e.target.value),
                          },
                        });
                      }}
                      className="w-full"
                    />
                  </div>

                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-zinc-400">
                      Çalışma modu
                    </label>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          if (editingRule.kind.type !== "Turbo") return;
                          setEditingRule({
                            ...editingRule,
                            kind: { ...editingRule.kind, toggle_mode: false },
                          });
                        }}
                        className={`rounded-lg border px-3 py-2 text-xs font-medium transition active:scale-[0.98] ${
                          !editingRule.kind.toggle_mode
                            ? "border-white/30 bg-white/[0.09] text-[#F4F4F5]"
                            : "border-white/[0.07] bg-[#121215] text-zinc-400 hover:text-zinc-200"
                        }`}
                      >
                        Basılı Tut
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (editingRule.kind.type !== "Turbo") return;
                          setEditingRule({
                            ...editingRule,
                            kind: { ...editingRule.kind, toggle_mode: true },
                          });
                        }}
                        className={`rounded-lg border px-3 py-2 text-xs font-medium transition active:scale-[0.98] ${
                          editingRule.kind.toggle_mode
                            ? "border-white/30 bg-white/[0.09] text-[#F4F4F5]"
                            : "border-white/[0.07] bg-[#121215] text-zinc-400 hover:text-zinc-200"
                        }`}
                      >
                        Aç-Kapa (Toggle)
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* ---------------- KIND 4: ToggleHold ---------------- */}
              {editingRule.kind.type === "ToggleHold" && (
                <div className="space-y-2.5 rounded-xl border border-white/[0.07] bg-[#0E0E11]/85 p-3.5">
                  <label className="block text-xs font-medium text-zinc-400">
                    Kilitlenecek hedef tuş
                  </label>
                  <select
                    value={editingRule.kind.target}
                    onChange={(e) =>
                      setEditingRule({
                        ...editingRule,
                        kind: {
                          type: "ToggleHold",
                          target: e.target.value as XboxTarget,
                        },
                      })
                    }
                    className="w-full rounded-lg border border-white/[0.08] bg-[#0E0E11] px-3 py-2 text-xs text-[#F4F4F5] outline-none focus:border-white/25"
                  >
                    {ALL_XBOX_TARGETS.map((t) => (
                      <option key={t} value={t}>
                        {TARGET_META[t].labelTr}
                      </option>
                    ))}
                  </select>
                  <p className="text-[11px] text-zinc-400">
                    İlk basışta hedef tuşu kilitler, ikinci basışta bırakır.
                  </p>
                </div>
              )}

              {/* ---------------- KIND 5: KeyboardMouse ---------------- */}
              {editingRule.kind.type === "KeyboardMouse" && (
                <div className="space-y-3.5 rounded-xl border border-white/[0.07] bg-[#0E0E11]/85 p-3.5">
                  <div className="grid grid-cols-3 gap-1 rounded-lg border border-white/[0.07] bg-[#121215] p-1">
                    {(
                      [
                        { id: "KeyCombo", label: "Klavye" },
                        { id: "MouseClick", label: "Mouse Tık" },
                        { id: "MouseMove", label: "İmleç" },
                      ] as const
                    ).map((sub) => {
                      const active =
                        editingRule.kind.type === "KeyboardMouse" &&
                        editingRule.kind.action.type === sub.id;
                      return (
                        <button
                          key={sub.id}
                          type="button"
                          onClick={() => {
                            setCapturingKey(false);
                            if (sub.id === "KeyCombo") {
                              updateKmAction({
                                type: "KeyCombo",
                                keys: [0x11, 0x10, 0x53],
                                key_labels: ["Ctrl", "Shift", "S"],
                              });
                            } else if (sub.id === "MouseClick") {
                              updateKmAction({
                                type: "MouseClick",
                                button: "Left",
                                hold_while_pressed: true,
                              });
                            } else {
                              updateKmAction({
                                type: "MouseMove",
                                dx: 12,
                                dy: 0,
                                repeat_interval_ms: 16,
                              });
                            }
                          }}
                          className={`rounded-md py-1.5 text-[11px] font-medium transition active:scale-[0.98] ${
                            active
                              ? "bg-[#18181C] text-[#F4F4F5]"
                              : "text-zinc-400 hover:text-zinc-200"
                          }`}
                        >
                          {sub.label}
                        </button>
                      );
                    })}
                  </div>

                  {/* KeyCombo */}
                  {editingRule.kind.action.type === "KeyCombo" && (
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {editingRule.kind.action.key_labels.length === 0 ? (
                            <span className="text-xs text-zinc-500">
                              Tuş seçilmedi
                            </span>
                          ) : (
                            editingRule.kind.action.key_labels.map((lbl, idx) => (
                              <span
                                key={`${lbl}-${idx}`}
                                className="inline-flex items-center gap-1 rounded-md border border-white/20 bg-white/[0.08] px-2 py-0.5 text-xs font-medium text-[#F4F4F5]"
                              >
                                {lbl}
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (
                                      editingRule.kind.type !== "KeyboardMouse" ||
                                      editingRule.kind.action.type !== "KeyCombo"
                                    )
                                      return;
                                    updateKmAction({
                                      type: "KeyCombo",
                                      keys: editingRule.kind.action.keys.filter(
                                        (_, i) => i !== idx,
                                      ),
                                      key_labels:
                                        editingRule.kind.action.key_labels.filter(
                                          (_, i) => i !== idx,
                                        ),
                                    });
                                  }}
                                  className="text-zinc-400 hover:text-white"
                                >
                                  <X className="h-3 w-3" />
                                </button>
                              </span>
                            ))
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={() => setCapturingKey((v) => !v)}
                          className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition active:scale-[0.98] ${
                            capturingKey
                              ? "border-white/30 bg-white/[0.12] text-[#F4F4F5]"
                              : "border-white/[0.08] bg-white/[0.04] text-zinc-300 hover:text-white"
                          }`}
                        >
                          {capturingKey
                            ? "Bir tuşa basın..."
                            : "Klavyeden Yakala"}
                        </button>
                      </div>

                      <div className="grid grid-cols-5 gap-1.5">
                        {VK_KEY_PRESETS.map((k) => {
                          const selected =
                            editingRule.kind.type === "KeyboardMouse" &&
                            editingRule.kind.action.type === "KeyCombo" &&
                            editingRule.kind.action.keys.includes(k.code);
                          return (
                            <button
                              key={k.code}
                              type="button"
                              onClick={() => {
                                if (
                                  editingRule.kind.type !== "KeyboardMouse" ||
                                  editingRule.kind.action.type !== "KeyCombo"
                                )
                                  return;
                                if (selected) {
                                  const idx =
                                    editingRule.kind.action.keys.indexOf(k.code);
                                  updateKmAction({
                                    type: "KeyCombo",
                                    keys: editingRule.kind.action.keys.filter(
                                      (_, i) => i !== idx,
                                    ),
                                    key_labels:
                                      editingRule.kind.action.key_labels.filter(
                                        (_, i) => i !== idx,
                                      ),
                                  });
                                } else {
                                  updateKmAction({
                                    type: "KeyCombo",
                                    keys: [
                                      ...editingRule.kind.action.keys,
                                      k.code,
                                    ],
                                    key_labels: [
                                      ...editingRule.kind.action.key_labels,
                                      k.label,
                                    ],
                                  });
                                }
                              }}
                              className={`rounded-md border py-1.5 text-[11px] font-medium transition active:scale-[0.98] ${
                                selected
                                  ? "border-white/30 bg-white/[0.09] text-[#F4F4F5]"
                                  : "border-white/[0.07] bg-[#121215] text-zinc-400 hover:border-white/[0.15] hover:text-zinc-200"
                              }`}
                            >
                              {k.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* MouseClick */}
                  {editingRule.kind.action.type === "MouseClick" && (
                    <div className="space-y-3">
                      <div className="grid grid-cols-3 gap-1.5">
                        {(
                          Object.keys(MOUSE_BUTTON_LABELS) as MouseButton[]
                        ).map((mb) => {
                          const active =
                            editingRule.kind.type === "KeyboardMouse" &&
                            editingRule.kind.action.type === "MouseClick" &&
                            editingRule.kind.action.button === mb;
                          return (
                            <button
                              key={mb}
                              type="button"
                              onClick={() => {
                                if (
                                  editingRule.kind.type !== "KeyboardMouse" ||
                                  editingRule.kind.action.type !== "MouseClick"
                                )
                                  return;
                                updateKmAction({
                                  ...editingRule.kind.action,
                                  button: mb,
                                });
                              }}
                              className={`flex items-center justify-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-medium transition active:scale-[0.98] ${
                                active
                                  ? "border-white/30 bg-white/[0.09] text-[#F4F4F5]"
                                  : "border-white/[0.07] bg-[#121215] text-zinc-400 hover:text-zinc-200"
                              }`}
                            >
                              <MousePointer2 className="h-3 w-3" />
                              {MOUSE_BUTTON_LABELS[mb]}
                            </button>
                          );
                        })}
                      </div>

                      <label className="flex cursor-pointer items-center justify-between text-xs text-zinc-300">
                        <span>Basılı tutuldukça mouse tuşunu tut</span>
                        <input
                          type="checkbox"
                          checked={editingRule.kind.action.hold_while_pressed}
                          onChange={(e) => {
                            if (
                              editingRule.kind.type !== "KeyboardMouse" ||
                              editingRule.kind.action.type !== "MouseClick"
                            )
                              return;
                            updateKmAction({
                              ...editingRule.kind.action,
                              hold_while_pressed: e.target.checked,
                            });
                          }}
                          className="h-4 w-4 rounded accent-zinc-200"
                        />
                      </label>
                    </div>
                  )}

                  {/* MouseMove */}
                  {editingRule.kind.action.type === "MouseMove" && (
                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="mb-1 block text-[11px] text-zinc-400">
                          Yatay (ΔX px)
                        </label>
                        <input
                          type="number"
                          value={editingRule.kind.action.dx}
                          onChange={(e) => {
                            if (
                              editingRule.kind.type !== "KeyboardMouse" ||
                              editingRule.kind.action.type !== "MouseMove"
                            )
                              return;
                            updateKmAction({
                              ...editingRule.kind.action,
                              dx: clampIntInput(
                                e.target.value,
                                -5000,
                                5000,
                                editingRule.kind.action.dx,
                              ),
                            });
                          }}
                          className="w-full rounded-lg border border-white/[0.08] bg-[#0E0E11] px-2.5 py-1.5 font-mono text-xs tabular-nums text-[#F4F4F5] outline-none focus:border-white/25"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-zinc-400">
                          Dikey (ΔY px)
                        </label>
                        <input
                          type="number"
                          value={editingRule.kind.action.dy}
                          onChange={(e) => {
                            if (
                              editingRule.kind.type !== "KeyboardMouse" ||
                              editingRule.kind.action.type !== "MouseMove"
                            )
                              return;
                            updateKmAction({
                              ...editingRule.kind.action,
                              dy: clampIntInput(
                                e.target.value,
                                -5000,
                                5000,
                                editingRule.kind.action.dy,
                              ),
                            });
                          }}
                          className="w-full rounded-lg border border-white/[0.08] bg-[#0E0E11] px-2.5 py-1.5 font-mono text-xs tabular-nums text-[#F4F4F5] outline-none focus:border-white/25"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-zinc-400">
                          Aralık (ms)
                        </label>
                        <input
                          type="number"
                          min={4}
                          max={500}
                          value={editingRule.kind.action.repeat_interval_ms}
                          onChange={(e) => {
                            if (
                              editingRule.kind.type !== "KeyboardMouse" ||
                              editingRule.kind.action.type !== "MouseMove"
                            )
                              return;
                            updateKmAction({
                              ...editingRule.kind.action,
                              repeat_interval_ms: clampIntInput(
                                e.target.value,
                                4,
                                5000,
                                editingRule.kind.action.repeat_interval_ms,
                              ),
                            });
                          }}
                          className="w-full rounded-lg border border-white/[0.08] bg-[#0E0E11] px-2.5 py-1.5 font-mono text-xs tabular-nums text-[#F4F4F5] outline-none focus:border-white/25"
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {builderError && (
              <div className="border-t border-red-500/25 bg-[#1B1214] px-5 py-2.5 text-xs text-red-300">
                {builderError}
              </div>
            )}

            {/* Drawer Footer */}
            <div className="flex items-center justify-end gap-2 border-t border-white/[0.07] bg-[#09090B]/70 px-5 py-3.5">
              <button
                type="button"
                onClick={closeBuilder}
                className="rounded-lg border border-white/[0.08] bg-white/[0.03] px-3.5 py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.07] hover:text-white active:scale-[0.98]"
              >
                İptal
              </button>
              <button
                type="button"
                disabled={
                  saving ||
                  !editingRule.name.trim() ||
                  editingRule.trigger_mask === 0
                }
                onClick={handleSaveRule}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#F4F4F5] px-4 py-2 text-xs font-medium text-[#09090B] transition hover:bg-white active:scale-[0.98] disabled:opacity-50"
              >
                <Check className="h-3.5 w-3.5" />
                {saving ? "Kaydediliyor..." : "Kuralı Kaydet"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
