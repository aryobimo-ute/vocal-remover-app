"use client";

import { memo } from "react";
import { formatTime } from "../../lib/audio/onsetAnalysis";
import type { LyricLine, LyricsResponse } from "../../lib/types";

type KaraokeLyricsPanelProps = {
  currentTime: number;
  lyricLines: LyricLine[];
  lyricsStatus: LyricsResponse["status"];
  lyricsProgress?: number;
  lyricsProgressMsg?: string;
  lyricsMsg: string | null;
  lyricsLangChoice: string;
  lyricsLangUsed: string;
  onLangChange: (lang: string) => void;
  onGenerateLyrics: (force: boolean) => void;
  onCancelLyrics: () => void;
  onSeekTo: (sec: number) => void;
};

const KaraokeLyricsPanel = memo(function KaraokeLyricsPanel({
  currentTime,
  lyricLines,
  lyricsStatus,
  lyricsProgress,
  lyricsProgressMsg,
  lyricsMsg,
  lyricsLangChoice,
  lyricsLangUsed,
  onLangChange,
  onGenerateLyrics,
  onCancelLyrics,
  onSeekTo,
}: KaraokeLyricsPanelProps) {
  const lyricsNoSpace = lyricsLangUsed === "ja" || lyricsLangUsed === "zh";
  let lastStartedIdx = -1;
  for (let i = 0; i < lyricLines.length; i++) {
    if (lyricLines[i].start - 0.35 <= currentTime) lastStartedIdx = i;
    else break;
  }
  const lyricsBetween =
    lastStartedIdx >= 0 && currentTime > lyricLines[lastStartedIdx].end + 1.5;
  const curLine =
    lastStartedIdx >= 0 && !lyricsBetween ? lyricLines[lastStartedIdx] : null;
  const prevLine =
    lastStartedIdx >= 0
      ? lyricsBetween
        ? lyricLines[lastStartedIdx]
        : lyricLines[lastStartedIdx - 1]
      : undefined;
  const nextLine = lyricLines[lastStartedIdx + 1];

  const renderLyricWords = (line: LyricLine, live: boolean) =>
    line.words.map((w, i) => {
      const sung = live && currentTime >= w.start;
      const active = live && currentTime >= w.start && currentTime < w.end;
      return (
        <span
          key={i}
          className={
            active
              ? "text-amber-300"
              : sung
                ? "text-emerald-400"
                : live
                  ? "text-zinc-500"
                  : ""
          }
        >
          {w.text}
          {lyricsNoSpace ? "" : " "}
        </span>
      );
    });

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-semibold text-zinc-100">
          Lirik Karaoke
        </span>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            value={lyricsLangChoice}
            onChange={(e) => onLangChange(e.target.value)}
            disabled={lyricsStatus === "processing"}
            className="rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-zinc-100"
          >
            <option value="auto">Bahasa: otomatis</option>
            <option value="id">Indonesia</option>
            <option value="en">English</option>
            <option value="ja">日本語 (Jepang)</option>
            <option value="ko">한국어 (Korea)</option>
            <option value="zh">中文 (Mandarin)</option>
            <option value="es">Español</option>
            <option value="ar">العربية (Arab)</option>
            <option value="ms">Melayu</option>
          </select>
          {lyricsStatus === "processing" ? (
            <button
              type="button"
              onClick={onCancelLyrics}
              className="rounded-md border border-red-700 bg-red-950/40 px-2.5 py-1.5 text-red-200 hover:bg-red-900/50"
            >
              Cancel Lirik
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onGenerateLyrics(lyricsStatus === "ready")}
              className="rounded-md border border-emerald-700 bg-emerald-950/40 px-2.5 py-1.5 text-emerald-300 hover:bg-emerald-900/40"
            >
              {lyricsStatus === "ready"
                ? "Buat Ulang Lirik"
                : "Buat Lirik (Whisper)"}
            </button>
          )}
        </div>
      </div>

      {lyricsStatus === "none" && (
        <p className="text-xs text-zinc-400">
          Lirik dibuat dari stem vokal dengan Faster-Whisper, lalu tampil
          berjalan mengikuti lagu. Cukup dibuat sekali; hasilnya tersimpan.
        </p>
      )}
      {lyricsStatus === "processing" && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs text-zinc-300">
            <span>{lyricsProgressMsg || "Sedang mentranskripsi vokal..."}</span>
            <span className="font-mono text-emerald-400">
              {lyricsProgress ?? 0}%
            </span>
          </div>
          <div className="w-full h-1.5 rounded-full bg-zinc-800 overflow-hidden">
            <div
              className="h-full bg-emerald-500 transition-all duration-300"
              style={{ width: `${lyricsProgress ?? 5}%` }}
            />
          </div>
        </div>
      )}
      {lyricsStatus === "error" && (
        <p className="rounded-lg bg-red-950/60 border border-red-800 p-2 text-xs text-red-300">
          {lyricsMsg}
        </p>
      )}
      {lyricsStatus === "ready" &&
        (lyricLines.length === 0 ? (
          <p className="text-xs text-zinc-400">
            Tidak ada lirik yang terdeteksi (mungkin lagu instrumental).
          </p>
        ) : (
          <>
            <div className="rounded-lg bg-black/40 p-4 text-center space-y-2 min-h-[110px]">
              <p className="text-sm text-zinc-600">
                {prevLine ? renderLyricWords(prevLine, false) : "\u00a0"}
              </p>
              <p className="text-xl font-semibold leading-snug">
                {curLine ? (
                  renderLyricWords(curLine, true)
                ) : (
                  <span className="text-zinc-600">♪</span>
                )}
              </p>
              <p className="text-sm text-zinc-500">
                {nextLine ? renderLyricWords(nextLine, false) : "\u00a0"}
              </p>
            </div>
            <details className="text-xs">
              <summary className="cursor-pointer text-zinc-400">
                Lihat semua lirik ({lyricLines.length} baris) • klik baris untuk
                loncat
              </summary>
              <div className="mt-2 max-h-56 overflow-y-auto space-y-1">
                {lyricLines.map((line, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => onSeekTo(Math.max(0, line.start - 0.3))}
                    className={`block w-full rounded px-2 py-1 text-left hover:bg-zinc-800 ${
                      i === lastStartedIdx && !lyricsBetween
                        ? "bg-zinc-800 text-emerald-300"
                        : "text-zinc-300"
                    }`}
                  >
                    <span className="mr-2 font-mono text-[10px] text-zinc-500">
                      {formatTime(line.start)}
                    </span>
                    {line.words
                      .map((w) => w.text)
                      .join(lyricsNoSpace ? "" : " ")}
                  </button>
                ))}
              </div>
            </details>
          </>
        ))}
    </div>
  );
});

export default KaraokeLyricsPanel;
