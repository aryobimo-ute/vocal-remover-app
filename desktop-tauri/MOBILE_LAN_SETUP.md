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
