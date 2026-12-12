"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import DesktopLanModal from "./components/DesktopLanModal";
import MetronomeTab from "./components/MetronomeTab";
import MobileConnectModal from "./components/MobileConnectModal";
import StemMixerTab from "./components/StemMixerTab";
import VocalSubtitleTab from "./components/VocalSubtitleTab";
import { fetchHealth } from "./lib/api";
import { getOfflineIndex } from "./lib/offlineStorage";
import {
  getBackendConfig,
  getLanInfo,
  getSavedMobileServerUrl,
  setPreventSleep,
} from "./lib/tauri";
import type { BackendConfig, HardwareInfo, LanInfo } from "./lib/types";

export default function HomePage() {
  const [activeTab, setActiveTab] = useState<
    "vocal-subtitle" | "stem-mixer" | "metronome"
  >("vocal-subtitle");

  const [backend, setBackend] = useState<BackendConfig | null>(null);
  const [hardware, setHardware] = useState<HardwareInfo | null>(null);
  const [sidecarReady, setSidecarReady] = useState<boolean>(false);
  const [activeJobs, setActiveJobs] = useState<number>(0);

  const [lanInfo, setLanInfo] = useState<LanInfo | null>(null);
  const [lanModalOpen, setLanModalOpen] = useState(false);
  const [mobileConnectOpen, setMobileConnectOpen] = useState(false);
  const [hadConnectedOnce, setHadConnectedOnce] = useState(false);
  const [isTransferringStems, setIsTransferringStems] = useState(false);
  const [offlineCount, setOfflineCount] = useState<number>(0);

  const consecutiveFailuresRef = useRef(0);
  const hadConnectedOnceRef = useRef(false);
  const isTransferringRef = useRef(false);
  const backendUrlRef = useRef("");

  useEffect(() => {
    backendUrlRef.current = backend?.url || "";
  }, [backend?.url]);

  useEffect(() => {
    isTransferringRef.current = isTransferringStems;
    if (!isTransferringStems) {
      consecutiveFailuresRef.current = 0;
    }
  }, [isTransferringStems]);

  const probeServer = useCallback(async (url: string, isInitial = false) => {
    let health = await fetchHealth(url, 4500);
    if (!health && !isInitial) {
      // Retry singkat 1x untuk menghindari false-disconnect akibat stale keep-alive socket / Wi-Fi power-save
      await new Promise((r) => setTimeout(r, 350));
      health = await fetchHealth(url, 3500);
    }
    if (health && health.status === "ok") {
      consecutiveFailuresRef.current = 0;
      hadConnectedOnceRef.current = true;
      setHardware(health.hardware);
      setActiveJobs(health.active_jobs ?? 0);
      setSidecarReady(true);
      setHadConnectedOnce(true);
      return true;
    }

    // Jangan tampilkan false-disconnect saat client sedang mengunduh/dekode 6 stem paralel
    if (isTransferringRef.current) {
      return false;
    }

    consecutiveFailuresRef.current += 1;
    // probeServer sudah melakukan 1x retry internal, jadi 1 siklus gagal (2x /health gagal) cukup untuk menandai terputus
    if (isInitial || !hadConnectedOnceRef.current || consecutiveFailuresRef.current >= 1) {
      setSidecarReady(false);
    }
    return false;
  }, []);

  const handleReportConnectionIssue = useCallback(async () => {
    const url = backendUrlRef.current;
    if (!url || isTransferringRef.current) return;
    const health = await fetchHealth(url, 2500);
    if (health && health.status === "ok") {
      consecutiveFailuresRef.current = 0;
      hadConnectedOnceRef.current = true;
      setHardware(health.hardware);
      setActiveJobs(health.active_jobs ?? 0);
      setSidecarReady(true);
      setHadConnectedOnce(true);
      return;
    }
    consecutiveFailuresRef.current = 2;
    setSidecarReady(false);
  }, []);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let probing = false;

    async function runProbe(url: string, isInitial: boolean) {
      if (!active || probing || !url) return;
      probing = true;
      try {
        await probeServer(url, isInitial);
      } finally {
        probing = false;
      }
    }

    function scheduleNext() {
      if (!active) return;
      timer = setTimeout(async () => {
        if (!active) return;
        await runProbe(backendUrlRef.current, false);
        scheduleNext();
      }, 6000);
    }

    async function init() {
      const cfg = await getBackendConfig();
      if (!active) return;
      backendUrlRef.current = cfg.url;
      setBackend(cfg);

      const savedOffline = getOfflineIndex();
      setOfflineCount(savedOffline.length);

      if (cfg.isTauri) {
        const info = await getLanInfo();
        if (active && info) setLanInfo(info);
      } else if (!getSavedMobileServerUrl()) {
        if (savedOffline.length > 0) {
          setActiveTab("stem-mixer");
        } else {
          setMobileConnectOpen(true);
        }
      }

      const ok = await probeServer(cfg.url, true);
      if (active && !ok && !cfg.isTauri && savedOffline.length > 0) {
        setActiveTab("stem-mixer");
      }
      scheduleNext();
    }

    const handleWakeReconnect = () => {
      if (!active || !backendUrlRef.current) return;
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        return;
      }
      void runProbe(backendUrlRef.current, false);
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleWakeReconnect);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("focus", handleWakeReconnect);
      window.addEventListener("online", handleWakeReconnect);
    }

    void init();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleWakeReconnect);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", handleWakeReconnect);
        window.removeEventListener("online", handleWakeReconnect);
      }
    };
  }, [probeServer]);

  // Prevent Sleep di Windows saat Mode LAN aktif atau ada job AI yang sedang berjalan
  useEffect(() => {
    if (!backend?.isTauri) return;
    const shouldStayAwake = Boolean(lanInfo?.lan_enabled) || activeJobs > 0;
    void setPreventSleep(shouldStayAwake);
  }, [backend?.isTauri, lanInfo?.lan_enabled, activeJobs]);

  function handleMobileConnected(newUrl: string) {
    setBackend((prev) =>
      prev
        ? { ...prev, url: newUrl }
        : { url: newUrl, token: "", workDir: "", isTauri: false },
    );
    void probeServer(newUrl);
  }

  return (
    <main className="min-h-screen bg-zinc-950 text-zinc-100 p-3 sm:p-6">
      <div className="max-w-4xl mx-auto rounded-2xl border border-zinc-800 bg-zinc-900 p-4 sm:p-6 space-y-5">
        {/* Status Bar Desktop / Mobile */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono ${
                sidecarReady
                  ? "border-emerald-800 bg-emerald-950/50 text-emerald-300"
                  : "border-amber-800 bg-amber-950/40 text-amber-300"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  sidecarReady ? "bg-emerald-400" : "bg-amber-400 animate-pulse"
                }`}
              />
              {sidecarReady
                ? backend?.isTauri
                  ? "Sidecar Aktif"
                  : "Connected"
                : backend?.isTauri
                  ? "Menghubungkan..."
                  : offlineCount > 0
                    ? `Mode Offline (${offlineCount} Lagu)`
                    : hadConnectedOnce
                      ? "Server Sleeping / Terputus"
                      : "Disconnected"}
            </span>

            {hardware && (
              <span
                className={`rounded-full border px-2.5 py-0.5 font-mono ${
                  hardware.cuda_available
                    ? "border-emerald-700/70 bg-emerald-950/30 text-emerald-300"
                    : "border-zinc-700 bg-zinc-800/60 text-zinc-300"
                }`}
              >
                {hardware.cuda_available
                  ? `GPU CUDA: ${hardware.gpu_name || "NVIDIA"}`
                  : `CPU Mode (${hardware.whisper_compute_type})`}
              </span>
            )}

            {isTransferringStems && (
              <span className="rounded-full border border-sky-700/70 bg-sky-950/40 px-2.5 py-0.5 font-mono text-sky-300">
                Memuat Stem Audio...
              </span>
            )}

            {backend?.isTauri && lanInfo?.lan_enabled && (
              <span className="rounded-full border border-sky-700/70 bg-sky-950/40 px-2.5 py-0.5 font-mono text-sky-300">
                LAN ON • Awake Lock
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {backend?.isTauri ? (
              <button
                type="button"
                onClick={() => setLanModalOpen(true)}
                className="rounded-lg border border-emerald-700 bg-emerald-950/40 px-2.5 py-1 text-xs font-medium text-emerald-300 hover:bg-emerald-900/40"
              >
                Connect Mobile (QR Code)
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setMobileConnectOpen(true)}
                className="rounded-lg border border-emerald-700 bg-emerald-950/40 px-2.5 py-1 text-xs font-medium text-emerald-300 hover:bg-emerald-900/40"
              >
                Hubungkan Server
              </button>
            )}
          </div>
        </div>

        {/* Banner peringatan jika Mobile Client belum terhubung ke laptop */}
        {backend && !backend.isTauri && !sidecarReady && (
          <div className="rounded-xl border border-amber-800/70 bg-amber-950/30 p-3 text-xs text-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <span>
              {offlineCount > 0
                ? `Mode Offline aktif (${offlineCount} lagu siap diputar di Mixer & Metronome). Hubungkan ke PC server untuk fitur AI.`
                : hadConnectedOnce
                  ? "Koneksi ke server laptop terputus (kemungkinan laptop sleep atau Wi-Fi berpindah)."
                  : "Belum terhubung ke server laptop. Pastikan laptop mengaktifkan Mode LAN pada Wi-Fi yang sama."}
            </span>
            <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto shrink-0">
              {offlineCount > 0 && activeTab !== "stem-mixer" && (
                <button
                  type="button"
                  onClick={() => setActiveTab("stem-mixer")}
                  className="rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-600"
                >
                  Buka Mixer Offline
                </button>
              )}
              <button
                type="button"
                onClick={() => setMobileConnectOpen(true)}
                className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-500"
              >
                Scan QR / Atur IP
              </button>
            </div>
          </div>
        )}

        {/* Navigasi Tab (touch-friendly) */}
        <div className="flex flex-wrap gap-2 border-b border-zinc-800 pb-4">
          <button
            type="button"
            onClick={() => setActiveTab("vocal-subtitle")}
            className={`rounded-lg px-3.5 py-2.5 text-xs sm:text-sm font-medium transition ${
              activeTab === "vocal-subtitle"
                ? "bg-emerald-600 text-white"
                : "bg-zinc-800/70 text-zinc-300 hover:bg-zinc-800"
            }`}
          >
            1. Hapus Vokal &amp; Subtitle
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("stem-mixer")}
            className={`rounded-lg px-3.5 py-2.5 text-xs sm:text-sm font-medium transition ${
              activeTab === "stem-mixer"
                ? "bg-emerald-600 text-white"
                : "bg-zinc-800/70 text-zinc-300 hover:bg-zinc-800"
            }`}
          >
            2. Pisah Instrumen &amp; Mixer
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("metronome")}
            className={`rounded-lg px-3.5 py-2.5 text-xs sm:text-sm font-medium transition ${
              activeTab === "metronome"
                ? "bg-emerald-600 text-white"
                : "bg-zinc-800/70 text-zinc-300 hover:bg-zinc-800"
            }`}
          >
            3. Metronome
          </button>
        </div>

        {!backend ? (
          <p className="text-sm text-zinc-400">Menyiapkan konfigurasi...</p>
        ) : activeTab === "vocal-subtitle" ? (
          <VocalSubtitleTab
            backend={backend}
            isActive={activeTab === "vocal-subtitle"}
            serverConnected={sidecarReady}
          />
        ) : activeTab === "stem-mixer" ? (
          <StemMixerTab
            backend={backend}
            isActive={activeTab === "stem-mixer"}
            serverConnected={sidecarReady}
            onBusyTransferChange={setIsTransferringStems}
            onOfflineCountChange={setOfflineCount}
            onConnectionIssue={handleReportConnectionIssue}
          />
        ) : (
          <MetronomeTab />
        )}
      </div>

      {lanModalOpen && (
        <DesktopLanModal
          onClose={() => setLanModalOpen(false)}
          onLanChanged={(info) => setLanInfo(info)}
        />
      )}

      {mobileConnectOpen && (
        <MobileConnectModal
          currentUrl={backend?.url || ""}
          onClose={() => setMobileConnectOpen(false)}
          onConnected={handleMobileConnected}
        />
      )}
    </main>
  );
}
