import type { BackendConfig } from "./types";

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
  }
}

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.__TAURI_INTERNALS__ !== "undefined"
  );
}

export async function getBackendConfig(): Promise<BackendConfig> {
  if (isTauriRuntime()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const cfg = await invoke<{
        url: string;
        token: string;
        work_dir: string;
      }>("get_backend_config");
      return {
        url: cfg.url,
        token: cfg.token,
        workDir: cfg.work_dir,
        isTauri: true,
      };
    } catch {
      // Fallback ke localhost default jika invoke gagal
    }
  }
  const host =
    typeof window !== "undefined" ? window.location.hostname || "127.0.0.1" : "127.0.0.1";
  return {
    url: `http://${host}:8000`,
    token: "",
    workDir: "",
    isTauri: false,
  };
}

export async function openOutputFolder(jobId?: string): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("open_output_folder", { jobId: jobId ?? null });
    return true;
  } catch {
    return false;
  }
}

export async function subscribeTauriFileDrop(
  onHover: (hovering: boolean) => void,
  onDropPaths: (paths: string[]) => void,
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  try {
    const { getCurrentWebview } = await import("@tauri-apps/api/webview");
    const unlisten = await getCurrentWebview().onDragDropEvent((event) => {
      if (event.payload.type === "over" || event.payload.type === "enter") {
        onHover(true);
      } else if (event.payload.type === "leave") {
        onHover(false);
      } else if (event.payload.type === "drop") {
        onHover(false);
        if (Array.isArray(event.payload.paths) && event.payload.paths.length > 0) {
          onDropPaths(event.payload.paths);
        }
      }
    });
    return unlisten;
  } catch {
    return () => {};
  }
}
