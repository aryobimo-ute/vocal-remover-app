"use client";

import QRCode from "qrcode";
import { useEffect, useRef, useState } from "react";
import { allowFirewallPort, getLanInfo, setLanMode } from "../lib/tauri";
import type { LanInfo } from "../lib/types";

export default function DesktopLanModal({
  onClose,
  onLanChanged,
}: {
  onClose: () => void;
  onLanChanged: (info: LanInfo) => void;
}) {
  const [lanInfo, setLanInfo] = useState<LanInfo | null>(null);
  const [selectedIp, setSelectedIp] = useState<string>("");
  const [toggling, setToggling] = useState(false);
  const [fwLoading, setFwLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const qrCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let active = true;
    getLanInfo().then((info) => {
      if (!active || !info) return;
      setLanInfo(info);
      setSelectedIp(info.local_ips[0] || "127.0.0.1");
    });
    return () => {
      active = false;
    };
  }, []);

  const activeUrl =
    lanInfo && selectedIp
      ? `http://${selectedIp}:${lanInfo.port}`
      : lanInfo?.primary_url || "";

  useEffect(() => {
    if (!lanInfo?.lan_enabled || !activeUrl || !qrCanvasRef.current) return;
    const payload = JSON.stringify({
      app: "vocal-remover-lan",
      url: activeUrl,
    });
    void QRCode.toCanvas(qrCanvasRef.current, payload, {
      width: 210,
      margin: 2,
      color: { dark: "#10b981", light: "#09090b" },
    });
  }, [lanInfo?.lan_enabled, activeUrl]);

  async function handleToggleLan() {
    if (!lanInfo) return;
    setToggling(true);
    setError(null);
    setNotice(null);
    try {
      const next = await setLanMode(!lanInfo.lan_enabled);
      setLanInfo(next);
      setSelectedIp(next.local_ips[0] || "127.0.0.1");
      onLanChanged(next);
      setNotice(
        next.lan_enabled
          ? "Mode Server LAN aktif (0.0.0.0). Laptop dijaga tetap bangun (Prevent Sleep)."
          : "Mode Server LAN dimatikan (kembali ke localhost 127.0.0.1).",
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Gagal mengubah mode LAN.",
      );
    } finally {
      setToggling(false);
    }
  }

  async function handleFirewall() {
    setFwLoading(true);
    setError(null);
    setNotice(null);
    try {
      const msg = await allowFirewallPort();
      setNotice(msg);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Gagal membuka Firewall secara otomatis.",
      );
    } finally {
      setFwLoading(false);
    }
  }

  const firewallCmd = lanInfo
    ? `netsh advfirewall firewall add rule name="Vocal Remover Desktop LAN" dir=in action=allow protocol=TCP localport=${lanInfo.port}`
    : "";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
      <div className="w-full max-w-lg rounded-2xl border border-zinc-800 bg-zinc-900 p-5 space-y-4 shadow-2xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
          <div>
            <h3 className="text-base font-semibold text-zinc-100">
              Connect Mobile (Wi-Fi / LAN Mode)
            </h3>
            <p className="text-xs text-zinc-400">
              Jadikan laptop ini server pemroses AI untuk HP Android di Wi-Fi
              yang sama.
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

        <div className="flex items-center justify-between rounded-xl border border-zinc-800 bg-zinc-950 p-3.5">
          <div>
            <p className="text-sm font-medium text-zinc-100">
              Enable Mobile LAN Access
            </p>
            <p className="text-[11px] text-zinc-400">
              {lanInfo?.lan_enabled
                ? `Server aktif di 0.0.0.0:${lanInfo.port}`
                : "Saat ini hanya lokal (127.0.0.1)"}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleToggleLan()}
            disabled={toggling || !lanInfo}
            className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition disabled:opacity-50 ${
              lanInfo?.lan_enabled
                ? "bg-red-600 text-white hover:bg-red-500"
                : "bg-emerald-600 text-white hover:bg-emerald-500"
            }`}
          >
            {toggling
              ? "Menerapkan..."
              : lanInfo?.lan_enabled
                ? "Matikan LAN"
                : "Aktifkan LAN"}
          </button>
        </div>

        {lanInfo?.lan_enabled && (
          <div className="space-y-3 rounded-xl border border-emerald-900/60 bg-zinc-950 p-4">
            {lanInfo.local_ips.length > 1 && (
              <label className="block space-y-1 text-xs">
                <span className="text-zinc-400">Pilih IP Adapter Wi-Fi / LAN:</span>
                <select
                  value={selectedIp}
                  onChange={(e) => setSelectedIp(e.target.value)}
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 font-mono text-zinc-100"
                >
                  {lanInfo.local_ips.map((ip) => (
                    <option key={ip} value={ip}>
                      {ip}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <div className="flex flex-col items-center gap-2 py-2">
              <canvas
                ref={qrCanvasRef}
                className="rounded-xl border border-zinc-800 bg-zinc-950 p-2"
              />
              <div className="text-center space-y-1">
                <p className="text-xs text-zinc-400">
                  Scan QR di atas dari aplikasi Android, atau masukkan manual:
                </p>
                <p className="rounded-lg bg-zinc-900 border border-zinc-800 px-3 py-1.5 font-mono text-sm font-semibold text-emerald-400 select-all">
                  {activeUrl}
                </p>
              </div>
            </div>

            <div className="border-t border-zinc-800 pt-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-zinc-300">
                  Windows Firewall Helper (Port {lanInfo.port})
                </span>
                <button
                  type="button"
                  onClick={() => void handleFirewall()}
                  disabled={fwLoading}
                  className="rounded-lg border border-emerald-700 bg-emerald-950/40 px-3 py-1 text-xs text-emerald-300 hover:bg-emerald-900/40 disabled:opacity-50"
                >
                  {fwLoading ? "Membuka..." : "Izinkan Port di Firewall"}
                </button>
              </div>
              <p className="text-[11px] text-zinc-500">
                Jika HP tidak bisa terhubung padahal satu Wi-Fi, izinkan port
                via tombol di atas (atau jalankan di PowerShell Admin):
              </p>
              <code className="block rounded bg-black/60 p-2 text-[10px] font-mono text-zinc-300 break-all select-all">
                {firewallCmd}
              </code>
            </div>
          </div>
        )}

        {notice && (
          <p className="rounded-lg border border-emerald-800 bg-emerald-950/40 p-2.5 text-xs text-emerald-300">
            {notice}
          </p>
        )}
        {error && (
          <p className="rounded-lg border border-red-800 bg-red-950/40 p-2.5 text-xs text-red-300">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
