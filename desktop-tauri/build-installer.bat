@echo off
setlocal EnableExtensions

cd /d "%~dp0"
set "ROOT_DIR=%~dp0"
if "%ROOT_DIR:~-1%"=="\" set "ROOT_DIR=%ROOT_DIR:~0,-1%"

set "NO_PAUSE=0"
set "TARGET_HW="

:parse_args
if "%~1"=="" goto :args_done
if /i "%~1"=="--no-pause" set "NO_PAUSE=1"
if /i "%~1"=="cpu" set "TARGET_HW=cpu"
if /i "%~1"=="--cpu" set "TARGET_HW=cpu"
if /i "%~1"=="1" set "TARGET_HW=cpu"
if /i "%~1"=="cuda" set "TARGET_HW=cuda"
if /i "%~1"=="nvidia" set "TARGET_HW=cuda"
if /i "%~1"=="--cuda" set "TARGET_HW=cuda"
if /i "%~1"=="--nvidia" set "TARGET_HW=cuda"
if /i "%~1"=="2" set "TARGET_HW=cuda"
shift
goto :parse_args

:args_done
title Vocal Remover Studio - Build Standalone Installer

echo ============================================================================
echo   Vocal Remover Studio - Build Standalone Installer
echo ============================================================================
echo Folder Proyek: "%ROOT_DIR%"
echo.

if defined TARGET_HW goto :hw_selected

echo ============================================================================
echo   Pilih Target Hardware untuk Build Installer:
echo ============================================================================
echo   [1] CPU              - Universal untuk semua PC Windows, ukuran ringkas
echo   [2] GPU NVIDIA CUDA  - Akselerasi GPU NVIDIA ^(PyTorch CUDA cu124^)
echo.
echo   [Catatan] GPU AMD / Intel Arc ^(ROCm/DirectML^) belum didukung di Windows
echo             oleh stack Demucs + Faster-Whisper/CTranslate2 proyek ini.
echo ============================================================================
set "HW_CHOICE="
set /p "HW_CHOICE=Masukkan pilihan [1/2] (default 1): "
if defined HW_CHOICE set "HW_CHOICE=%HW_CHOICE: =%"

if "%HW_CHOICE%"=="" set "TARGET_HW=cpu"
if "%HW_CHOICE%"=="1" set "TARGET_HW=cpu"
if "%HW_CHOICE%"=="2" set "TARGET_HW=cuda"

if not defined TARGET_HW (
    echo [ERROR] Pilihan "%HW_CHOICE%" tidak valid. Gunakan 1 ^(CPU^) atau 2 ^(NVIDIA CUDA^).
    goto :error
)

:hw_selected

echo Target Hardware Dipilih: %TARGET_HW%
echo.

REM [0/5] Cek Prasyarat Environment (Node.js & Rust Cargo)
echo [0/5] Memeriksa Node.js dan Rust Cargo...

where npm.cmd >nul 2>&1
if errorlevel 1 (
    if exist "%ProgramFiles%\nodejs\npm.cmd" (
        set "PATH=%ProgramFiles%\nodejs;%PATH%"
    ) else (
        if exist "%LocalAppData%\Programs\nodejs\npm.cmd" (
            set "PATH=%LocalAppData%\Programs\nodejs;%PATH%"
        )
    )
)
where npm.cmd >nul 2>&1
if errorlevel 1 (
    echo [ERROR] npm.cmd tidak ditemukan di PATH. Pastikan Node.js LTS sudah terinstal.
    goto :error
)

where cargo.exe >nul 2>&1
if errorlevel 1 (
    if defined CARGO_HOME if exist "%CARGO_HOME%\bin\cargo.exe" (
        set "PATH=%CARGO_HOME%\bin;%PATH%"
    ) else (
        if exist "%USERPROFILE%\.cargo\bin\cargo.exe" (
            set "PATH=%USERPROFILE%\.cargo\bin;%PATH%"
        )
    )
)
where cargo.exe >nul 2>&1
if errorlevel 1 (
    echo [ERROR] cargo.exe tidak ditemukan di PATH atau %%USERPROFILE%%\.cargo\bin.
    echo         Pastikan Rust Toolchain sudah terinstal dari https://rustup.rs/
    echo         serta Visual Studio C++ Build Tools sudah terpasang.
    goto :error
)

REM [1/5] Deteksi Python .venv
echo.
echo [1/5] Mendeteksi virtual environment Python...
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

REM [2/5] Verifikasi / Siapkan PyTorch Sesuai Target Hardware
echo.
echo [2/5] Memeriksa dan menyiapkan PyTorch untuk mode %TARGET_HW%...

if /i "%TARGET_HW%"=="cpu" goto :prep_cpu
goto :prep_cuda

:prep_cpu
"%PYTHON_EXE%" -c "import sys, torch; v = torch.__version__; print('      PyTorch saat ini:', v); sys.exit(2 if '+cu' in v else 0)"
if errorlevel 2 (
    echo       Mengganti PyTorch CUDA ke versi CPU ^(+cpu^)...
    "%PYTHON_EXE%" -m pip install --force-reinstall --no-deps torch --index-url https://download.pytorch.org/whl/cpu
    if errorlevel 1 (
        echo [ERROR] Gagal menginstal PyTorch versi CPU.
        goto :error
    )
) else (
    if errorlevel 1 (
        echo [ERROR] Gagal memeriksa versi PyTorch di .venv.
        goto :error
    )
)
"%PYTHON_EXE%" -c "import torch; print('      Terverifikasi CPU build:', torch.__version__, '| cuda_available =', torch.cuda.is_available())"
if errorlevel 1 (
    echo [ERROR] Verifikasi PyTorch CPU gagal.
    goto :error
)
goto :prep_done

:prep_cuda
"%PYTHON_EXE%" -c "import sys, torch; v = torch.__version__; print('      PyTorch saat ini:', v); sys.exit(0 if '+cu' in v else 2)"
if errorlevel 2 (
    echo       Menginstal PyTorch CUDA ^(cu124^) ke .venv...
    "%PYTHON_EXE%" -m pip install --force-reinstall --no-deps torch --index-url https://download.pytorch.org/whl/cu124
    if errorlevel 1 (
        echo [ERROR] Gagal menginstal PyTorch CUDA ^(cu124^). Periksa koneksi internet atau kompatibilitas versi Python.
        goto :error
    )
) else (
    if errorlevel 1 (
        echo [ERROR] Gagal memeriksa versi PyTorch di .venv.
        goto :error
    )
)
"%PYTHON_EXE%" -c "import sys, torch; v = torch.__version__; avail = torch.cuda.is_available(); print('      Terverifikasi CUDA build:', v, '| cuda_available =', avail); sys.exit(2 if '+cpu' in v else 0)"
if errorlevel 2 (
    echo [ERROR] PyTorch masih versi +cpu setelah instalasi CUDA. Build dibatalkan agar tidak salah membungkus CPU-only.
    goto :error
)
if errorlevel 1 (
    echo [ERROR] Verifikasi PyTorch CUDA gagal.
    goto :error
)
"%PYTHON_EXE%" -c "import torch; exit(0 if torch.cuda.is_available() else 1)" >nul 2>&1
if errorlevel 1 (
    echo       [INFO] torch.cuda.is_available^(^)=False di PC build ini ^(kemungkinan tidak ada GPU/driver NVIDIA di PC build^).
    echo              Wheel CUDA tetap dibundel dan akan aktif di PC tujuan yang memiliki GPU + Driver NVIDIA.
)

:prep_done

REM [3/5] Build Python Sidecar
echo.
echo [3/5] Mem-bundle Python Sidecar...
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
set "SIDECAR_EXE=%SIDECAR_BIN_DIR%\vocal-remover-sidecar-x86_64-pc-windows-msvc.exe"
if not exist "%SIDECAR_EXE%" (
    echo [ERROR] Binary sidecar tidak ditemukan di "%SIDECAR_EXE%"
    goto :error
)

REM [4/5] Salin ffmpeg.exe dan ffprobe.exe jika tersedia di PATH
echo.
echo [4/5] Menyalin FFmpeg dan FFprobe ke bundle sidecar...
for /f "delims=" %%F in ('where ffmpeg.exe 2^>nul') do (
    if not exist "%SIDECAR_BIN_DIR%\ffmpeg.exe" (
        copy /y "%%F" "%SIDECAR_BIN_DIR%\ffmpeg.exe" >nul
        if not errorlevel 1 echo       + Disalin: %%F
    )
)
if not exist "%SIDECAR_BIN_DIR%\ffmpeg.exe" (
    echo       [INFO] ffmpeg.exe tidak ditemukan di PATH. PC tujuan perlu instal FFmpeg terpisah.
)

for /f "delims=" %%F in ('where ffprobe.exe 2^>nul') do (
    if not exist "%SIDECAR_BIN_DIR%\ffprobe.exe" (
        copy /y "%%F" "%SIDECAR_BIN_DIR%\ffprobe.exe" >nul
        if not errorlevel 1 echo       + Disalin: %%F
    )
)
if not exist "%SIDECAR_BIN_DIR%\ffprobe.exe" (
    echo       [INFO] ffprobe.exe tidak ditemukan di PATH.
)

REM [5/5] Install node_modules (root & frontend) jika belum ada dan Build Tauri Installer
echo.
echo [5/5] Menjalankan build aplikasi desktop Tauri...
if not exist "%ROOT_DIR%\node_modules" (
    echo       Folder node_modules root belum ada, menjalankan npm install...
    call npm.cmd install
    if errorlevel 1 (
        echo [ERROR] npm install di desktop-tauri gagal.
        goto :error
    )
)

if not exist "%ROOT_DIR%\frontend\node_modules" (
    echo       Folder frontend\node_modules belum ada, menjalankan npm install di frontend...
    call npm.cmd --prefix "%ROOT_DIR%\frontend" install
    if errorlevel 1 (
        echo [ERROR] npm install di desktop-tauri\frontend gagal.
        goto :error
    )
)

set "OUT_DIR="
if /i "%TARGET_HW%"=="cuda" goto :build_cuda

:build_cpu
call npm.cmd run tauri:build
if errorlevel 1 (
    echo [ERROR] Proses npm run tauri:build gagal.
    goto :error
)
set "OUT_DIR=%ROOT_DIR%\src-tauri\target\release\bundle\nsis"
goto :build_done

:build_cuda
echo       Mode NVIDIA CUDA ^(~4.5 GB^) melebihi batas 2 GB installer MSI/NSIS 32-bit.
echo       Mem-build executable Tauri ^(--no-bundle^) dan mengemas paket Portable ZIP...
call npm.cmd run tauri -- build --no-bundle
if errorlevel 1 (
    echo [ERROR] Proses tauri build --no-bundle gagal.
    goto :error
)

set "RELEASE_DIR=%ROOT_DIR%\src-tauri\target\release"
set "PORTABLE_DIR=%RELEASE_DIR%\bundle\portable"
set "PORTABLE_ZIP=%PORTABLE_DIR%\Vocal Remover Studio_1.0.0_x64-cuda-portable.zip"
if not exist "%PORTABLE_DIR%" mkdir "%PORTABLE_DIR%"

where tar.exe >nul 2>&1
if errorlevel 1 (
    echo       [INFO] tar.exe tidak ditemukan; output siap pakai tersedia di:
    echo              "%RELEASE_DIR%\vocal-remover-desktop.exe" + folder "binaries"
    set "OUT_DIR=%RELEASE_DIR%"
    goto :build_done
)

echo       Mengarsipkan ke "%PORTABLE_ZIP%"...
pushd "%RELEASE_DIR%"
if exist "%PORTABLE_ZIP%" del /f /q "%PORTABLE_ZIP%"
tar.exe -a -c -f "%PORTABLE_ZIP%" "vocal-remover-desktop.exe" "binaries"
if errorlevel 1 (
    popd
    echo [ERROR] Gagal membuat arsip Portable ZIP CUDA.
    goto :error
)
popd
set "OUT_DIR=%PORTABLE_DIR%"

:build_done
echo.
echo ============================================================================
echo   BUILD SELESAI! ^(Mode: %TARGET_HW%^)
echo ============================================================================
if exist "%OUT_DIR%" (
    echo Output siap distribusi di:
    echo   "%OUT_DIR%"
    dir /b "%OUT_DIR%\*.exe" "%OUT_DIR%\*.zip" 2>nul
) else (
    echo Folder output release:
    echo   "%ROOT_DIR%\src-tauri\target\release"
)
echo.
if "%NO_PAUSE%"=="0" (
    set /p "OPEN_EXPLORER=Buka folder output di Windows Explorer sekarang? (Y/N): "
    if /i "%OPEN_EXPLORER%"=="Y" (
        if exist "%OUT_DIR%" (
            explorer.exe "%OUT_DIR%"
        )
    )
    echo.
    pause
)
exit /b 0

:error
echo.
echo ============================================================================
echo   BUILD DIHENTIKAN KARENA TERJADI KESALAHAN.
echo ============================================================================
if "%NO_PAUSE%"=="0" pause
exit /b 1
