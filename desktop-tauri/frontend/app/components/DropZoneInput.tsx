"use client";

import { useEffect, useState } from "react";
import { subscribeTauriFileDrop } from "../lib/tauri";

const SUPPORTED_EXTS = new Set([
  ".mp3",
  ".wav",
  ".m4a",
  ".flac",
  ".ogg",
  ".mp4",
  ".mkv",
  ".mov",
  ".webm",
]);

function getExt(name: string): string {
  const idx = name.lastIndexOf(".");
  return idx >= 0 ? name.slice(idx).toLowerCase() : "";
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

export type SelectedLocalMedia = {
  file: File | null;
  localPath: string | null;
  displayName: string;
};

export default function DropZoneInput({
  inputKey,
  isActive = true,
  selected,
  onSelect,
  onInvalidFile,
}: {
  inputKey: string;
  isActive?: boolean;
  selected: SelectedLocalMedia;
  onSelect: (media: SelectedLocalMedia) => void;
  onInvalidFile?: (msg: string) => void;
}) {
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (!isActive) return;
    let active = true;
    let unlisten: (() => void) | undefined;

    subscribeTauriFileDrop(
      (hovering) => {
        if (active) setDragging(hovering);
      },
      (paths) => {
        if (!active || paths.length === 0) return;
        const first = paths[0];
        const ext = getExt(first);
        if (!SUPPORTED_EXTS.has(ext)) {
          onInvalidFile?.(
            `Format "${ext || "tidak dikenal"}" tidak didukung. Gunakan MP3, WAV, M4A, FLAC, OGG, MP4, MKV, MOV, atau WEBM.`,
          );
          return;
        }
        onSelect({
          file: null,
          localPath: first,
          displayName: baseName(first),
        });
      },
    ).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });

    return () => {
      active = false;
      unlisten?.();
    };
  }, [isActive, onSelect, onInvalidFile]);

  function handleHtmlDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    e.stopPropagation();
    setDragging(false);
    const dropped = e.dataTransfer.files?.[0];
    if (!dropped) return;
    const ext = getExt(dropped.name);
    if (!SUPPORTED_EXTS.has(ext)) {
      onInvalidFile?.(`Format "${ext || "tidak dikenal"}" tidak didukung.`);
      return;
    }
    onSelect({
      file: dropped,
      localPath: null,
      displayName: dropped.name,
    });
  }

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={handleHtmlDrop}
      className={`rounded-xl border-2 border-dashed p-4 transition ${
        dragging
          ? "border-emerald-400 bg-emerald-950/30"
          : "border-zinc-700/80 bg-zinc-950/80 hover:border-zinc-600"
      }`}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <p className="text-xs font-medium text-zinc-200">
            {selected.displayName
              ? `File siap: ${selected.displayName}`
              : "Seret & lepas file audio/video ke sini, atau pilih manual"}
          </p>
          <p className="text-[11px] text-zinc-500">
            Mendukung MP3, WAV, M4A, FLAC, OGG, MP4, MKV, MOV, WEBM
            {selected.localPath ? " • Mode jalur lokal cepat (tanpa salin memori)" : ""}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {selected.displayName && (
            <button
              type="button"
              onClick={() =>
                onSelect({ file: null, localPath: null, displayName: "" })
              }
              className="rounded-lg border border-zinc-700 px-2.5 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800"
            >
              Hapus
            </button>
          )}
          <label className="cursor-pointer rounded-lg bg-zinc-800 px-3.5 py-2 text-xs font-medium text-white hover:bg-zinc-700">
            Pilih File
            <input
              key={inputKey}
              type="file"
              accept="audio/*,video/*"
              onChange={(e) => {
                const picked = e.target.files?.[0] ?? null;
                if (picked) {
                  onSelect({
                    file: picked,
                    localPath: null,
                    displayName: picked.name,
                  });
                }
              }}
              className="hidden"
            />
          </label>
        </div>
      </div>
    </div>
  );
}
