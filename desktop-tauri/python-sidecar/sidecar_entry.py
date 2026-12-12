import argparse
import ctypes
import os
import signal
import sys
import threading
import time
from pathlib import Path


def _is_pid_alive(pid: int) -> bool:
    if pid <= 0:
        return True
    if os.name == "nt":
        SYNCHRONIZE = 0x00100000
        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
        STILL_ACTIVE = 259
        handle = ctypes.windll.kernel32.OpenProcess(
            SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, False, pid
        )
        if not handle:
            return False
        try:
            exit_code = ctypes.c_ulong()
            ok = ctypes.windll.kernel32.GetExitCodeProcess(handle, ctypes.byref(exit_code))
            return bool(ok and exit_code.value == STILL_ACTIVE)
        finally:
            ctypes.windll.kernel32.CloseHandle(handle)
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def _start_parent_watchdog(parent_pid: int):
    if parent_pid <= 0:
        return

    def _watch():
        from app.jobs import shutdown_all_jobs

        while True:
            time.sleep(2.0)
            if not _is_pid_alive(parent_pid):
                print(f"[SIDECAR] Parent PID {parent_pid} tidak aktif. Menutup sidecar...", flush=True)
                shutdown_all_jobs()
                os._exit(0)

    t = threading.Thread(target=_watch, daemon=True)
    t.start()


def _ensure_std_streams():
    """Pastikan sys.stdout/sys.stderr tidak None pada mode PyInstaller --noconsole."""
    if sys.stdout is None or not hasattr(sys.stdout, "isatty"):
        sys.stdout = open(os.devnull, "w", encoding="utf-8", buffering=1)
    if sys.stderr is None or not hasattr(sys.stderr, "isatty"):
        sys.stderr = open(os.devnull, "w", encoding="utf-8", buffering=1)


def main():
    _ensure_std_streams()

    if len(sys.argv) >= 3 and sys.argv[1] == "--run-module":
        mod = sys.argv[2]
        mod_args = sys.argv[3:]
        if mod == "demucs":
            from demucs.separate import main as demucs_main

            sys.argv = ["demucs", *mod_args]
            demucs_main()
            return
        if mod == "yt_dlp":
            import yt_dlp

            yt_dlp.main(mod_args)
            return
        raise SystemExit(f"Unsupported module: {mod}")

    parser = argparse.ArgumentParser(description="Vocal Remover Python Sidecar")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--work-dir", default="")
    parser.add_argument("--parent-pid", type=int, default=0)
    args = parser.parse_args()

    if args.work_dir:
        os.environ["VOCAL_REMOVER_WORK_DIR"] = str(Path(args.work_dir).resolve())

    # Pastikan root python-sidecar ada di sys.path saat dijalankan sebagai script atau PyInstaller
    here = Path(__file__).resolve().parent
    if str(here) not in sys.path:
        sys.path.insert(0, str(here))

    import uvicorn
    from app.jobs import shutdown_all_jobs
    from app.main import app

    def _handle_sig(*_args):
        shutdown_all_jobs()
        os._exit(0)

    signal.signal(signal.SIGINT, _handle_sig)
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _handle_sig)

    _start_parent_watchdog(args.parent_pid)

    uvicorn.run(
        app,
        host=args.host,
        port=args.port,
        log_level="info",
        access_log=False,
        use_colors=False,
        timeout_keep_alive=75,
    )


if __name__ == "__main__":
    main()
