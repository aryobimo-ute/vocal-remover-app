"use client";

import { memo } from "react";
import { PLAYBACK_RATES } from "../../lib/types";

type MixerTransportProps = {
  isPlaying: boolean;
  playbackRate: number;
  exporting: boolean;
  onPlay: () => void;
  onPause: () => void;
  onStop: () => void;
  onResetAll: () => void;
  onRateChange: (rate: number) => void;
  onDownloadMix: () => void;
};

const MixerTransport = memo(function MixerTransport({
  isPlaying,
  playbackRate,
  exporting,
  onPlay,
  onPause,
  onStop,
  onResetAll,
  onRateChange,
  onDownloadMix,
}: MixerTransportProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950 p-4">
      <div className="flex flex-wrap items-center gap-2">
        {!isPlaying ? (
          <button
            type="button"
            onClick={onPlay}
            className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500"
          >
            Play Mix <span className="ml-1 text-[11px] opacity-75">[Space]</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={onPause}
            className="rounded-lg bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-500"
          >
            Pause <span className="ml-1 text-[11px] opacity-75">[Space]</span>
          </button>
        )}
        <button
          type="button"
          onClick={onStop}
          className="rounded-lg border border-zinc-700 px-3.5 py-2 text-sm text-zinc-200 hover:bg-zinc-800"
        >
          Stop
        </button>
        <button
          type="button"
          onClick={onResetAll}
          className="rounded-lg border border-zinc-700 px-3.5 py-2 text-sm text-zinc-300 hover:bg-zinc-800"
        >
          Reset Semua
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-1.5 text-xs text-zinc-300">
          <span>Kecepatan:</span>
          <select
            value={playbackRate}
            onChange={(e) => onRateChange(Number(e.target.value))}
            className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 font-mono text-xs text-zinc-100"
          >
            {PLAYBACK_RATES.map((r) => (
              <option key={r} value={r}>
                {r}x
              </option>
            ))}
          </select>
        </label>

        <button
          type="button"
          onClick={onDownloadMix}
          disabled={exporting}
          className="rounded-lg bg-zinc-100 px-4 py-2 text-sm font-semibold text-zinc-900 hover:bg-white disabled:opacity-50"
        >
          {exporting ? "Merender Mix..." : "Download Hasil Mix (.wav)"}
        </button>
      </div>
    </div>
  );
});

export default MixerTransport;
