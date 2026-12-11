import asyncio
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Optional

from .audio_analysis import best_grid_for_job
from .config import ANALYSIS_VERSION, BASE_DIR, STEMS_6S, detect_hardware
from .library import load_stem_library, save_stem_to_library
from .lyrics import (
    JobCancelledError,
    build_cues,
    detect_sung_language,
    get_whisper_model,
    layout_cues,
    transcribe_words,
    write_ass,
    write_srt,
)

PERCENT_RE = re.compile(r"(\d{1,3}(?:\.\d+)?)%")
WIN_FLAGS = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0


def _module_cmd(mod_name: str, *args: str) -> list[str]:
    if getattr(sys, "frozen", False):
        return [sys.executable, "--run-module", mod_name, *args]
    return [sys.executable, "-m", mod_name, *args]

jobs: dict[str, dict] = {}
jobs_lock = threading.RLock()
active_procs: dict[str, set[subprocess.Popen]] = {}
cancelled_jobs: set[str] = set()
job_subscribers: dict[str, set[tuple[asyncio.AbstractEventLoop, asyncio.Queue]]] = {}

lyrics_state: dict[str, dict] = {}
lyrics_lock = threading.RLock()
lyrics_cancelled: set[str] = set()
lyrics_subscribers: dict[str, set[tuple[asyncio.AbstractEventLoop, asyncio.Queue]]] = {}


def _snapshot_job(job_id: str) -> Optional[dict]:
    with jobs_lock:
        data = jobs.get(job_id)
        if not data:
            return None
        return {
            **data,
            "logs": list(data.get("logs", [])),
            "stems": list(data.get("stems", [])),
        }


def publish_job(job_id: str):
    snap = _snapshot_job(job_id)
    if snap is None:
        return
    with jobs_lock:
        subs = list(job_subscribers.get(job_id, ()))
    for loop, q in subs:
        try:
            loop.call_soon_threadsafe(q.put_nowait, snap)
        except Exception:
            pass


def add_job_subscriber(job_id: str, loop: asyncio.AbstractEventLoop, q: asyncio.Queue):
    with jobs_lock:
        job_subscribers.setdefault(job_id, set()).add((loop, q))


def remove_job_subscriber(job_id: str, loop: asyncio.AbstractEventLoop, q: asyncio.Queue):
    with jobs_lock:
        subs = job_subscribers.get(job_id)
        if subs:
            subs.discard((loop, q))
            if not subs:
                job_subscribers.pop(job_id, None)


def is_job_cancelled(job_id: str) -> bool:
    with jobs_lock:
        return job_id in cancelled_jobs


def log_step(job_id: str, step: str, message: str, progress: Optional[int] = None):
    ts = time.strftime("%H:%M:%S")
    line = f"[{ts}] [{job_id[:8]}] [{step}] {message}"
    print(line, flush=True)
    with jobs_lock:
        if job_id in jobs:
            jobs[job_id]["step"] = step
            jobs[job_id]["message"] = message
            jobs[job_id]["logs"].append(line)
            if progress is not None:
                jobs[job_id]["progress"] = max(0, min(100, int(round(progress))))
    publish_job(job_id)


def _kill_process_tree(proc: subprocess.Popen):
    if proc.poll() is not None:
        return
    try:
        if os.name == "nt":
            subprocess.run(
                ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=WIN_FLAGS,
                timeout=5,
            )
        else:
            proc.kill()
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass


def _cleanup_job_temp_dir(job_id: str):
    """Hapus folder kerja sementara jika job dibatalkan dan bukan item library tersimpan."""
    try:
        saved_ids = {item.get("job_id") for item in load_stem_library()}
        if job_id in saved_ids:
            return
        job_dir = BASE_DIR / os.path.basename(job_id)
        if job_dir.exists():
            shutil.rmtree(job_dir, ignore_errors=True)
    except Exception as exc:
        print(f"[CLEANUP] gagal membersihkan folder {job_id[:8]}: {exc}", flush=True)


def cancel_job(job_id: str) -> bool:
    with jobs_lock:
        if job_id not in jobs:
            return False
        status = jobs[job_id].get("status")
        if status in ("completed", "failed", "cancelled"):
            return True
        cancelled_jobs.add(job_id)
        procs = list(active_procs.get(job_id, ()))

    for p in procs:
        _kill_process_tree(p)

    with jobs_lock:
        if job_id in jobs:
            jobs[job_id]["status"] = "cancelled"
            jobs[job_id]["step"] = "CANCELLED"
            jobs[job_id]["message"] = "Proses dibatalkan oleh pengguna."
            jobs[job_id]["logs"].append(
                f"[{time.strftime('%H:%M:%S')}] [{job_id[:8]}] [CANCELLED] Proses dibatalkan & file sementara dibersihkan."
            )
    publish_job(job_id)
    _cleanup_job_temp_dir(job_id)
    return True


def shutdown_all_jobs():
    with jobs_lock:
        processing_ids = [
            jid for jid, data in jobs.items() if data.get("status") == "processing"
        ]
    for jid in processing_ids:
        cancel_job(jid)


def run_cmd_with_log(
    job_id: str,
    step: str,
    cmd: list[str],
    label: str,
    start_pct: Optional[int] = None,
    end_pct: Optional[int] = None,
    cwd: Optional[Path] = None,
):
    if is_job_cancelled(job_id):
        raise JobCancelledError(f"{label} dibatalkan sebelum dimulai.")

    start = time.perf_counter()
    log_step(job_id, step, f"Mulai {label}...", progress=start_pct)
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
        cwd=str(cwd) if cwd else None,
        creationflags=WIN_FLAGS,
    )
    with jobs_lock:
        active_procs.setdefault(job_id, set()).add(proc)

    last_emit = 0.0
    try:
        assert proc.stdout is not None
        for raw_line in proc.stdout:
            if is_job_cancelled(job_id):
                _kill_process_tree(proc)
                raise JobCancelledError(f"{label} dibatalkan oleh pengguna.")
            clean = raw_line.strip()
            if not clean:
                continue

            match = PERCENT_RE.search(clean)
            updated = False
            if match and start_pct is not None and end_pct is not None:
                sub_pct = max(0.0, min(100.0, float(match.group(1))))
                mapped = start_pct + (end_pct - start_pct) * (sub_pct / 100.0)
                with jobs_lock:
                    if job_id in jobs:
                        jobs[job_id]["progress"] = int(round(mapped))
                        jobs[job_id]["message"] = f"{label} ({int(round(sub_pct))}%)"
                        updated = True

            if any(k in clean.lower() for k in ["%", "frame=", "time=", "error", "warning", "separating", "download"]):
                print(f"    -> {clean}", flush=True)

            now = time.monotonic()
            if updated and now - last_emit >= 0.25:
                last_emit = now
                publish_job(job_id)

        proc.wait()
        if is_job_cancelled(job_id):
            raise JobCancelledError(f"{label} dibatalkan oleh pengguna.")
        elapsed = time.perf_counter() - start
        if proc.returncode != 0:
            raise RuntimeError(f"{label} gagal (exit code {proc.returncode})")
        log_step(job_id, step, f"Selesai {label} ({elapsed:.1f}s)", progress=end_pct)
    finally:
        with jobs_lock:
            pset = active_procs.get(job_id)
            if pset:
                pset.discard(proc)
                if not pset:
                    active_procs.pop(job_id, None)


def download_from_youtube(
    job_id: str, url: str, job_dir: Path, prefer_audio_only: bool
) -> tuple[Path, bool]:
    out_template = str(job_dir / "yt_source.%(ext)s")
    base_cmd = [*_module_cmd("yt_dlp", "--no-playlist", "--newline")]
    if prefer_audio_only:
        cmd = [
            *base_cmd,
            "-f",
            "bestaudio/best",
            "-o",
            out_template,
            url,
        ]
    else:
        cmd = [
            *base_cmd,
            "-f",
            "bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best",
            "--merge-output-format",
            "mp4",
            "-o",
            out_template,
            url,
        ]

    run_cmd_with_log(
        job_id, "YT_DLP", cmd, "unduh media dari link YouTube", start_pct=2, end_pct=15
    )

    matches = [p for p in job_dir.glob("yt_source.*") if p.is_file()]
    if not matches:
        raise RuntimeError("File hasil unduhan YouTube tidak ditemukan.")

    downloaded = matches[0]
    video_exts = {".mp4", ".mkv", ".webm", ".mov"}
    is_video = (not prefer_audio_only) and (downloaded.suffix.lower() in video_exts)
    return downloaded, is_video


def probe_video_size(path: Path) -> tuple[int, int]:
    try:
        out = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=width,height",
                "-of",
                "csv=s=x:p=0",
                str(path),
            ],
            capture_output=True,
            text=True,
            timeout=30,
            creationflags=WIN_FLAGS,
        ).stdout.strip().splitlines()[0]
        w, h = out.split("x")
        return int(w), int(h)
    except Exception:
        return 1920, 1080


def probe_video_codec(path: Path) -> Optional[str]:
    try:
        out = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=codec_name",
                "-of",
                "csv=p=0",
                str(path),
            ],
            capture_output=True,
            text=True,
            timeout=30,
            creationflags=WIN_FLAGS,
        ).stdout.strip().splitlines()
        return out[0].strip().lower() if out else None
    except Exception:
        return None


def execute_job(
    job_id: str,
    input_path: Path,
    is_video: bool,
    job_dir: Path,
    output_mode: str = "auto",
    language: str = "auto",
    subtitle_style: str = "karaoke",
):
    total_start = time.perf_counter()
    hw = detect_hardware()
    try:
        if subtitle_style not in ("karaoke", "classic", "none"):
            subtitle_style = "karaoke"
        treat_as_video = is_video and (output_mode != "audio")

        wav_path = job_dir / "source.wav"
        run_cmd_with_log(
            job_id,
            "1/4 EXTRACT",
            [
                "ffmpeg",
                "-i",
                str(input_path),
                "-vn",
                "-acodec",
                "pcm_s16le",
                "-ar",
                "44100",
                "-ac",
                "2",
                str(wav_path),
                "-y",
            ],
            "ekstraksi audio WAV",
            start_pct=15,
            end_pct=22,
        )

        demucs_out = job_dir / "demucs_out"
        dev = hw["demucs_device"]
        run_cmd_with_log(
            job_id,
            "2/4 DEMUCS",
            _module_cmd(
                "demucs",
                "-d",
                dev,
                "-n",
                "htdemucs",
                "--two-stems=vocals",
                str(wav_path),
                "-o",
                str(demucs_out),
            ),
            f"pemisahan vokal Demucs ({dev.upper()})",
            start_pct=22,
            end_pct=68 if treat_as_video else 88,
        )

        vocal_wav = demucs_out / "htdemucs" / "source" / "vocals.wav"
        no_vocal_wav = demucs_out / "htdemucs" / "source" / "no_vocals.wav"

        if not treat_as_video:
            out_mp3 = job_dir / "instrumental.mp3"
            run_cmd_with_log(
                job_id,
                "3/3 EXPORT",
                [
                    "ffmpeg",
                    "-i",
                    str(no_vocal_wav),
                    "-codec:a",
                    "libmp3lame",
                    "-q:a",
                    "2",
                    str(out_mp3),
                    "-y",
                ],
                "encode MP3 instrumental",
                start_pct=88,
                end_pct=99,
            )
            total_s = time.perf_counter() - total_start
            with jobs_lock:
                jobs[job_id]["status"] = "completed"
                jobs[job_id]["result"] = {
                    "job_id": job_id,
                    "type": "audio",
                    "download_file": "instrumental.mp3",
                }
            log_step(job_id, "DONE", f"Semua selesai dalam {total_s:.1f}s", progress=100)
            return

        t_wh = time.perf_counter()
        log_step(
            job_id,
            "3/4 WHISPER",
            f"Memuat model Whisper ({hw['whisper_model']} • {hw['whisper_device'].upper()})...",
            progress=70,
        )
        model = get_whisper_model()
        if is_job_cancelled(job_id):
            raise JobCancelledError("Proses dibatalkan oleh pengguna.")

        lang: Optional[str] = None if (not language or language == "auto") else language
        if lang is None:
            lang = detect_sung_language(model, vocal_wav)
            log_step(
                job_id,
                "3/4 WHISPER",
                f"Bahasa lagu terdeteksi: {lang or 'tidak pasti (otomatis)'}",
                progress=71,
            )
        else:
            log_step(job_id, "3/4 WHISPER", f"Bahasa dipilih manual: {lang}", progress=71)

        def on_whisper_progress(pct: int, msg: str):
            with jobs_lock:
                if job_id in jobs:
                    jobs[job_id]["progress"] = pct
                    jobs[job_id]["message"] = msg
            publish_job(job_id)

        words = transcribe_words(
            model,
            vocal_wav,
            lang,
            progress_cb=on_whisper_progress,
            cancel_check=lambda: is_job_cancelled(job_id),
        )
        laid = layout_cues(build_cues(words))
        if not laid:
            log_step(job_id, "3/4 WHISPER", "Peringatan: tidak ada lirik yang terdeteksi.", progress=85)

        karaoke = subtitle_style != "classic"
        srt_path = job_dir / "subtitle.srt"
        ass_path = job_dir / "subtitle.ass"
        abs_input = input_path.resolve()
        width, height = probe_video_size(abs_input)
        write_srt(srt_path, laid)
        write_ass(ass_path, laid, width, height, karaoke)
        log_step(
            job_id,
            "3/4 WHISPER",
            f"Selesai transkripsi ({len(laid)} baris, {len(words)} kata) dalam {time.perf_counter() - t_wh:.1f}s",
            progress=85,
        )

        if subtitle_style == "none":
            out_video = job_dir / "output_no_vocal.mp4"
            if probe_video_codec(abs_input) == "h264":
                vcodec = ["-c:v", "copy"]
            else:
                vcodec = [
                    "-c:v",
                    "libx264",
                    "-preset",
                    "veryfast",
                    "-crf",
                    "20",
                    "-pix_fmt",
                    "yuv420p",
                    "-vf",
                    "scale=trunc(iw/2)*2:trunc(ih/2)*2",
                ]
            run_cmd_with_log(
                job_id,
                "4/4 MUXING",
                [
                    "ffmpeg",
                    "-i",
                    str(abs_input),
                    "-i",
                    str(no_vocal_wav.resolve()),
                    "-map",
                    "0:v:0",
                    "-map",
                    "1:a:0",
                    *vcodec,
                    "-c:a",
                    "aac",
                    "-b:a",
                    "192k",
                    "-movflags",
                    "+faststart",
                    str(out_video.resolve()),
                    "-y",
                ],
                "gabung video + audio tanpa vokal (tanpa subtitle tertanam)",
                start_pct=85,
                end_pct=99,
            )
        else:
            out_video = job_dir / "output_no_vocal_subtitled.mp4"
            run_cmd_with_log(
                job_id,
                "4/4 MUXING",
                [
                    "ffmpeg",
                    "-i",
                    str(abs_input),
                    "-i",
                    str(no_vocal_wav.resolve()),
                    "-vf",
                    "ass=subtitle.ass,scale=trunc(iw/2)*2:trunc(ih/2)*2",
                    "-map",
                    "0:v:0",
                    "-map",
                    "1:a:0",
                    "-c:v",
                    "libx264",
                    "-preset",
                    "veryfast",
                    "-crf",
                    "20",
                    "-pix_fmt",
                    "yuv420p",
                    "-c:a",
                    "aac",
                    "-b:a",
                    "192k",
                    "-movflags",
                    "+faststart",
                    str(out_video.resolve()),
                    "-y",
                ],
                "render video + audio + subtitle",
                start_pct=85,
                end_pct=99,
                cwd=job_dir,
            )

        total_s = time.perf_counter() - total_start
        with jobs_lock:
            jobs[job_id]["status"] = "completed"
            jobs[job_id]["result"] = {
                "job_id": job_id,
                "type": "video",
                "download_file": out_video.name,
                "subtitle_file": "subtitle.srt",
                "ass_file": "subtitle.ass",
            }
        log_step(job_id, "DONE", f"Semua selesai dalam {total_s:.1f}s", progress=100)

    except JobCancelledError:
        if not is_job_cancelled(job_id):
            cancel_job(job_id)
    except Exception as exc:
        with jobs_lock:
            if job_id in jobs:
                jobs[job_id]["status"] = "failed"
                jobs[job_id]["error"] = str(exc)
        log_step(job_id, "ERROR", str(exc))


def execute_stem_job(job_id: str, input_path: Path, job_dir: Path):
    total_start = time.perf_counter()
    hw = detect_hardware()
    try:
        wav_path = job_dir / "source.wav"
        run_cmd_with_log(
            job_id,
            "1/3 EXTRACT",
            [
                "ffmpeg",
                "-i",
                str(input_path),
                "-vn",
                "-acodec",
                "pcm_s16le",
                "-ar",
                "44100",
                "-ac",
                "2",
                str(wav_path),
                "-y",
            ],
            "konversi/ekstraksi audio WAV untuk mixer",
            start_pct=15,
            end_pct=22,
        )

        with jobs_lock:
            jobs[job_id]["detected_bpm"] = 120.0
            jobs[job_id]["beat_offset_sec"] = 0.0

        demucs_out = job_dir / "demucs_out"
        dev = hw["demucs_device"]
        run_cmd_with_log(
            job_id,
            "2/3 DEMUCS_6S",
            _module_cmd(
                "demucs",
                "-d",
                dev,
                "-n",
                "htdemucs_6s",
                "--shifts",
                "2",
                str(wav_path),
                "-o",
                str(demucs_out),
            ),
            f"pemisahan 6 stem ({dev.upper()})",
            start_pct=25,
            end_pct=92,
        )

        if is_job_cancelled(job_id):
            raise JobCancelledError("Proses dibatalkan oleh pengguna.")

        stem_dir = demucs_out / "htdemucs_6s" / "source"
        available_stems = [s for s in STEMS_6S if (stem_dir / f"{s}.wav").exists()]

        log_step(job_id, "3/3 ANALYZE", "Menganalisis BPM dan sinkronisasi ketukan...", progress=94)
        try:
            grid = best_grid_for_job(job_id, job_dir, log_fn=log_step, progress=96)
        except Exception as bpm_exc:
            grid = None
            log_step(
                job_id,
                "BPM",
                f"Analisis beat error ({bpm_exc}); memakai default 120 BPM.",
                progress=96,
            )

        with jobs_lock:
            if grid is not None:
                jobs[job_id]["detected_bpm"], jobs[job_id]["beat_offset_sec"] = grid
            final_bpm = jobs[job_id].get("detected_bpm", 120)
            final_offset = jobs[job_id].get("beat_offset_sec", 0.0)
            title = jobs[job_id].get("source_label") or f"Track {job_id[:8]}"

        library_entry = {
            "job_id": job_id,
            "title": title,
            "stems": available_stems,
            "detected_bpm": final_bpm,
            "beat_offset_sec": final_offset,
            "analysis_version": ANALYSIS_VERSION,
            "created_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        }

        try:
            save_stem_to_library(library_entry)
            log_step(job_id, "LIBRARY", "Berhasil menyimpan ke Library Lagu Terpisah.", progress=98)
        except Exception as lib_exc:
            log_step(
                job_id,
                "LIBRARY",
                f"Gagal menyimpan ke library ({lib_exc}), tetap lanjutkan ke mixer.",
                progress=98,
            )

        total_s = time.perf_counter() - total_start
        with jobs_lock:
            jobs[job_id]["stems"] = available_stems
            jobs[job_id]["status"] = "completed"
        log_step(job_id, "DONE", f"Pemisahan stem selesai dalam {total_s:.1f}s", progress=100)
    except JobCancelledError:
        if not is_job_cancelled(job_id):
            cancel_job(job_id)
    except Exception as exc:
        with jobs_lock:
            if job_id in jobs:
                jobs[job_id]["status"] = "failed"
                jobs[job_id]["error"] = str(exc)
        log_step(job_id, "ERROR", str(exc))


def run_process_wrapper(
    job_id: str,
    job_dir: Path,
    uploaded_path: Optional[Path],
    is_video: bool,
    youtube_url: Optional[str],
    output_mode: str,
    language: str = "auto",
    subtitle_style: str = "karaoke",
):
    try:
        if youtube_url and youtube_url.strip():
            prefer_audio = output_mode == "audio"
            source_path, yt_is_video = download_from_youtube(
                job_id, youtube_url.strip(), job_dir, prefer_audio
            )
            execute_job(
                job_id,
                source_path,
                yt_is_video,
                job_dir,
                output_mode=output_mode,
                language=language,
                subtitle_style=subtitle_style,
            )
        elif uploaded_path:
            execute_job(
                job_id,
                uploaded_path,
                is_video,
                job_dir,
                output_mode=output_mode,
                language=language,
                subtitle_style=subtitle_style,
            )
        else:
            raise RuntimeError("Pilih file atau masukkan link YouTube terlebih dahulu.")
    except JobCancelledError:
        if not is_job_cancelled(job_id):
            cancel_job(job_id)
    except Exception as exc:
        with jobs_lock:
            if job_id in jobs:
                jobs[job_id]["status"] = "failed"
                jobs[job_id]["error"] = str(exc)
        log_step(job_id, "ERROR", str(exc))


def run_stem_wrapper(
    job_id: str,
    job_dir: Path,
    uploaded_path: Optional[Path],
    youtube_url: Optional[str],
):
    try:
        if youtube_url and youtube_url.strip():
            source_path, _ = download_from_youtube(
                job_id, youtube_url.strip(), job_dir, prefer_audio_only=True
            )
            execute_stem_job(job_id, source_path, job_dir)
        elif uploaded_path:
            execute_stem_job(job_id, uploaded_path, job_dir)
        else:
            raise RuntimeError("Pilih file atau masukkan link YouTube terlebih dahulu.")
    except JobCancelledError:
        if not is_job_cancelled(job_id):
            cancel_job(job_id)
    except Exception as exc:
        with jobs_lock:
            if job_id in jobs:
                jobs[job_id]["status"] = "failed"
                jobs[job_id]["error"] = str(exc)
        log_step(job_id, "ERROR", str(exc))


# ===================== LIRIK KARAOKE + SSE (TAB 2) =====================
def lyrics_path(job_id: str) -> Path:
    return BASE_DIR / job_id / "lyrics.json"


def lyrics_response(safe_id: str) -> dict:
    with lyrics_lock:
        state = dict(lyrics_state.get(safe_id) or {})
    if state.get("status") == "processing":
        return {
            "status": "processing",
            "progress": state.get("progress", 0),
            "message": state.get("message", "Menyiapkan transkripsi lirik..."),
        }
    path = lyrics_path(safe_id)
    if path.exists():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            return {"status": "ready", **data}
        except Exception:
            pass
    if state.get("status") == "error":
        return {"status": "error", "error": state.get("error", "Transkripsi lirik gagal.")}
    if state.get("status") == "cancelled":
        return {"status": "none", "cancelled": True}
    return {"status": "none"}


def publish_lyrics(safe_id: str):
    snap = lyrics_response(safe_id)
    with lyrics_lock:
        subs = list(lyrics_subscribers.get(safe_id, ()))
    for loop, q in subs:
        try:
            loop.call_soon_threadsafe(q.put_nowait, snap)
        except Exception:
            pass


def add_lyrics_subscriber(safe_id: str, loop: asyncio.AbstractEventLoop, q: asyncio.Queue):
    with lyrics_lock:
        lyrics_subscribers.setdefault(safe_id, set()).add((loop, q))


def remove_lyrics_subscriber(safe_id: str, loop: asyncio.AbstractEventLoop, q: asyncio.Queue):
    with lyrics_lock:
        subs = lyrics_subscribers.get(safe_id)
        if subs:
            subs.discard((loop, q))
            if not subs:
                lyrics_subscribers.pop(safe_id, None)


def cancel_lyrics_job(safe_id: str) -> bool:
    with lyrics_lock:
        state = lyrics_state.get(safe_id)
        if not state or state.get("status") != "processing":
            return False
        lyrics_cancelled.add(safe_id)
        lyrics_state[safe_id] = {"status": "cancelled"}
    publish_lyrics(safe_id)
    return True


def run_lyrics_job(job_id: str, language: str):
    try:
        vocal = BASE_DIR / job_id / "demucs_out" / "htdemucs_6s" / "source" / "vocals.wav"
        if not vocal.exists():
            raise RuntimeError("Stem vokal tidak ditemukan.")

        with lyrics_lock:
            lyrics_cancelled.discard(job_id)
            lyrics_state[job_id] = {
                "status": "processing",
                "progress": 5,
                "message": "Memuat model Faster-Whisper...",
            }
        publish_lyrics(job_id)

        model = get_whisper_model()
        if job_id in lyrics_cancelled:
            raise JobCancelledError("Transkripsi lirik dibatalkan.")

        lang: Optional[str] = None if language == "auto" else language
        if lang is None:
            lang = detect_sung_language(model, vocal)

        def on_prog(pct: int, msg: str):
            norm_pct = max(10, min(95, int(round((pct - 70) / 15 * 85 + 10))))
            with lyrics_lock:
                if job_id in lyrics_state:
                    lyrics_state[job_id]["progress"] = norm_pct
                    lyrics_state[job_id]["message"] = msg
            publish_lyrics(job_id)

        words = transcribe_words(
            model,
            vocal,
            lang,
            progress_cb=on_prog,
            cancel_check=lambda: job_id in lyrics_cancelled,
        )
        lines = []
        for cue in build_cues(words):
            lines.append(
                {
                    "start": round(cue[0]["start"], 3),
                    "end": round(cue[-1]["end"], 3),
                    "words": [
                        {"start": round(w["start"], 3), "end": round(w["end"], 3), "text": w["text"]}
                        for w in cue
                    ],
                }
            )
        payload = {
            "language": lang or "auto",
            "generated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
            "lines": lines,
        }
        lyrics_path(job_id).write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        with lyrics_lock:
            lyrics_state[job_id] = {"status": "ready"}
        publish_lyrics(job_id)
    except JobCancelledError:
        with lyrics_lock:
            lyrics_state[job_id] = {"status": "cancelled"}
        publish_lyrics(job_id)
    except Exception as exc:
        print(f"[LYRICS] gagal untuk {job_id[:8]}: {exc}", flush=True)
        with lyrics_lock:
            lyrics_state[job_id] = {"status": "error", "error": str(exc)}
        publish_lyrics(job_id)
