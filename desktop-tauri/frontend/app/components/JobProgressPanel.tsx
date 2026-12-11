"use client";

import type { JobStatusResponse } from "../lib/types";

type StageDef = {
  id: string;
  label: string;
  match: (step: string) => boolean;
};

export const VOCAL_STAGES: StageDef[] = [
  {
    id: "extract",
    label: "1. Ekstrak",
    match: (s) =>
      s.includes("UPLOAD") || s.includes("YT_DLP") || s.includes("EXTRACT"),
  },
  {
    id: "demucs",
    label: "2. Demucs AI",
    match: (s) => s.includes("DEMUCS"),
  },
  {
    id: "post",
    label: "3. Lirik / Export",
    match: (s) =>
      s.includes("WHISPER") || s.includes("MUXING") || s.includes("EXPORT"),
  },
  {
    id: "done",
    label: "4. Selesai",
    match: (s) => s === "DONE",
  },
];

export const STEM_STAGES: StageDef[] = [
  {
    id: "extract",
    label: "1. Ekstrak",
    match: (s) =>
      s.includes("UPLOAD") || s.includes("YT_DLP") || s.includes("EXTRACT"),
  },
  {
    id: "demucs",
    label: "2. Demucs 6-Stem",
    match: (s) => s.includes("DEMUCS"),
  },
  {
    id: "analyze",
    label: "3. BPM & Library",
    match: (s) =>
      s.includes("ANALYZE") || s.includes("BPM") || s.includes("LIBRARY"),
  },
  {
    id: "done",
    label: "4. Selesai",
    match: (s) => s === "DONE",
  },
];

export default function JobProgressPanel({
  statusData,
  pct,
  stages,
  cancelling,
  onCancel,
}: {
  statusData: JobStatusResponse;
  pct: number;
  stages: StageDef[];
  cancelling?: boolean;
  onCancel?: () => void;
}) {
  const step = statusData.step || "";
  const isRunning = statusData.status === "processing";
  const isCancelled = statusData.status === "cancelled";
  const isFailed = statusData.status === "failed";

  let activeIdx = stages.findIndex((st) => st.match(step));
  if (statusData.status === "completed") activeIdx = stages.length - 1;

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2">
          <span
            className={`font-mono font-semibold ${
              isFailed
                ? "text-red-400"
                : isCancelled
                  ? "text-amber-300"
                  : "text-emerald-400"
            }`}
          >
            STEP: {statusData.step}
          </span>
          {isRunning && (
            <span className="inline-flex items-center gap-1 rounded bg-emerald-950/60 border border-emerald-800/70 px-1.5 py-0.5 text-[10px] font-mono text-emerald-300">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
              SSE LIVE
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <span className="font-mono font-semibold text-zinc-200">
            {pct}% ({statusData.status.toUpperCase()})
          </span>
          {isRunning && onCancel && (
            <button
              type="button"
              onClick={onCancel}
              disabled={cancelling}
              className="rounded-md border border-red-700 bg-red-950/50 px-2.5 py-1 text-xs font-medium text-red-200 hover:bg-red-900/60 disabled:opacity-50"
            >
              {cancelling ? "Membatalkan..." : "Cancel"}
            </button>
          )}
        </div>
      </div>

      {/* Multi-stage indicators */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
        {stages.map((st, idx) => {
          const done =
            statusData.status === "completed" ||
            (activeIdx > idx && !isFailed && !isCancelled);
          const current = isRunning && activeIdx === idx;
          return (
            <div
              key={st.id}
              className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${
                done
                  ? "border-emerald-800/80 bg-emerald-950/40 text-emerald-300"
                  : current
                    ? "border-emerald-500 bg-emerald-950/70 text-white"
                    : "border-zinc-800 bg-zinc-900/50 text-zinc-500"
              }`}
            >
              {done ? "✓ " : current ? "▸ " : ""}
              {st.label}
            </div>
          );
        })}
      </div>

      <div className="w-full h-2.5 rounded-full bg-zinc-800 overflow-hidden">
        <div
          className={`h-full transition-all duration-300 ${
            isFailed
              ? "bg-red-500"
              : isCancelled
                ? "bg-amber-500"
                : "bg-emerald-500"
          }`}
          style={{ width: `${pct}%` }}
        />
      </div>

      <p className="text-sm text-zinc-200">{statusData.message}</p>

      <pre className="max-h-44 overflow-y-auto rounded-lg bg-black/60 p-3 text-xs font-mono text-zinc-300 whitespace-pre-wrap">
        {statusData.logs.join("\n")}
      </pre>
    </div>
  );
}
