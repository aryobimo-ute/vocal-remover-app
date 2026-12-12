import type {
  KeyInfo,
  LibraryItem,
  LyricsResponse,
  MixerSettings,
  StemName,
} from "./types";

export type OfflineTrackMeta = LibraryItem & {
  saved_at: string;
  total_bytes: number;
  has_key: boolean;
  has_lyrics: boolean;
};

export type OfflineDownloadProgress = {
  jobId: string;
  completedStems: number;
  totalStems: number;
  currentStem: StemName | "metadata";
  bytesDownloaded: number;
};

type CapacitorListenerHandle = {
  remove: () => Promise<void>;
};

type CapacitorFilesystemPlugin = {
  mkdir: (opts: {
    path: string;
    directory: string;
    recursive?: boolean;
  }) => Promise<void>;
  stat: (opts: {
    path: string;
    directory: string;
  }) => Promise<{ size: number }>;
  downloadFile: (opts: {
    url: string;
    path: string;
    directory: string;
    progress?: boolean;
    recursive?: boolean;
  }) => Promise<{ path?: string }>;
  addListener?: (
    eventName: "progress",
    listenerFunc: (progress: {
      url: string;
      bytes: number;
      contentLength: number;
    }) => void,
  ) => Promise<CapacitorListenerHandle>;
  readFile: (opts: {
    path: string;
    directory: string;
    encoding?: string;
  }) => Promise<{ data: string | Blob }>;
  getUri: (opts: { path: string; directory: string }) => Promise<{ uri: string }>;
  rmdir: (opts: { path: string; directory: string; recursive?: boolean }) => Promise<void>;
};

type CapacitorGlobal = {
  isNativePlatform?: () => boolean;
  convertFileSrc?: (uri: string) => string;
  Plugins?: {
    Filesystem?: CapacitorFilesystemPlugin;
  };
};

const OFFLINE_INDEX_KEY = "vr_offline_library_index_v1";
const OFFLINE_KEY_PREFIX = "vr_offline_key_v1_";
const OFFLINE_LYRICS_PREFIX = "vr_offline_lyrics_v1_";
const IDB_NAME = "vr_offline_stems_v1";
const IDB_STORE = "stems";
const DATA_DIR = "DATA";

function getCapacitor(): CapacitorGlobal | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { Capacitor?: CapacitorGlobal };
  return w.Capacitor ?? null;
}

function getCapacitorFs(): CapacitorFilesystemPlugin | null {
  const cap = getCapacitor();
  if (!cap?.isNativePlatform?.()) return null;
  return cap.Plugins?.Filesystem ?? null;
}

export function isNativeOfflineStorage(): boolean {
  return Boolean(getCapacitorFs());
}

function safeSegment(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function stemRelPath(jobId: string, stem: StemName): string {
  return `offline_library/${safeSegment(jobId)}/${safeSegment(stem)}.wav`;
}

function dirRelPath(jobId: string): string {
  return `offline_library/${safeSegment(jobId)}`;
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const clean = base64.includes(",") ? base64.split(",")[1] : base64;
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function openIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB tidak tersedia."));
      return;
    }
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("Gagal membuka IndexedDB."));
  });
}

async function idbPut(key: string, value: ArrayBuffer): Promise<void> {
  const db = await openIdb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("Gagal menyimpan ke IndexedDB."));
    });
  } finally {
    db.close();
  }
}

async function idbGet(key: string): Promise<ArrayBuffer | null> {
  const db = await openIdb();
  try {
    return await new Promise<ArrayBuffer | null>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve((req.result as ArrayBuffer | undefined) ?? null);
      req.onerror = () => reject(req.error || new Error("Gagal membaca dari IndexedDB."));
    });
  } finally {
    db.close();
  }
}

async function idbDeletePrefix(prefix: string): Promise<void> {
  const db = await openIdb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      const store = tx.objectStore(IDB_STORE);
      const req = store.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        if (typeof cursor.key === "string" && cursor.key.startsWith(prefix)) {
          cursor.delete();
        }
        cursor.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("Gagal menghapus cache IndexedDB."));
    });
  } finally {
    db.close();
  }
}

function writeOfflineIndex(items: OfflineTrackMeta[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(OFFLINE_INDEX_KEY, JSON.stringify(items));
  } catch {
    // Abaikan error quota
  }
}

export function getOfflineIndex(): OfflineTrackMeta[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(OFFLINE_INDEX_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as OfflineTrackMeta[]) : [];
  } catch {
    return [];
  }
}

export function getOfflineTrackMeta(jobId: string): OfflineTrackMeta | null {
  return getOfflineIndex().find((x) => x.job_id === jobId) ?? null;
}

export function isTrackOffline(jobId: string): boolean {
  return Boolean(getOfflineTrackMeta(jobId));
}

export function getTotalOfflineBytes(): number {
  return getOfflineIndex().reduce((acc, item) => acc + (item.total_bytes || 0), 0);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(2)} GB`;
  }
  return `${mb.toFixed(1)} MB`;
}

export async function loadOfflineStemBuffer(
  jobId: string,
  stem: StemName,
): Promise<ArrayBuffer> {
  const fs = getCapacitorFs();
  if (fs) {
    const path = stemRelPath(jobId, stem);
    const cap = getCapacitor();
    if (cap?.convertFileSrc) {
      try {
        const { uri } = await fs.getUri({ path, directory: DATA_DIR });
        const src = cap.convertFileSrc(uri);
        const res = await fetch(src);
        if (res.ok) {
          return await res.arrayBuffer();
        }
      } catch {
        // Fallback ke readFile
      }
    }
    const read = await fs.readFile({ path, directory: DATA_DIR });
    if (typeof read.data === "string") {
      return base64ToArrayBuffer(read.data);
    }
    return await read.data.arrayBuffer();
  }

  const buf = await idbGet(`${jobId}/${stem}`);
  if (!buf) {
    throw new Error(`File offline stem '${stem}' tidak ditemukan.`);
  }
  return buf;
}

export function loadOfflineKey(jobId: string): KeyInfo | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(`${OFFLINE_KEY_PREFIX}${jobId}`);
    return raw ? (JSON.parse(raw) as KeyInfo) : null;
  } catch {
    return null;
  }
}

export function loadOfflineLyrics(jobId: string): LyricsResponse | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(`${OFFLINE_LYRICS_PREFIX}${jobId}`);
    return raw ? (JSON.parse(raw) as LyricsResponse) : null;
  } catch {
    return null;
  }
}

export function updateOfflineTrackMeta(
  jobId: string,
  patch: {
    title?: string;
    detected_bpm?: number;
    beat_offset_sec?: number;
    mixer_settings?: MixerSettings | null;
  },
): void {
  const items = getOfflineIndex();
  const idx = items.findIndex((x) => x.job_id === jobId);
  if (idx < 0) return;
  const cur = items[idx];
  items[idx] = {
    ...cur,
    title: patch.title !== undefined ? patch.title : cur.title,
    detected_bpm:
      patch.detected_bpm !== undefined ? patch.detected_bpm : cur.detected_bpm,
    beat_offset_sec:
      patch.beat_offset_sec !== undefined
        ? patch.beat_offset_sec
        : cur.beat_offset_sec,
    mixer_settings:
      patch.mixer_settings !== undefined
        ? patch.mixer_settings
        : cur.mixer_settings,
  };
  writeOfflineIndex(items);
}

export async function removeOfflineTrack(jobId: string): Promise<void> {
  const next = getOfflineIndex().filter((x) => x.job_id !== jobId);
  writeOfflineIndex(next);

  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(`${OFFLINE_KEY_PREFIX}${jobId}`);
      window.localStorage.removeItem(`${OFFLINE_LYRICS_PREFIX}${jobId}`);
    } catch {
      // Abaikan
    }
  }

  const fs = getCapacitorFs();
  if (fs) {
    try {
      await fs.rmdir({
        path: dirRelPath(jobId),
        directory: DATA_DIR,
        recursive: true,
      });
    } catch {
      // Folder mungkin sudah tidak ada
    }
  } else {
    await idbDeletePrefix(`${jobId}/`).catch(() => {});
  }
}

async function ensureNativeDir(
  fs: CapacitorFilesystemPlugin,
  jobId: string,
): Promise<void> {
  try {
    await fs.mkdir({
      path: dirRelPath(jobId),
      directory: DATA_DIR,
      recursive: true,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!/exist/i.test(msg)) {
      throw err;
    }
  }
}

export async function downloadTrackOffline(
  apiUrl: string,
  item: LibraryItem,
  onProgress?: (p: OfflineDownloadProgress) => void,
): Promise<OfflineTrackMeta> {
  const stems = item.stems;
  let completedStems = 0;
  let bytesDownloaded = 0;
  const fs = getCapacitorFs();
  let progressHandle: CapacitorListenerHandle | null = null;
  let activeStem: StemName = stems[0] ?? "drums";
  let activeStemUrl = "";

  try {
    if (fs) {
      await ensureNativeDir(fs, item.job_id);
      if (fs.addListener) {
        try {
          progressHandle = await Promise.resolve(
            fs.addListener("progress", (ev) => {
              if (activeStemUrl && ev.url === activeStemUrl) {
                onProgress?.({
                  jobId: item.job_id,
                  completedStems,
                  totalStems: stems.length,
                  currentStem: activeStem,
                  bytesDownloaded: bytesDownloaded + (ev.bytes || 0),
                });
              }
            }),
          );
        } catch {
          progressHandle = null;
        }
      }

      // Unduh berurutan satu per satu langsung via native HTTP -> disk (tanpa RAM/Base64 bridge)
      for (const stem of stems) {
        activeStem = stem;
        activeStemUrl = `${apiUrl}/stem/${item.job_id}/${stem}`;
        onProgress?.({
          jobId: item.job_id,
          completedStems,
          totalStems: stems.length,
          currentStem: stem,
          bytesDownloaded,
        });

        const targetPath = stemRelPath(item.job_id, stem);
        await fs.downloadFile({
          url: activeStemUrl,
          path: targetPath,
          directory: DATA_DIR,
          progress: true,
          recursive: true,
        });

        try {
          const info = await fs.stat({ path: targetPath, directory: DATA_DIR });
          bytesDownloaded += info.size || 0;
        } catch {
          // Abaikan jika stat gagal
        }

        completedStems += 1;
        onProgress?.({
          jobId: item.job_id,
          completedStems,
          totalStems: stems.length,
          currentStem: stem,
          bytesDownloaded,
        });
      }
    } else {
      // Fallback Web / Browser: unduh berurutan satu per satu agar hemat memori
      for (const stem of stems) {
        onProgress?.({
          jobId: item.job_id,
          completedStems,
          totalStems: stems.length,
          currentStem: stem,
          bytesDownloaded,
        });
        const res = await fetch(`${apiUrl}/stem/${item.job_id}/${stem}`);
        if (!res.ok) {
          throw new Error(`Gagal mengunduh stem '${stem}' (status ${res.status})`);
        }
        const buf = await res.arrayBuffer();
        await idbPut(`${item.job_id}/${stem}`, buf);
        bytesDownloaded += buf.byteLength;
        completedStems += 1;
        onProgress?.({
          jobId: item.job_id,
          completedStems,
          totalStems: stems.length,
          currentStem: stem,
          bytesDownloaded,
        });
      }
    }

    onProgress?.({
      jobId: item.job_id,
      completedStems,
      totalStems: stems.length,
      currentStem: "metadata",
      bytesDownloaded,
    });

    let hasKey = false;
    try {
      const keyRes = await fetch(`${apiUrl}/stem-library/${item.job_id}/key`);
      if (keyRes.ok) {
        const keyData: { key?: KeyInfo | null } = await keyRes.json();
        if (keyData.key && typeof window !== "undefined") {
          window.localStorage.setItem(
            `${OFFLINE_KEY_PREFIX}${item.job_id}`,
            JSON.stringify(keyData.key),
          );
          hasKey = true;
        }
      }
    } catch {
      // Key opsional
    }

    let hasLyrics = false;
    try {
      const lyrRes = await fetch(`${apiUrl}/stem-library/${item.job_id}/lyrics`);
      if (lyrRes.ok) {
        const lyrData: LyricsResponse = await lyrRes.json();
        if (
          lyrData.status === "ready" &&
          Array.isArray(lyrData.lines) &&
          typeof window !== "undefined"
        ) {
          window.localStorage.setItem(
            `${OFFLINE_LYRICS_PREFIX}${item.job_id}`,
            JSON.stringify(lyrData),
          );
          hasLyrics = true;
        }
      }
    } catch {
      // Lirik opsional
    }

    const meta: OfflineTrackMeta = {
      ...item,
      saved_at: new Date().toISOString(),
      total_bytes: bytesDownloaded,
      has_key: hasKey,
      has_lyrics: hasLyrics,
    };

    const existing = getOfflineIndex().filter((x) => x.job_id !== item.job_id);
    writeOfflineIndex([meta, ...existing]);
    return meta;
  } catch (err) {
    await removeOfflineTrack(item.job_id).catch(() => {});
    throw err;
  } finally {
    if (progressHandle?.remove) {
      await Promise.resolve(progressHandle.remove()).catch(() => {});
    }
  }
}
