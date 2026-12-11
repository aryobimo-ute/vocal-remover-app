"use client";

import { memo } from "react";
import {
  DEFAULT_TRACK,
  STEM_LABELS,
  type StemName,
  type TrackControl,
} from "../../lib/types";

type ChannelStripGridProps = {
  stems: StemName[];
  tracks: Record<StemName, TrackControl>;
  masterStemsVolume: number;
  onMasterVolumeChange: (val: number) => void;
  onUpdateTrack: (stem: StemName, patch: Partial<TrackControl>) => void;
};

const ChannelStripGrid = memo(function ChannelStripGrid({
  stems,
  tracks,
  masterStemsVolume,
  onMasterVolumeChange,
  onUpdateTrack,
}: ChannelStripGridProps) {
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-2">
        <div className="flex items-center justify-between text-xs">
          <span className="font-semibold text-sm text-zinc-100">
            Master Volume (6 Line Instrumen &amp; Vokal)
          </span>
          <span className="font-mono text-emerald-400">
            {Math.round(masterStemsVolume * 100)}%
          </span>
        </div>
        <input
          type="range"
          min={0}
          max={1.5}
          step={0.01}
          value={masterStemsVolume}
          onChange={(e) => onMasterVolumeChange(Number(e.target.value))}
          className="w-full accent-emerald-500"
        />
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {stems.map((stem) => {
          const ctrl = tracks[stem] ?? DEFAULT_TRACK;
          return (
            <div
              key={stem}
              className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-3"
            >
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold">{STEM_LABELS[stem]}</span>
                <div className="flex gap-1.5 text-xs">
                  <button
                    type="button"
                    onClick={() => onUpdateTrack(stem, { solo: !ctrl.solo })}
                    className={`rounded px-2 py-0.5 border transition ${
                      ctrl.solo
                        ? "bg-amber-500/20 border-amber-400 text-amber-300"
                        : "border-zinc-700 text-zinc-400 hover:bg-zinc-800"
                    }`}
                  >
                    S
                  </button>
                  <button
                    type="button"
                    onClick={() => onUpdateTrack(stem, { muted: !ctrl.muted })}
                    className={`rounded px-2 py-0.5 border transition ${
                      ctrl.muted
                        ? "bg-red-500/20 border-red-400 text-red-300"
                        : "border-zinc-700 text-zinc-400 hover:bg-zinc-800"
                    }`}
                  >
                    M
                  </button>
                </div>
              </div>

              <div className="text-xs">
                <div className="flex justify-between mb-1">
                  <span>Volume</span>
                  <span className="font-mono">
                    {Math.round(ctrl.volume * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1.5}
                  step={0.01}
                  value={ctrl.volume}
                  onChange={(e) =>
                    onUpdateTrack(stem, { volume: Number(e.target.value) })
                  }
                  className="w-full accent-emerald-500"
                />
              </div>

              <div className="text-xs">
                <div className="flex justify-between mb-1">
                  <span>Panning</span>
                  <span className="font-mono">
                    {ctrl.pan === 0
                      ? "Center"
                      : ctrl.pan < 0
                        ? `L ${Math.abs(Math.round(ctrl.pan * 100))}%`
                        : `R ${Math.round(ctrl.pan * 100)}%`}
                  </span>
                </div>
                <input
                  type="range"
                  min={-1}
                  max={1}
                  step={0.05}
                  value={ctrl.pan}
                  onChange={(e) =>
                    onUpdateTrack(stem, { pan: Number(e.target.value) })
                  }
                  onDoubleClick={() => onUpdateTrack(stem, { pan: 0 })}
                  className="w-full accent-emerald-500"
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
});

export default ChannelStripGrid;
