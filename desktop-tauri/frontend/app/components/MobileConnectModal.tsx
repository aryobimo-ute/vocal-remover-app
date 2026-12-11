"use client";

import jsQR from "jsqr";
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchHealth } from "../lib/api";
import { saveMobileServerUrl } from "../lib/tauri";

function parseQrPayload(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{")) {
    try {
      const obj = JSON.parse(trimmed) as { url?: string };
      if (obj.url && obj.url.startsWith("http")) return obj.url;
    } catch {
      return null;
    }
  }
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    return trimmed;
  }
  return null;
}

export default function MobileConnectModal({
  currentUrl,
  onClose,
  onConnected,
}: {
  currentUrl: string;
  onClose: () => void;
  onConnected: (url: string) => void;
}) {
  const [urlInput, setUrlInput] = useState(currentUrl || "http://192.168.1.");
  const [scanning, setScanning] = useState(false);
  const [testing, setTesting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);

  const releaseMedia = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  }, []);

  const stopCamera = useCallback(() => {
    releaseMedia();
    setScanning(false);
  }, [releaseMedia]);

  useEffect(() => {
    return () => releaseMedia();
  }, [releaseMedia]);

  const handleTestAndSave = useCallback(
    async (candidateUrl: string) => {
      const cleaned = candidateUrl.trim().replace(/\/+$/, "");
      if (!cleaned.startsWith("http://") && !cleaned.startsWith("https://")) {
        setErrorMsg("URL harus diawali http:// (mis. http://192.168.1.10:8000)");
        return;
      }
      setTesting(true);
      setErrorMsg(null);
      setStatusMsg("Menguji koneksi ke server laptop...");

      const health = await fetchHealth(cleaned, 4000);
      setTesting(false);
      if (!health || health.status !== "ok") {
        setStatusMsg(null);
        setErrorMsg(
          "Server tidak merespons (Disconnected / Laptop Sleep). Pastikan: (1) Mode LAN aktif di laptop, (2) HP & laptop di Wi-Fi yang sama (bukan Guest Wi-Fi / AP Isolation), (3) Port diizinkan di Windows Firewall.",
        );
        return;
      }

      saveMobileServerUrl(cleaned);
      setStatusMsg("Terhubung ke server laptop!");
      onConnected(cleaned);
      onClose();
    },
    [onClose, onConnected],
  );

  async function startCameraScan() {
    setErrorMsg(null);
    setStatusMsg(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setErrorMsg(
        "Kamera tidak tersedia di WebView ini. Gunakan input URL manual.",
      );
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
      });
      streamRef.current = stream;
      setScanning(true);

      const tick = () => {
        const video = videoRef.current;
        const canvas = canvasRef.current;
        if (!video || !canvas || !streamRef.current) return;
        if (video.readyState === video.HAVE_ENOUGH_DATA) {
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          const ctx = canvas.getContext("2d");
          if (ctx) {
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const code = jsQR(img.data, img.width, img.height);
            if (code?.data) {
              const parsed = parseQrPayload(code.data);
              if (parsed) {
                stopCamera();
                setUrlInput(parsed);
                void handleTestAndSave(parsed);
                return;
              }
            }
          }
        }
        rafRef.current = requestAnimationFrame(tick);
      };

      setTimeout(() => {
        if (videoRef.current && streamRef.current) {
          videoRef.current.srcObject = streamRef.current;
          void videoRef.current.play();
          rafRef.current = requestAnimationFrame(tick);
        }
      }, 100);
    } catch {
      setErrorMsg(
        "Izin kamera ditolak atau tidak tersedia. Masukkan URL IP laptop secara manual.",
      );
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
      <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900 p-5 space-y-4 shadow-2xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
          <div>
            <h3 className="text-base font-semibold text-zinc-100">
              Hubungkan ke Server Laptop
            </h3>
            <p className="text-xs text-zinc-400">
              Scan QR Code dari layar laptop atau masukkan IP LAN manual.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-zinc-700 px-2.5 py-1 text-xs text-zinc-300 hover:bg-zinc-800"
          >
            Tutup
          </button>
        </div>

        <div className="space-y-2">
          {!scanning ? (
            <button
              type="button"
              onClick={() => void startCameraScan()}
              className="w-full rounded-xl border border-emerald-700 bg-emerald-950/40 px-4 py-3 text-sm font-medium text-emerald-300 hover:bg-emerald-900/40"
            >
              Scan QR Code dari Layar Laptop
            </button>
          ) : (
            <div className="space-y-2">
              <div className="relative overflow-hidden rounded-xl border border-emerald-500 bg-black">
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  className="w-full max-h-60 object-cover"
                />
                <canvas ref={canvasRef} className="hidden" />
              </div>
              <button
                type="button"
                onClick={stopCamera}
                className="w-full rounded-lg border border-zinc-700 py-2 text-xs text-zinc-300 hover:bg-zinc-800"
              >
                Hentikan Kamera
              </button>
            </div>
          )}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleTestAndSave(urlInput);
          }}
          className="space-y-2 border-t border-zinc-800 pt-3"
        >
          <label className="block text-xs text-zinc-400">
            Atau masukkan URL Server Laptop secara manual:
          </label>
          <input
            type="url"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="http://192.168.1.10:8000"
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2.5 font-mono text-sm text-zinc-100 focus:border-emerald-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={testing}
            className="w-full rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            {testing ? "Menghubungkan..." : "Simpan & Hubungkan"}
          </button>
        </form>

        {statusMsg && (
          <p className="rounded-lg border border-emerald-800 bg-emerald-950/40 p-2.5 text-xs text-emerald-300">
            {statusMsg}
          </p>
        )}
        {errorMsg && (
          <p className="rounded-lg border border-red-800 bg-red-950/40 p-2.5 text-xs text-red-300 leading-relaxed">
            {errorMsg}
          </p>
        )}
      </div>
    </div>
  );
}
