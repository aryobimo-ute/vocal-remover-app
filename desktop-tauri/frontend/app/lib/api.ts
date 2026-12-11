import type {
  HardwareInfo,
  JobStatusResponse,
  LyricsResponse,
} from "./types";

export async function fetchHealth(
  apiUrl: string,
  timeoutMs = 3500,
): Promise<{
  status: string;
  work_dir: string;
  active_jobs?: number;
  hardware: HardwareInfo;
} | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${apiUrl}/health`, {
      cache: "no-store",
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function cancelJobRequest(
  apiUrl: string,
  jobId: string,
): Promise<boolean> {
  try {
    const res = await fetch(`${apiUrl}/jobs/${jobId}/cancel`, {
      method: "POST",
    });
    return res.ok;
  } catch {
    return false;
  }
}

export function subscribeJobEvents(
  apiUrl: string,
  jobId: string,
  onUpdate: (data: JobStatusResponse) => void,
  onStreamError?: () => void,
): () => void {
  let closed = false;
  let fallbackTimer: ReturnType<typeof setInterval> | null = null;
  const es = new EventSource(`${apiUrl}/events/${jobId}`);

  const stopAll = () => {
    if (closed) return;
    closed = true;
    es.close();
    if (fallbackTimer) {
      clearInterval(fallbackTimer);
      fallbackTimer = null;
    }
  };

  const handlePayload = (raw: string) => {
    try {
      const data = JSON.parse(raw) as JobStatusResponse;
      onUpdate(data);
      if (
        data.status === "completed" ||
        data.status === "failed" ||
        data.status === "cancelled"
      ) {
        stopAll();
      }
    } catch {
      // Abaikan chunk malformed
    }
  };

  es.addEventListener("progress", (e) => {
    handlePayload((e as MessageEvent).data);
  });

  es.onmessage = (e) => {
    handlePayload(e.data);
  };

  es.onerror = () => {
    if (closed) return;
    es.close();
    onStreamError?.();
    if (!fallbackTimer) {
      fallbackTimer = setInterval(async () => {
        if (closed) return;
        try {
          const res = await fetch(`${apiUrl}/status/${jobId}`);
          if (!res.ok) return;
          const data: JobStatusResponse = await res.json();
          onUpdate(data);
          if (
            data.status === "completed" ||
            data.status === "failed" ||
            data.status === "cancelled"
          ) {
            stopAll();
          }
        } catch {
          // Abaikan error sesaat
        }
      }, 1500);
    }
  };

  return stopAll;
}

export function subscribeLyricsEvents(
  apiUrl: string,
  jobId: string,
  onUpdate: (data: LyricsResponse) => void,
): () => void {
  let closed = false;
  let fallbackTimer: ReturnType<typeof setInterval> | null = null;
  const es = new EventSource(`${apiUrl}/stem-library/${jobId}/lyrics/events`);

  const stopAll = () => {
    if (closed) return;
    closed = true;
    es.close();
    if (fallbackTimer) {
      clearInterval(fallbackTimer);
      fallbackTimer = null;
    }
  };

  const handlePayload = (raw: string) => {
    try {
      const data = JSON.parse(raw) as LyricsResponse;
      onUpdate(data);
      if (
        data.status === "ready" ||
        data.status === "error" ||
        data.status === "none"
      ) {
        stopAll();
      }
    } catch {
      // Abaikan
    }
  };

  es.addEventListener("lyrics", (e) => {
    handlePayload((e as MessageEvent).data);
  });

  es.onerror = () => {
    if (closed) return;
    es.close();
    if (!fallbackTimer) {
      fallbackTimer = setInterval(async () => {
        if (closed) return;
        try {
          const res = await fetch(`${apiUrl}/stem-library/${jobId}/lyrics`);
          if (!res.ok) return;
          const data: LyricsResponse = await res.json();
          onUpdate(data);
          if (
            data.status === "ready" ||
            data.status === "error" ||
            data.status === "none"
          ) {
            stopAll();
          }
        } catch {
          // Abaikan
        }
      }, 2500);
    }
  };

  return stopAll;
}
