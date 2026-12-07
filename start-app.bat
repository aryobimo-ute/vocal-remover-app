@echo off
setlocal

if /i "%~1"=="backend" goto backend
if /i "%~1"=="frontend" goto frontend

cd /d "%~dp0"
if not exist "backend\.venv\Scripts\python.exe" (
    echo Backend .venv tidak ditemukan. Ikuti langkah setup backend di README.md.
    goto error
)
if not exist "frontend\node_modules\next\package.json" (
    echo Dependencies frontend tidak ditemukan. Jalankan npm install di folder frontend.
    goto error
)
where node >nul 2>&1
if errorlevel 1 (
    echo Node.js tidak ditemukan di PATH.
    goto error
)
where npm.cmd >nul 2>&1
if errorlevel 1 (
    echo npm tidak ditemukan di PATH.
    goto error
)
where ffmpeg >nul 2>&1
if errorlevel 1 (
    echo FFmpeg tidak ditemukan di PATH.
    goto error
)

powershell -NoProfile -Command "$ports = @(3000, 8000); $busy = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() | Where-Object { $ports -contains $_.Port }; if ($busy) { Write-Host ('Port sudah digunakan: ' + (($busy.Port | Sort-Object -Unique) -join ', ')); exit 1 }"
if errorlevel 1 (
    echo Hentikan aplikasi yang menggunakan port tersebut sebelum menjalankan launcher.
    goto error
)

start "Vocal Remover - Backend" "%ComSpec%" /k ""%~f0" backend"
start "Vocal Remover - Frontend" "%ComSpec%" /k ""%~f0" frontend"

echo Menunggu backend dan frontend siap, maksimal 120 detik...
powershell -NoProfile -Command "$deadline = (Get-Date).AddSeconds(120); do { try { $null = Invoke-WebRequest 'http://127.0.0.1:8000/openapi.json' -UseBasicParsing -TimeoutSec 2; $null = Invoke-WebRequest 'http://127.0.0.1:3000/' -UseBasicParsing -TimeoutSec 2; exit 0 } catch { Start-Sleep -Seconds 2 } } while ((Get-Date) -lt $deadline); exit 1"
if errorlevel 1 (
    echo Aplikasi belum siap. Periksa pesan pada jendela backend dan frontend.
    echo Tutup kedua jendela tersebut sebelum mencoba lagi.
    goto error
)

start "" "http://localhost:3000"
exit /b 0

:backend
cd /d "%~dp0backend"
set "PATH=%~dp0backend\.venv\Scripts;%PATH%"
".venv\Scripts\python.exe" -m uvicorn main:app --host 127.0.0.1 --port 8000
echo Backend berhenti. Periksa pesan di atas, lalu tutup jendela ini.
exit /b

:frontend
cd /d "%~dp0frontend"
call npm.cmd run dev -- --hostname 127.0.0.1 --port 3000
echo Frontend berhenti. Periksa pesan di atas, lalu tutup jendela ini.
exit /b

:error
pause
exit /b 1
