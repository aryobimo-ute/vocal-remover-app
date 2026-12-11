"use client";

import { memo } from "react";
import { METRO_MAX_VOLUME } from "../../lib/types";

type MetronomeSyncPanelProps = {
  beatFlash: "none" | "down" | "beat";
  initialBpm: number;
  initialBeatOffset: number;
  bpm: number;
  beatOffsetSec: number;
  metroVolume: number;
  metroPan: number;
  metroEnabled: boolean;
  gateEnabled: boolean;
  customStart: number | null;
  musicStartAuto: number;
  analyzing: boolean;
  analyzeMsg: string | null;
  onApplyBpm: (nextBpm: number) => void;
  onTapTempo: () => void;
  onAlignBeatNow: () => void;
  onNudgeBeatMs: (deltaMs: number) => void;
  onBeatOffsetChange: (nextOffset: number) => void;
  onResetBpm: () => void;
  onMetroEnabledChange: (enabled: boolean) => void;
  onMetroVolumeChange: (vol: number) => void;
  onMetroPanChange: (pan: number) => void;
  onToggleGate: (enabled: boolean) => void;
  onSetGateAtCurrentPos: () => void;
  onResetGateToAuto: () => void;
  onReanalyze: () => void;
};

const MetronomeSyncPanel = memo(function MetronomeSyncPanel({
  beatFlash,
  initialBpm,
  initialBeatOffset,
  bpm,
  beatOffsetSec,
  metroVolume,
  metroPan,
  metroEnabled,
  gateEnabled,
  customStart,
  musicStartAuto,
  analyzing,
  analyzeMsg,
  onApplyBpm,
  onTapTempo,
  onAlignBeatNow,
  onNudgeBeatMs,
  onBeatOffsetChange,
  onResetBpm,
  onMetroEnabledChange,
  onMetroVolumeChange,
  onMetroPanChange,
  onToggleGate,
  onSetGateAtCurrentPos,
  onResetGateToAuto,
  onReanalyze,
}: MetronomeSyncPanelProps) {
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`h-3 w-3 rounded-full transition-transform duration-75 ${
              beatFlash === "down"
                ? "bg-emerald-400 scale-125 shadow-[0_0_10px_#34d399]"
                : beatFlash === "beat"
                  ? "bg-amber-300 scale-110"
                  : "bg-zinc-700"
            }`}
            title="Indikator Ketukan Metronome"
          />
          <span className="text-sm font-semibold text-zinc-100">Metronome</span>
          <span className="rounded bg-zinc-800 px-2 py-0.5 text-[11px] font-mono text-emerald-400">
            Auto Lagu: {initialBpm.toFixed(2)} BPM • Sync{" "}
            {initialBeatOffset.toFixed(3)}s
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => onApplyBpm(bpm / 2)}
            className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] font-mono text-zinc-300 hover:bg-zinc-800"
          >
            ÷2 BPM
          </button>
          <button
            type="button"
            onClick={() => onApplyBpm(bpm * 2)}
            className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] font-mono text-zinc-300 hover:bg-zinc-800"
          >
            ×2 BPM
          </button>
          <button
            type="button"
            onClick={onTapTempo}
            className="rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-800"
          >
            Tap BPM
          </button>
          <button
            type="button"
            onClick={onAlignBeatNow}
            className="rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-800"
          >
            Pas Beat di Posisi Ini
          </button>
          <button
            type="button"
            onClick={() => onNudgeBeatMs(-50)}
            className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] font-mono text-zinc-300 hover:bg-zinc-800"
          >
            -50ms
          </button>
          <button
            type="button"
            onClick={() => onNudgeBeatMs(-10)}
            className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] font-mono text-zinc-300 hover:bg-zinc-800"
          >
            -10ms
          </button>
          <button
            type="button"
            onClick={() => onNudgeBeatMs(10)}
            className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] font-mono text-zinc-300 hover:bg-zinc-800"
          >
            +10ms
          </button>
          <button
            type="button"
            onClick={() => onNudgeBeatMs(50)}
            className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] font-mono text-zinc-300 hover:bg-zinc-800"
          >
            +50ms
          </button>
          {(bpm !== initialBpm || beatOffsetSec !== initialBeatOffset) && (
            <button
              type="button"
              onClick={onResetBpm}
              className="rounded-md border border-zinc-700 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-800"
            >
              Reset Sync ({initialBpm.toFixed(2)} / {initialBeatOffset.toFixed(3)}s)
            </button>
          )}
          <label className="inline-flex items-center gap-2 text-sm cursor-pointer ml-1">
            <input
              type="checkbox"
              checked={metroEnabled}
              onChange={(e) => onMetroEnabledChange(e.target.checked)}
              className="rounded accent-emerald-500"
            />
            <span>Aktifkan Metronome</span>
          </label>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 text-xs">
        <div>
          <div className="flex items-center justify-between mb-1 gap-2">
            <span>BPM</span>
            <input
              type="number"
              min={40}
              max={240}
              step={0.01}
              value={bpm}
              onChange={(e) => onApplyBpm(Number(e.target.value))}
              className="w-20 rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 text-right font-mono text-xs text-zinc-100"
            />
          </div>
          <input
            type="range"
            min={40}
            max={240}
            step={0.01}
            value={bpm}
            onChange={(e) => onApplyBpm(Number(e.target.value))}
            className="w-full accent-emerald-500"
          />
        </div>

        <div>
          <div className="flex justify-between mb-1">
            <span>Geser Ketukan (Beat Grid)</span>
            <span className="font-mono">{beatOffsetSec.toFixed(3)}s</span>
          </div>
          <input
            type="range"
            min={-2}
            max={2}
            step={0.001}
            value={beatOffsetSec}
            onChange={(e) => onBeatOffsetChange(Number(e.target.value))}
            className="w-full accent-emerald-500"
          />
        </div>

        <div>
          <div className="flex justify-between mb-1">
            <span>Volume Metronome</span>
            <span className="font-mono">{Math.round(metroVolume * 100)}%</span>
          </div>
          <input
            type="range"
            min={0}
            max={METRO_MAX_VOLUME}
            step={0.01}
            value={metroVolume}
            onChange={(e) => onMetroVolumeChange(Number(e.target.value))}
            className="w-full accent-emerald-500"
          />
        </div>

        <div>
          <div className="flex justify-between mb-1">
            <span>Panning (Kiri / Kanan)</span>
            <span className="font-mono">
              {metroPan === 0
                ? "Center"
                : metroPan < 0
                  ? `L ${Math.abs(Math.round(metroPan * 100))}%`
                  : `R ${Math.round(metroPan * 100)}%`}
            </span>
          </div>
          <input
            type="range"
            min={-1}
            max={1}
            step={0.05}
            value={metroPan}
            onChange={(e) => onMetroPanChange(Number(e.target.value))}
            className="w-full accent-emerald-500"
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-zinc-800 pt-3 text-xs">
        <label className="inline-flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={gateEnabled}
            onChange={(e) => onToggleGate(e.target.checked)}
            className="rounded accent-emerald-500"
          />
          <span>Metronome mulai saat lagu masuk</span>
        </label>
        {gateEnabled && (
          <span className="rounded bg-zinc-800 px-2 py-0.5 font-mono text-emerald-400">
            Mulai di {(customStart ?? musicStartAuto).toFixed(2)}s
            {customStart === null ? " (auto)" : " (manual)"}
          </span>
        )}
        <button
          type="button"
          onClick={onSetGateAtCurrentPos}
          className="rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-800"
        >
          Mulai dari posisi ini
        </button>
        {customStart !== null && (
          <button
            type="button"
            onClick={onResetGateToAuto}
            className="rounded-md border border-zinc-700 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-800"
          >
            Kembali ke auto ({musicStartAuto.toFixed(2)}s)
          </button>
        )}
        <button
          type="button"
          onClick={onReanalyze}
          disabled={analyzing}
          className="rounded-md border border-emerald-700 bg-emerald-950/40 px-2.5 py-1 text-xs text-emerald-300 hover:bg-emerald-900/40 disabled:opacity-50"
        >
          {analyzing ? "Menganalisis..." : "Deteksi Ulang Beat (Akurat)"}
        </button>
        {analyzeMsg && (
          <span className="font-mono text-[11px] text-zinc-400">{analyzeMsg}</span>
        )}
      </div>
    </div>
  );
});

export default MetronomeSyncPanel;
