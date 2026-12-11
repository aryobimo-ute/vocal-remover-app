# Arsitektur Sistem — Vocal Remover Desktop (Tauri + Next.js + Python Sidecar)

Dokumen ini menjadi referensi teknis utama untuk memahami komunikasi antar-komponen, manajemen proses, protokol real-time SSE, serta struktur modul di dalam `desktop-tauri/`.

---

## 1. Diagram Arsitektur Keseluruhan

```text
+-------------------------------------------------------------------------+
|                    Tauri Desktop Window (WebView2)                      |
|  Next.js Frontend (TypeScript / React / Tailwind / Web Audio API)       |
|                                                                         |
|  - VocalSubtitleTab      - StemMixerTab + mixer/*    - MetronomeTab     |
|  - Drag & Drop OS File   - Spacebar Shortcut         - AudioWorklet     |
+--------------------+----------------------------------+-----------------+
                     | Tauri IPC (invoke)               | HTTP + SSE (127.0.0.1:<port>)
                     | - get_backend_config()           | - POST /process, /separate-stems
                     | - open_output_folder()           | - GET  /events/{job_id} (SSE)
                     v                                  | - POST /jobs/{job_id}/cancel
+----------------------------------------+              | - GET  /stem/{job_id}/{stem}
|         Tauri Rust Shell               |              v
|  - Free port allocator (127.0.0.1)     |     +----------------------------------+
|  - Session token generator             |     |     Python Sidecar (FastAPI)     |
|  - Sidecar launcher (CREATE_NO_WINDOW) |---->|  - app/main.py & sidecar_entry.py|
|  - Windows Job Object                  |     |  - app/jobs.py (SSE + Cancel)    |
|    (KILL_ON_JOB_CLOSE)                 |     |  - app/audio_analysis.py (librosa|
|  - Graceful shutdown on window close   |     |  - app/lyrics.py (faster-whisper)|
+----------------------------------------+     |  - Subprocesses:                 |
                                               |      demucs | ffmpeg | yt-dlp    |
                                               +----------------------------------+
                                                               |
                                                               v
                                               +----------------------------------+
                                               | Local Work Directory (work/)     |
                                               | - stem_library.json              |
                                               | - <job_id>/source.wav, stems...  |
                                               | - <job_id>/key.json, lyrics.json |
                                               +----------------------------------+
```

---

## 2. Lifecycle Manajemen Proses (Zero Orphan Processes)

Masalah klasik aplikasi Tauri + Python Sidecar di Windows adalah proses anak Python (atau `ffmpeg.exe` / `demucs`) tetap hidup di Task Manager saat aplikasi ditutup atau crash. Arsitektur ini mencegahnya dengan **3 lapis proteksi**:

1. **Windows Job Object (`src-tauri/src/sidecar.rs`):**
   - Saat Rust memanggil `Command::new(...)` dengan flag `CREATE_NO_WINDOW` (`0x08000000`), handle proses Python dimasukkan ke dalam Win32 Job Object dengan flag `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`.
   - Begitu proses Tauri mati (normal exit, Alt+F4, atau bahkan di-End Task), kernel Windows otomatis membunuh seluruh *process tree* di dalam Job Object tersebut.
2. **Graceful Shutdown Hook (`RunEvent::ExitRequested` / `RunEvent::Exit`):**
   - Saat window ditutup normal, Rust mengirim permintaan `POST /shutdown` (dengan token sesi) agar FastAPI menghentikan job aktif, lalu memanggil `child.kill()` jika belum keluar dalam batas waktu singkat.
3. **Parent PID Watchdog (`sidecar_entry.py`):**
   - Tauri melempar `--parent-pid <tauri_pid>` ke Python sidecar. Thread daemon ringan memeriksa apakah PID induk masih hidup; jika tidak, sidecar melakukan cleanup dan `os._exit(0)`.

---

## 3. Penemuan Port Dinamis & Keamanan Lokal

- Rust mencari port TCP kosong pada `127.0.0.1` (mencoba `8000` terlebih dahulu agar kompatibel saat dev, atau port acak `0` jika sudah terpakai) sebelum menjalankan sidecar.
- Rust menghasilkan **Session Token** acak per sesi dan mengirimkannya ke sidecar lewat environment variable `VOCAL_REMOVER_SESSION_TOKEN`.
- Frontend memanggil IPC `get_backend_config()` untuk mendapatkan `{ url, token, workDir, isTauri }`.
- Endpoint sensitif seperti `/jobs/{job_id}/cancel`, `/process-local`, `/separate-stems-local`, dan `/shutdown` memvalidasi header `X-Sidecar-Token` (jika token aktif).

---

## 4. Protokol Real-Time Progress (SSE — Server-Sent Events)

Menggantikan *polling* HTTP periodik (`setInterval` setiap 1.5–2.5 detik):

1. Client mengirim `POST /process` (atau `/separate-stems`, atau `/stem-library/{job_id}/lyrics`) dan langsung menerima `{ "job_id": "..." }`.
2. Client membuka koneksi `EventSource` ke:
   - `GET /events/{job_id}` (untuk Tab 1 & Tab 2 Pemisahan Stem)
   - `GET /stem-library/{job_id}/lyrics/events` (untuk transkripsi lirik Tab 2)
3. Di backend (`app/jobs.py`), setiap pemanggilan `log_step()` atau update persentase dari stdout `demucs`/`ffmpeg`/`yt-dlp` langsung mengirim snapshot state ke subscriber `asyncio.Queue` via `loop.call_soon_threadsafe`.
4. Event SSE dikirim dalam format standar:
   ```text
   event: progress
   data: {"status":"processing","step":"2/3 DEMUCS_6S","progress":54,"message":"...","logs":[...]}
   ```
5. Ketika status menjadi `completed`, `failed`, atau `cancelled`, server mengirim event terakhir dan menutup stream dengan rapi. Endpoint `GET /status/{job_id}` tetap dipertahankan sebagai fallback.

---

## 5. Pembatalan Job & Pembersihan Folder Sementara (`Cancel`)

- Setiap subprocess yang dijalankan oleh `run_cmd_with_log` didaftarkan ke `active_processes[job_id]`.
- Ketika pengguna menekan **Cancel** -> `POST /jobs/{job_id}/cancel`:
  1. Flag `cancel_requested = True` diset pada job.
  2. Subprocess aktif (`ffmpeg`, `demucs`, `yt-dlp`) beserta seluruh child process-nya dimatikan (`taskkill /F /T /PID <pid>` di Windows).
  3. Untuk task berbasis Python (`faster-whisper` loop di `transcribe_words`), iterasi memeriksa `is_cancelled(job_id)` di setiap segmen/tahap untuk berhenti seketika.
  4. Jika job dibatalkan sebelum selesai (bukan item library yang sudah jadi), file sementara pada `work/<job_id>/` dibersihkan secara otomatis agar tidak menumpuk di disk.

---

## 6. Optimasi Frontend & Pemisahan Komponen Mixer

Pada codebase lama, `StemMixer.tsx` berisi ~2.800 baris sehingga perubahan `currentTime` pada `requestAnimationFrame` (~60fps) memicu re-render seluruh pohon DOM mixer (termasuk 6 channel strip, preset, key, dll.).

Di `desktop-tauri/frontend/`:
- **State frekuensi tinggi (`currentTime`)** diisolasi pada level yang dibutuhkan (`TimelineBar` & `KaraokeLyricsPanel`), sementara panel kontrol statis/jarang berubah (`ChannelStripGrid`, `PresetPanel`, `LoopPanel`, `PitchKeyPanel`, `MetronomeSyncPanel`, `MixerTransport`) dibungkus `React.memo` dengan callback stabil (`useCallback`).
- **Audio Engine** tetap menggunakan Web Audio API + `AudioWorklet` (`PITCH_WORKLET_SRC`) dengan `DelayNode` kompensasi latensi agar sinkronisasi ketukan metronome tetap presisi.
- **Drag-and-Drop Native:** Mendukung event drop WebView Tauri (`onDragDropEvent` yang memberi path lokal disk sehingga backend dapat menyalin langsung tanpa beban memori browser) maupun HTML5 Drag-and-Drop fallback.

---

## 7. Arsitektur Mobile Client (Android LAN Mode)

```text
+-----------------------------------+        Wi-Fi / LAN (HTTP + SSE)        +-----------------------------------+
|  HP Android (Capacitor APK)       | -------------------------------------> |  Laptop / PC (Tauri .exe)         |
|  - Next.js Static UI (out/)       |   POST /process, /separate-stems       |  - Sidecar bound 0.0.0.0:<port>   |
|  - QR Scanner (jsQR) + Manual IP  |   GET  /events/{job_id} (SSE)          |  - QR Code IP Discovery           |
|  - Web Audio API Stem Mixer       | <------------------------------------- |  - Prevent Sleep (Win32 API)      |
|  - localStorage server URL        |   GET  /stem/{job_id}/{stem}.wav       |  - Windows Firewall Helper        |
+-----------------------------------+                                        +-----------------------------------+
```

- **Isolasi Client Android (`mobile-android/`):** Menggunakan Capacitor (`@capacitor/android`) yang membungkus hasil *static export* `desktop-tauri/frontend/out/` tanpa membawa Python, Demucs, Whisper, atau FFmpeg ke HP.
- **Cleartext LAN HTTP:** `capacitor.config.json` (`androidScheme: "http"`, `cleartext: true`) dan `AndroidManifest.xml` (`android:usesCleartextTraffic="true"`) mengizinkan WebView Android berkomunikasi langsung dengan server laptop di jaringan Wi-Fi lokal.
- **Prevent Sleep & LAN Toggle:** Saat "Enable Mobile LAN Access" diaktifkan di UI desktop, `src-tauri/src/sidecar.rs` me-restart Python Sidecar ke `0.0.0.0:<port>` dan memanggil `SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)` agar laptop tidak tertidur selama sesi streaming/pemrosesan berlangsung.

