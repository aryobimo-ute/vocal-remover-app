"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { cancelJobRequest, subscribeJobEvents } from "../lib/api";
import {
  downloadTrackOffline,
  formatBytes,
  getOfflineIndex,
  getTotalOfflineBytes,
  removeOfflineTrack,
  updateOfflineTrackMeta,
  type OfflineDownloadProgress,
  type OfflineTrackMeta,
} from "../lib/offlineStorage";
import { openOutputFolder } from "../lib/tauri";
import type {
  BackendConfig,
  JobStatusResponse,
  LibraryItem,
  MixerSettings,
  StemName,
} from "../lib/types";
import DropZoneInput, { type SelectedLocalMedia } from "./DropZoneInput";
import JobProgressPanel, { STEM_STAGES } from "./JobProgressPanel";
import StemMixer from "./StemMixer";

type ActiveMixerTrack = {
  jobId: string;
  title: string;
  stems: StemName[];
  bpm: number;
  beatOffsetSec: number;
  settings?: MixerSettings | null;
};

const ACTIVE_TRACK_STORAGE_KEY = "stem_mixer_active_track_v1";

function readInitialActiveTrack(): ActiveMixerTrack | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(ACTIVE_TRACK_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ActiveMixerTrack>;
    if (!parsed.jobId || !Array.isArray(parsed.stems)) return null;
    return {
      jobId: parsed.jobId,
      title: parsed.title || parsed.jobId.slice(0, 8),
      stems: parsed.stems,
      bpm: typeof parsed.bpm === "number" ? parsed.bpm : 120,
      beatOffsetSec:
        typeof parsed.beatOffsetSec === "number" ? parsed.beatOffsetSec : 0,
      settings: parsed.settings ?? null,
    };
  } catch {
    return null;
  }
}

export default function StemMixerTab({
  backend,
  isActive,
  serverConnected = true,
  onBusyTransferChange,
  onOfflineCountChange,
  onConnectionIssue,
}: {
  backend: BackendConfig;
  isActive: boolean;
  serverConnected?: boolean;
  onBusyTransferChange?: (busy: boolean) => void;
  onOfflineCountChange?: (count: number) => void;
  onConnectionIssue?: () => void;
}) {
  const [sourceType, setSourceType] = useState<"file" | "youtube">("file");
  const [media, setMedia] = useState<SelectedLocalMedia>({
    file: null,
    localPath: null,
    displayName: "",
  });
  const [youtubeUrl, setYoutubeUrl] = useState("");
  const [error, setError] = useState<string | null>(null);

  const [jobId, setJobId] = useState<string | null>(null);
  const [jobData, setJobData] = useState<JobStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  const [library, setLibrary] = useState<LibraryItem[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [loadingLibrary, setLoadingLibrary] = useState(false);
  const [libraryLoaded, setLibraryLoaded] = useState(false);
  const [editingJobId, setEditingJobId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [savingTitleId, setSavingTitleId] = useState<string | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(
    null,
  );
  const [deletingJobId, setDeletingJobId] = useState<string | null>(null);
  const [offlineMap, setOfflineMap] = useState<Record<string, OfflineTrackMeta>>(
    {},
  );
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [downloadProgress, setDownloadProgress] =
    useState<OfflineDownloadProgress | null>(null);
  const [offlineError, setOfflineError] = useState<string | null>(null);

  const [activeTrack, setActiveTrack] = useState<ActiveMixerTrack | null>(
    readInitialActiveTrack,
  );
  const [mixerLoading, setMixerLoading] = useState(false);
  const activeTrackRef = useRef<ActiveMixerTrack | null>(activeTrack);
  const pendingTitleRef = useRef<string>("");
  const mixerSectionRef = useRef<HTMLDivElement | null>(null);
  const prevServerConnectedRef = useRef<boolean>(serverConnected);
  const shouldScrollToMixerRef = useRef<boolean>(false);

  const syncOfflineState = useCallback(() => {
    const items = getOfflineIndex();
    const map: Record<string, OfflineTrackMeta> = {};
    for (const it of items) {
      map[it.job_id] = it;
    }
    setOfflineMap(map);
    onOfflineCountChange?.(items.length);
    return items;
  }, [onOfflineCountChange]);

  const mergeWithOfflineLibrary = useCallback(
    (onlineItems: LibraryItem[] | null) => {
      const offlineItems = syncOfflineState();
      if (!onlineItems) {
        return offlineItems;
      }
      const onlineIds = new Set(onlineItems.map((x) => x.job_id));
      const offlineOnly = offlineItems.filter((x) => !onlineIds.has(x.job_id));
      return [...onlineItems, ...offlineOnly];
    },
    [syncOfflineState],
  );

  useEffect(() => {
    activeTrackRef.current = activeTrack;
  }, [activeTrack]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      const initialOffline = syncOfflineState();
      setLibrary((prev) => (prev.length === 0 ? initialOffline : prev));
    });

    fetch(`${backend.url}/stem-library`)
      .then((res) => {
        if (!res.ok) {
          if (active) onConnectionIssue?.();
          return null;
        }
        return res.json();
      })
      .then((data: { items?: LibraryItem[] } | null) => {
        if (!active || !data || !Array.isArray(data.items)) return;
        const items = mergeWithOfflineLibrary(data.items);
        setLibrary(items);

        const currentActive = activeTrackRef.current;
        if (currentActive) {
          const match = items.find((x) => x.job_id === currentActive.jobId);
          if (match) {
            setActiveTrack({
              ...currentActive,
              title: match.title,
              stems: match.stems,
              bpm: match.detected_bpm ?? currentActive.bpm,
              beatOffsetSec:
                typeof match.beat_offset_sec === "number"
                  ? match.beat_offset_sec
                  : currentActive.beatOffsetSec,
              settings: match.mixer_settings ?? null,
            });
          }
        }
      })
      .catch(() => {
        if (active) {
          setLibrary(mergeWithOfflineLibrary(null));
          onConnectionIssue?.();
        }
      })
      .finally(() => {
        if (active) setLibraryLoaded(true);
      });

    return () => {
      active = false;
    };
  }, [backend.url, mergeWithOfflineLibrary, syncOfflineState, onConnectionIssue]);

  const handleRefreshLibrary = useCallback(async () => {
    setLoadingLibrary(true);
    try {
      const res = await fetch(`${backend.url}/stem-library`);
      if (!res.ok) {
        setLibrary(mergeWithOfflineLibrary(null));
        onConnectionIssue?.();
        return;
      }
      const data: { items?: LibraryItem[] } = await res.json();
      const items = mergeWithOfflineLibrary(
        Array.isArray(data.items) ? data.items : [],
      );
      setLibrary(items);

      const currentActive = activeTrackRef.current;
      if (currentActive) {
        const match = items.find((x) => x.job_id === currentActive.jobId);
        if (match) {
          setActiveTrack({
            ...currentActive,
            title: match.title,
            stems: match.stems,
            bpm: match.detected_bpm ?? currentActive.bpm,
            beatOffsetSec:
              typeof match.beat_offset_sec === "number"
                ? match.beat_offset_sec
                : currentActive.beatOffsetSec,
            settings: match.mixer_settings ?? null,
          });
        }
      }
    } catch {
      setLibrary(mergeWithOfflineLibrary(null));
      onConnectionIssue?.();
    } finally {
      setLoadingLibrary(false);
    }
  }, [backend.url, mergeWithOfflineLibrary, onConnectionIssue]);

  // Sinkronkan daftar library secara serempak saat status koneksi global berubah
  useEffect(() => {
    const prev = prevServerConnectedRef.current;
    if (prev === serverConnected) return;
    prevServerConnectedRef.current = serverConnected;

    if (!serverConnected) {
      void Promise.resolve().then(() => {
        setLibrary(mergeWithOfflineLibrary(null));
      });
    } else {
      void Promise.resolve().then(() => handleRefreshLibrary());
    }
  }, [serverConnected, mergeWithOfflineLibrary, handleRefreshLibrary]);

  useEffect(() => {
    try {
      if (activeTrack) {
        window.sessionStorage.setItem(
          ACTIVE_TRACK_STORAGE_KEY,
          JSON.stringify(activeTrack),
        );
      } else {
        window.sessionStorage.removeItem(ACTIVE_TRACK_STORAGE_KEY);
      }
    } catch {
      // Abaikan
    }
  }, [activeTrack]);

  // SSE stream untuk progres pemisahan 6 stem
  useEffect(() => {
    if (!jobId) return;
    return subscribeJobEvents(backend.url, jobId, (data) => {
      setJobData(data);
      if (
        data.status === "completed" ||
        data.status === "failed" ||
        data.status === "cancelled"
      ) {
        setLoading(false);
        setCancelling(false);
        if (data.status === "failed") {
          setError(data.error || "Pemisahan stem gagal.");
        }
        if (
          data.status === "completed" &&
          Array.isArray(data.stems) &&
          data.stems.length > 0
        ) {
          const bpmVal = data.detected_bpm ?? 120;
          const offsetVal =
            typeof data.beat_offset_sec === "number" ? data.beat_offset_sec : 0;
          const label = pendingTitleRef.current || `Track ${jobId.slice(0, 8)}`;
          const newEntry: LibraryItem = {
            job_id: jobId,
            title: label,
            stems: data.stems,
            detected_bpm: bpmVal,
            beat_offset_sec: offsetVal,
            created_at: new Date().toISOString().slice(0, 19).replace("T", " "),
          };
          setActiveTrack({
            jobId,
            title: label,
            stems: data.stems,
            bpm: bpmVal,
            beatOffsetSec: offsetVal,
            settings: null,
          });
          setLibrary((prev) => [
            newEntry,
            ...prev.filter((x) => x.job_id !== jobId),
          ]);
        }
      }
    });
  }, [jobId, backend.url]);

  const handlePersistSyncToLibrary = useCallback(
    async (targetJobId: string, nextBpm: number, nextBeatOffsetSec: number) => {
      updateOfflineTrackMeta(targetJobId, {
        detected_bpm: nextBpm,
        beat_offset_sec: nextBeatOffsetSec,
      });
      syncOfflineState();
      setLibrary((prev) =>
        prev.map((x) =>
          x.job_id === targetJobId
            ? {
                ...x,
                detected_bpm: nextBpm,
                beat_offset_sec: nextBeatOffsetSec,
              }
            : x,
        ),
      );

      if (!serverConnected) return;

      try {
        const res = await fetch(`${backend.url}/stem-library/${targetJobId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            detected_bpm: nextBpm,
            beat_offset_sec: nextBeatOffsetSec,
          }),
        });
        if (!res.ok) return;
        const data: { item?: LibraryItem } = await res.json();
        const savedOffset =
          typeof data.item?.beat_offset_sec === "number"
            ? data.item.beat_offset_sec
            : nextBeatOffsetSec;
        const savedBpm = data.item?.detected_bpm ?? nextBpm;

        updateOfflineTrackMeta(targetJobId, {
          detected_bpm: savedBpm,
          beat_offset_sec: savedOffset,
        });
        setLibrary((prev) =>
          prev.map((x) =>
            x.job_id === targetJobId
              ? {
                  ...x,
                  detected_bpm: savedBpm,
                  beat_offset_sec: savedOffset,
                }
              : x,
          ),
        );

        const currentActive = activeTrackRef.current;
        if (currentActive && currentActive.jobId === targetJobId) {
          const updatedActive: ActiveMixerTrack = {
            ...currentActive,
            bpm: savedBpm,
            beatOffsetSec: savedOffset,
          };
          activeTrackRef.current = updatedActive;
          try {
            window.sessionStorage.setItem(
              ACTIVE_TRACK_STORAGE_KEY,
              JSON.stringify(updatedActive),
            );
          } catch {
            // Abaikan
          }
        }
      } catch {
        // Abaikan
      }
    },
    [backend.url, serverConnected, syncOfflineState],
  );

  const handlePersistSettingsToLibrary = useCallback(
    async (targetJobId: string, settings: MixerSettings) => {
      updateOfflineTrackMeta(targetJobId, { mixer_settings: settings });
      syncOfflineState();
      setLibrary((prev) =>
        prev.map((x) =>
          x.job_id === targetJobId ? { ...x, mixer_settings: settings } : x,
        ),
      );
      const currentActive = activeTrackRef.current;
      if (currentActive && currentActive.jobId === targetJobId) {
        activeTrackRef.current = { ...currentActive, settings };
      }
      if (!serverConnected) return;
      try {
        await fetch(`${backend.url}/stem-library/${targetJobId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mixer_settings: settings }),
        });
      } catch {
        // Abaikan
      }
    },
    [backend.url, serverConnected, syncOfflineState],
  );

  const handleDownloadOffline = useCallback(
    async (item: LibraryItem) => {
      if (downloadingId) return;
      setOfflineError(null);
      setDownloadingId(item.job_id);
      setDownloadProgress({
        jobId: item.job_id,
        completedStems: 0,
        totalStems: item.stems.length,
        currentStem: item.stems[0] ?? "metadata",
        bytesDownloaded: 0,
      });
      onBusyTransferChange?.(true);
      try {
        await downloadTrackOffline(backend.url, item, (prog) => {
          setDownloadProgress(prog);
        });
        syncOfflineState();
      } catch (err) {
        setOfflineError(
          err instanceof Error
            ? err.message
            : "Gagal mengunduh lagu ke penyimpanan offline.",
        );
      } finally {
        setDownloadingId(null);
        setDownloadProgress(null);
        onBusyTransferChange?.(false);
      }
    },
    [backend.url, downloadingId, onBusyTransferChange, syncOfflineState],
  );

  const handleRemoveOffline = useCallback(
    async (targetJobId: string) => {
      setOfflineError(null);
      await removeOfflineTrack(targetJobId);
      const remainingOffline = syncOfflineState();
      if (!serverConnected) {
        setLibrary(remainingOffline);
        if (activeTrackRef.current?.jobId === targetJobId) {
          setActiveTrack(null);
        }
      }
    },
    [serverConnected, syncOfflineState],
  );

  async function handleSeparate(e: React.FormEvent) {
    e.preventDefault();
    if (sourceType === "file" && !media.file && !media.localPath) return;
    if (sourceType === "youtube" && !youtubeUrl.trim()) return;

    setLoading(true);
    setCancelling(false);
    setError(null);
    setJobData(null);
    setJobId(null);

    pendingTitleRef.current =
      sourceType === "file"
        ? media.displayName || "Track Lokal"
        : youtubeUrl.trim();

    try {
      let res: Response;
      if (sourceType === "file" && media.localPath) {
        res = await fetch(`${backend.url}/separate-stems-local`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(backend.token ? { "X-Sidecar-Token": backend.token } : {}),
          },
          body: JSON.stringify({ local_path: media.localPath }),
        });
      } else {
        const formData = new FormData();
        if (sourceType === "file" && media.file) {
          formData.append("file", media.file);
        } else {
          formData.append("youtube_url", youtubeUrl.trim());
        }
        res = await fetch(`${backend.url}/separate-stems`, {
          method: "POST",
          body: formData,
        });
      }

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.detail || "Gagal memulai pemisahan stem.");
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

  function handleSelectFromLibrary(item: LibraryItem) {
    if (activeTrackRef.current?.jobId === item.job_id) {
      mixerSectionRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
      return;
    }
    shouldScrollToMixerRef.current = true;
    setMixerLoading(true);
    onBusyTransferChange?.(true);
    setActiveTrack({
      jobId: item.job_id,
      title: item.title,
      stems: item.stems,
      bpm: item.detected_bpm ?? 120,
      beatOffsetSec:
        typeof item.beat_offset_sec === "number" ? item.beat_offset_sec : 0,
      settings: item.mixer_settings ?? null,
    });
  }

  useEffect(() => {
    if (!activeTrack?.jobId || !libraryLoaded || !shouldScrollToMixerRef.current) {
      return;
    }
    shouldScrollToMixerRef.current = false;
    const t = window.setTimeout(() => {
      mixerSectionRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    }, 80);
    return () => window.clearTimeout(t);
  }, [activeTrack?.jobId, libraryLoaded]);

  function handleStartRename(item: LibraryItem) {
    setConfirmingDeleteId(null);
    setEditingJobId(item.job_id);
    setEditingTitle(item.title);
  }

  function handleCancelRename() {
    setEditingJobId(null);
    setEditingTitle("");
  }

  async function handleSaveRename(targetJobId: string) {
    const trimmed = editingTitle.trim();
    if (!trimmed) return;
    setSavingTitleId(targetJobId);
    try {
      const res = await fetch(`${backend.url}/stem-library/${targetJobId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: trimmed }),
      });
      if (!res.ok) return;
      const data: { item?: LibraryItem } = await res.json();
      const finalTitle = data.item?.title ?? trimmed;

      setLibrary((prev) =>
        prev.map((x) =>
          x.job_id === targetJobId ? { ...x, title: finalTitle } : x,
        ),
      );
      const currentActive = activeTrackRef.current;
      if (currentActive && currentActive.jobId === targetJobId) {
        setActiveTrack({ ...currentActive, title: finalTitle });
      }
      setEditingJobId(null);
      setEditingTitle("");
    } finally {
      setSavingTitleId(null);
    }
  }

  async function handleDeleteFromLibrary(targetJobId: string) {
    setDeletingJobId(targetJobId);
    try {
      const res = await fetch(`${backend.url}/stem-library/${targetJobId}`, {
        method: "DELETE",
      });
      if (res.ok) {
        setLibrary((prev) => prev.filter((x) => x.job_id !== targetJobId));
        if (editingJobId === targetJobId) handleCancelRename();
        if (activeTrackRef.current?.jobId === targetJobId) setActiveTrack(null);
        setConfirmingDeleteId(null);
      }
    } finally {
      setDeletingJobId(null);
    }
  }

  const filteredLibrary = library.filter((item) =>
    item.title.toLowerCase().includes(searchQuery.trim().toLowerCase()),
  );
  const pct = jobData?.progress ?? (loading ? 1 : 0);
  const canSubmit =
    serverConnected &&
    !loading &&
    ((sourceType === "file" && Boolean(media.file || media.localPath)) ||
      (sourceType === "youtube" && Boolean(youtubeUrl.trim())));

  const totalOfflineBytes = getTotalOfflineBytes();
  const offlineCount = Object.keys(offlineMap).length;

  const handleMixerLoadingChange = useCallback(
    (busy: boolean) => {
      setMixerLoading(busy);
      onBusyTransferChange?.(busy);
    },
    [onBusyTransferChange],
  );

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold">
          Stem Separator &amp; Live Mixer
        </h2>
        <p className="text-sm text-zinc-400 mt-1">
          Pilih lagu dari library yang sudah dipisah, atau seret lagu baru
          untuk memisahkan 6 instrumen.
        </p>
      </div>

      {/* Library Lagu Terpisah */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-3">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-zinc-100">
              Library Lagu Terpisah ({library.length})
              {offlineCount > 0 && (
                <span className="ml-2 inline-flex items-center rounded-full border border-sky-800 bg-sky-950/60 px-2 py-0.5 text-[10px] font-mono text-sky-300">
                  {offlineCount} Offline • {formatBytes(totalOfflineBytes)}
                </span>
              )}
              {mixerLoading && (
                <span className="ml-2 inline-flex items-center gap-1 rounded-full border border-emerald-700 bg-emerald-950/60 px-2 py-0.5 text-[10px] font-mono text-emerald-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-ping" />
                  Memuat Mixer...
                </span>
              )}
            </h3>
            <p className="text-xs text-zinc-400">
              Klik lagu untuk masuk ke mixer. Simpan offline agar bisa diputar tanpa PC server.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {backend.isTauri && (
              <button
                type="button"
                onClick={() => void openOutputFolder()}
                className="rounded-lg border border-zinc-700 px-3 py-1 text-xs text-zinc-200 hover:bg-zinc-800"
              >
                Buka Folder Work
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleRefreshLibrary()}
              className="rounded-lg border border-zinc-700 px-3 py-1 text-xs text-zinc-200 hover:bg-zinc-800"
            >
              {loadingLibrary ? "Memuat..." : "Refresh Library"}
            </button>
          </div>
        </div>

        {library.length > 3 && (
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Cari judul lagu di library..."
            className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none"
          />
        )}

        {offlineError && (
          <p className="rounded-lg bg-red-950/60 border border-red-800 p-2.5 text-xs text-red-300">
            {offlineError}
          </p>
        )}

        {filteredLibrary.length === 0 ? (
          <p className="text-xs text-zinc-500 py-2">
            {library.length === 0
              ? "Belum ada lagu di library. Pisahkan lagu terlebih dahulu di bawah."
              : "Tidak ada lagu yang cocok dengan pencarian."}
          </p>
        ) : (
          <div className="divide-y divide-zinc-800/80 max-h-56 overflow-y-auto">
            {filteredLibrary.map((item) => {
              const isSelected = activeTrack?.jobId === item.job_id;
              const isEditing = editingJobId === item.job_id;
              const isSaving = savingTitleId === item.job_id;
              const isConfirmingDelete = confirmingDeleteId === item.job_id;
              const isDeleting = deletingJobId === item.job_id;
              const offlineMeta = offlineMap[item.job_id];
              const isDownloadingThis = downloadingId === item.job_id;
              const canOpenThis = serverConnected || Boolean(offlineMeta);
              const itemOffset =
                typeof item.beat_offset_sec === "number"
                  ? item.beat_offset_sec
                  : 0;

              return (
                <div
                  key={item.job_id}
                  onKeyDown={(e) => {
                    if (e.key === "Escape" && isConfirmingDelete) {
                      setConfirmingDeleteId(null);
                    }
                  }}
                  className={`py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 ${
                    isSelected ? "bg-emerald-950/20 px-2 rounded-lg" : ""
                  }`}
                >
                  <div className="w-full sm:w-auto sm:min-w-0 sm:flex-1">
                    {isEditing ? (
                      <div className="flex flex-wrap items-center gap-2 sm:pr-2">
                        <input
                          type="text"
                          value={editingTitle}
                          onChange={(e) => setEditingTitle(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void handleSaveRename(item.job_id);
                            } else if (e.key === "Escape") {
                              handleCancelRename();
                            }
                          }}
                          disabled={isSaving}
                          autoFocus
                          className="flex-1 min-w-[180px] rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-sm text-zinc-100 focus:border-emerald-500 focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => void handleSaveRename(item.job_id)}
                          disabled={isSaving || !editingTitle.trim()}
                          className="rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                        >
                          {isSaving ? "Menyimpan..." : "Simpan"}
                        </button>
                        <button
                          type="button"
                          onClick={handleCancelRename}
                          disabled={isSaving}
                          className="rounded-lg border border-zinc-700 px-2.5 py-1 text-xs text-zinc-300 hover:bg-zinc-800"
                        >
                          Batal
                        </button>
                      </div>
                    ) : (
                      <p
                        title={item.title}
                        className="text-sm font-medium text-zinc-100 break-words sm:truncate"
                      >
                        {item.title}
                      </p>
                    )}
                    <p className="text-[11px] font-mono text-zinc-400">
                      {item.detected_bpm} BPM • sync {itemOffset.toFixed(2)}s •{" "}
                      {item.stems.length} stem • {item.created_at}
                      {offlineMeta && (
                        <span className="ml-2 inline-flex items-center rounded bg-sky-950/80 border border-sky-800/80 px-1.5 py-0.5 text-[10px] text-sky-300">
                          Offline Ready ({formatBytes(offlineMeta.total_bytes)})
                        </span>
                      )}
                    </p>
                    {isDownloadingThis && downloadProgress && (
                      <p className="text-[11px] text-sky-300 mt-1 font-mono">
                        Mengunduh stem {downloadProgress.completedStems}/
                        {downloadProgress.totalStems} (
                        {downloadProgress.currentStem}) •{" "}
                        {formatBytes(downloadProgress.bytesDownloaded)}
                      </p>
                    )}
                    {isConfirmingDelete && (
                      <p className="text-xs text-red-300 mt-1">
                        Hapus lagu ini dari library beserta file stem-nya?
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto sm:shrink-0">
                    <button
                      type="button"
                      onClick={() => handleSelectFromLibrary(item)}
                      disabled={isDeleting || !canOpenThis}
                      className={`rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50 ${
                        isSelected
                          ? "bg-emerald-600 text-white"
                          : "bg-zinc-800 text-zinc-100 hover:bg-zinc-700"
                      }`}
                    >
                      {isSelected
                        ? mixerLoading
                          ? "Memuat..."
                          : "Sedang Dibuka"
                        : "Buka di Mixer"}
                    </button>
                    {!backend.isTauri && !isEditing && !isConfirmingDelete && (
                      offlineMeta ? (
                        <button
                          type="button"
                          onClick={() => void handleRemoveOffline(item.job_id)}
                          disabled={isDeleting || Boolean(downloadingId)}
                          className="rounded-lg border border-sky-800 bg-sky-950/40 px-2.5 py-1.5 text-xs text-sky-300 hover:bg-red-950/50 hover:border-red-800 hover:text-red-300 disabled:opacity-50"
                        >
                          Hapus Offline
                        </button>
                      ) : (
                        serverConnected && (
                          <button
                            type="button"
                            onClick={() => void handleDownloadOffline(item)}
                            disabled={isDeleting || Boolean(downloadingId)}
                            className="rounded-lg border border-sky-700 bg-sky-950/40 px-2.5 py-1.5 text-xs text-sky-200 hover:bg-sky-900/60 disabled:opacity-50"
                          >
                            {isDownloadingThis
                              ? `Unduh ${downloadProgress?.completedStems ?? 0}/${item.stems.length}...`
                              : "Simpan Offline"}
                          </button>
                        )
                      )
                    )}
                    {backend.isTauri && !isEditing && !isConfirmingDelete && (
                      <button
                        type="button"
                        onClick={() => void openOutputFolder(item.job_id)}
                        className="rounded-lg border border-zinc-700 px-2.5 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800"
                      >
                        Folder
                      </button>
                    )}
                    {!isEditing && !isConfirmingDelete && serverConnected && (
                      <button
                        type="button"
                        onClick={() => handleStartRename(item)}
                        disabled={isDeleting}
                        className="rounded-lg border border-zinc-700 px-2.5 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
                      >
                        Edit Nama
                      </button>
                    )}
                    {isConfirmingDelete ? (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            void handleDeleteFromLibrary(item.job_id)
                          }
                          disabled={isDeleting}
                          className="rounded-lg bg-red-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-50"
                        >
                          {isDeleting ? "Menghapus..." : "Ya, Hapus"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmingDeleteId(null)}
                          disabled={isDeleting}
                          className="rounded-lg border border-zinc-700 px-2.5 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
                        >
                          Batal
                        </button>
                      </>
                    ) : (
                      serverConnected && (
                        <button
                          type="button"
                          onClick={() => setConfirmingDeleteId(item.job_id)}
                          disabled={isDeleting}
                          className="rounded-lg border border-zinc-800 px-2.5 py-1.5 text-xs text-zinc-400 hover:border-red-800 hover:text-red-300 disabled:opacity-50"
                        >
                          Hapus
                        </button>
                      )
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Form Pisahkan Lagu Baru */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-4 space-y-4">
        <span className="block text-xs font-semibold uppercase tracking-wide text-zinc-400">
          Pisahkan Lagu Baru
        </span>

        {!serverConnected && (
          <p className="rounded-lg border border-amber-800/80 bg-amber-950/40 px-3 py-2 text-xs text-amber-200">
            Server PC tidak terhubung. Pemisahan stem baru memerlukan koneksi ke PC server, namun lagu berstatus <strong>Offline Ready</strong> di atas tetap dapat dibuka di Mixer.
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
            Link YouTube (Auto ke Musik)
          </button>
        </div>

        <form onSubmit={handleSeparate} className="space-y-3">
          {sourceType === "file" ? (
            <DropZoneInput
              inputKey="stem-file-input"
              isActive={isActive && sourceType === "file"}
              selected={media}
              onSelect={(m) => {
                setError(null);
                setMedia(m);
              }}
              onInvalidFile={setError}
            />
          ) : (
            <input
              key="stem-youtube-input"
              type="url"
              placeholder="https://www.youtube.com/watch?v=..."
              value={youtubeUrl}
              onChange={(e) => setYoutubeUrl(e.target.value)}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3.5 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none"
            />
          )}

          <button
            type="submit"
            disabled={!canSubmit}
            className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            {loading
              ? `Memproses ${pct}% (${jobData?.step || "STARTING"})...`
              : "Pisahkan Instrumen (6 Stem)"}
          </button>
        </form>

        {error && (
          <p className="rounded-lg bg-red-950/60 border border-red-800 p-3 text-sm text-red-300">
            {error}
          </p>
        )}

        {jobData && (
          <JobProgressPanel
            statusData={jobData}
            pct={pct}
            stages={STEM_STAGES}
            cancelling={cancelling}
            onCancel={handleCancel}
          />
        )}
      </div>

      {/* Mixer Aktif */}
      {activeTrack && libraryLoaded && activeTrack.stems.length > 0 && (
        <div ref={mixerSectionRef} className="space-y-2 scroll-mt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-mono text-emerald-400">
              MIXER AKTIF: {activeTrack.title}
            </span>
            {mixerLoading && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-800 bg-sky-950/60 px-2.5 py-0.5 text-[11px] font-mono text-sky-300">
                <span className="h-2 w-2 rounded-full bg-sky-400 animate-ping" />
                Menyiapkan Mixer...
              </span>
            )}
          </div>
          <StemMixer
            key={activeTrack.jobId}
            apiUrl={backend.url}
            jobId={activeTrack.jobId}
            stems={activeTrack.stems}
            serverConnected={serverConnected}
            initialBpm={activeTrack.bpm}
            initialBeatOffset={activeTrack.beatOffsetSec}
            initialSettings={activeTrack.settings ?? null}
            onSyncChange={handlePersistSyncToLibrary}
            onSettingsChange={handlePersistSettingsToLibrary}
            onLoadingStemsChange={handleMixerLoadingChange}
          />
        </div>
      )}
    </div>
  );
}
