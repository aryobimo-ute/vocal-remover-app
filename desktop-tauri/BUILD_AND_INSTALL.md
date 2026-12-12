# Panduan Build Installer Standalone & Instalasi di PC Lain

Dokumen ini menjelaskan cara membuat installer Windows (`.exe`) yang **siap dibagikan ke PC/laptop lain** tanpa perlu menginstal Python, Node.js, atau Rust di PC tujuan, serta panduan instalasi untuk pengguna akhir.

---

## 1. Cara Build Installer di Laptop Developer

### Prasyarat di Laptop Developer
1. **Rust Toolchain** (`rustc` & `cargo` + Visual Studio Build Tools C++).
2. **Node.js (LTS v20/v22+)** & **npm** (`npm install` sudah dijalankan di `desktop-tauri/` dan `desktop-tauri/frontend/`).
3. **Python `.venv`** (di `desktop-tauri/python-sidecar/.venv` atau `../backend/.venv`) yang sudah terpasang dependencies (`fastapi`, `uvicorn`, `demucs`, `faster-whisper`, `librosa`, `yt-dlp`, `torch`).
4. **FFmpeg & FFprobe** tersedia di `PATH` sistem (agar ikut disalin ke bundle installer).

### Langkah Build (1 Klik / 1 Perintah)
Jalankan file **`build-installer.bat`** di folder `desktop-tauri/` (klik dua kali di Explorer atau jalankan dari terminal):

```powershell
cd desktop-tauri
.\build-installer.bat
```

Saat dijalankan, skrip akan menampilkan **menu pilihan target hardware**:
- **`[1] CPU`**: Memastikan/menggunakan PyTorch versi CPU (`+cpu`), ukuran installer paling ringkas dan kompatibel di semua PC Windows.
- **`[2] GPU NVIDIA CUDA`**: Memastikan/menginstal PyTorch CUDA (`cu124`) serta memverifikasi `torch.__version__` (menolak build jika masih `+cpu`) agar sidecar membawa akselerasi CUDA untuk PC dengan GPU + Driver NVIDIA.
- *(Catatan: GPU AMD/Intel Arc (ROCm/DirectML) belum didukung di Windows oleh stack Demucs + Faster-Whisper/CTranslate2 pada proyek ini.)*

Anda juga dapat melewati menu interaktif lewat argumen CLI:
- `.\build-installer.bat cpu` (atau `.\build-installer.bat cuda --no-pause`)

Script ini otomatis melakukan:
1. Memeriksa ketersediaan `npm.cmd` (Node.js) dan `cargo.exe` (Rust, termasuk fallback ke `%CARGO_HOME%\bin` dan `%USERPROFILE%\.cargo\bin`).
2. Mendeteksi `.venv` Python lokal (`python-sidecar\.venv`, `..\backend\.venv`, atau `..\.venv`) dan menginstal `pyinstaller` jika belum ada.
3. Memverifikasi atau menyiapkan PyTorch (`+cpu` atau `cu124`) sesuai target hardware yang dipilih.
4. Mem-bundle `python-sidecar/sidecar_entry.py` via `python-sidecar/build_sidecar.py` (beserta PyTorch, Demucs, Faster-Whisper, Librosa, yt-dlp) ke `src-tauri/binaries/vocal-remover-sidecar-x86_64-pc-windows-msvc/`.
5. Menyalin `ffmpeg.exe` & `ffprobe.exe` dari `PATH` ke folder sidecar tersebut.
6. Memastikan `node_modules` tersedia di `desktop-tauri/` maupun `desktop-tauri/frontend/`, lalu:
   - **Mode CPU (`[1]`):** Menjalankan `npm run tauri:build` untuk menghasilkan installer NSIS:
     - `desktop-tauri/src-tauri/target/release/bundle/nsis/Vocal Remover Studio_1.0.0_x64-setup.exe`
   - **Mode GPU NVIDIA CUDA (`[2]`):** Karena bundle PyTorch CUDA berukuran ~4,5 GB (melebihi batas 2 GB arsip MSI/NSIS 32-bit), skrip otomatis menjalankan `npm run tauri -- build --no-bundle` lalu mengemas `vocal-remover-desktop.exe` + `binaries/` menjadi paket siap pakai **Portable ZIP** (tanpa batas 2 GB):
     - `desktop-tauri/src-tauri/target/release/bundle/portable/Vocal Remover Studio_1.0.0_x64-cuda-portable.zip`

---

## 2. Cara Install & Pakai di PC/Laptop Lain (End-User Guide)

Pengguna di PC tujuan **tidak perlu** menginstal Python, Node.js, Git, atau FFmpeg secara manual:

1. **Salin & Jalankan Installer:**
   - Kirimkan file `Vocal Remover Studio_1.0.0_x64-setup.exe` ke PC tujuan, lalu klik dua kali untuk menginstal seperti aplikasi Windows biasa.
   - *(WebView2 Runtime sudah tersedia secara bawaan di Windows 10/11).*
2. **Buka Aplikasi:**
   - Jalankan **Vocal Remover Studio** dari Start Menu atau shortcut Desktop.
3. **Pemakaian Pertama Kali (Unduh Model AI):**
   - Pastikan PC terhubung ke internet **saat pertama kali** memproses lagu (Demucs `htdemucs` / `htdemucs_6s`) atau membuat lirik (Faster-Whisper), karena bobot model AI akan diunduh otomatis ke cache lokal pengguna.
   - Setelah model terunduh, pemrosesan file lokal dapat berjalan sepenuhnya **offline**.

---

## 3. Troubleshooting Singkat

- **Muncul Peringatan "Windows protected your PC" (SmartScreen):**
  Karena installer belum ditandatangani dengan sertifikat komersial (*code signing*), klik **More info** → **Run anyway**.
- **Antivirus Menahan `vocal-remover-sidecar-*.exe`:**
  Binary PyInstaller terkadang memicu *false positive* pada Windows Defender / antivirus pihak ketiga. Jika sidecar gagal terhubung, tambahkan folder instalasi `Vocal Remover Studio` ke daftar pengecualian (*Exclusion*) antivirus.
- **Mode `tauri:dev` Tetap Aman:**
  Konfigurasi `resources: ["binaries/**/*"]` di `tauri.conf.json` hanya dijalankan saat `tauri build`, sehingga `npm run tauri:dev` tetap berjalan cepat menggunakan `.venv` lokal.
- **Error PyInstaller `IndexError: tuple index out of range` di `dis._get_const_info` (Python 3.10.0):**
  - **Penyebab:** CPython 3.10.0 memiliki bug pada `dis._unpack_opargs` (tidak mereset `extended_arg = 0` pada instruksi tanpa argumen), sehingga saat PyInstaller `modulegraph` memindai bytecode modul besar (seperti `sympy.matrices.matrixbase`), indeks konstanta meluap.
  - **Perbaikan:** `python-sidecar/build_sidecar.py` kini memanggil `PyInstaller.__main__.run` secara in-process dengan patch `_patch_python310_dis_unpack()` (khusus Python `3.10.0`) serta menetapkan `--workpath` dan `--specpath` ke folder `python-sidecar/` agar tidak mengotori direktori kerja pemanggil.
- **Error `cargo.exe tidak ditemukan` saat menjalankan `build-installer.bat`:**
  - Pastikan Rust Toolchain sudah terinstal dari `https://rustup.rs/` (beserta Visual Studio C++ Build Tools). `build-installer.bat` otomatis mencari `cargo.exe` di `PATH`, `%CARGO_HOME%\bin`, dan `%USERPROFILE%\.cargo\bin`, serta menahan jendela terminal (`pause`) saat gagal maupun selesai agar pesan error dapat dibaca.
- **Error `light.exe : error LGHT0001` (`.msi`) atau `Internal compiler error #12345: error mmapping datablock` (`makensis.exe`):**
  - **Penyebab:** Baik WiX `.msi` (`light.exe`) maupun NSIS 32-bit (`makensis.exe`) memiliki batas ukuran arsip/datablock sebesar **2 GB**. Bundle sidecar dengan PyTorch CUDA berukuran **~4,46 GB** (`torch` CUDA saja ~3,63 GB), sehingga melebihi batas 2 GB.
  - **Perbaikan:** `src-tauri/tauri.conf.json` sudah diatur ke `"targets": ["nsis"]` untuk build CPU, sedangkan pada `build-installer.bat` opsi **`[2] GPU NVIDIA CUDA`**, skrip otomatis memakai `tauri build --no-bundle` + `tar.exe` untuk membuat **Portable ZIP** (`Vocal Remover Studio_1.0.0_x64-cuda-portable.zip`) yang bebas dari batas 2 GB. Di PC tujuan, cukup ekstrak ZIP tersebut dan jalankan `vocal-remover-desktop.exe`.
- **Error `The process cannot access the file because it is being used by another process (os error 32)` saat `tauri:build`:**
  - Pastikan aplikasi `Vocal Remover Studio` (`vocal-remover-desktop.exe`) dan proses sidecar tidak sedang berjalan saat menjalankan `build-installer.bat`.
- **Error `AttributeError: 'NoneType' object has no attribute 'isatty'` saat menjalankan `.exe` sidecar:**
  - **Penyebab:** Pada mode PyInstaller `--noconsole` (windowed) di Windows, `sys.stdout` / `sys.stderr` bernilai `None`, sehingga `uvicorn\logging.py` gagal memanggil `.isatty()` saat mengonfigurasi formatter `'default'`.
  - **Perbaikan:** `python-sidecar/sidecar_entry.py` kini memanggil `_ensure_std_streams()` di awal `main()` untuk mengalihkan `sys.stdout`/`sys.stderr` yang `None` ke `os.devnull`, serta meneruskan `use_colors=False` ke `uvicorn.run(...)`.
