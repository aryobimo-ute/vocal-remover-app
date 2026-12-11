import type { BackendConfig, LanInfo } from "./types";

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
  }
}

export const MOBILE_SERVER_URL_KEY = "vr_mobile_server_url_v1";

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.__TAURI_INTERNALS__ !== "undefined"
  );
}

export function getSavedMobileServerUrl(): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(MOBILE_SERVER_URL_KEY) || "";
  } catch {
    return "";
  }
}

export function saveMobileServerUrl(url: string): void {
  if (typeof window === "undefined") return;
  try {
    const cleaned = url.trim().replace(/\/+$/, "");
    if (cleaned) {
      window.localStorage.setItem(MOBILE_SERVER_URL_KEY, cleaned);
    } else {
      window.localStorage.removeItem(MOBILE_SERVER_URL_KEY);
    }
  } catch {
    // Abaikan error storage
  }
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
      // Fallback
    }
  }

  const saved = getSavedMobileServerUrl();
  if (saved) {
    return {
      url: saved,
      token: "",
      workDir: "",
      isTauri: false,
    };
  }

  const host =
    typeof window !== "undefined" &&
    window.location.hostname &&
    window.location.hostname !== "localhost"
      ? window.location.hostname
      : "127.0.0.1";
  return {
    url: `http://${host}:8000`,
    token: "",
    workDir: "",
    isTauri: false,
  };
}

export async function getLanInfo(): Promise<LanInfo | null> {
  if (!isTauriRuntime()) return null;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<LanInfo>("get_lan_info");
  } catch {
    return null;
  }
}

export async function setLanMode(enabled: boolean): Promise<LanInfo> {
  const { invoke } = await import("@tauri-apps/api/core");
  return await invoke<LanInfo>("set_lan_mode", { enabled });
}

export async function setPreventSleep(active: boolean): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<boolean>("set_prevent_sleep", { active });
  } catch {
    return false;
  }
}

export async function allowFirewallPort(): Promise<string> {
  const { invoke } = await import("@tauri-apps/api/core");
  return await invoke<string>("allow_firewall_port");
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
