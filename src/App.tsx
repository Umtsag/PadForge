import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Gamepad2,
  Power,
  RefreshCw,
  Sliders,
  Wand2,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import {
  type DriverStatus,
  type GamepadProfile,
  type LiveTelemetry,
  type PhysicalDevice,
} from "./types/protocol";
import {
  deleteProfile,
  getAutostart,
  getDriverStatus,
  getLiveTelemetry,
  listDevices,
  listProfiles,
  onDevicesChanged,
  saveProfile,
  selectDeviceProfile,
  setAutostart,
  toggleDeviceActive,
} from "./lib/api";
import {
  initLiquidGlassRefraction,
  refreshLiquidGlassRefraction,
} from "./lib/refraction";
import { Titlebar } from "./components/Titlebar";
import { DevicesPage } from "./pages/DevicesPage";
import { WizardPage } from "./pages/WizardPage";
import { StudioPage } from "./pages/StudioPage";
import { MacrosPage } from "./pages/MacrosPage";

type NavTab = "devices" | "wizard" | "studio" | "macros";
type ToastTone = "success" | "warning" | "error";

interface ToastMessage {
  id: number;
  text: string;
  tone: ToastTone;
}

/** Extract readable message from Tauri v2 `Result<T, String>` rejections, Error instances, or objects. */
function formatError(err: unknown, fallback: string): string {
  if (typeof err === "string" && err.trim().length > 0) {
    return err.trim();
  }
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message.trim();
  }
  if (
    typeof err === "object" &&
    err !== null &&
    "message" in err &&
    typeof (err as { message?: unknown }).message === "string"
  ) {
    const msg = (err as { message: string }).message.trim();
    if (msg.length > 0) return msg;
  }
  return fallback;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>("devices");
  const [devices, setDevices] = useState<PhysicalDevice[]>([]);
  const [profiles, setProfiles] = useState<GamepadProfile[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [telemetryMap, setTelemetryMap] = useState<
    Record<string, LiveTelemetry>
  >({});
  const [driverStatus, setDriverStatus] = useState<DriverStatus | null>(null);
  const [autostart, setAutostartState] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [checkingDrivers, setCheckingDrivers] = useState(false);
  const [driverModalOpen, setDriverModalOpen] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [isMaximized, setIsMaximized] = useState(false);

  const lastDevicesFingerprintRef = useRef<string>("");
  const prevDevicesRef = useRef<PhysicalDevice[]>([]);
  const hasLoadedDevicesRef = useRef<boolean>(false);
  const profilesRef = useRef<GamepadProfile[]>([]);
  const toastSeqRef = useRef<number>(0);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    profilesRef.current = profiles;
  }, [profiles]);

  // Initialize SVG Liquid Glass refraction engine once on mount
  useEffect(() => {
    return initLiquidGlassRefraction();
  }, []);

  // Re-sync SVG refraction whenever dynamic chrome/overlays mount or resize
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      refreshLiquidGlassRefraction();
    });
    return () => cancelAnimationFrame(id);
  }, [activeTab, driverModalOpen, toast, devices.length, selectedDeviceId]);

  // Cleanup active toast timer on unmount
  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  // Close Driver Status modal on Escape
  useEffect(() => {
    if (!driverModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setDriverModalOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [driverModalOpen]);

  const showToast = useCallback(
    (text: string, tone: ToastTone = "success") => {
      const id = ++toastSeqRef.current;
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      setToast({ id, text, tone });
      const durationMs = tone === "success" ? 3200 : 4800;
      toastTimerRef.current = window.setTimeout(() => {
        toastTimerRef.current = null;
        setToast((prev) => (prev?.id === id ? null : prev));
      }, durationMs);
    },
    [],
  );

  const applyDeviceList = useCallback(
    (incoming: PhysicalDevice[], notifyHotplug = true) => {
      const connected = incoming.filter((d) => d.connected !== false);
      const fingerprint = JSON.stringify(connected);
      if (
        hasLoadedDevicesRef.current &&
        fingerprint === lastDevicesFingerprintRef.current
      ) {
        return;
      }

      if (hasLoadedDevicesRef.current && notifyHotplug) {
        const prevMap = new Map(prevDevicesRef.current.map((d) => [d.id, d]));
        const nextIds = new Set(connected.map((d) => d.id));
        const removed = prevDevicesRef.current.find((d) => !nextIds.has(d.id));
        const added = connected.find((d) => !prevMap.has(d.id));
        if (removed) {
          showToast(`${removed.name} bağlantısı kesildi.`);
        } else if (added) {
          showToast(`${added.name} bağlandı.`);
        }
      }

      lastDevicesFingerprintRef.current = fingerprint;
      prevDevicesRef.current = connected;
      hasLoadedDevicesRef.current = true;

      setDevices(connected);
      setSelectedDeviceId((prev) => {
        if (prev && connected.some((d) => d.id === prev)) return prev;
        return connected[0]?.id ?? null;
      });
      setTelemetryMap((prev) => {
        const connectedIds = new Set(connected.map((d) => d.id));
        let changed = false;
        const next: Record<string, LiveTelemetry> = {};
        for (const [id, tel] of Object.entries(prev)) {
          if (connectedIds.has(id)) {
            next[id] = tel;
          } else {
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    },
    [showToast],
  );

  const loadAll = useCallback(
    async (silent = false) => {
      if (!silent) setRefreshing(true);
      try {
        const [devs, profs, drv, auto] = await Promise.all([
          listDevices(),
          listProfiles(),
          getDriverStatus(),
          getAutostart(),
        ]);
        applyDeviceList(devs, false);
        profilesRef.current = profs;
        setProfiles(profs);
        setDriverStatus(drv);
        setAutostartState(auto);
      } catch (err) {
        if (!silent) {
          showToast(formatError(err, "Cihazlar yüklenemedi."), "error");
        }
      } finally {
        if (!silent) setRefreshing(false);
      }
    },
    [applyDeviceList, showToast],
  );

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  // Real-time hotplug: listen for Tauri "devices_changed" events + 1000ms fallback poll
  useEffect(() => {
    let alive = true;
    let inFlight = false;
    let unlistenFn: (() => void) | null = null;

    void onDevicesChanged((freshDevices) => {
      if (!alive) return;
      applyDeviceList(freshDevices, true);
    })
      .then((unlisten) => {
        if (!alive) {
          unlisten();
        } else {
          unlistenFn = unlisten;
        }
      })
      .catch(() => {
        // Ignore listener registration failures outside Tauri
      });

    const pollDevices = async () => {
      if (!alive || inFlight) return;
      inFlight = true;
      try {
        const fresh = await listDevices();
        if (alive) {
          applyDeviceList(fresh, true);
        }
      } catch {
        // Ignore transient hotplug poll errors
      } finally {
        inFlight = false;
      }
    };

    const intervalId = window.setInterval(() => {
      void pollDevices();
    }, 1000);

    return () => {
      alive = false;
      window.clearInterval(intervalId);
      if (unlistenFn) unlistenFn();
    };
  }, [applyDeviceList]);

  // Smooth telemetry polling: fast (50ms) in Studio & Wizard, lighter (400ms) elsewhere.
  // Skips polling entirely when no devices are connected to avoid idle re-renders.
  useEffect(() => {
    if (devices.length === 0) {
      setTelemetryMap((prev) => (Object.keys(prev).length > 0 ? {} : prev));
      return;
    }

    const intervalMs =
      activeTab === "studio" || activeTab === "wizard" ? 50 : 400;
    let alive = true;
    let inFlight = false;

    const poll = async () => {
      if (!alive || inFlight) return;
      inFlight = true;
      try {
        const list = await getLiveTelemetry(null);
        if (!alive) return;
        const map: Record<string, LiveTelemetry> = {};
        for (const item of list) {
          map[item.device_id] = item;
        }
        setTelemetryMap(map);
      } catch {
        // Ignore transient poll errors
      } finally {
        inFlight = false;
      }
    };

    void poll();
    const id = window.setInterval(() => {
      void poll();
    }, intervalMs);

    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [activeTab, devices.length]);

  const handleToggleDeviceActive = async (
    deviceId: string,
    enabled: boolean,
  ) => {
    try {
      const updated = await toggleDeviceActive(deviceId, enabled);
      const nextList = prevDevicesRef.current.map((d) =>
        d.id === updated.id ? updated : d,
      );
      applyDeviceList(nextList, false);
      if (enabled && updated.warning_tr && updated.warning_tr.trim()) {
        showToast(updated.warning_tr.trim(), "warning");
      } else {
        showToast(
          enabled
            ? `${updated.name} özel modu etkinleştirildi.`
            : `${updated.name} fabrika varsayılanına döndürüldü.`,
        );
      }
    } catch (err) {
      showToast(formatError(err, "Durum değiştirilemedi."), "error");
    }
  };

  const handleSelectProfile = async (deviceId: string, profileId: string) => {
    try {
      const updated = await selectDeviceProfile(deviceId, profileId);
      const nextList = prevDevicesRef.current.map((d) =>
        d.id === updated.id ? updated : d,
      );
      applyDeviceList(nextList, false);
      const prof = profilesRef.current.find((p) => p.id === profileId);
      if (prof) {
        showToast(`"${prof.name}" profili seçildi.`);
      }
    } catch (err) {
      showToast(formatError(err, "Profil seçilemedi."), "error");
    }
  };

  const handleSaveProfile = async (
    profile: GamepadProfile,
  ): Promise<GamepadProfile> => {
    try {
      const saved = await saveProfile(profile);
      const exists = profilesRef.current.some((p) => p.id === saved.id);
      const nextProfiles = exists
        ? profilesRef.current.map((p) => (p.id === saved.id ? saved : p))
        : [...profilesRef.current, saved];
      profilesRef.current = nextProfiles;
      setProfiles(nextProfiles);
      showToast(`"${saved.name}" profili kaydedildi.`);
      return saved;
    } catch (err) {
      showToast(formatError(err, "Profil kaydedilemedi."), "error");
      throw err;
    }
  };

  const handleDeleteProfile = async (profileId: string) => {
    try {
      await deleteProfile(profileId);
      const [devs, profs] = await Promise.all([listDevices(), listProfiles()]);
      applyDeviceList(devs, false);
      profilesRef.current = profs;
      setProfiles(profs);
      showToast("Profil silindi.");
    } catch (err) {
      showToast(formatError(err, "Profil silinemedi."), "error");
    }
  };

  const handleToggleAutostart = async () => {
    try {
      const next = await setAutostart(!autostart);
      setAutostartState(next);
      showToast(
        next
          ? "Windows açılışında otomatik başlatma açıldı."
          : "Otomatik başlatma kapatıldı.",
      );
    } catch (err) {
      showToast(formatError(err, "Ayar güncellenemedi."), "error");
    }
  };

  const handleRefreshDrivers = async () => {
    if (checkingDrivers) return;
    setCheckingDrivers(true);
    try {
      const status = await getDriverStatus();
      setDriverStatus(status);
      showToast("Sürücü durumu yenilendi.");
    } catch (err) {
      showToast(formatError(err, "Sürücü durumu alınamadı."), "error");
    } finally {
      setCheckingDrivers(false);
    }
  };

  const handleNavigateWithDevice = (
    page: "wizard" | "studio" | "macros",
    deviceId: string,
  ) => {
    setSelectedDeviceId(deviceId);
    setActiveTab(page);
  };

  const navItems: {
    id: NavTab;
    label: string;
    icon: React.FC<{ className?: string }>;
  }[] = [
    { id: "devices", label: "Gamepadlerim", icon: Gamepad2 },
    { id: "wizard", label: "Tanıtma Sihirbazı", icon: Wand2 },
    { id: "studio", label: "Test & İnce Ayar", icon: Sliders },
    { id: "macros", label: "Makro & Otomasyon", icon: Zap },
  ];

  const driversReady = Boolean(
    driverStatus?.vigem_installed && driverStatus?.hidhide_installed,
  );
  const selectedDevice =
    devices.find((d) => d.id === selectedDeviceId) ?? devices[0] ?? null;
  const activeCount = devices.filter((d) => d.active_enabled).length;
  const selectedTelemetry = selectedDevice
    ? (telemetryMap[selectedDevice.id] ?? null)
    : null;

  return (
    <div
      className={`flex h-screen w-screen flex-col overflow-hidden bg-[#09090B] text-[#F4F4F5] ${
        isMaximized ? "border-0" : "border border-white/[0.08]"
      }`}
    >
      {/* ======================== CUSTOM NATIVE TITLEBAR ======================== */}
      <Titlebar onMaximizedChange={setIsMaximized} />

      {/* ======================== SHELL BODY ======================== */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* ======================== OPAQUE LEFT SIDEBAR ======================== */}
        <aside className="flex w-[220px] shrink-0 flex-col justify-between border-r border-white/[0.07] bg-[#0C0C0E] px-3 py-3.5">
          <div>
            {/* Primary Navigation */}
            <nav className="space-y-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={active ? "page" : undefined}
                    onClick={() => setActiveTab(item.id)}
                    {...(active
                      ? {
                          "data-refract": "0.8",
                          "data-refract-bezel": "10",
                          "data-refract-blur": "6",
                        }
                      : {})}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] transition active:scale-[0.98] ${
                      active
                        ? "lg-glass lg-glass-text font-medium text-[#F4F4F5]"
                        : "font-normal text-zinc-400 hover:bg-white/[0.04] hover:text-[#F4F4F5]"
                    }`}
                  >
                    <Icon
                      className={`h-4 w-4 shrink-0 ${
                        active ? "text-[#F4F4F5]" : "text-zinc-500"
                      }`}
                    />
                    <span className="truncate">{item.label}</span>
                    {item.id === "devices" && devices.length > 0 && (
                      <span className="ml-auto rounded-md bg-white/[0.08] px-1.5 py-0.5 text-[11px] font-medium text-zinc-300 tabular-nums">
                        {devices.length}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>

            {/* Quick Connected Gamepads List */}
            {devices.length > 0 && (
              <div className="mt-6">
                <div className="mb-1.5 px-2.5 text-[12px] font-medium text-zinc-500">
                  Bağlı kontrolcüler
                </div>
                <div className="space-y-0.5">
                  {devices.slice(0, 4).map((dev) => {
                    const selected = dev.id === selectedDeviceId;
                    return (
                      <button
                        key={dev.id}
                        type="button"
                        onClick={() => setSelectedDeviceId(dev.id)}
                        className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] transition active:scale-[0.98] ${
                          selected
                            ? "bg-white/[0.06] font-medium text-[#F4F4F5]"
                            : "font-normal text-zinc-400 hover:bg-white/[0.035] hover:text-zinc-200"
                        }`}
                      >
                        <span
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                            dev.active_enabled
                              ? "bg-[#22C55E]"
                              : "bg-[#52525B]"
                          }`}
                        />
                        <span className="truncate">{dev.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Sidebar Footer: Autostart + Driver Status */}
          <div className="space-y-1 border-t border-white/[0.07] pt-3">
            <button
              type="button"
              role="switch"
              aria-checked={autostart}
              onClick={handleToggleAutostart}
              className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-[12px] text-zinc-400 transition hover:bg-white/[0.04] hover:text-[#F4F4F5] active:scale-[0.98]"
            >
              <span className="inline-flex items-center gap-2">
                <Power className="h-3.5 w-3.5 text-zinc-500" />
                <span>Windows ile başlat</span>
              </span>
              <span
                className={`inline-flex h-4 w-7 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                  autostart ? "bg-[#F4F4F5]" : "bg-white/[0.12]"
                }`}
              >
                <span
                  className={`h-3 w-3 rounded-full transition-transform ${
                    autostart
                      ? "translate-x-3 bg-[#09090B]"
                      : "translate-x-0 bg-zinc-300"
                  }`}
                />
              </span>
            </button>

            <button
              type="button"
              onClick={() => setDriverModalOpen(true)}
              className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-[12px] text-zinc-400 transition hover:bg-white/[0.04] hover:text-[#F4F4F5] active:scale-[0.98]"
            >
              <span className="inline-flex items-center gap-2">
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    driversReady ? "bg-[#22C55E]" : "bg-[#F59E0B]"
                  }`}
                />
                <span>
                  {driversReady ? "Sürücüler hazır" : "Sürücü onarımı"}
                </span>
              </span>
              {!driversReady && (
                <span className="rounded bg-[#F59E0B]/15 px-1.5 py-0.5 text-[11px] font-medium text-[#F59E0B]">
                  Onar
                </span>
              )}
            </button>
          </div>
        </aside>

        {/* ======================== MAIN CONTENT AREA ======================== */}
        <div className="pf-tech-grid relative flex min-w-0 flex-1 flex-col overflow-hidden">
          <main className="relative flex-1 overflow-y-auto px-6 pt-6 pb-20 lg:px-9 lg:pt-7">
            {activeTab === "devices" && (
              <DevicesPage
                devices={devices}
                profiles={profiles}
                telemetryMap={telemetryMap}
                refreshing={refreshing}
                onRefresh={() => void loadAll(false)}
                onToggleActive={handleToggleDeviceActive}
                onSelectProfile={handleSelectProfile}
                onSaveProfile={handleSaveProfile}
                onDeleteProfile={handleDeleteProfile}
                onNavigateWithDevice={handleNavigateWithDevice}
              />
            )}

            {activeTab === "wizard" && (
              <WizardPage
                devices={devices}
                selectedDeviceId={selectedDeviceId}
                onSelectDeviceId={setSelectedDeviceId}
                profiles={profiles}
                telemetry={selectedTelemetry}
                onSaveProfile={handleSaveProfile}
                onSelectDeviceProfile={handleSelectProfile}
                onDone={() => setActiveTab("studio")}
              />
            )}

            {activeTab === "studio" && (
              <StudioPage
                devices={devices}
                selectedDeviceId={selectedDeviceId}
                onSelectDeviceId={setSelectedDeviceId}
                profiles={profiles}
                telemetry={selectedTelemetry}
                onSelectDeviceProfile={handleSelectProfile}
                onSaveProfile={handleSaveProfile}
                onOpenWizard={(id) => handleNavigateWithDevice("wizard", id)}
              />
            )}

            {activeTab === "macros" && (
              <MacrosPage
                devices={devices}
                selectedDeviceId={selectedDeviceId}
                onSelectDeviceId={setSelectedDeviceId}
                profiles={profiles}
                telemetry={selectedTelemetry}
                onSelectDeviceProfile={handleSelectProfile}
                onSaveProfile={handleSaveProfile}
              />
            )}
          </main>

          {/* ======================== FLOATING ACTION BAR (LIQUID GLASS #3) ======================== */}
          <div className="pointer-events-none absolute inset-x-0 bottom-4 z-20 flex justify-center px-4">
            <div
              className="lg-glass lg-glass-text pointer-events-auto flex items-center gap-1 rounded-full px-2 py-1.5"
              data-refract="0.95"
              data-refract-bezel="14"
              data-refract-blur="8"
            >
              {/* Active device & engine status readout */}
              <div className="flex items-center gap-2 pl-2 pr-1.5">
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    activeCount > 0 ? "bg-[#22C55E]" : "bg-[#52525B]"
                  }`}
                />
                {devices.length > 1 ? (
                  <select
                    aria-label="Aktif kontrolcü"
                    value={selectedDevice?.id ?? ""}
                    onChange={(e) => setSelectedDeviceId(e.target.value)}
                    className="max-w-[160px] cursor-pointer truncate bg-transparent text-[12px] font-medium text-[#F4F4F5] outline-none"
                  >
                    {devices.slice(0, 4).map((dev) => (
                      <option key={dev.id} value={dev.id}>
                        {dev.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="max-w-[160px] truncate text-[12px] font-medium text-[#F4F4F5]">
                    {selectedDevice ? selectedDevice.name : "Kontrolcü yok"}
                  </span>
                )}
                <span className="text-[11px] font-medium text-zinc-400 tabular-nums">
                  {activeCount}/4
                </span>
              </div>

              <span
                className="mx-0.5 h-3.5 w-px bg-white/[0.12]"
                aria-hidden="true"
              />

              {/* Quick Scan */}
              <button
                type="button"
                onClick={() => void loadAll(false)}
                disabled={refreshing}
                className="inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium text-zinc-300 transition hover:bg-white/[0.08] hover:text-[#F4F4F5] active:scale-[0.97] disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`}
                />
                <span>Tara</span>
              </button>

              {/* Quick Jump: Wizard */}
              <button
                type="button"
                onClick={() => setActiveTab("wizard")}
                className={`inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium transition active:scale-[0.97] ${
                  activeTab === "wizard"
                    ? "bg-white/[0.14] text-[#F4F4F5]"
                    : "text-zinc-300 hover:bg-white/[0.08] hover:text-[#F4F4F5]"
                }`}
              >
                <Wand2 className="h-3.5 w-3.5" />
                <span>Sihirbaz</span>
              </button>

              {/* Quick Jump: Studio Test */}
              <button
                type="button"
                onClick={() => setActiveTab("studio")}
                className={`inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium transition active:scale-[0.97] ${
                  activeTab === "studio"
                    ? "bg-white/[0.14] text-[#F4F4F5]"
                    : "text-zinc-300 hover:bg-white/[0.08] hover:text-[#F4F4F5]"
                }`}
              >
                <Sliders className="h-3.5 w-3.5" />
                <span>Test</span>
              </button>

              <span
                className="mx-0.5 h-3.5 w-px bg-white/[0.12]"
                aria-hidden="true"
              />

              {/* Driver Status Trigger */}
              <button
                type="button"
                onClick={() => setDriverModalOpen(true)}
                title="Sürücü durumu"
                aria-label="Sürücü durumu"
                className="inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium text-zinc-300 transition hover:bg-white/[0.08] hover:text-[#F4F4F5] active:scale-[0.97]"
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    driversReady ? "bg-[#22C55E]" : "bg-[#F59E0B]"
                  }`}
                />
                <Wrench className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* ======================== DRIVER STATUS MODAL (LIQUID GLASS #2) ======================== */}
      {driverModalOpen && (
        <div
          className="fixed inset-x-0 top-8 bottom-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => setDriverModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="lg-glass lg-glass-text w-full max-w-md rounded-2xl p-5"
            data-refract="0.85"
            data-refract-bezel="12"
            data-refract-blur="8"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.08] bg-[#121215] text-[#F4F4F5]">
                  <Wrench className="h-4 w-4" />
                </div>
                <div>
                  <h3 className="text-[14px] font-semibold text-[#F4F4F5]">
                    Sürücü durumu
                  </h3>
                  <p className="text-[12px] text-zinc-400">
                    Sanal kontrolcü bileşenleri
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDriverModalOpen(false)}
                aria-label="Kapat"
                className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-white/[0.08] hover:text-[#F4F4F5] active:scale-[0.95]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-2 text-[12px]">
              <div className="flex items-center justify-between rounded-xl border border-white/[0.07] bg-[#121215]/90 px-3.5 py-2.5">
                <span className="text-zinc-300">ViGEmBus (Xbox 360)</span>
                <span className="inline-flex items-center gap-1.5 font-medium text-[#F4F4F5] tabular-nums">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      driverStatus?.vigem_installed
                        ? "bg-[#22C55E]"
                        : "bg-[#EF4444]"
                    }`}
                  />
                  {driverStatus?.vigem_installed
                    ? `Hazır${driverStatus.vigem_version ? ` · v${driverStatus.vigem_version}` : ""}`
                    : "Eksik"}
                </span>
              </div>

              <div className="flex items-center justify-between rounded-xl border border-white/[0.07] bg-[#121215]/90 px-3.5 py-2.5">
                <span className="text-zinc-300">HidHide (Çift giriş)</span>
                <span className="inline-flex items-center gap-1.5 font-medium text-[#F4F4F5]">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      driverStatus?.hidhide_installed
                        ? "bg-[#22C55E]"
                        : "bg-[#F59E0B]"
                    }`}
                  />
                  {driverStatus?.hidhide_installed ? "Hazır" : "Eksik"}
                </span>
              </div>

              {driverStatus?.status_message_tr && (
                <p className="rounded-xl border border-white/[0.06] bg-[#121215]/70 px-3.5 py-2.5 text-[12px] leading-relaxed text-zinc-400">
                  {driverStatus.status_message_tr}
                </p>
              )}

              {!driversReady && (
                <div className="rounded-xl border border-[#F59E0B]/25 bg-[#121215]/90 px-3.5 py-2.5 text-[12px] leading-relaxed text-zinc-300">
                  <span className="font-medium text-[#F59E0B]">
                    Kurulum gerekli:{" "}
                  </span>
                  <strong className="font-medium text-[#F4F4F5]">
                    PadForge_Kurulum.bat
                  </strong>{" "}
                  dosyasını yönetici olarak çalıştırıp yeniden kontrol edin.
                </div>
              )}
            </div>

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setDriverModalOpen(false)}
                className="rounded-lg border border-white/[0.08] bg-white/[0.04] px-3.5 py-1.5 text-[12px] font-medium text-zinc-300 transition hover:bg-white/[0.08] hover:text-[#F4F4F5] active:scale-[0.98]"
              >
                Kapat
              </button>
              <button
                type="button"
                disabled={checkingDrivers}
                onClick={() => void handleRefreshDrivers()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#F4F4F5] px-3.5 py-1.5 text-[12px] font-medium text-[#09090B] transition hover:bg-white active:scale-[0.98] disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${checkingDrivers ? "animate-spin" : ""}`}
                />
                <span>
                  {checkingDrivers ? "Kontrol ediliyor..." : "Yeniden kontrol et"}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ======================== TOAST NOTIFICATION (LIQUID GLASS #2) ======================== */}
      {toast && (
        <div
          className="lg-glass lg-glass-text fixed top-11 right-4 z-[60] flex max-w-sm items-start gap-2 rounded-xl px-3.5 py-2.5 text-[12px] leading-snug font-medium text-[#F4F4F5]"
          data-refract="0.85"
          data-refract-bezel="10"
          data-refract-blur="6"
          role="status"
          aria-live="polite"
        >
          {toast.tone === "error" ? (
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#EF4444]" />
          ) : toast.tone === "warning" ? (
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#F59E0B]" />
          ) : (
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#22C55E]" />
          )}
          <span className="break-words">{toast.text}</span>
        </div>
      )}
    </div>
  );
}
