# Progress & Changelog Migrasi (`desktop-tauri/`)

Dokumen ini mencatat status pengerjaan, keputusan arsitektur, hasil verifikasi, dan hal-hal yang perlu diperhatikan untuk pengembangan selanjutnya.

---

## Checklist Status Pengerjaan

### Fase 1 — Cetak Biru & Struktur Isolasi
- [x] Membuat folder terisolasi `desktop-tauri/` tanpa menyentuh codebase lama di root
- [x] Menyusun `README.md`, `ARCHITECTURE.md`, dan `PROGRESS.md`

### Fase 2 — Modularisasi Python Sidecar (`desktop-tauri/python-sidecar/`)
- [x] `app/config.py`: Konfigurasi path & lazy `detect_hardware()` (GPU CUDA / MPS / CPU fallback)
- [x] `app/models.py`: Schema Pydantic & sanitasi `clean_mixer_settings`
- [x] `app/library.py`: Manajemen thread-safe `stem_library.json`
- [x] `app/audio_analysis.py`: BPM, beat-grid sync (`ANALYSIS_VERSION = 2`), dan deteksi key (`librosa` lazy import)
- [x] `app/lyrics.py`: Faster-Whisper 2-pass transcription + dukungan pembatalan (`faster_whisper` lazy import)
- [x] `app/jobs.py`: Job runner, SSE event broadcaster, subprocess tree cancellation (`taskkill /F /T`), dan cleanup temp
- [x] `app/main.py` & `sidecar_entry.py`: Endpoint FastAPI + SSE (`/events/{job_id}`, `/stem-library/{job_id}/lyrics/events`) + Parent PID watchdog + `--run-module` dispatcher untuk mode frozen PyInstaller

### Fase 3 — Refactoring Frontend Next.js & UX Desktop (`desktop-tauri/frontend/`)
- [x] Konfigurasi `next.config.ts` dengan `output: "export"` dan `@tailwindcss/postcss` (`postcss.config.mjs`) untuk bundling Tauri
- [x] Memisahkan `lib/types.ts`, `lib/api.ts` (SSE client + fallback), `lib/tauri.ts`, `lib/audio/*`
- [x] Membuat `DropZoneInput.tsx` (Tauri OS Drag & Drop + HTML5 fallback) & `JobProgressPanel.tsx` (Multi-stage + Cancel)
- [x] Memecah `StemMixer.tsx` ke 8 sub-komponen memoized di `components/mixer/` agar playhead 60fps tidak memicu re-render seluruh channel strip
- [x] Menambahkan keyboard shortcut (`Space` Play/Pause), tombol buka folder Windows Explorer, pencarian library, dan badge status hardware di header

### Fase 4 — Tauri Rust Shell (`desktop-tauri/src-tauri/`)
- [x] Setup `Cargo.toml`, `tauri.conf.json`, `capabilities/default.json`, dan icon aplikasi (`src-tauri/icons/`)
- [x] Implementasi `sidecar.rs` (Windows Job Object `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, `CREATE_NO_WINDOW`, port allocator, dan HTTP `/shutdown` + process-tree kill)
- [x] Implementasi `lib.rs` (IPC `get_backend_config`, `open_output_folder`)

### Fase 5 — Verifikasi & Build
- [x] Uji `py_compile` & smoke test Python sidecar (`app.main`, `/health`, `cancel_job`)
- [x] Uji live HTTP Python sidecar (`/health`, SSE `/stem-library/.../lyrics/events`, `/shutdown`, Parent PID watchdog)
- [x] Uji `npm run lint` & `npm run build` Next.js static export (`out/`)
- [x] Uji `cargo check` & `npm run tauri:build` menghasilkan `.exe`, `.msi`, dan NSIS setup `.exe`

### Fase 6 — Mode Server LAN & Client Android (`mobile-android/`)
- [x] `sidecar.rs` & `lib.rs`: Toggle LAN binding (`0.0.0.0` vs `127.0.0.1`), deteksi IP lokal (`detect_local_ips`), `SetThreadExecutionState` Prevent Sleep, dan `allow_firewall_port` Windows Firewall helper
- [x] `DesktopLanModal.tsx`: Toggle LAN Mode, QR Code IP discovery (`qrcode`), dan tombol/perintah Firewall
- [x] `MobileConnectModal.tsx`: Scanner QR kamera (`jsqr`) + input URL manual + deteksi `Disconnected / Server Sleeping`
- [x] `mobile-android/`: Proyek Capacitor Android (`npx cap add android` + `npx cap sync android` + `AndroidManifest.xml` cleartext & `CAMERA` permission)
- [x] `MOBILE_LAN_SETUP.md` & pembaruan `ARCHITECTURE.md` / `README.md`

### Fase 7 — Perbaikan Bug Status Koneksi Saat Memuat 6 Stem
- [x] **Akar Masalah:** Saat membuka mixer di client mobile/desktop, `StemMixer.tsx` mengunduh 6 file `.wav` sekaligus (`Promise.all`), memenuhi batas pool 6 koneksi HTTP/1.1 browser ke origin server sehingga *heartbeat* `/health` (timeout 3.5 detik di `page.tsx`) mengantre, terkena abort, dan langsung memicu status `Server Sleeping / Terputus` dari 1x kegagalan tunggal.
- [x] **Perbaikan:**
  - `StemMixer.tsx`: Membatasi konkurensi unduh stem ke maksimal 4 worker agar 2 slot koneksi HTTP tetap tersedia untuk `/health`, `/key`, dan SSE lirik; menambahkan callback `onLoadingStemsChange`.
  - `StemMixerTab.tsx` & `page.tsx`: Menambahkan indikator `Memuat Stem Audio...` selama transfer stem berlangsung, menaikkan timeout *heartbeat* menjadi 8 detik, mengabaikan timeout sementara saat `isTransferringStems` aktif, serta mewajibkan 3x kegagalan berturut-turut (`consecutiveFailuresRef >= 3`) sebelum mengubah status ke `Server Sleeping / Terputus`.

### Fase 8 — Perbaikan Build Sidecar (PyInstaller Python 3.10.0) & `build-installer.bat`
- [x] **Akar Masalah PyInstaller:** Pada Python `3.10.0`, fungsi standar `dis._unpack_opargs` tidak mereset `extended_arg = 0` pada cabang opcode tanpa argumen (`bpo-45757`). Saat PyInstaller memindai bytecode modul besar (seperti `sympy.matrices.matrixbase.MatrixBase`), `dis._get_const_info` melempar `IndexError: tuple index out of range`.
- [x] **Perbaikan `python-sidecar/build_sidecar.py`:** Menambahkan `_patch_python310_dis_unpack()` khusus Python `3.10.0`, memanggil `PyInstaller.__main__.run` secara in-process, serta mengarahkan `--workpath` dan `--specpath` eksplisit ke `desktop-tauri/python-sidecar/`.
- [x] **Perbaikan `build-installer.bat`:** Menambahkan fallback deteksi `npm.cmd` dan `cargo.exe` (`%CARGO_HOME%\bin`, `%USERPROFILE%\.cargo\bin`), verifikasi file `.exe` sidecar hasil build, penyalinan spesifik `ffmpeg.exe` & `ffprobe.exe`, pengecekan `node_modules` untuk `desktop-tauri/` maupun `desktop-tauri/frontend/`, pengecekan `errorlevel` di setiap tahap, serta opsi `--no-pause` sambil mempertahankan `pause` default saat selesai atau error.
- [x] **Verifikasi:** `build_sidecar.py` berhasil mem-build `src-tauri/binaries/vocal-remover-sidecar-x86_64-pc-windows-msvc/vocal-remover-sidecar-x86_64-pc-windows-msvc.exe` (exit code `0`). `build-installer.bat --no-pause` terverifikasi mendeteksi prasyarat dengan benar (berhenti rapi dengan kode `1` di PC ini karena `cargo.exe` / Rust Toolchain belum terpasang).

### Fase 9 — Bug Fix Sidecar Uvicorn (`isatty`), Menu Target Hardware (`.bat`), & Panduan Dev CPU/GPU
- [x] **Bug Fix `sidecar_entry.py`:** Menambahkan `_ensure_std_streams()` untuk mengalihkan `sys.stdout`/`sys.stderr` yang `None` (mode PyInstaller `--noconsole`) ke `os.devnull`, serta menambahkan `use_colors=False` pada `uvicorn.run(...)` agar tidak terjadi `AttributeError: 'NoneType' object has no attribute 'isatty'`.
- [x] **Override Device Dev Mode (`app/config.py`):** Menambahkan dukungan `VOCAL_REMOVER_DEVICE=cpu` pada `detect_hardware()` untuk mempermudah pengujian mode CPU di PC yang memiliki GPU NVIDIA.
- [x] **Menu Target Hardware (`build-installer.bat`):** Menambahkan menu pilihan `[1] CPU` dan `[2] GPU NVIDIA CUDA (cu124)` (serta argumen CLI `cpu`/`cuda`/`--no-pause`), verifikasi `torch.__version__` agar tidak salah membungkus `+cpu` pada mode CUDA, serta penjelasan jujur bahwa GPU AMD/Intel Arc belum didukung di Windows oleh stack Demucs + Faster-Whisper/CTranslate2.
- [x] **Dokumentasi `.md`:** Memperbarui `README.md` (panduan Dev Mode CPU vs GPU) dan `BUILD_AND_INSTALL.md`.
- [x] **Perbaikan Bundling Installer (`tauri.conf.json` & `build-installer.bat`):** Mengubah `bundle.targets` dari `"all"` menjadi `["nsis"]` untuk melewati WiX `.msi` (batas `.cab` 2 GB), serta memperbarui `build-installer.bat` agar mode `cuda` (~4,46 GB, melebihi batas 2 GB `makensis.exe` 32-bit) otomatis menggunakan `tauri build --no-bundle` + `tar.exe` untuk menghasilkan paket distribusi **Portable ZIP** (`bundle/portable/Vocal Remover Studio_1.0.0_x64-cuda-portable.zip`), sementara mode `cpu` tetap menghasilkan installer NSIS `.exe`.

### Fase 10 — Fitur Offline Library Mixer untuk Android (`mobile-android/` & `frontend/`)
- [x] **Plugin Native Storage (`mobile-android/`):** Menambahkan `@capacitor/filesystem@^7.1.0` dan sinkronisasi proyek Android (`npx cap sync android`).
- [x] **Helper Penyimpanan Offline (`frontend/app/lib/offlineStorage.ts`):** Menyimpan indeks metadata, stem `.wav`, `key`, dan `lyrics` per `job_id` ke `Directory.Data` di Capacitor Android (serta fallback IndexedDB di browser/web), termasuk update metadata lokal & penghapusan per lagu.
- [x] **UI Library & Dual-Mode Loader (`StemMixerTab.tsx`, `StemMixer.tsx`):** Menambahkan tombol **Simpan Offline** dengan progres per stem, badge **Offline Ready**, tombol **Hapus Offline**, serta pemuatan audio/key/lirik lokal otomatis saat offline.
- [x] **Mode Offline Fallback (`page.tsx`, `VocalSubtitleTab.tsx`):** Mengizinkan pengguna Android langsung masuk ke **Tab 2 (Mixer)** & **Tab 3 (Metronome)** saat server PC mati jika memiliki lagu offline, sambil membatasi fitur AI yang membutuhkan PC server.
- [x] **Dokumentasi:** Memperbarui `MOBILE_LAN_SETUP.md` dengan panduan penggunaan *Offline Library*, catatan ukuran `.wav`, dan matriks fitur offline vs online.
- [x] **Perbaikan Crash OOM Simpan Offline Android (`offlineStorage.ts`):** Mengganti `fetch` paralel + konversi Base64 `Filesystem.writeFile` (yang memicu *OutOfMemoryError* di WebView/Capacitor bridge) menjadi pengunduhan berurutan satu per satu via `Filesystem.mkdir(..., recursive: true)` + `Filesystem.downloadFile(...)` native streaming langsung ke `Directory.Data`.

---

## Keputusan Teknis Penting

1. **Lazy Import pada Library Berat ML/DSP (`torch`, `librosa`, `faster_whisper`):**
   - Mengimpor `librosa` + `faster_whisper` + `torch` di level top-module memperlambat startup HTTP server hingga ~29–30 detik di Windows. Dengan *lazy import* di fungsi terkait, server FastAPI/Uvicorn langsung membuka port dalam ~6 detik dan tetap ringan.
2. **Webpack + `@tailwindcss/postcss` untuk `next build`:**
   - Pada Next.js 16.4.6 di Windows, `@tailwindcss/turbopack` mengalami panic `evaluate_webpack_loader` saat `next build`. Mengganti script `"build"` menjadi `next build --webpack` dengan `@tailwindcss/postcss` membuat static export (`out/`) berjalan mulus dan stabil.
3. **Menggunakan `_module_cmd("demucs" / "yt_dlp")` di `app/jobs.py`:**
   - Mendukung eksekusi via `sys.executable -m <mod>` pada mode `.venv` maupun `--run-module <mod>` pada mode frozen PyInstaller sehingga `taskkill /F /T` tetap bekerja bersih saat Cancel ditekan.
4. **Dual-Mode Sidecar Resolution di `src-tauri/src/sidecar.rs`:**
   - Mendukung binary PyInstaller ter-bundle di sebelah `.exe` maupun fallback otomatis ke `.venv` Python lokal (`desktop-tauri/python-sidecar/.venv` atau `../backend/.venv`).

---

## Hasil Build Release Terverifikasi
- **Binary Utama:** `desktop-tauri/src-tauri/target/release/vocal-remover-desktop.exe`
- **Installer NSIS:** `desktop-tauri/src-tauri/target/release/bundle/nsis/Vocal Remover Studio_1.0.0_x64-setup.exe`
- **Installer MSI:** `desktop-tauri/src-tauri/target/release/bundle/msi/Vocal Remover Studio_1.0.0_x64_en-US.msi`

---

## Known Issues / Catatan Lanjutan
- Untuk distribusi `.exe` standalone ke PC lain yang **tidak** memiliki Python `.venv`, jalankan `python build_sidecar.py` terlebih dahulu dan daftarkan folder hasil PyInstaller ke `bundle.resources` di `tauri.conf.json`. Saat dijalankan langsung di mesin lokal dari `target/release/vocal-remover-desktop.exe`, Tauri otomatis mendeteksi `../backend/.venv` yang sudah ada.
- Pada mesin uji saat ini, PyTorch terpasang versi CPU (`2.14.1+cpu`), sehingga status hardware di header tampil sebagai `CPU Mode (int8)` sampai pengguna memasang PyTorch CUDA wheel.
