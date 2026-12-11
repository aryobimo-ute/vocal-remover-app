import asyncio
import json
import os
import shutil
import threading
import uuid
from pathlib import Path
from typing import Optional

from fastapi import BackgroundTasks, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse

from .audio_analysis import best_grid_for_job, detect_musical_key
from .config import (
    ALLOWED_LYRIC_LANGS,
    ANALYSIS_VERSION,
    AUDIO_EXTS,
    BASE_DIR,
    STEMS_6S,
    VIDEO_EXTS,
    detect_hardware,
    get_session_token,
)
from .jobs import (
    add_job_subscriber,
    add_lyrics_subscriber,
    cancel_job,
    cancel_lyrics_job,
    jobs,
    jobs_lock,
    log_step,
    lyrics_lock,
    lyrics_path,
    lyrics_response,
    lyrics_state,
    publish_job,
    remove_job_subscriber,
    remove_lyrics_subscriber,
    run_lyrics_job,
    run_process_wrapper,
    run_stem_wrapper,
    shutdown_all_jobs,
)
from .library import load_stem_library, remove_stem_from_library, update_stem_in_library
from .models import LibraryUpdateRequest, LocalProcessRequest, LocalStemRequest

app = FastAPI(title="Vocal Remover Desktop Sidecar")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _verify_token(x_sidecar_token: Optional[str]):
    expected = get_session_token()
    if expected and x_sidecar_token != expected:
        raise HTTPException(status_code=403, detail="Token sesi sidecar tidak valid.")


def _sse_format(event: str, payload: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"


@app.get("/health")
def health():
    with jobs_lock:
        active_jobs = sum(1 for j in jobs.values() if j.get("status") == "processing")
    return {
        "status": "ok",
        "work_dir": str(BASE_DIR),
        "active_jobs": active_jobs,
        "hardware": detect_hardware(),
    }


@app.post("/shutdown")
def shutdown_sidecar(x_sidecar_token: Optional[str] = Header(default=None)):
    _verify_token(x_sidecar_token)
    shutdown_all_jobs()

    def _delayed_exit():
        import time

        time.sleep(0.15)
        os._exit(0)

    threading.Thread(target=_delayed_exit, daemon=True).start()
    return {"shutting_down": True}


def _create_process_job(
    background_tasks: BackgroundTasks,
    source_path: Optional[Path],
    is_video: bool,
    youtube_url: Optional[str],
    output_mode: str,
    language: str,
    subtitle_style: str,
    job_id: str,
    job_dir: Path,
) -> dict:
    with jobs_lock:
        jobs[job_id] = {
            "status": "processing",
            "step": "QUEUED",
            "progress": 1,
            "message": "File/link diterima, menyiapkan proses...",
            "logs": [],
            "stems": [],
            "detected_bpm": 120,
            "beat_offset_sec": 0.0,
            "result": None,
            "error": None,
        }
    log_step(
        job_id,
        "UPLOAD",
        f"Job masuk antrean (mode output: {output_mode}, bahasa: {language}, gaya: {subtitle_style}).",
        progress=2,
    )
    background_tasks.add_task(
        run_process_wrapper,
        job_id,
        job_dir,
        source_path,
        is_video,
        youtube_url,
        output_mode,
        language,
        subtitle_style,
    )
    return {"job_id": job_id}


@app.post("/process")
async def process_media(
    background_tasks: BackgroundTasks,
    file: Optional[UploadFile] = File(default=None),
    youtube_url: Optional[str] = Form(default=None),
    output_mode: str = Form(default="auto"),
    language: str = Form(default="auto"),
    subtitle_style: str = Form(default="karaoke"),
):
    job_id = str(uuid.uuid4())
    job_dir = BASE_DIR / job_id
    job_dir.mkdir(parents=True, exist_ok=True)

    uploaded_path: Optional[Path] = None
    is_video = False

    if file and file.filename:
        ext = Path(file.filename).suffix.lower()
        if ext not in VIDEO_EXTS | AUDIO_EXTS:
            shutil.rmtree(job_dir, ignore_errors=True)
            raise HTTPException(status_code=400, detail="Format file tidak didukung.")
        is_video = ext in VIDEO_EXTS
        uploaded_path = job_dir / f"input{ext}"
        with open(uploaded_path, "wb") as f:
            shutil.copyfileobj(file.file, f)
    elif not (youtube_url and youtube_url.strip()):
        shutil.rmtree(job_dir, ignore_errors=True)
        raise HTTPException(status_code=400, detail="Wajib mengunggah file atau mengisi link YouTube.")

    return _create_process_job(
        background_tasks,
        uploaded_path,
        is_video,
        youtube_url,
        output_mode,
        language,
        subtitle_style,
        job_id,
        job_dir,
    )


@app.post("/process-local")
async def process_media_local(
    payload: LocalProcessRequest,
    background_tasks: BackgroundTasks,
    x_sidecar_token: Optional[str] = Header(default=None),
):
    _verify_token(x_sidecar_token)
    src = Path(payload.local_path)
    if not src.exists() or not src.is_file():
        raise HTTPException(status_code=404, detail="File lokal tidak ditemukan.")
    ext = src.suffix.lower()
    if ext not in VIDEO_EXTS | AUDIO_EXTS:
        raise HTTPException(status_code=400, detail="Format file tidak didukung.")

    job_id = str(uuid.uuid4())
    job_dir = BASE_DIR / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    dest = job_dir / f"input{ext}"
    shutil.copy2(src, dest)

    return _create_process_job(
        background_tasks,
        dest,
        ext in VIDEO_EXTS,
        None,
        payload.output_mode,
        payload.language,
        payload.subtitle_style,
        job_id,
        job_dir,
    )


def _create_stem_job(
    background_tasks: BackgroundTasks,
    source_path: Optional[Path],
    youtube_url: Optional[str],
    source_label: str,
    job_id: str,
    job_dir: Path,
) -> dict:
    with jobs_lock:
        jobs[job_id] = {
            "status": "processing",
            "step": "QUEUED",
            "progress": 1,
            "message": "Menyiapkan pemisahan 6 stem...",
            "logs": [],
            "stems": [],
            "source_label": source_label,
            "detected_bpm": 120,
            "beat_offset_sec": 0.0,
            "result": None,
            "error": None,
        }
    log_step(job_id, "UPLOAD", "Job pemisahan stem masuk antrean.", progress=2)
    background_tasks.add_task(run_stem_wrapper, job_id, job_dir, source_path, youtube_url)
    return {"job_id": job_id}


@app.post("/separate-stems")
async def separate_stems(
    background_tasks: BackgroundTasks,
    file: Optional[UploadFile] = File(default=None),
    youtube_url: Optional[str] = Form(default=None),
):
    job_id = str(uuid.uuid4())
    job_dir = BASE_DIR / job_id
    job_dir.mkdir(parents=True, exist_ok=True)

    uploaded_path: Optional[Path] = None
    source_label = f"Track {job_id[:8]}"

    if file and file.filename:
        ext = Path(file.filename).suffix.lower()
        if ext not in VIDEO_EXTS | AUDIO_EXTS:
            shutil.rmtree(job_dir, ignore_errors=True)
            raise HTTPException(status_code=400, detail="Format file tidak didukung.")
        source_label = file.filename
        uploaded_path = job_dir / f"input{ext}"
        with open(uploaded_path, "wb") as f:
            shutil.copyfileobj(file.file, f)
    elif youtube_url and youtube_url.strip():
        source_label = youtube_url.strip()
    else:
        shutil.rmtree(job_dir, ignore_errors=True)
        raise HTTPException(status_code=400, detail="Wajib mengunggah file atau mengisi link YouTube.")

    return _create_stem_job(background_tasks, uploaded_path, youtube_url, source_label, job_id, job_dir)


@app.post("/separate-stems-local")
async def separate_stems_local(
    payload: LocalStemRequest,
    background_tasks: BackgroundTasks,
    x_sidecar_token: Optional[str] = Header(default=None),
):
    _verify_token(x_sidecar_token)
    src = Path(payload.local_path)
    if not src.exists() or not src.is_file():
        raise HTTPException(status_code=404, detail="File lokal tidak ditemukan.")
    ext = src.suffix.lower()
    if ext not in VIDEO_EXTS | AUDIO_EXTS:
        raise HTTPException(status_code=400, detail="Format file tidak didukung.")

    job_id = str(uuid.uuid4())
    job_dir = BASE_DIR / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    dest = job_dir / f"input{ext}"
    shutil.copy2(src, dest)

    return _create_stem_job(background_tasks, dest, None, src.name, job_id, job_dir)


@app.post("/jobs/{job_id}/cancel")
def cancel_job_endpoint(job_id: str):
    safe_id = os.path.basename(job_id)
    if not cancel_job(safe_id):
        raise HTTPException(status_code=404, detail="Job tidak ditemukan.")
    return {"cancelled": True, "job_id": safe_id}


@app.get("/events/{job_id}")
async def job_events(job_id: str):
    safe_id = os.path.basename(job_id)
    with jobs_lock:
        if safe_id not in jobs:
            raise HTTPException(status_code=404, detail="Job tidak ditemukan.")

    loop = asyncio.get_running_loop()
    q: asyncio.Queue = asyncio.Queue()
    add_job_subscriber(safe_id, loop, q)

    async def event_stream():
        try:
            publish_job(safe_id)
            while True:
                try:
                    data = await asyncio.wait_for(q.get(), timeout=15.0)
                except asyncio.TimeoutError:
                    yield ": keep-alive\n\n"
                    continue
                yield _sse_format("progress", data)
                if data.get("status") in ("completed", "failed", "cancelled"):
                    break
        finally:
            remove_job_subscriber(safe_id, loop, q)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.get("/status/{job_id}")
def get_status(job_id: str):
    safe_id = os.path.basename(job_id)
    with jobs_lock:
        if safe_id not in jobs:
            raise HTTPException(status_code=404, detail="Job tidak ditemukan.")
        return jobs[safe_id]


@app.get("/stem-library")
def get_stem_library():
    return {"items": load_stem_library()}


@app.patch("/stem-library/{job_id}")
def update_stem_library_item(job_id: str, payload: LibraryUpdateRequest):
    safe_id = os.path.basename(job_id)
    cleaned_title: Optional[str] = None
    if payload.title is not None:
        cleaned_title = payload.title.strip()
        if not cleaned_title:
            raise HTTPException(status_code=400, detail="Nama label tidak boleh kosong.")
    updated = update_stem_in_library(
        safe_id,
        new_title=cleaned_title,
        beat_offset_sec=payload.beat_offset_sec,
        detected_bpm=payload.detected_bpm,
        mixer_settings=payload.mixer_settings,
    )
    if not updated:
        raise HTTPException(status_code=404, detail="Item library tidak ditemukan.")
    return {"updated": True, "item": updated}


@app.post("/stem-library/{job_id}/reanalyze")
def reanalyze_stem_library_item(job_id: str, only_if_outdated: bool = False):
    safe_id = os.path.basename(job_id)
    item = next((x for x in load_stem_library() if x.get("job_id") == safe_id), None)
    if item is None:
        raise HTTPException(status_code=404, detail="Item library tidak ditemukan.")

    if only_if_outdated and int(item.get("analysis_version", 1)) >= ANALYSIS_VERSION:
        return {"skipped": True, "item": item}

    job_dir = BASE_DIR / safe_id
    if not job_dir.exists():
        raise HTTPException(status_code=404, detail="Folder lagu tidak ditemukan.")

    old_bpm = item.get("detected_bpm")
    grid = best_grid_for_job(
        safe_id,
        job_dir,
        log_fn=log_step,
        hint_bpm=float(old_bpm) if old_bpm else None,
        fallback_bpm=float(old_bpm or 120.0),
    )
    if grid is None:
        raise HTTPException(status_code=500, detail="Analisis beat gagal; nilai lama dipertahankan.")
    bpm, offset = grid
    updated = update_stem_in_library(
        safe_id,
        beat_offset_sec=offset,
        detected_bpm=bpm,
        analysis_version=ANALYSIS_VERSION,
    )
    if not updated:
        raise HTTPException(status_code=404, detail="Item library tidak ditemukan.")
    return {"skipped": False, "item": updated}


@app.delete("/stem-library/{job_id}")
def delete_stem_library_item(job_id: str):
    safe_id = os.path.basename(job_id)
    removed = remove_stem_from_library(safe_id)
    job_dir = BASE_DIR / safe_id
    if job_dir.exists():
        shutil.rmtree(job_dir, ignore_errors=True)
    if not removed and not job_dir.exists():
        raise HTTPException(status_code=404, detail="Item library tidak ditemukan.")
    return {"deleted": True, "job_id": safe_id}


@app.get("/stem-library/{job_id}/key")
def get_stem_key(job_id: str):
    safe_id = os.path.basename(job_id)
    path = BASE_DIR / safe_id / "key.json"
    if path.exists():
        try:
            return {"key": json.loads(path.read_text(encoding="utf-8"))}
        except Exception:
            pass
    return {"key": None}


@app.post("/stem-library/{job_id}/key")
def detect_stem_key(job_id: str, force: bool = False):
    safe_id = os.path.basename(job_id)
    job_dir = BASE_DIR / safe_id
    if not job_dir.exists():
        raise HTTPException(status_code=404, detail="Folder lagu tidak ditemukan.")
    path = job_dir / "key.json"
    if path.exists() and not force:
        try:
            return {"key": json.loads(path.read_text(encoding="utf-8"))}
        except Exception:
            pass
    try:
        result = detect_musical_key(job_dir)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Gagal mendeteksi key: {exc}")
    path.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
    return {"key": result}


@app.get("/stem-library/{job_id}/lyrics")
def get_stem_lyrics(job_id: str):
    return lyrics_response(os.path.basename(job_id))


@app.post("/stem-library/{job_id}/lyrics")
def start_stem_lyrics(
    job_id: str,
    background_tasks: BackgroundTasks,
    language: str = "auto",
    force: bool = False,
):
    safe_id = os.path.basename(job_id)
    vocal = BASE_DIR / safe_id / "demucs_out" / "htdemucs_6s" / "source" / "vocals.wav"
    if not vocal.exists():
        raise HTTPException(status_code=404, detail="Stem vokal lagu ini tidak ditemukan.")
    lang = language if language in ALLOWED_LYRIC_LANGS else "auto"

    with lyrics_lock:
        state = lyrics_state.get(safe_id)
        if state and state.get("status") == "processing":
            return lyrics_response(safe_id)
        if lyrics_path(safe_id).exists() and not force:
            pass
        else:
            lyrics_state[safe_id] = {
                "status": "processing",
                "progress": 1,
                "message": "Menyiapkan transkripsi lirik...",
            }
            background_tasks.add_task(run_lyrics_job, safe_id, lang)
            return lyrics_response(safe_id)
    return lyrics_response(safe_id)


@app.post("/stem-library/{job_id}/lyrics/cancel")
def cancel_stem_lyrics(job_id: str):
    safe_id = os.path.basename(job_id)
    return {"cancelled": cancel_lyrics_job(safe_id)}


@app.get("/stem-library/{job_id}/lyrics/events")
async def stem_lyrics_events(job_id: str):
    safe_id = os.path.basename(job_id)
    loop = asyncio.get_running_loop()
    q: asyncio.Queue = asyncio.Queue()
    add_lyrics_subscriber(safe_id, loop, q)

    async def event_stream():
        try:
            init_data = lyrics_response(safe_id)
            yield _sse_format("lyrics", init_data)
            if init_data.get("status") in ("ready", "error", "none"):
                return
            while True:
                try:
                    data = await asyncio.wait_for(q.get(), timeout=15.0)
                except asyncio.TimeoutError:
                    yield ": keep-alive\n\n"
                    continue
                yield _sse_format("lyrics", data)
                if data.get("status") in ("ready", "error", "none"):
                    break
        finally:
            remove_lyrics_subscriber(safe_id, loop, q)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.get("/stem/{job_id}/{stem_name}")
def get_stem_file(job_id: str, stem_name: str):
    safe_id = os.path.basename(job_id)
    safe_stem = os.path.basename(stem_name)
    if safe_stem not in STEMS_6S:
        raise HTTPException(status_code=400, detail="Nama stem tidak valid.")
    file_path = BASE_DIR / safe_id / "demucs_out" / "htdemucs_6s" / "source" / f"{safe_stem}.wav"
    if not file_path.exists():
        raise HTTPException(status_code=404, detail="File stem tidak ditemukan.")
    return FileResponse(path=str(file_path), media_type="audio/wav", filename=f"{safe_stem}.wav")


@app.get("/download/{job_id}/{filename}")
def download_file(job_id: str, filename: str):
    safe_id = os.path.basename(job_id)
    safe_name = os.path.basename(filename)
    file_path = BASE_DIR / safe_id / safe_name
    if not file_path.exists():
        raise HTTPException(status_code=404, detail="File tidak ditemukan.")
    return FileResponse(path=str(file_path), filename=safe_name)
