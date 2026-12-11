@echo off
setlocal EnableExtensions

cd /d "%~dp0"
set "ROOT_DIR=%~dp0"
if "%ROOT_DIR:~-1%"=="\" set "ROOT_DIR=%ROOT_DIR:~0,-1%"

title Vocal Remover Studio - Build Standalone Installer

echo ============================================================================
echo   Vocal Remover Studio - Build Standalone Installer
echo ============================================================================
echo Folder Proyek: "%ROOT_DIR%"
echo.

REM [0/4] Cek Prasyarat Environment
echo [0/4] Memeriksa Node.js dan Rust Cargo...
where npm.cmd >nul 2>&1
if errorlevel 1 (
    echo [ERROR] npm.cmd tidak ditemukan di PATH. Pastikan Node.js sudah terinstal.
    goto :error
)

where cargo >nul 2>&1
if errorlevel 1 (
    echo [ERROR] cargo tidak ditemukan di PATH. Pastikan Rust sudah terinstal.
    goto :error
)

REM [1/4] Deteksi Python .venv
echo.
echo [1/4] Mendeteksi virtual environment Python...
set "PYTHON_EXE="

if exist "%ROOT_DIR%\python-sidecar\.venv\Scripts\python.exe" (
    set "PYTHON_EXE=%ROOT_DIR%\python-sidecar\.venv\Scripts\python.exe"
)

if not defined PYTHON_EXE (
    if exist "%ROOT_DIR%\..\backend\.venv\Scripts\python.exe" (
        set "PYTHON_EXE=%ROOT_DIR%\..\backend\.venv\Scripts\python.exe"
    )
)

if not defined PYTHON_EXE (
    if exist "%ROOT_DIR%\..\.venv\Scripts\python.exe" (
        set "PYTHON_EXE=%ROOT_DIR%\..\.venv\Scripts\python.exe"
    )
)

if not defined PYTHON_EXE (
    echo [ERROR] Virtual environment Python .venv tidak ditemukan.
    echo         Pastikan .venv tersedia di python-sidecar\.venv atau ..\backend\.venv
    goto :error
)

echo       Menggunakan Python: "%PYTHON_EXE%"

"%PYTHON_EXE%" -m PyInstaller --version >nul 2>&1
if errorlevel 1 (
    echo       PyInstaller belum terpasang, menginstal ke .venv...
    "%PYTHON_EXE%" -m pip install --upgrade pyinstaller
    if errorlevel 1 (
        echo [ERROR] Gagal menginstal PyInstaller.
        goto :error
    )
)

REM [2/4] Build Python Sidecar
echo.
echo [2/4] Mem-bundle Python Sidecar...
if not exist "%ROOT_DIR%\python-sidecar\build_sidecar.py" (
    echo [ERROR] File build_sidecar.py tidak ditemukan.
    goto :error
)

pushd "%ROOT_DIR%\python-sidecar"
"%PYTHON_EXE%" build_sidecar.py
if errorlevel 1 (
    popd
    echo [ERROR] Gagal mem-bundle Python Sidecar.
    goto :error
)
popd

set "SIDECAR_BIN_DIR=%ROOT_DIR%\src-tauri\binaries\vocal-remover-sidecar-x86_64-pc-windows-msvc"
if not exist "%SIDECAR_BIN_DIR%" (
    echo [ERROR] Folder hasil sidecar tidak ditemukan di "%SIDECAR_BIN_DIR%"
    goto :error
)

REM [3/4] Salin ffmpeg.exe dan ffprobe.exe jika tersedia di PATH
echo.
echo [3/4] Menyalin FFmpeg dan FFprobe ke bundle sidecar...
for /f "delims=" %%F in ('where ffmpeg 2^>nul') do (
    if not exist "%SIDECAR_BIN_DIR%\ffmpeg.exe" (
        copy /y "%%F" "%SIDECAR_BIN_DIR%\ffmpeg.exe" >nul
        if not errorlevel 1 echo       + Disalin: %%F
    )
)
if not exist "%SIDECAR_BIN_DIR%\ffmpeg.exe" (
    echo       [INFO] ffmpeg.exe tidak ditemukan di PATH. PC tujuan perlu instal FFmpeg terpisah.
)

for /f "delims=" %%F in ('where ffprobe 2^>nul') do (
    if not exist "%SIDECAR_BIN_DIR%\ffprobe.exe" (
        copy /y "%%F" "%SIDECAR_BIN_DIR%\ffprobe.exe" >nul
        if not errorlevel 1 echo       + Disalin: %%F
    )
)
if not exist "%SIDECAR_BIN_DIR%\ffprobe.exe" (
    echo       [INFO] ffprobe.exe tidak ditemukan di PATH.
)

REM [4/4] Install node_modules jika belum ada dan Build Tauri Installer
echo.
echo [4/4] Menjalankan build aplikasi desktop Tauri...
if not exist "%ROOT_DIR%\node_modules" (
    echo       Folder node_modules belum ada, menjalankan npm install...
    call npm.cmd install
    if errorlevel 1 (
        echo [ERROR] npm install gagal.
        goto :error
    )
)

call npm.cmd run tauri:build
if errorlevel 1 (
    echo [ERROR] Proses npm run tauri:build gagal.
    goto :error
)

set "NSIS_DIR=%ROOT_DIR%\src-tauri\target\release\bundle\nsis"

echo.
echo ============================================================================
echo   BUILD SELESAI!
echo ============================================================================
if exist "%NSIS_DIR%" (
    echo File installer siap distribusi di:
    echo   "%NSIS_DIR%"
    dir /b "%NSIS_DIR%\*.exe" 2>nul
) else (
    echo Folder output release:
    echo   "%ROOT_DIR%\src-tauri\target\release"
)
echo.
set /p "OPEN_EXPLORER=Buka folder installer di Windows Explorer sekarang? (Y/N): "
if /i "%OPEN_EXPLORER%"=="Y" (
    if exist "%NSIS_DIR%" (
        explorer.exe "%NSIS_DIR%"
    )
)
echo.
pause
exit /b 0

:error
echo.
echo ============================================================================
echo   BUILD DIHENTIKAN KARENA TERJADI KESALAHAN.
echo ============================================================================
pause
exit /b 1