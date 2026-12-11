@echo off
setlocal EnableDelayedExpansion

cd /d "%~dp0"
set "ROOT_DIR=%~dp0"
if "%ROOT_DIR:~-1%"=="\" set "ROOT_DIR=%ROOT_DIR:~0,-1%"

echo ============================================================================
echo   Vocal Remover Studio - Build Standalone Installer (.exe)
echo ============================================================================
echo.

REM 1. Deteksi Python .venv (prioritas: python-sidecar\.venv lalu ..\backend\.venv)
set "PYTHON_EXE="
if exist "%ROOT_DIR%\python-sidecar\.venv\Scripts\python.exe" (
    set "PYTHON_EXE=%ROOT_DIR%\python-sidecar\.venv\Scripts\python.exe"
) else if exist "%ROOT_DIR%\..\backend\.venv\Scripts\python.exe" (
    set "PYTHON_EXE=%ROOT_DIR%\..\backend\.venv\Scripts\python.exe"
) else (
    echo [ERROR] Virtual environment Python (.venv) tidak ditemukan.
    echo         Buat .venv di desktop-tauri\python-sidecar\ atau pastikan ..\backend\.venv tersedia.
    goto :error
)
echo [1/4] Menggunakan Python: "%PYTHON_EXE%"

REM Cek PyInstaller, install otomatis jika belum ada
"%PYTHON_EXE%" -m PyInstaller --version >nul 2>&1
if errorlevel 1 (
    echo       PyInstaller belum terpasang, menginstal ke .venv...
    "%PYTHON_EXE%" -m pip install pyinstaller
    if errorlevel 1 (
        echo [ERROR] Gagal menginstal PyInstaller.
        goto :error
    )
)

REM 2. Build Python Sidecar menjadi executable standalone via PyInstaller
echo.
echo [2/4] Mem-bundle Python Sidecar (build_sidecar.py)...
pushd "%ROOT_DIR%\python-sidecar"
"%PYTHON_EXE%" build_sidecar.py
if errorlevel 1 (
    popd
    echo [ERROR] Gagal mem-bundle Python Sidecar.
    goto :error
)
popd

set "SIDECAR_BIN_DIR=%ROOT_DIR%\src-tauri\binaries\vocal-remover-sidecar-x86_64-pc-windows-msvc"

REM 3. Salin ffmpeg.exe dan ffprobe.exe ke folder binaries sidecar jika tersedia di PATH
echo.
echo [3/4] Menyalin FFmpeg & FFprobe ke bundle sidecar...
for /f "delims=" %%F in ('where ffmpeg 2^>nul') do (
    if not exist "%SIDECAR_BIN_DIR%\ffmpeg.exe" (
        copy /y "%%F" "%SIDECAR_BIN_DIR%\ffmpeg.exe" >nul
        echo       + Disalin: %%F
    )
)
if not exist "%SIDECAR_BIN_DIR%\ffmpeg.exe" (
    echo [INFO] ffmpeg.exe tidak ditemukan di PATH. PC tujuan perlu menginstal FFmpeg secara terpisah.
)

for /f "delims=" %%F in ('where ffprobe 2^>nul') do (
    if not exist "%SIDECAR_BIN_DIR%\ffprobe.exe" (
        copy /y "%%F" "%SIDECAR_BIN_DIR%\ffprobe.exe" >nul
        echo       + Disalin: %%F
    )
)
if not exist "%SIDECAR_BIN_DIR%\ffprobe.exe" (
    echo [INFO] ffprobe.exe tidak ditemukan di PATH.
)

REM 4. Build Frontend Static + Tauri Installer (.exe / .msi)
echo.
echo [4/4] Menjalankan npm run tauri:build...
call npm.cmd run tauri:build
if errorlevel 1 (
    echo [ERROR] Proses npm run tauri:build gagal.
    goto :error
)

set "NSIS_DIR=%ROOT_DIR%\src-tauri\target\release\bundle\nsis"
set "SETUP_EXE=%NSIS_DIR%\Vocal Remover Studio_1.0.0_x64-setup.exe"

echo.
echo ============================================================================
echo   BUILD SELESAI!
echo ============================================================================
echo Installer NSIS:
echo   "%SETUP_EXE%"
echo.
set /p "OPEN_EXPLORER=Buka folder installer di Windows Explorer sekarang? (Y/N): "
if /i "%OPEN_EXPLORER%"=="Y" (
    if exist "%NSIS_DIR%" (
        explorer.exe "%NSIS_DIR%"
    )
)
exit /b 0

:error
echo.
echo Build dihentikan karena terjadi kesalahan.
pause
exit /b 1
