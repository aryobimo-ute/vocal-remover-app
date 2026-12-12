"""Build Python Sidecar menjadi executable Windows untuk bundling Tauri."""

import dis
import os
import sys
from pathlib import Path


def _patch_python310_dis_unpack():
    """Workaround bug CPython 3.10.0 pada dis._unpack_opargs (bpo-45757).

    Pada Python 3.10.0, dis._unpack_opargs tidak mereset extended_arg = 0 pada
    cabang opcode tanpa argumen (< HAVE_ARGUMENT). Saat PyInstaller modulegraph
    memindai bytecode modul besar (mis. sympy/torch), hal ini memicu:
    IndexError: tuple index out of range di dis._get_const_info.
    """
    if sys.version_info[:3] != (3, 10, 0):
        return

    def _fixed_unpack_opargs(code):
        extended_arg = 0
        for i in range(0, len(code), 2):
            op = code[i]
            if op >= dis.HAVE_ARGUMENT:
                arg = code[i + 1] | extended_arg
                extended_arg = (arg << 8) if op == dis.EXTENDED_ARG else 0
            else:
                arg = None
                extended_arg = 0
            yield (i, op, arg)

    dis._unpack_opargs = _fixed_unpack_opargs


def main():
    root = Path(__file__).resolve().parent
    tauri_binaries = root.parent / "src-tauri" / "binaries"
    tauri_binaries.mkdir(parents=True, exist_ok=True)
    target_name = "vocal-remover-sidecar-x86_64-pc-windows-msvc"

    _patch_python310_dis_unpack()

    from PyInstaller.__main__ import run as pyinstaller_run

    pyinstaller_args = [
        "--noconfirm",
        "--clean",
        "--onedir",
        "--noconsole",
        "--name",
        target_name,
        "--distpath",
        str(tauri_binaries),
        "--workpath",
        str(root / "build"),
        "--specpath",
        str(root),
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
    print("Running PyInstaller:", " ".join(pyinstaller_args))

    prev_cwd = Path.cwd()
    os.chdir(root)
    try:
        pyinstaller_run(pyinstaller_args)
    finally:
        os.chdir(prev_cwd)

    print(f"Sidecar berhasil di-build ke: {tauri_binaries / target_name}")


if __name__ == "__main__":
    main()
