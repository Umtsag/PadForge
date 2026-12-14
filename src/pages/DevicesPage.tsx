import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Copy,
  Gamepad2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sliders,
  Trash2,
  Wand2,
  X,
  Zap,
} from "lucide-react";
import {
  type GamepadProfile,
  type LiveTelemetry,
  type PhysicalDevice,
} from "../types/protocol";
import { createBlankProfile, duplicateProfile } from "../lib/labels";
import { refreshLiquidGlassRefraction } from "../lib/refraction";

interface DevicesPageProps {
  devices: PhysicalDevice[];
  profiles: GamepadProfile[];
  telemetryMap: Record<string, LiveTelemetry>;
  refreshing: boolean;
  onRefresh: () => void;
  onToggleActive: (deviceId: string, enabled: boolean) => Promise<void>;
  onSelectProfile: (deviceId: string, profileId: string) => Promise<void>;
  onSaveProfile: (profile: GamepadProfile) => Promise<GamepadProfile>;
  onDeleteProfile: (profileId: string) => Promise<void>;
  onNavigateWithDevice: (
    page: "wizard" | "studio" | "macros",
    deviceId: string,
  ) => void;
}

interface ProfileModalState {
  mode: "create" | "duplicate";
  deviceId: string;
  sourceProfile?: GamepadProfile;
  name: string;
}

export const DevicesPage: React.FC<DevicesPageProps> = ({
  devices,
  profiles,
  telemetryMap,
  refreshing,
  onRefresh,
  onToggleActive,
  onSelectProfile,
  onSaveProfile,
  onDeleteProfile,
  onNavigateWithDevice,
}) => {
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [profileModal, setProfileModal] = useState<ProfileModalState | null>(
    null,
  );
  const [modalSaving, setModalSaving] = useState(false);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const confirmTimerRef = useRef<number | null>(null);

  const connectedDevices = useMemo(
    () => devices.filter((d) => d.connected !== false),
    [devices],
  );
  const activeCount = connectedDevices.filter((d) => d.active_enabled).length;

  useEffect(() => {
    if (
      profileModal &&
      !connectedDevices.some((d) => d.id === profileModal.deviceId)
    ) {
      setProfileModal(null);
    }
  }, [connectedDevices, profileModal]);

  useEffect(() => {
    const id = requestAnimationFrame(() => {
      refreshLiquidGlassRefraction();
    });
    return () => cancelAnimationFrame(id);
  }, [profileModal]);

  useEffect(() => {
    if (!profileModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !modalSaving) {
        setProfileModal(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [profileModal, modalSaving]);

  useEffect(() => {
    return () => {
      if (confirmTimerRef.current !== null) {
        window.clearTimeout(confirmTimerRef.current);
      }
    };
  }, []);

  const clearDeleteConfirm = () => {
    if (confirmTimerRef.current !== null) {
      window.clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
    setConfirmDeleteKey(null);
  };

  const handleToggle = async (dev: PhysicalDevice) => {
    if (togglingId) return;
    setTogglingId(dev.id);
    try {
      await onToggleActive(dev.id, !dev.active_enabled);
    } finally {
      setTogglingId(null);
    }
  };

  const openCreateModal = (dev: PhysicalDevice) => {
    clearDeleteConfirm();
    setProfileModal({
      mode: "create",
      deviceId: dev.id,
      name: `${dev.name} Özel`,
    });
  };

  const openDuplicateModal = (dev: PhysicalDevice, prof: GamepadProfile) => {
    clearDeleteConfirm();
    setProfileModal({
      mode: "duplicate",
      deviceId: dev.id,
      sourceProfile: prof,
      name: `${prof.name} (Kopya)`,
    });
  };

  const handleModalConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profileModal || !profileModal.name.trim() || modalSaving) return;
    setModalSaving(true);
    try {
      const dev = devices.find((d) => d.id === profileModal.deviceId);
      const newProf =
        profileModal.mode === "duplicate" && profileModal.sourceProfile
          ? duplicateProfile(profileModal.sourceProfile, profileModal.name.trim())
          : createBlankProfile(profileModal.name.trim(), dev?.vid_pid ?? null);
      const saved = await onSaveProfile(newProf);
      await onSelectProfile(profileModal.deviceId, saved.id);
      setProfileModal(null);
    } catch {
      // Error toast already shown by App.tsx; keep modal open so user can retry or cancel
    } finally {
      setModalSaving(false);
    }
  };

  const handleDeleteProfileClick = async (
    deviceId: string,
    prof: GamepadProfile,
  ) => {
    if (profiles.length <= 1 || deletingId) return;
    const key = `${deviceId}:${prof.id}`;
    if (confirmDeleteKey !== key) {
      clearDeleteConfirm();
      setConfirmDeleteKey(key);
      confirmTimerRef.current = window.setTimeout(() => {
        confirmTimerRef.current = null;
        setConfirmDeleteKey(null);
      }, 3000);
      return;
    }

    clearDeleteConfirm();
    setDeletingId(prof.id);
    try {
      await onDeleteProfile(prof.id);
    } catch {
      // Error toast already shown by App.tsx
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-[#F4F4F5]">
          Gamepadlerim
        </h1>

        {/* Unified Status + Refresh Capsule (Liquid Glass #1b) */}
        <div
          className="lg-glass lg-glass-text inline-flex items-center rounded-full py-1 pl-3.5 pr-1.5"
          data-refract="0.85"
          data-refract-bezel="10"
          data-refract-blur="6"
        >
          <span className="inline-flex items-center gap-2 text-[12px] font-medium text-[#F4F4F5] tabular-nums">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                activeCount > 0 ? "bg-[#22C55E]" : "bg-[#52525B]"
              }`}
            />
            <span>{activeCount}/4 aktif</span>
          </span>

          <span
            className="mx-2.5 h-3.5 w-px bg-white/[0.12]"
            aria-hidden="true"
          />

          <button
            type="button"
            onClick={onRefresh}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-medium text-zinc-300 transition hover:bg-white/[0.08] hover:text-[#F4F4F5] active:scale-[0.97] disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`}
            />
            <span>Yenile</span>
          </button>
        </div>
      </div>

      {/* Empty State: Compact Technical Status Panel (Opaque) */}
      {connectedDevices.length === 0 ? (
        <div className="max-w-xl rounded-xl border border-white/[0.07] bg-[#121215] p-5">
          <div className="flex items-start gap-3.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-white/[0.07] bg-[#18181C] text-zinc-400">
              <Gamepad2 className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="text-[14px] font-semibold text-[#F4F4F5]">
                Bağlı kontrolcü yok
              </h2>
              <div className="mt-1.5 flex items-center gap-2 text-[12px] text-zinc-400 tabular-nums">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#22C55E]" />
                <span>USB / Bluetooth dinleniyor · 0 / 4 slot</span>
              </div>
            </div>
          </div>

          <div className="mt-4 flex items-center justify-end border-t border-white/[0.07] pt-3.5">
            <button
              type="button"
              onClick={onRefresh}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#F4F4F5] px-4 py-2 text-[12px] font-medium text-[#09090B] transition hover:bg-white active:scale-[0.98] disabled:opacity-60"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`}
              />
              <span>Kontrolcüleri Tara</span>
            </button>
          </div>
        </div>
      ) : (
        /* Gamepad Cards Grid (up to 4, Opaque) */
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {connectedDevices.slice(0, 4).map((dev) => {
            const activeProfile =
              profiles.find((p) => p.id === dev.active_profile_id) ??
              profiles[0] ??
              null;
            const telemetry = telemetryMap[dev.id];
            const isToggling = togglingId === dev.id;
            const hasLiveInput =
              telemetry &&
              (telemetry.out_buttons !== 0 ||
                telemetry.out_lt > 10 ||
                telemetry.out_rt > 10);
            const hasTriggerFix =
              activeProfile &&
              (activeProfile.ignore_raw_lt || activeProfile.ignore_raw_rt);
            const activeMacroCount =
              activeProfile?.macros.filter((m) => m.enabled).length ?? 0;
            const deleteKey = activeProfile
              ? `${dev.id}:${activeProfile.id}`
              : null;
            const isConfirmingDelete =
              deleteKey !== null && confirmDeleteKey === deleteKey;
            const isDeletingThis =
              activeProfile !== null && deletingId === activeProfile.id;

            return (
              <div
                key={dev.id}
                className={`flex flex-col justify-between rounded-xl border bg-[#121215] p-5 transition-colors ${
                  dev.active_enabled
                    ? "border-white/[0.14]"
                    : "border-white/[0.07]"
                }`}
              >
                <div>
                  {/* Identity Row */}
                  <div className="flex items-start gap-3">
                    <div
                      className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-white/[0.07] bg-[#18181C] ${
                        dev.active_enabled ? "text-[#F4F4F5]" : "text-zinc-400"
                      }`}
                    >
                      <Gamepad2 className="h-5 w-5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <h2 className="truncate text-[15px] font-semibold tracking-[-0.01em] text-[#F4F4F5]">
                        {dev.name}
                      </h2>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center rounded-md border border-white/[0.07] bg-[#18181C] px-2 py-0.5 text-[11px] font-medium text-zinc-300">
                          {dev.transport}
                        </span>
                        <span className="inline-flex items-center rounded-md border border-white/[0.06] bg-[#0E0E11] px-2 py-0.5 text-[11px] font-medium text-zinc-400 tabular-nums">
                          Slot #{dev.slot_or_index + 1}
                        </span>
                        {dev.active_enabled ? (
                          <span className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-[#18181C] px-2 py-0.5 text-[11px] font-medium text-[#F4F4F5] tabular-nums">
                            <span
                              className={`h-1.5 w-1.5 rounded-full bg-[#22C55E] ${
                                hasLiveInput ? "opacity-100" : "opacity-80"
                              }`}
                            />
                            Xbox 360 #{(dev.virtual_slot ?? 0) + 1}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.06] bg-[#0E0E11] px-2 py-0.5 text-[11px] font-medium text-zinc-500">
                            <span className="h-1.5 w-1.5 rounded-full bg-[#52525B]" />
                            Varsayılan
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Master Switch Row */}
                  <div className="mt-4 flex items-center justify-between gap-4 rounded-lg border border-white/[0.07] bg-[#0E0E11] px-3.5 py-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-[13px] font-medium text-[#F4F4F5]">
                        <span
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                            dev.active_enabled
                              ? "bg-[#22C55E]"
                              : "bg-[#52525B]"
                          }`}
                        />
                        <span>Özel mod</span>
                      </div>
                      <p className="mt-0.5 truncate text-[12px] text-zinc-400">
                        {dev.active_enabled
                          ? "Sanal Xbox 360 çıkışı aktif"
                          : "Fabrika varsayılanı aktif"}
                      </p>
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={dev.active_enabled}
                      aria-label={`${dev.name} Özel mod`}
                      disabled={isToggling}
                      onClick={() => void handleToggle(dev)}
                      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors active:scale-[0.96] disabled:opacity-50 ${
                        dev.active_enabled
                          ? "border-transparent bg-[#F4F4F5]"
                          : "border-white/[0.1] bg-[#18181C]"
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 rounded-full transition-transform ${
                          dev.active_enabled
                            ? "translate-x-5.5 bg-[#09090B]"
                            : "translate-x-1 bg-zinc-400"
                        }`}
                      />
                    </button>
                  </div>

                  {/* Compact Feature Indicators */}
                  {(hasTriggerFix || activeMacroCount > 0) && (
                    <div className="mt-3 flex flex-wrap items-center gap-1.5">
                      {hasTriggerFix && (
                        <span className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.07] bg-[#18181C] px-2 py-1 text-[11px] font-medium text-zinc-300">
                          <ShieldCheck className="h-3.5 w-3.5 text-[#F59E0B]" />
                          <span>Tetik koruması</span>
                        </span>
                      )}
                      {activeMacroCount > 0 && (
                        <span className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.07] bg-[#18181C] px-2 py-1 text-[11px] font-medium text-zinc-300 tabular-nums">
                          <Zap className="h-3 w-3 text-zinc-400" />
                          <span>{activeMacroCount} aktif makro</span>
                        </span>
                      )}
                    </div>
                  )}

                  {/* Profile Selector Row */}
                  <div className="mt-4">
                    <label className="mb-1.5 block text-[12px] font-medium text-zinc-400">
                      Aktif profil
                    </label>
                    <div className="flex items-center gap-1.5">
                      <select
                        value={activeProfile?.id ?? ""}
                        onChange={(e) => {
                          clearDeleteConfirm();
                          void onSelectProfile(dev.id, e.target.value);
                        }}
                        className="min-w-0 flex-1 rounded-lg border border-white/[0.08] bg-[#0E0E11] px-3 py-2 text-[12px] font-medium text-[#F4F4F5] outline-none transition hover:border-white/[0.16] focus:border-white/25"
                      >
                        {profiles.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>

                      <button
                        type="button"
                        onClick={() => openCreateModal(dev)}
                        title="Yeni profil oluştur"
                        className="inline-flex h-8.5 items-center gap-1 rounded-lg border border-white/[0.08] bg-[#18181C] px-2.5 text-[12px] font-medium text-zinc-300 transition hover:border-white/[0.16] hover:bg-white/[0.07] hover:text-[#F4F4F5] active:scale-[0.97]"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span className="hidden sm:inline">Yeni</span>
                      </button>

                      {activeProfile && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              openDuplicateModal(dev, activeProfile)
                            }
                            title="Profili kopyala"
                            aria-label="Profili kopyala"
                            className="flex h-8.5 w-8.5 items-center justify-center rounded-lg border border-white/[0.08] bg-[#18181C] text-zinc-300 transition hover:border-white/[0.16] hover:bg-white/[0.07] hover:text-[#F4F4F5] active:scale-[0.97]"
                          >
                            <Copy className="h-3.5 w-3.5" />
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              void handleDeleteProfileClick(
                                dev.id,
                                activeProfile,
                              )
                            }
                            disabled={
                              profiles.length <= 1 ||
                              deletingId !== null
                            }
                            title={
                              isConfirmingDelete
                                ? "Silmeyi onayla"
                                : "Profili sil"
                            }
                            aria-label={
                              isConfirmingDelete
                                ? "Profili silmeyi onayla"
                                : "Profili sil"
                            }
                            className={`flex h-8.5 items-center justify-center rounded-lg border transition active:scale-[0.97] disabled:opacity-35 ${
                              isConfirmingDelete
                                ? "gap-1 border-[#EF4444]/40 bg-[#EF4444]/15 px-2.5 text-[11px] font-medium text-[#EF4444] hover:bg-[#EF4444]/25"
                                : "w-8.5 border-white/[0.08] bg-[#18181C] text-zinc-400 hover:border-[#EF4444]/30 hover:bg-[#EF4444]/10 hover:text-[#EF4444]"
                            }`}
                          >
                            <Trash2 className="h-3.5 w-3.5 shrink-0" />
                            {isConfirmingDelete && (
                              <span>{isDeletingThis ? "..." : "Sil?"}</span>
                            )}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                {/* Neutral Action Footer */}
                <div className="mt-4 grid grid-cols-3 gap-2 border-t border-white/[0.07] pt-3.5">
                  <button
                    type="button"
                    onClick={() => onNavigateWithDevice("wizard", dev.id)}
                    className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-white/[0.08] bg-[#18181C] px-2.5 py-2 text-[12px] font-medium text-zinc-200 transition hover:border-white/[0.16] hover:bg-white/[0.08] hover:text-[#F4F4F5] active:scale-[0.98]"
                  >
                    <Wand2 className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                    <span>Sihirbaz</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onNavigateWithDevice("studio", dev.id)}
                    className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-white/[0.08] bg-[#18181C] px-2.5 py-2 text-[12px] font-medium text-zinc-200 transition hover:border-white/[0.16] hover:bg-white/[0.08] hover:text-[#F4F4F5] active:scale-[0.98]"
                  >
                    <Sliders className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                    <span>Test & İnce Ayar</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onNavigateWithDevice("macros", dev.id)}
                    className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-white/[0.08] bg-[#18181C] px-2.5 py-2 text-[12px] font-medium text-zinc-200 transition hover:border-white/[0.16] hover:bg-white/[0.08] hover:text-[#F4F4F5] active:scale-[0.98]"
                  >
                    <Zap className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                    <span>Makrolar</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create / Duplicate Profile Modal (Liquid Glass #2) */}
      {profileModal && (
        <div
          className="fixed inset-x-0 top-8 bottom-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => {
            if (!modalSaving) setProfileModal(null);
          }}
        >
          <form
            onSubmit={handleModalConfirm}
            onClick={(e) => e.stopPropagation()}
            className="lg-glass lg-glass-text w-full max-w-md rounded-2xl p-5"
            data-refract="0.85"
            data-refract-bezel="12"
            data-refract-blur="8"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[15px] font-semibold text-[#F4F4F5]">
                {profileModal.mode === "duplicate"
                  ? "Profili kopyala"
                  : "Yeni profil"}
              </h3>
              <button
                type="button"
                disabled={modalSaving}
                onClick={() => setProfileModal(null)}
                aria-label="Kapat"
                className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-white/[0.08] hover:text-[#F4F4F5] active:scale-[0.95] disabled:opacity-40"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="mt-1 text-[12px] text-zinc-400">
              {profileModal.mode === "duplicate"
                ? "Mevcut atamalar ve makrolar yeni profile kopyalanır."
                : "Seçili kontrolcü için yeni Xbox 360 profili oluşturulur."}
            </p>

            <div className="mt-4">
              <label className="mb-1.5 block text-[12px] font-medium text-zinc-300">
                Profil adı
              </label>
              <input
                type="text"
                autoFocus
                value={profileModal.name}
                onChange={(e) =>
                  setProfileModal({ ...profileModal, name: e.target.value })
                }
                placeholder="Örn. FPS, Yarış, Tetik düzeltme"
                className="w-full rounded-lg border border-white/[0.1] bg-[#0E0E11]/90 px-3 py-2 text-[13px] text-[#F4F4F5] placeholder:text-zinc-500 outline-none transition focus:border-white/30"
              />
            </div>

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={modalSaving}
                onClick={() => setProfileModal(null)}
                className="rounded-lg border border-white/[0.08] bg-white/[0.04] px-3.5 py-1.5 text-[12px] font-medium text-zinc-300 transition hover:bg-white/[0.08] hover:text-[#F4F4F5] active:scale-[0.98] disabled:opacity-40"
              >
                İptal
              </button>
              <button
                type="submit"
                disabled={modalSaving || !profileModal.name.trim()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#F4F4F5] px-4 py-1.5 text-[12px] font-medium text-[#09090B] transition hover:bg-white active:scale-[0.98] disabled:opacity-50"
              >
                <Check className="h-3.5 w-3.5" />
                <span>{modalSaving ? "Oluşturuluyor..." : "Oluştur"}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
