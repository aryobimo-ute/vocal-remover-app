"use client";

import { memo } from "react";
import { formatTime } from "../../lib/audio/onsetAnalysis";

type TimelineBarProps = {
  currentTime: number;
  duration: number;
  loopEnabled: boolean;
  loopA: number | null;
  loopB: number | null;
  onSeekChange: (sec: number) => void;
};

const QUICK_JUMPS = [0, 30, 60, 90, 120, 150, 180];

const TimelineBar = memo(function TimelineBar({
  currentTime,
  duration,
  loopEnabled,
  loopA,
  loopB,
  onSeekChange,
}: TimelineBarProps) {
  const timelineDur = duration > 0 ? duration : 1;

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-2">
      <div className="flex items-center justify-between text-xs font-mono text-zinc-300">
        <span>Posisi: {formatTime(currentTime)}</span>
        <span>Durasi: {formatTime(duration)}</span>
      </div>
      <input
        type="range"
        min={0}
        max={duration > 0 ? duration : 1}
        step={0.1}
        value={Math.min(currentTime, duration || 1)}
        onChange={(e) => onSeekChange(Number(e.target.value))}
        className="w-full accent-emerald-500 cursor-pointer"
      />
      {loopA !== null && (
        <div
          className="relative h-1.5 w-full rounded bg-zinc-800"
          title="Rentang loop A-B"
        >
          <div
            className={`absolute top-0 h-full rounded ${
              loopEnabled ? "bg-amber-400/80" : "bg-zinc-600"
            }`}
            style={{
              left: `${(loopA / timelineDur) * 100}%`,
              width: `${Math.max(
                0.5,
                (((loopB ?? loopA) - loopA) / timelineDur) * 100,
              )}%`,
            }}
          />
        </div>
      )}
      <div className="flex flex-wrap gap-1.5 pt-1">
        {QUICK_JUMPS.filter((sec) => sec < duration).map((sec) => (
          <button
            key={sec}
            type="button"
            onClick={() => onSeekChange(sec)}
            className="rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[11px] font-mono text-zinc-300 hover:border-zinc-600 hover:bg-zinc-800"
          >
            {formatTime(sec)}
          </button>
        ))}
      </div>
    </div>
  );
});

export default TimelineBar;
