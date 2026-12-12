# Vocal Remover, Subtitle & Stem Mixer — Desktop Edition (Tauri)

Versi aplikasi desktop native (`.exe`) yang terisolasi di dalam folder `desktop-tauri/`, menggabungkan **Tauri v2 (Rust)**, **Next.js (TypeScript + Web Audio API)**, dan **Python Sidecar (FastAPI + Demucs + Faster-Whisper + Librosa + FFmpeg)**.

> **Catatan Isolasi:** Folder ini sepenuhnya terpisah dari proyek web lama di root (`backend/`, `frontend/`, `start-app.bat`). Proyek lama tidak disentuh dan tetap berfungsi sebagai fallback.

---

## Fitur Utama & Peningkatan Versi Desktop

- **Zero Terminal / Satu Klik Buka:** Tauri otomatis menyalakan Python Sidecar tanpa jendela console (`CREATE_NO_WINDOW`) dan mematikan seluruh *process tree* (termasuk `ffmpeg`/`demucs`/`yt-dlp`) secara bersih saat window ditutup (via Windows Job Object + Parent PID Watchdog).
- **Real-Time Progress via SSE (Server-Sent Events):** Pemantauan progres pemisahan stem, transkripsi lirik, dan rendering video berjalan real-time via `/events/{job_id}` tanpa *polling* berulang.
- **Pembatalan Job & Manajemen Temp Bersih:** Tombol **Cancel** menghentikan proses anak aktif (`ffmpeg`/`demucs`/`yt-dlp`) sampai ke *process tree*-nya dan membersihkan file sementara.
- **Deteksi Hardware Otomatis:** Mendeteksi GPU NVIDIA (`CUDA` + `float16` untuk Faster-Whisper) secara otomatis dengan fallback CPU (`int8`) yang stabil.
- **UX Desktop Native:**
  - *Drag-and-drop* file audio/video langsung ke jendela aplikasi.
  - Tombol **Buka Folder Output** langsung ke Windows Explorer.
  - *Keyboard shortcut* (`Space` untuk Play/Pause pada Mixer & Metronome).
  - Arsitektur UI modular untuk mencegah *re-render* berlebih saat playhead 60fps berjalan.
- **Mode Server LAN & Client Android (`.apk`):**
  - Toggle **Enable Mobile LAN Access** (`0.0.0.0`) + **QR Code IP Discovery** + **Prevent Sleep** + **Windows Firewall Helper** di aplikasi desktop.
  - Proyek client Android terisolasi di `desktop-tauri/mobile-android/` (Capacitor) — lihat panduan lengkap di [MOBILE_LAN_SETUP.md](./MOBILE_LAN_SETUP.md).
- **Installer Standalone 1-Klik:** Jalankan `build-installer.bat` untuk mem-bundle Python Sidecar + FFmpeg ke dalam `.exe` siap distribusi — lihat [BUILD_AND_INSTALL.md](./BUILD_AND_INSTALL.md).

---

## Prasyarat Environment (Development & Build)

1. **Rust Toolchain** (`rustc` & `cargo` versi 1.77+, MSVC Build Tools di Windows)
2. **Node.js (LTS v20/v22+)** & **npm**
3. **Python 3.10–3.12** dengan virtual environment yang sudah terpasang `fastapi`, `uvicorn`, `demucs`, `faster-whisper`, `librosa`, `yt-dlp`, `python-multipart`
   - *Tip:* Jika sudah memiliki `../backend/.venv`, launcher dev Tauri otomatis mendeteksi dan menggunakannya jika `desktop-tauri/python-sidecar/.venv` belum dibuat.
4. **FFmpeg** & **FFprobe** tersedia di `PATH` sistem (`ffmpeg -version`).
5. *(Opsional GPU NVIDIA)* Driver NVIDIA + PyTorch CUDA wheel.

---

## Struktur Folder `desktop-tauri/`

```text
desktop-tauri/
├── README.md                    # Panduan setup, dev, dan build .exe
├── ARCHITECTURE.md              # Arsitektur Tauri <-> Next.js <-> Python Sidecar & SSE
├── PROGRESS.md                  # Status pengerjaan, keputusan teknis, dan catatan lanjutan
├── package.json                 # Script root untuk Tauri CLI (dev / build)
├── python-sidecar/              # Backend modular FastAPI + ML/DSP
│   ├── sidecar_entry.py         # Entrypoint CLI sidecar (--port, --work-dir, --parent-pid)
│   ├── requirements.txt
│   └── app/
│       ├── __init__.py
│       ├── config.py            # Path, hardware GPU/CPU detection, constants
│       ├── models.py            # Pydantic models & sanitasi mixer_settings
│       ├── library.py           # CRUD thread-safe stem_library.json
│       ├── audio_analysis.py    # Deteksi BPM, beat-grid sync, & key (librosa)
│       ├── lyrics.py            # Faster-Whisper 2-pass transcription + SRT/ASS
│       ├── jobs.py              # Task runner, SSE pub/sub, cancel process-tree, cleanup
│       └── main.py              # FastAPI routes & SSE endpoints
├── frontend/                    # Next.js 16 static-exportable UI + Web Audio Engine
│   ├── package.json
│   ├── next.config.ts
│   └── app/
│       ├── lib/                 # Types, API/SSE client, Tauri IPC, AudioWorklet & DSP helpers
│       └── components/          # Komponen modular + folder mixer/ terisolasi
└── src-tauri/                   # Tauri v2 Rust Shell
    ├── Cargo.toml
    ├── tauri.conf.json
    ├── capabilities/
    │   └── default.json
    └── src/
        ├── main.rs
        ├── lib.rs               # Lifecycle sidecar, port allocation, IPC commands
        └── sidecar.rs           # Windows Job Object & child process management
```

---

## Cara Menjalankan Mode Development

1. **Install dependencies Tauri CLI & Frontend:**
   ```powershell
   cd desktop-tauri
   npm install
   cd frontend
   npm install
   cd ..
   ```

2. **Pastikan Python Sidecar Environment siap:**
   - Jika sudah ada `../backend/.venv` dari proyek lama, Tauri dev mode **otomatis** memakainya!
   - Atau buat `.venv` khusus di `desktop-tauri/python-sidecar`:
     ```powershell
     cd desktop-tauri\python-sidecar
     python -m venv .venv
     .\.venv\Scripts\Activate.ps1
     pip install -r requirements.txt
     ```

3. **Jalankan Aplikasi Desktop (Mode Dev):**
   ```powershell
   cd desktop-tauri
   npm run tauri:dev
   ```
   Tauri akan otomatis:
   - Memilih port localhost bebas dan menyalakan `sidecar_entry.py` di background tanpa window terminal.
   - Menyalakan `next dev` untuk frontend.
   - Membuka jendela desktop native aplikasi.

### Menjalankan Mode Development: Mode CPU vs Mode GPU (NVIDIA CUDA)

- **Mode CPU (Cocok untuk semua PC atau debugging CPU fallback):**
  1. Jika `.venv` Anda memakai PyTorch CPU (`+cpu`), sidecar otomatis berjalan di CPU.
  2. Jika `.venv` Anda memakai PyTorch CUDA tetapi ingin memaksa mode CPU saat *dev*, set `VOCAL_REMOVER_DEVICE=cpu` sebelum menjalankan Tauri:
     ```powershell
     cd desktop-tauri
     $env:VOCAL_REMOVER_DEVICE="cpu"
     npm run tauri:dev
     ```
  3. **Verifikasi:** Badge hardware di header UI menampilkan `CPU Mode (int8)`, dan log sidecar menampilkan `pemisahan vokal Demucs (CPU)`.

- **Mode GPU NVIDIA CUDA:**
  1. Pastikan Driver NVIDIA terpasang (`nvidia-smi` berjalan normal).
  2. Pastikan `.venv` memakai **PyTorch CUDA wheel** (bukan `+cpu`):
     ```powershell
     cd desktop-tauri\python-sidecar
     .\.venv\Scripts\python.exe -m pip install --force-reinstall --no-deps torch --index-url https://download.pytorch.org/whl/cu124
     .\.venv\Scripts\python.exe -c "import torch; print(torch.__version__, torch.cuda.is_available())"
     ```
     *(Pastikan output menampilkan `+cu124` dan `True`.)*
  3. Pastikan `VOCAL_REMOVER_DEVICE` tidak diset ke `cpu` (hapus dengan `Remove-Item Env:VOCAL_REMOVER_DEVICE -ErrorAction SilentlyContinue`), lalu jalankan:
     ```powershell
     cd desktop-tauri
     npm run tauri:dev
     ```
  4. **Verifikasi:** Header UI menampilkan nama GPU NVIDIA (`CUDA`), proses pemisahan stem menampilkan `pemisahan vokal Demucs (CUDA)`, dan Faster-Whisper menampilkan `Memuat Faster-Whisper (large-v3) di CUDA (float16)`.

> **Catatan GPU AMD / Intel Arc:** Akselerasi GPU AMD (ROCm/DirectML) maupun Intel Arc **belum didukung** di Windows oleh kombinasi Demucs + Faster-Whisper/CTranslate2 pada proyek ini; PC dengan GPU non-NVIDIA akan otomatis berjalan pada **Mode CPU**.

---

## Cara Build Menjadi `.exe` (Production Installer)

### 1. (Opsional tapi Direkomendasikan untuk Distribusi Standalone) Build Python Sidecar ke `.exe`
Jika ingin `.exe` final membawa Python sidecar tanpa bergantung pada `.venv` lokal, bundle `sidecar_entry.py` memakai PyInstaller ke `src-tauri/binaries/vocal-remover-sidecar-x86_64-pc-windows-msvc.exe`:
```powershell
cd desktop-tauri\python-sidecar
pip install pyinstaller
python build_sidecar.py
```
*(Untuk penggunaan di mesin sendiri yang sudah punya Python `.venv`, Tauri juga tetap mendukung fallback langsung ke `.venv` Python agar ukuran installer jauh lebih ringkas.)*

### 2. Build Frontend Static + Tauri `.exe` / Installer
```powershell
cd desktop-tauri
npm run tauri:build
```
Hasil installer (`.exe` NSIS / `.msi`) dan binary executable akan tersedia di:
- `desktop-tauri/src-tauri/target/release/vocal-remover-desktop.exe`
- `desktop-tauri/src-tauri/target/release/bundle/nsis/`
