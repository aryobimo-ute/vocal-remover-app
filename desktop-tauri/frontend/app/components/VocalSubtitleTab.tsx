"use client";

import { useEffect, useState } from "react";
import { cancelJobRequest, subscribeJobEvents } from "../lib/api";
import { openOutputFolder } from "../lib/tauri";
import type { BackendConfig, JobStatusResponse } from "../lib/types";
import DropZoneInput, { type SelectedLocalMedia } from "./DropZoneInput";
import JobProgressPanel, { VOCAL_STAGES } from "./JobProgressPanel";

export default function VocalSubtitleTab({
  backend,
  isActive,
  serverConnected = true,
}: {
  backend: BackendConfig;
  isActive: boolean;
  serverConnected?: boolean;
}) {
  const [sourceType, setSourceType] = useState<"file" | "youtube">("file");
  const [media, setMedia] = useState<SelectedLocalMedia>({
    file: null,
    localPath: null,
    displayName: "",
  });
  const [youtubeUrl, setYoutubeUrl] = useState("");
  const [outputMode, setOutputMode] = useState<"video" | "audio">("video");
  const [language, setLanguage] = useState("auto");
  const [subtitleStyle, setSubtitleStyle] = useState<
    "karaoke" | "classic" | "none"
  >("karaoke");

  const [jobId, setJobId] = useState<string | null>(null);
  const [statusData, setStatusData] = useState<JobStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!jobId) return;
    return subscribeJobEvents(backend.url, jobId, (data) => {
      setStatusData(data);
      if (
        data.status === "completed" ||
        data.status === "failed" ||
        data.status === "cancelled"
      ) {
        setLoading(false);
        setCancelling(false);
        if (data.status === "failed") {
          setError(data.error || "Proses gagal.");
        }
      }
    });
  }, [jobId, backend.url]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (sourceType === "file" && !media.file && !media.localPath) return;
    if (sourceType === "youtube" && !youtubeUrl.trim()) return;

    setLoading(true);
    setCancelling(false);
    setError(null);
    setStatusData(null);
    setJobId(null);

    try {
      let res: Response;
      if (sourceType === "file" && media.localPath) {
        res = await fetch(`${backend.url}/process-local`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(backend.token ? { "X-Sidecar-Token": backend.token } : {}),
          },
          body: JSON.stringify({
            local_path: media.localPath,
            output_mode: "auto",
            language,
            subtitle_style: subtitleStyle,
          }),
        });
      } else {
        const formData = new FormData();
        if (sourceType === "file" && media.file) {
          formData.append("file", media.file);
          formData.append("output_mode", "auto");
        } else {
          formData.append("youtube_url", youtubeUrl.trim());
          formData.append("output_mode", outputMode);
        }
        formData.append("language", language);
        formData.append("subtitle_style", subtitleStyle);

        res = await fetch(`${backend.url}/process`, {
          method: "POST",
          body: formData,
        });
      }

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.detail || "Gagal mengunggah/memproses.");
      }

      const data: { job_id: string } = await res.json();
      setJobId(data.job_id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Terjadi kesalahan.");
      setLoading(false);
    }
  }

  async function handleCancel() {
    if (!jobId) return;
    setCancelling(true);
    await cancelJobRequest(backend.url, jobId);
  }

  const result = statusData?.status === "completed" ? statusData.result : null;
  const pct = statusData?.progress ?? (loading ? 1 : 0);
  const canSubmit =
    serverConnected &&
    !loading &&
    ((sourceType === "file" && Boolean(media.file || media.localPath)) ||
      (sourceType === "youtube" && Boolean(youtubeUrl.trim())));

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-lg font-semibold">
          Vocal Remover &amp; Auto Subtitle
        </h2>
        <p className="text-sm text-zinc-400 mt-1">
          Seret file audio/video ke sini atau masukkan link YouTube untuk
          menghapus vokal dan menambahkan subtitle otomatis.
        </p>
      </div>

      {!serverConnected && (
        <p className="rounded-lg border border-amber-800/80 bg-amber-950/40 px-3 py-2 text-xs text-amber-200">
          Fitur Hapus Vokal &amp; Auto Subtitle AI membutuhkan koneksi ke PC server. Saat offline, Anda tetap dapat membuka Tab 2 (Mixer Offline) dan Tab 3 (Metronome).
        </p>
      )}

      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => setSourceType("file")}
          className={`rounded-lg px-3 py-1.5 text-xs font-medium border ${
            sourceType === "file"
              ? "bg-zinc-100 text-zinc-950 border-zinc-100"
              : "bg-zinc-950 text-zinc-300 border-zinc-700 hover:bg-zinc-800"
          }`}
        >
          File Lokal (Drag &amp; Drop)
        </button>
        <button
          type="button"
          onClick={() => setSourceType("youtube")}
          className={`rounded-lg px-3 py-1.5 text-xs font-medium border ${
            sourceType === "youtube"
              ? "bg-zinc-100 text-zinc-950 border-zinc-100"
              : "bg-zinc-950 text-zinc-300 border-zinc-700 hover:bg-zinc-800"
          }`}
        >
          Link YouTube
        </button>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4">
        {sourceType === "file" ? (
          <DropZoneInput
            inputKey="vocal-file-input"
            isActive={isActive && sourceType === "file"}
            selected={media}
            onSelect={(m) => {
              setError(null);
              setMedia(m);
            }}
            onInvalidFile={setError}
          />
        ) : (
          <div className="space-y-3">
            <input
              key="vocal-youtube-input"
              type="url"
              placeholder="https://www.youtube.com/watch?v=..."
              value={youtubeUrl}
              onChange={(e) => setYoutubeUrl(e.target.value)}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3.5 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none"
            />

            <div className="space-y-1.5">
              <span className="block text-xs text-zinc-400">
                Pilihan hasil untuk link YouTube video:
              </span>
              <div className="flex flex-wrap gap-3 text-xs">
                <label className="inline-flex items-center gap-2 cursor-pointer rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2">
                  <input
                    type="radio"
                    name="ytOutputMode"
                    value="video"
                    checked={outputMode === "video"}
                    onChange={() => setOutputMode("video")}
                    className="accent-emerald-500"
                  />
                  <span>Tetap Video (No Vocal + Subtitle .mp4)</span>
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2">
                  <input
                    type="radio"
                    name="ytOutputMode"
                    value="audio"
                    checked={outputMode === "audio"}
                    onChange={() => setOutputMode("audio")}
                    className="accent-emerald-500"
                  />
                  <span>Ke Musik / Audio Saja (.mp3)</span>
                </label>
              </div>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <label className="space-y-1">
            <span className="block text-zinc-400">Bahasa lirik</span>
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-2 text-zinc-100"
            >
              <option value="auto">Otomatis (deteksi dari vokal)</option>
              <option value="id">Indonesia</option>
              <option value="en">English</option>
              <option value="ja">日本語 (Jepang)</option>
              <option value="ko">한국어 (Korea)</option>
              <option value="zh">中文 (Mandarin)</option>
              <option value="es">Español</option>
              <option value="ar">العربية (Arab)</option>
              <option value="ms">Melayu</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="block text-zinc-400">Gaya subtitle</span>
            <select
              value={subtitleStyle}
              onChange={(e) =>
                setSubtitleStyle(
                  e.target.value as "karaoke" | "classic" | "none",
                )
              }
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-2 text-zinc-100"
            >
              <option value="karaoke">
                Karaoke (kata menyala mengikuti lagu)
              </option>
              <option value="classic">Klasik (teks putih biasa)</option>
              <option value="none">
                Video bersih tanpa subtitle tertanam (+ file .srt)
              </option>
            </select>
          </label>
        </div>

        <button
          type="submit"
          disabled={!canSubmit}
          className="w-full rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
        >
          {loading
            ? `Memproses ${pct}% (${statusData?.step || "STARTING"})...`
            : "Proses & Siapkan Output"}
        </button>
      </form>

      {statusData && (
        <JobProgressPanel
          statusData={statusData}
          pct={pct}
          stages={VOCAL_STAGES}
          cancelling={cancelling}
          onCancel={handleCancel}
        />
      )}

      {error && (
        <p className="rounded-lg bg-red-950/60 border border-red-800 p-3 text-sm text-red-300">
          {error}
        </p>
      )}

      {result && (
        <div className="rounded-xl border border-emerald-800/60 bg-emerald-950/30 p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-medium text-emerald-300">
              Selesai diproses!
            </p>
            {backend.isTauri && (
              <button
                type="button"
                onClick={() => void openOutputFolder(result.job_id)}
                className="rounded-lg border border-emerald-700 bg-emerald-950/60 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-900/60"
              >
                Buka Folder Output (Explorer)
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-3 pt-1">
            <a
              href={`${backend.url}/download/${result.job_id}/${result.download_file}`}
              download
              className="rounded-lg bg-zinc-100 px-3.5 py-2 text-xs font-semibold text-zinc-900 hover:bg-white"
            >
              Download {result.download_file}
            </a>
            {result.subtitle_file && (
              <a
                href={`${backend.url}/download/${result.job_id}/${result.subtitle_file}`}
                download
                className="rounded-lg border border-zinc-700 px-3.5 py-2 text-xs font-semibold text-zinc-200 hover:bg-zinc-800"
              >
                Download {result.subtitle_file}
              </a>
            )}
            {result.ass_file && (
              <a
                href={`${backend.url}/download/${result.job_id}/${result.ass_file}`}
                download
                className="rounded-lg border border-zinc-700 px-3.5 py-2 text-xs font-semibold text-zinc-200 hover:bg-zinc-800"
              >
                Download {result.ass_file}
              </a>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
