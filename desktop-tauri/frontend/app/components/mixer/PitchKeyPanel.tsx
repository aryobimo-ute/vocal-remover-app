"use client";

import { memo } from "react";
import { keyLabel } from "../../lib/audio/onsetAnalysis";
import { PITCH_MAX, PITCH_MIN, type KeyInfo } from "../../lib/types";

type PitchKeyPanelProps = {
  pitchSemitones: number;
  pitchNotice: string | null;
  keyInfo: KeyInfo | null;
  keyLoading: boolean;
  keyMsg: string | null;
  onPitchChange: (next: number) => void;
  onDetectKey: (force: boolean) => void;
};

const PitchKeyPanel = memo(function PitchKeyPanel({
  pitchSemitones,
  pitchNotice,
  keyInfo,
  keyLoading,
  keyMsg,
  onPitchChange,
  onDetectKey,
}: PitchKeyPanelProps) {
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-semibold text-zinc-100">
          Transpose (Pitch Shift)
        </span>
        <span className="rounded bg-zinc-800 px-2 py-0.5 font-mono text-xs text-emerald-400">
          {pitchSemitones > 0 ? `+${pitchSemitones}` : pitchSemitones} semitone
        </span>
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => onPitchChange(pitchSemitones - 1)}
          disabled={pitchSemitones <= PITCH_MIN}
          className="h-8 w-8 rounded-md border border-zinc-700 text-zinc-200 hover:bg-zinc-800 disabled:opacity-40"
          aria-label="Turunkan satu semitone"
        >
          −
        </button>
        <input
          type="range"
          min={PITCH_MIN}
          max={PITCH_MAX}
          step={1}
          value={pitchSemitones}
          onChange={(e) => onPitchChange(Number(e.target.value))}
          className="flex-1 accent-emerald-500"
        />
        <button
          type="button"
          onClick={() => onPitchChange(pitchSemitones + 1)}
          disabled={pitchSemitones >= PITCH_MAX}
          className="h-8 w-8 rounded-md border border-zinc-700 text-zinc-200 hover:bg-zinc-800 disabled:opacity-40"
          aria-label="Naikkan satu semitone"
        >
          +
        </button>
        <button
          type="button"
          onClick={() => onPitchChange(0)}
          disabled={pitchSemitones === 0}
          className="rounded-md border border-zinc-700 px-2.5 py-1.5 text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-40"
        >
          Reset
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {keyInfo ? (
          <>
            <span className="rounded bg-zinc-800 px-2 py-0.5 font-mono text-emerald-400">
              Key asli: {keyLabel(keyInfo, 0)}
            </span>
            {pitchSemitones !== 0 && (
              <span className="rounded bg-amber-500/15 px-2 py-0.5 font-mono text-amber-300">
                Key sekarang: {keyLabel(keyInfo, pitchSemitones, false)}
              </span>
            )}
          </>
        ) : (
          <span className="text-zinc-400">Key lagu belum dideteksi.</span>
        )}
        <button
          type="button"
          onClick={() => onDetectKey(Boolean(keyInfo))}
          disabled={keyLoading}
          className="rounded-md border border-emerald-700 bg-emerald-950/40 px-2.5 py-1 text-emerald-300 hover:bg-emerald-900/40 disabled:opacity-50"
        >
          {keyLoading
            ? "Mendeteksi..."
            : keyInfo
              ? "Deteksi Ulang Key"
              : "Deteksi Key"}
        </button>
        {keyMsg && <span className="text-red-300">{keyMsg}</span>}
      </div>
      {pitchNotice && <p className="text-[11px] text-amber-300">{pitchNotice}</p>}
      <p className="text-[11px] text-zinc-500">
        Mengubah nada tanpa mengubah tempo; hasil terbaik di kisaran ±3
        semitone. Metronome tidak ikut berubah. Mengubah transpose saat lagu
        diputar akan memulai ulang pemutaran dari posisi saat ini.
      </p>
    </div>
  );
});

export default PitchKeyPanel;
