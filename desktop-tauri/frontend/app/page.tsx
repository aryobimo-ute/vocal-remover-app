"use client";

import { useEffect, useState } from "react";
import MetronomeTab from "./components/MetronomeTab";
import StemMixerTab from "./components/StemMixerTab";
import VocalSubtitleTab from "./components/VocalSubtitleTab";
import { fetchHealth } from "./lib/api";
import { getBackendConfig } from "./lib/tauri";
import type { BackendConfig, HardwareInfo } from "./lib/types";

export default function HomePage() {
  const [activeTab, setActiveTab] = useState<
    "vocal-subtitle" | "stem-mixer" | "metronome"
  >("vocal-subtitle");

  const [backend, setBackend] = useState<BackendConfig | null>(null);
  const [hardware, setHardware] = useState<HardwareInfo | null>(null);
  const [sidecarReady, setSidecarReady] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    async function init() {
      const cfg = await getBackendConfig();
      if (!active) return;
      setBackend(cfg);

      const probe = async () => {
        if (!active) return;
        const health = await fetchHealth(cfg.url);
        if (!active) return;
        if (health && health.status === "ok") {
          setHardware(health.hardware);
          setSidecarReady(true);
        } else {
          setSidecarReady(false);
          retryTimer = setTimeout(probe, 1000);
        }
      };
      void probe();
    }

    void init();
    return () => {
      active = false;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, []);

  return (
    <main className="min-h-screen bg-zinc-950 text-zinc-100 p-4 sm:p-6">
      <div className="max-w-4xl mx-auto rounded-2xl border border-zinc-800 bg-zinc-900 p-5 sm:p-6 space-y-5">
        {/* Status Bar Desktop */}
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
              {sidecarReady ? "Python Sidecar Aktif" : "Menghubungkan Sidecar..."}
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

            {hardware && !hardware.ffmpeg_available && (
              <span className="rounded-full border border-red-800 bg-red-950/50 px-2.5 py-0.5 text-red-300">
                FFmpeg tidak ditemukan di PATH
              </span>
            )}
          </div>

          <span className="font-mono text-zinc-500">
            {backend?.isTauri ? "Desktop Tauri" : "Browser Dev"} •{" "}
            {backend?.url ?? "..."}
          </span>
        </div>

        {/* Navigasi Tab */}
        <div className="flex flex-wrap gap-2 border-b border-zinc-800 pb-4">
          <button
            type="button"
            onClick={() => setActiveTab("vocal-subtitle")}
            className={`rounded-lg px-4 py-2 text-sm font-medium transition ${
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
            className={`rounded-lg px-4 py-2 text-sm font-medium transition ${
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
            className={`rounded-lg px-4 py-2 text-sm font-medium transition ${
              activeTab === "metronome"
                ? "bg-emerald-600 text-white"
                : "bg-zinc-800/70 text-zinc-300 hover:bg-zinc-800"
            }`}
          >
            3. Metronome
          </button>
        </div>

        {!backend ? (
          <p className="text-sm text-zinc-400">Menyiapkan konfigurasi desktop...</p>
        ) : activeTab === "vocal-subtitle" ? (
          <VocalSubtitleTab
            backend={backend}
            isActive={activeTab === "vocal-subtitle"}
          />
        ) : activeTab === "stem-mixer" ? (
          <StemMixerTab
            backend={backend}
            isActive={activeTab === "stem-mixer"}
          />
        ) : (
          <MetronomeTab />
        )}
      </div>
    </main>
  );
}
