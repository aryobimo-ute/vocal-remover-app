"""Build Python Sidecar menjadi executable Windows untuk bundling Tauri."""

import subprocess
import sys
from pathlib import Path


def main():
    root = Path(__file__).resolve().parent
    tauri_binaries = root.parent / "src-tauri" / "binaries"
    tauri_binaries.mkdir(parents=True, exist_ok=True)
    target_name = "vocal-remover-sidecar-x86_64-pc-windows-msvc"

    cmd = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onedir",
        "--noconsole",
        "--name",
        target_name,
        "--distpath",
        str(tauri_binaries),
        "--collect-all",
        "demucs",
        "--collect-all",
        "faster_whisper",
        "--collect-all",
        "ctranslate2",
        "--collect-all",
        "librosa",
        "--collect-all",
        "yt_dlp",
        str(root / "sidecar_entry.py"),
    ]
    print("Running:", " ".join(cmd))
    subprocess.check_call(cmd, cwd=str(root))
    print(f"Sidecar berhasil di-build ke: {tauri_binaries / target_name}")


if __name__ == "__main__":
    main()
