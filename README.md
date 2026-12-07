# Vocal Remover, Subtitle & Stem Mixer

Aplikasi web lokal untuk:

1. **Hapus Vokal & Subtitle:** Menghapus vokal dari file lokal maupun link YouTube menggunakan Demucs (`htdemucs`), membuat _subtitle_ `.srt` dari trek vokal menggunakan Faster-Whisper, dan menggabungkan _hardsub_ + audio instrumental dengan FFmpeg (atau memilih hasil audio `.mp3` saja).
2. **Pisah Instrumen & Mixer:** Memisahkan 6 _stem_ (`drums`, `bass`, `guitar`, `piano`, `other`, `vocals`) menggunakan `htdemucs_6s` dari file lokal maupun link YouTube (video otomatis dikonversi ke audio), menyimpan hasilnya ke **Library Lagu Terpisah** (`backend/work/stem_library.json`) agar bisa dibuka kembali di _mixer_ tanpa memproses ulang, mendeteksi tempo (BPM) secara otomatis dengan `librosa`, memutarnya secara _real-time_ di _browser_ dengan kontrol volume, _panning_ kiri/kanan, _solo_, _mute_, _metronome_ (auto BPM / manual, _tap BPM_, _beat grid sync_, volume, _panning_), timeline & kecepatan putar, serta _export_ hasil _mix_ ke `.wav`. Fitur latihan tambahan: **Loop A-B** (ulang bagian tertentu, bisa _snap_ ke ketukan), **Preset Mixer** (Minus Drum, Karaoke, Vokal Saja, dsb. + preset buatan sendiri), **Transpose / Pitch Shift** ±6 semitone dengan **deteksi key**, serta **Lirik Karaoke** hasil transkripsi stem vokal (Faster-Whisper) yang berjalan mengikuti lagu.
3. **Metronome:** _Metronome_ mandiri (tanpa backend) berbasis Web Audio API dengan BPM `20–300` (input angka, slider, tombol +/−, _tap BPM_), pilihan ketukan per birama (1–12), aksen ketukan pertama, subdivisi (1/8, triplet, 1/16), pilihan suara (_click_, _wood block_, _beep_), volume, _panning_ kiri/kanan, serta indikator ketukan visual. Dilengkapi **Speed Trainer** (BPM naik/turun bertahap tiap N birama sampai target).

---

## Prasyarat Sistem (Wajib Diinstal Sebelum Menjalankan)

1. **Git**
2. **Python 3.10–3.12** (`python --version`)
3. **Node.js (LTS, v18/v20+)** & **npm** (`node -v`)
4. **FFmpeg** tersedia di `PATH` sistem (`ffmpeg -version`):
   - **Windows (PowerShell):** `winget install Gyan.FFmpeg`
   - **macOS (Homebrew):** `brew install ffmpeg`
   - **Linux (Ubuntu/Debian):** `sudo apt update && sudo apt install -y ffmpeg`
5. _(Opsional untuk akselerasi GPU NVIDIA)_ **Driver NVIDIA** terpasang dan terbaca lewat `nvidia-smi`.

---

## Cara Menjalankan (Pertama Kali Setelah Clone / Pull dari GitHub)

### 1. Clone / Pull Repository

Jika baru pertama kali mengambil proyek:

```bash
git clone <URL_REPOSITORY_KAMU>
cd vocal-remover-app
```

Jika repository sudah ada di lokal dan baru melakukan _pull_ pembaruan:

```bash
git pull origin main
```

### 2. Setup & Jalankan Backend (FastAPI + Demucs + Whisper + yt-dlp + Librosa)

Buka terminal, masuk ke folder `backend`, lalu buat dan aktifkan _virtual environment_:

```bash
cd backend
python -m venv .venv
```

Aktifkan `.venv`:

- **Windows (PowerShell):**
  ```powershell
  .\.venv\Scripts\Activate.ps1
  ```
- **Git Bash (Windows):**
  ```bash
  source .venv/Scripts/activate
  ```
- **macOS / Linux:**
  ```bash
  source .venv/bin/activate
  ```

#### Pilih Salah Satu Cara Instalasi Dependencies Python Sesuai Perangkat:

- **Opsi A — PC / Laptop CPU saja atau perangkat non-NVIDIA:**

  ```bash
  pip install --upgrade pip
  pip install fastapi uvicorn python-multipart demucs faster-whisper yt-dlp librosa
  ```

- **Opsi B — PC dengan GPU NVIDIA (Akselerasi CUDA):**
  Cek dulu versi CUDA pada output `nvidia-smi`, lalu pasang PyTorch dengan _index URL_ CUDA yang sesuai (contoh di bawah menggunakan `cu124`; sesuaikan jika perlu):
  ```bash
  pip install --upgrade pip
  pip uninstall -y torch torchaudio torchvision
  pip install torch torchaudio --index-url https://download.pytorch.org/whl/cu124
  pip install fastapi uvicorn python-multipart demucs faster-whisper yt-dlp librosa
  ```
  Verifikasi bahwa GPU terbaca oleh PyTorch:
  ```bash
  python -c "import torch; print('CUDA available:', torch.cuda.is_available(), '| GPU:', torch.cuda.get_device_name(0) if torch.cuda.is_available() else 'CPU')"
  ```
  _(Pastikan juga konfigurasi `WhisperModel` di `backend/main.py` menggunakan `device="cuda"` dan `compute_type="float16"` saat `torch.cuda.is_available()` bernilai `True`.)_

Jalankan _server_ backend:

```bash
uvicorn main:app --reload --host 0.0.0.0 --port 8000
```

> **Catatan:**
>
> - Saat pertama kali memproses file, Demucs (`htdemucs` / `htdemucs_6s`) dan Faster-Whisper akan mengunduh bobot model AI ke _cache_ lokal. Proses ini membutuhkan internet di awal saja; setelah terunduh, pemrosesan file lokal dapat berjalan secara _offline_.
> - Koneksi internet diperlukan jika menggunakan fitur input dari **Link YouTube** (`yt-dlp`).

### 3. Setup & Jalankan Frontend (Next.js)

Buka terminal baru, masuk ke folder `frontend`, instal _package_, lalu jalankan _dev server_:

```bash
cd frontend
npm install
npm run dev
```

Buka aplikasi di _browser_ pada alamat:

- **Frontend:** `http://localhost:3000`
- **Backend API Docs:** `http://localhost:8000/docs`

### Menjalankan dengan Sekali Klik di Windows

Setelah setup backend, dependencies frontend, dan FFmpeg selesai, jalankan
`start-app.bat` di folder utama proyek. Launcher akan membuka jendela backend
dan frontend, lalu membuka aplikasi di browser setelah keduanya siap. Tidak
perlu mengaktifkan virtual environment secara manual.

Untuk membuat shortcut di desktop:

1. Klik kanan `start-app.bat` di File Explorer, lalu pilih **Show more options**
   jika tersedia dan **Send to → Desktop (create shortcut)**.
2. Klik dua kali shortcut tersebut untuk menjalankan aplikasi.
3. Biarkan kedua jendela terminal tetap terbuka selama aplikasi digunakan.
   Setelah selesai, hentikan masing-masing dengan `Ctrl+C` dan tutup jendelanya.
   Menutup browser saja tidak menghentikan server.

Launcher ini menggunakan port 3000 dan 8000 dan hanya dapat diakses dari
komputer sendiri. Jika port sudah digunakan, hentikan server lama terlebih
dahulu. Jika startup gagal atau terlalu lama, periksa pesan di kedua jendela
terminal, tutup keduanya, lalu coba lagi.

---

## Struktur Folder

```text
vocal-remover-app/
├── .gitignore
├── README.md
├── AI_CONTEXT_GUIDE.md
├── backend/
│   ├── .venv/                   # Diabaikan di Git
│   ├── work/                    # File sementara job, output & stem_library.json (diabaikan di Git)
│   └── main.py
└── frontend/
    ├── node_modules/            # Diabaikan di Git
    ├── .next/                   # Diabaikan di Git
    ├── package.json
    └── app/
        ├── layout.tsx
        ├── page.tsx
        └── components/
            ├── VocalSubtitleTab.tsx
            ├── StemMixerTab.tsx
            ├── StemMixer.tsx
            └── MetronomeTab.tsx
```

---

## Troubleshooting Singkat

- **Perintah `ffmpeg` tidak dikenali:** Pastikan FFmpeg sudah terpasang dan terminal dibuka ulang setelah instalasi.
- **GPU NVIDIA tidak terpakai (`CUDA available: False`):** Pastikan driver NVIDIA terpasang (`nvidia-smi` berhasil), PyTorch terinstal versi CUDA (bukan _wheel_ CPU saja), dan `WhisperModel` di `backend/main.py` diarahkan ke `"cuda"` saat GPU tersedia.
- **VRAM GPU penuh / Out of Memory:** Gunakan model Whisper yang lebih ringan (misalnya `"small"` atau `"base"`) atau tutup aplikasi berat lain saat memproses file berdurasi panjang.
- **Unduh link YouTube gagal:** Perbarui `yt-dlp` ke versi terbaru dengan `pip install -U yt-dlp`.
- **Proses terasa lambat:** Pemrosesan di CPU memakan waktu lebih lama dibanding GPU NVIDIA (CUDA). Kamu bisa mengganti model Whisper ke `"base"` atau `"tiny"` di `backend/main.py` untuk mempercepat transkripsi.
- **Port 3000 atau 8000 sudah dipakai:** Jalankan Next.js dengan `npm run dev -- -p 3001` atau FastAPI dengan `--port 8001` (sesuaikan `API_URL` di `frontend/app/page.tsx` jika mengubah _port_ backend).
- **Muncul peringatan "Mode kompatibilitas" pada Transpose:** Browser hanya mengaktifkan `AudioWorklet` di `http://localhost` atau HTTPS. Di alamat IP (mis. `http://192.168.x.x:3000`) transpose tetap jalan lewat mode kompatibilitas (`ScriptProcessorNode`), tetapi lebih berat di CPU dan bisa sedikit patah-patah. Untuk hasil terbaik buka lewat `http://localhost:3000`.
- **Pembuatan Lirik Karaoke lama:** Transkripsi memakai Faster-Whisper pada stem vokal sehingga bisa beberapa menit (lebih cepat dengan GPU). Hasilnya disimpan di `backend/work/<job_id>/lyrics.json`, jadi cukup dibuat sekali per lagu.
