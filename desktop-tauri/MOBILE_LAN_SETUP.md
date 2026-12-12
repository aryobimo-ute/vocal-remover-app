# Panduan Setup Mode Server LAN & Client Android (`.apk`)

Dokumen ini menjelaskan cara menghubungkan **HP Android** sebagai *client* ke **Laptop/PC (`desktop-tauri`)** sebagai *server pemroses AI* dalam satu jaringan Wi-Fi (LAN) yang sama.

---

## 1. Cara Menjalankan Mode Server LAN di Laptop

1. Jalankan aplikasi desktop di laptop (`npm run tauri:dev` atau `vocal-remover-desktop.exe`).
2. Klik tombol **"Connect Mobile (QR Code)"** di pojok kanan atas aplikasi.
3. Klik **"Aktifkan LAN"**:
   - Rust Shell akan me-restart Python Sidecar agar melakukan *binding* ke `0.0.0.0:<port>` (menerima koneksi dari Wi-Fi lokal, bukan hanya `127.0.0.1`).
   - Rust Shell otomatis mengaktifkan **Prevent Sleep** (`SetThreadExecutionState`) agar laptop tidak tidur selama Mode LAN aktif atau ada job yang berjalan (`Awake Lock`).
   - Layar laptop akan menampilkan **QR Code** serta alamat IP LAN aktif (mis. `http://192.168.1.12:8000`).
4. Jika koneksi dari HP belum masuk, klik **"Izinkan Port di Firewall"** pada modal yang sama (atau jalankan perintah `netsh` yang ditampilkan di PowerShell Administrator).

---

## 2. Cara Menghubungkan HP Android ke Laptop

1. Pastikan HP Android dan laptop terhubung ke **Wi-Fi yang sama**.
2. Buka aplikasi **Vocal Remover Client** di HP Android (atau buka browser HP).
3. Ketuk **"Hubungkan Server"** -> **"Scan QR Code dari Layar Laptop"** dan arahkan kamera ke QR Code di layar laptop, **atau** masukkan URL `http://192.168.x.x:8000` secara manual.
4. URL akan tersimpan otomatis di `localStorage` HP sehingga tidak perlu mengetik ulang selama IP laptop tidak berubah.

---

## 3. Cara Build Client Android Menjadi `.apk`

### Prasyarat Build `.apk` (Belum Terpasang di Mesin Uji)
Untuk mengompilasi proyek Android di `desktop-tauri/mobile-android/android/`, pastikan komputer memiliki:
1. **JDK 17+** (`JAVA_HOME` mengarah ke JDK 17 atau 21)
2. **Android Studio / Android SDK** (Platform SDK 34/35 + Android SDK Build-Tools, dengan `ANDROID_HOME` terset)

### Langkah Build `.apk`
```powershell
# 1. Build static frontend Next.js (menghasilkan desktop-tauri/frontend/out/)
cd desktop-tauri\frontend
npm run build

# 2. Sinkronkan aset web ke proyek Capacitor Android
cd ..\mobile-android
npx cap sync android

# 3. Build APK Debug (atau buka di Android Studio: npx cap open android)
cd android
.\gradlew.bat assembleDebug
```
File `.apk` hasil build akan berada di:
`desktop-tauri/mobile-android/android/app/build/outputs/apk/debug/app-debug.apk`

---

## 4. Troubleshooting Umum (LAN / Wi-Fi)

- **IP Laptop Berubah-ubah (DHCP):**
  Jika router mengganti IP laptop setelah *reconnect* Wi-Fi, cukup klik **"Connect Mobile (QR Code)"** di laptop dan scan ulang QR dari HP, atau atur *Static DHCP Reservation* di router Wi-Fi kamu.
- **HP Menampilkan "Disconnected / Server Sleeping" Padahal Laptop Menyala:**
  1. **Windows Firewall:** Klik **"Izinkan Port di Firewall"** di modal Connect Mobile pada aplikasi laptop.
  2. **AP Isolation / Guest Wi-Fi:** Pastikan HP dan laptop tidak terhubung ke jaringan *Guest Wi-Fi* atau router kantor yang mengaktifkan *Client/AP Isolation* (yang memblokir komunikasi antar-perangkat di Wi-Fi yang sama).
  3. **Beda Subnet / VPN:** Matikan VPN di HP maupun di laptop saat menggunakan mode LAN lokal.
- **Transpose (Pitch Shift) di Android:**
  Karena koneksi LAN memakai `http://` (bukan `https://`), WebView Android otomatis memakai mode kompatibilitas `ScriptProcessorNode` untuk transpose (tetap berjalan normal meski sedikit lebih berat di CPU dibanding `AudioWorklet`).

---

## 5. Offline Library di Android (Simpan & Mix Tanpa PC Server)

Aplikasi Android mendukung penyimpanan lagu dari library PC ke penyimpanan internal HP (`@capacitor/filesystem` `Directory.Data`) agar dapat diputar di **Tab 2 (Mixer)** dan **Tab 3 (Metronome)** tanpa perlu tersambung ke PC.

### Cara Menggunakan
1. **Unduh Lagu Saat Terhubung ke PC:**
   - Buka **Tab 2 (Pisah Instrumen & Mixer)** saat Android terhubung ke PC server.
   - Klik tombol **Simpan Offline** pada item lagu yang diinginkan. Progres unduhan per stem akan ditampilkan sampai berstatus **Offline Ready**.
   - Data yang ikut tersimpan: seluruh file stem `.wav`, metadata BPM & beat-grid sync, `mixer_settings`, data Musical Key (jika sudah dideteksi), dan Lirik Karaoke (jika sudah tersedia).
2. **Putar Saat Offline (PC Mati / Wi-Fi Terputus):**
   - Buka aplikasi Android tanpa menyalakan PC. Aplikasi otomatis masuk ke **Mode Offline** dan menampilkan seluruh lagu berstatus **Offline Ready** di Tab 2.
   - Perubahan volume/mute/solo/BPM/preset saat offline otomatis tersimpan ke metadata lokal HP.
   - Untuk mengosongkan ruang penyimpanan HP, klik **Hapus Offline** pada item lagu.

### Catatan Ukuran & Fitur Offline vs Online
- **Ukuran Penyimpanan:** Setiap lagu dengan 6 stem `.wav` stereo 44.1 kHz memakan sekitar **200–350 MB** di penyimpanan internal HP.
- **Mekanisme Unduh Hemat Memori (Anti-OOM):** Di Android, pengunduhan stem dilakukan berurutan satu per satu langsung melalui `Filesystem.downloadFile` native (`Directory.Data`) dengan *streaming* 1 KB buffer ke disk tanpa melewati memori JS/`ArrayBuffer`/Base64 *bridge*.
- **Berjalan Penuh Offline:** Mixer 6-stem, preset, loop A-B, transpose/pitch shift, metronome & beat-sync, tampilan key & lirik yang sudah terunduh, serta Tab 3 (Metronome).
- **Tetap Membutuhkan PC Server:** Tab 1 (*Hapus Vokal & Auto Subtitle*), pemisahan stem lagu baru, generate lirik AI baru, deteksi key baru, dan *reanalyze* beat via server.
