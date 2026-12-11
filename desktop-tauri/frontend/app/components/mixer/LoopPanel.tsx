"use client";

import { memo } from "react";
import { formatTimeDec } from "../../lib/audio/onsetAnalysis";

type LoopPanelProps = {
  loopEnabled: boolean;
  loopA: number | null;
  loopB: number | null;
  loopMsg: string | null;
  onToggleLoop: (enabled: boolean) => void;
  onSetLoopA: () => void;
  onSetLoopB: () => void;
  onClearLoop: () => void;
  onLoopBars: (bars: number) => void;
  onSnapLoopToBeat: () => void;
};

const LoopPanel = memo(function LoopPanel({
  loopEnabled,
  loopA,
  loopB,
  loopMsg,
  onToggleLoop,
  onSetLoopA,
  onSetLoopB,
  onClearLoop,
  onLoopBars,
  onSnapLoopToBeat,
}: LoopPanelProps) {
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-semibold text-zinc-100">Loop A-B</span>
        <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
          <input
            type="checkbox"
            checked={loopEnabled}
            disabled={loopA === null || loopB === null}
            onChange={(e) => onToggleLoop(e.target.checked)}
            className="rounded accent-emerald-500"
          />
          <span>Aktifkan loop</span>
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <button
          type="button"
          onClick={onSetLoopA}
          className="rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-zinc-200 hover:bg-zinc-800"
        >
          Set A di posisi ini
        </button>
        <button
          type="button"
          onClick={onSetLoopB}
          className="rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-zinc-200 hover:bg-zinc-800"
        >
          Set B di posisi ini
        </button>
        <span className="rounded bg-zinc-800 px-2 py-0.5 font-mono text-emerald-400">
          A: {loopA === null ? "--" : formatTimeDec(loopA)} • B:{" "}
          {loopB === null ? "--" : formatTimeDec(loopB)}
        </span>
        <button
          type="button"
          onClick={onClearLoop}
          disabled={loopA === null && loopB === null}
          className="rounded-md border border-zinc-700 px-2.5 py-1 text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
        >
          Hapus Loop
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        <span className="text-zinc-400">B = A +</span>
        {[1, 2, 4, 8].map((bars) => (
          <button
            key={bars}
            type="button"
            onClick={() => onLoopBars(bars)}
            className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 font-mono text-zinc-300 hover:bg-zinc-800"
          >
            {bars} birama
          </button>
        ))}
        <button
          type="button"
          onClick={onSnapLoopToBeat}
          className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-zinc-300 hover:bg-zinc-800"
        >
          Snap A-B ke ketukan
        </button>
      </div>
      {loopMsg && <p className="text-[11px] text-amber-300">{loopMsg}</p>}
    </div>
  );
});

export default LoopPanel;
