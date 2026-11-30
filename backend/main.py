import json
import math
import os
import re
import shutil
import subprocess
import threading
import time
import uuid
from pathlib import Path
from typing import Optional
from fastapi import FastAPI, File, Form, UploadFile, HTTPException, BackgroundTasks
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from faster_whisper import WhisperModel
import librosa
import numpy as np
from pydantic import BaseModel
import torch

app = FastAPI()
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

BASE_DIR = Path(__file__).parent / "work"
BASE_DIR.mkdir(parents=True, exist_ok=True)
LIBRARY_FILE = BASE_DIR / "stem_library.json"
library_lock = threading.RLock()

whisper_device = "cuda" if torch.cuda.is_available() else "cpu"
whisper_compute_type = "float16" if whisper_device == "cuda" else "int8"

# Model transkripsi lirik (khusus Tab 1). Bisa diganti lewat environment variable WHISPER_MODEL,
# contoh: WHISPER_MODEL=small / medium / large-v3
WHISPER_MODEL_NAME = os.environ.get("WHISPER_MODEL") or (
    "large-v3" if whisper_device == "cuda" else "medium"
)
_whisper_model: Optional[WhisperModel] = None
_whisper_lock = threading.Lock()


def get_whisper_model() -> WhisperModel:
    """Dimuat sekali saat pertama dipakai (agar server & Tab 2 tetap cepat start)."""
    global _whisper_model
    with _whisper_lock:
        if _whisper_model is None:
            print(
                f"[INIT] Memuat Faster-Whisper ({WHISPER_MODEL_NAME}) di "
                f"{whisper_device.upper()} ({whisper_compute_type})...",
                flush=True,
            )
            t0 = time.perf_counter()
            _whisper_model = WhisperModel(
                WHISPER_MODEL_NAME, device=whisper_device, compute_type=whisper_compute_type
            )
            print(f"[INIT] Whisper siap dalam {time.perf_counter() - t0:.1f}s", flush=True)
        return _whisper_model


STEMS_6S = ["drums", "bass", "guitar", "piano", "other", "vocals"]
jobs: dict[str, dict] = {}
PERCENT_RE = re.compile(r"(\d{1,3}(?:\.\d+)?)%")

# Versi algoritma sinkron beat. v1 = BPM dibulatkan integer (kurang akurat), v2 = BPM desimal + fit grid.
ANALYSIS_VERSION = 2
ANALYSIS_SR = 22050
ANALYSIS_HOP = 128


def _num(v, lo: float, hi: float, default: float) -> float:
    try:
        f = float(v)
        return max(lo, min(hi, f)) if math.isfinite(f) else default
    except (TypeError, ValueError):
        return default


MAX_USER_PRESETS = 12


def clean_mixer_settings(raw: dict) -> dict:
    """Whitelist + clamp supaya file JSON tidak berisi data sembarangan."""
    tracks_in = raw.get("tracks") if isinstance(raw.get("tracks"), dict) else {}
    tracks: dict = {}
    for s in STEMS_6S:
        t = tracks_in.get(s)
        if isinstance(t, dict):
            tracks[s] = {
                "volume": round(_num(t.get("volume"), 0, 1.5, 1.0), 3),
                "pan": round(_num(t.get("pan"), -1, 1, 0.0), 3),
                "muted": bool(t.get("muted", False)),
                "solo": bool(t.get("solo", False)),
            }
    custom = raw.get("customStart")

    # --- Fitur baru: loop A-B, pitch (transpose), preset buatan pengguna ---
    loop_a_raw, loop_b_raw = raw.get("loopA"), raw.get("loopB")
    loop_a = round(_num(loop_a_raw, 0, 36000, 0.0), 3) if loop_a_raw is not None else None
    loop_b = round(_num(loop_b_raw, 0, 36000, 0.0), 3) if loop_b_raw is not None else None
    if loop_a is None or loop_b is None or loop_b <= loop_a:
        loop_a, loop_b = None, None

    user_presets: list = []
    presets_in = raw.get("userPresets")
    if isinstance(presets_in, list):
        for p in presets_in[:MAX_USER_PRESETS]:
            if not isinstance(p, dict):
                continue
            name = str(p.get("name", "")).strip()[:40]
            if not name:
                continue
            p_tracks_in = p.get("tracks") if isinstance(p.get("tracks"), dict) else {}
            p_tracks: dict = {}
            for s in STEMS_6S:
                t = p_tracks_in.get(s)
                if isinstance(t, dict):
                    p_tracks[s] = {
                        "volume": round(_num(t.get("volume"), 0, 1.5, 1.0), 3),
                        "pan": round(_num(t.get("pan"), -1, 1, 0.0), 3),
                        "muted": bool(t.get("muted", False)),
                        "solo": bool(t.get("solo", False)),
                    }
            user_presets.append(
                {
                    "name": name,
                    "masterStemsVolume": round(_num(p.get("masterStemsVolume"), 0, 1.5, 1.0), 3),
                    "tracks": p_tracks,
                }
            )
    return {
        "masterStemsVolume": round(_num(raw.get("masterStemsVolume"), 0, 1.5, 1.0), 3),
        "tracks": tracks,
        "playbackRate": _num(raw.get("playbackRate"), 0.25, 4, 1.0),
        "metroEnabled": bool(raw.get("metroEnabled", False)),
        "metroVolume": round(_num(raw.get("metroVolume"), 0, 10, 0.5), 3),
        "metroPan": round(_num(raw.get("metroPan"), -1, 1, 0.0), 3),
        "gateEnabled": bool(raw.get("gateEnabled", True)),
        "customStart": round(_num(custom, 0, 36000, 0.0), 3) if custom is not None else None,
        "pitchSemitones": int(round(_num(raw.get("pitchSemitones"), -6, 6, 0.0))),
        "loopEnabled": bool(raw.get("loopEnabled", False)) and loop_a is not None,
        "loopA": loop_a,
        "loopB": loop_b,
        "userPresets": user_presets,
    }


class LibraryUpdateRequest(BaseModel):
    title: Optional[str] = None
    beat_offset_sec: Optional[float] = None
    detected_bpm: Optional[float] = None
    mixer_settings: Optional[dict] = None


def _read_library_unlocked() -> list[dict]:
    if not LIBRARY_FILE.exists():
        return []
    try:
        data = json.loads(LIBRARY_FILE.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except Exception:
        return []


def load_stem_library() -> list[dict]:
    with library_lock:
        items = _read_library_unlocked()
        for item in items:
            if "beat_offset_sec" not in item:
                item["beat_offset_sec"] = 0.0
        return items


def save_stem_to_library(entry: dict):
    with library_lock:
        BASE_DIR.mkdir(parents=True, exist_ok=True)
        items = _read_library_unlocked()
        items = [x for x in items if x.get("job_id") != entry.get("job_id")]
        items.insert(0, entry)
        LIBRARY_FILE.write_text(
            json.dumps(items, indent=2, ensure_ascii=False),
            encoding="utf-8",
        )


def update_stem_in_library(
    job_id: str,
    new_title: Optional[str] = None,
    beat_offset_sec: Optional[float] = None,
    detected_bpm: Optional[float] = None,
    analysis_version: Optional[int] = None,
    mixer_settings: Optional[dict] = None,
) -> Optional[dict]:
    with library_lock:
        items = _read_library_unlocked()
        updated_item: Optional[dict] = None
        for item in items:
            if item.get("job_id") == job_id:
                if new_title is not None:
                    item["title"] = new_title
                if beat_offset_sec is not None and math.isfinite(beat_offset_sec):
                    item["beat_offset_sec"] = round(float(beat_offset_sec), 3)
                if detected_bpm is not None and math.isfinite(detected_bpm):
                    item["detected_bpm"] = round(float(max(40.0, min(240.0, detected_bpm))), 2)
                if mixer_settings is not None:
                    item["mixer_settings"] = clean_mixer_settings(mixer_settings)
                # Setiap penulisan sinkron (otomatis maupun manual dari user) dianggap versi terbaru
                # supaya setelan manual user tidak ditimpa deteksi ulang otomatis.
                if analysis_version is not None:
                    item["analysis_version"] = int(analysis_version)
                elif beat_offset_sec is not None or detected_bpm is not None:
                    item["analysis_version"] = ANALYSIS_VERSION
                if "beat_offset_sec" not in item:
                    item["beat_offset_sec"] = 0.0
                updated_item = item
                break
        if updated_item is None:
            return None
        BASE_DIR.mkdir(parents=True, exist_ok=True)
        LIBRARY_FILE.write_text(
            json.dumps(items, indent=2, ensure_ascii=False),
            encoding="utf-8",
        )
        return updated_item


def remove_stem_from_library(job_id: str) -> bool:
    with library_lock:
        items = _read_library_unlocked()
        new_items = [x for x in items if x.get("job_id") != job_id]
        if len(new_items) == len(items):
            return False
        LIBRARY_FILE.write_text(
            json.dumps(new_items, indent=2, ensure_ascii=False),
            encoding="utf-8",
        )
        return True


def log_step(job_id: str, step: str, message: str, progress: Optional[int] = None):
    ts = time.strftime("%H:%M:%S")
    line = f"[{ts}] [{job_id[:8]}] [{step}] {message}"
    print(line, flush=True)
    if job_id in jobs:
        jobs[job_id]["step"] = step
        jobs[job_id]["message"] = message
        jobs[job_id]["logs"].append(line)
        if progress is not None:
            jobs[job_id]["progress"] = max(0, min(100, int(round(progress))))


def run_cmd_with_log(
    job_id: str,
    step: str,
    cmd: list[str],
    label: str,
    start_pct: Optional[int] = None,
    end_pct: Optional[int] = None,
    cwd: Optional[Path] = None,
):
    start = time.perf_counter()
    log_step(job_id, step, f"Mulai {label}...", progress=start_pct)
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
        cwd=str(cwd) if cwd else None,
    )
    assert proc.stdout is not None
    for raw_line in proc.stdout:
        clean = raw_line.strip()
        if not clean:
            continue

        match = PERCENT_RE.search(clean)
        if match and start_pct is not None and end_pct is not None and job_id in jobs:
            sub_pct = max(0.0, min(100.0, float(match.group(1))))
            mapped = start_pct + (end_pct - start_pct) * (sub_pct / 100.0)
            jobs[job_id]["progress"] = int(round(mapped))
            jobs[job_id]["message"] = f"{label} ({int(round(sub_pct))}%)"

        if any(k in clean.lower() for k in ["%", "frame=", "time=", "error", "warning", "separating", "download"]):
            print(f"    -> {clean}", flush=True)

    proc.wait()
    elapsed = time.perf_counter() - start
    if proc.returncode != 0:
        raise RuntimeError(f"{label} gagal (exit code {proc.returncode})")
    log_step(job_id, step, f"Selesai {label} ({elapsed:.1f}s)", progress=end_pct)


def download_from_youtube(job_id: str, url: str, job_dir: Path, prefer_audio_only: bool) -> tuple[Path, bool]:
    out_template = str(job_dir / "yt_source.%(ext)s")
    if prefer_audio_only:
        cmd = [
            "yt-dlp",
            "--no-playlist",
            "--newline",
            "-f",
            "bestaudio/best",
            "-o",
            out_template,
            url,
        ]
    else:
        cmd = [
            "yt-dlp",
            "--no-playlist",
            "--newline",
            "-f",
            "bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best",
            "--merge-output-format",
            "mp4",
            "-o",
            out_template,
            url,
        ]

    run_cmd_with_log(job_id, "YT_DLP", cmd, "unduh media dari link YouTube", start_pct=2, end_pct=15)

    matches = [p for p in job_dir.glob("yt_source.*") if p.is_file()]
    if not matches:
        raise RuntimeError("File hasil unduhan YouTube tidak ditemukan.")

    downloaded = matches[0]
    video_exts = {".mp4", ".mkv", ".webm", ".mov"}
    is_video = (not prefer_audio_only) and (downloaded.suffix.lower() in video_exts)
    return downloaded, is_video


def _fold_phase_score(
    times: "np.ndarray",
    weights: "np.ndarray",
    period: float,
    bin_s: float = 0.004,
) -> tuple[float, float]:
    """Lipat waktu onset ke dalam satu periode ketukan, lalu ukur seberapa 'menumpuk' di satu fase.

    Skor tinggi = grid (BPM + fase) cocok dengan hentakan drum sepanjang lagu.
    Mengembalikan (skor, fase_detik).
    """
    nb = max(24, int(round(period / bin_s)))
    idx = np.minimum(((np.mod(times, period) / period) * nb).astype(np.int64), nb - 1)
    hist = np.bincount(idx, weights=weights, minlength=nb).astype(np.float64)
    kernel = np.array([1.0, 2.0, 3.0, 2.0, 1.0])
    kernel /= kernel.sum()
    padded = np.concatenate([hist[-2:], hist, hist[:2]])
    smooth = np.convolve(padded, kernel, mode="valid")
    best = int(np.argmax(smooth))
    total = float(smooth.sum())
    if total <= 0:
        return 0.0, 0.0
    score = float(smooth[best]) * nb / total
    return score, (best + 0.5) / nb * period


def _fit_constant_grid(
    times: "np.ndarray",
    weights: "np.ndarray",
    bpm_center: float,
    span: float = 0.04,
    step: float = 0.01,
) -> tuple[float, float, float]:
    """Cari BPM (resolusi 0.01) + fase terbaik untuk grid tempo konstan.

    Resolusi 0.01 BPM penting: selisih 0.4 BPM saja sudah membuat metronome
    meleset hampir 1 detik di akhir lagu 4 menit.
    Mengembalikan (bpm, offset_detik, skor).
    """
    lo = max(40.0, bpm_center * (1.0 - span))
    hi = min(240.0, bpm_center * (1.0 + span))
    best_score, best_bpm, best_phase = -1.0, bpm_center, 0.0
    for bpm in np.arange(lo, hi + step, step):
        period = 60.0 / float(bpm)
        score, phase = _fold_phase_score(times, weights, period)
        if score > best_score:
            best_score, best_bpm, best_phase = score, float(bpm), phase

    # Haluskan fase memakai rata-rata berbobot dari selisih onset terhadap grid
    period = 60.0 / best_bpm
    phase = best_phase
    for _ in range(2):
        resid = np.mod(times - phase + period / 2.0, period) - period / 2.0
        near = np.abs(resid) < period * 0.12
        if near.any() and float(weights[near].sum()) > 0:
            phase += float(np.average(resid[near], weights=weights[near]))
    return best_bpm, float(np.mod(phase, period)), best_score


def _analyze_tempo_grid_or_none(
    audio_path: Path,
    fallback_bpm: float = 120.0,
    hint_bpm: Optional[float] = None,
) -> Optional[tuple[float, float, float]]:
    """Inti analisis. Mengembalikan (bpm, offset_detik, skor) atau None bila gagal/tidak yakin.

    - BPM desimal (akurasi 0.01), fase dari hentakan kick/snare (band <= 2.5 kHz).
    - hint_bpm HANYA dipakai untuk menjaga oktaf tempo (mis. 70 vs 140).
    """
    try:
        y, sr = librosa.load(str(audio_path), sr=ANALYSIS_SR, mono=True)
        if y.size == 0:
            return None

        env = librosa.onset.onset_strength(
            y=y, sr=sr, hop_length=ANALYSIS_HOP, n_fft=1024, fmax=2500
        )
        if env.size < 50 or not np.isfinite(env).all() or float(env.max()) <= 0:
            return None

        start_bpm = float(hint_bpm or fallback_bpm or 120.0)
        tempo, _ = librosa.beat.beat_track(
            onset_envelope=env,
            sr=sr,
            hop_length=ANALYSIS_HOP,
            start_bpm=start_bpm,
            tightness=100,
        )
        est = float(np.asarray(tempo).reshape(-1)[0])
        if not math.isfinite(est) or est <= 0:
            est = start_bpm
        while est < 60.0:
            est *= 2.0
        while est > 200.0:
            est /= 2.0

        # Pertahankan oktaf yang sama dengan hint bila berselisih 2x
        if hint_bpm:
            est = min((est / 2.0, est, est * 2.0), key=lambda c: abs(c / float(hint_bpm) - 1.0))
            if abs(est / float(hint_bpm) - 1.0) > 0.12:
                est = float(hint_bpm)

        times = np.arange(env.size) * ANALYSIS_HOP / float(sr)
        weights = np.clip(env - np.percentile(env, 70), 0.0, None) ** 2
        keep = weights > 0
        if int(keep.sum()) < 20:
            return None

        bpm, offset, score = _fit_constant_grid(times[keep], weights[keep], est)
        if not (math.isfinite(bpm) and math.isfinite(offset) and math.isfinite(score)):
            return None
        bpm = round(float(max(40.0, min(240.0, bpm))), 2)
        return bpm, round(float(offset), 3), float(score)
    except Exception as exc:
        print(f"[BPM] analisis {Path(audio_path).name} gagal: {exc}", flush=True)
        return None


def analyze_bpm_and_beat_offset(
    audio_path: Path,
    job_id: str,
    progress: Optional[int] = None,
    fallback_bpm: float = 120.0,
    hint_bpm: Optional[float] = None,
) -> tuple[float, float]:
    """Versi sederhana: selalu mengembalikan (bpm, offset); fallback bila analisis gagal."""
    result = _analyze_tempo_grid_or_none(audio_path, fallback_bpm, hint_bpm)
    if result is None:
        log_step(
            job_id,
            "BPM",
            f"Gagal deteksi BPM/sinkron otomatis, default {fallback_bpm} BPM / 0.00s",
            progress=progress,
        )
        return float(fallback_bpm), 0.0
    bpm, offset, score = result
    log_step(
        job_id,
        "BPM",
        f"Tempo & sinkronisasi: {bpm:.2f} BPM (offset ketukan {offset:.3f}s, skor {score:.2f})",
        progress=progress,
    )
    return bpm, offset


def best_grid_for_job(
    job_id: str,
    job_dir: Path,
    hint_bpm: Optional[float] = None,
    fallback_bpm: float = 120.0,
    progress: Optional[int] = None,
) -> Optional[tuple[float, float]]:
    """Dipakai SAMA PERSIS oleh lagu baru (saat pemisahan) dan tombol 'Deteksi Ulang'.

    Menganalisis stem drum dan mix asli, lalu memilih grid yang paling cocok.
    Mengembalikan None bila semua gagal (pemanggil harus mempertahankan nilai lama).
    """
    drums_wav = job_dir / "demucs_out" / "htdemucs_6s" / "source" / "drums.wav"
    mix_wav = job_dir / "source.wav"

    candidates: list[tuple[float, str, tuple[float, float, float]]] = []

    ref_bpm = hint_bpm
    if drums_wav.exists():
        res = _analyze_tempo_grid_or_none(drums_wav, fallback_bpm, hint_bpm)
        if res:
            # Stem drum lebih bersih -> diberi bonus 15%
            candidates.append((res[2] * 1.15, "drum", res))
            ref_bpm = res[0]

    if mix_wav.exists():
        # Oktaf mix mengikuti oktaf drum agar skor keduanya sebanding
        res = _analyze_tempo_grid_or_none(mix_wav, fallback_bpm, ref_bpm)
        if res:
            candidates.append((res[2], "mix", res))

    if not candidates:
        log_step(job_id, "BPM", "Semua analisis beat gagal; nilai sinkron lama dipertahankan.", progress=progress)
        return None

    _, label, (bpm, offset, score) = max(candidates, key=lambda c: c[0])
    log_step(
        job_id,
        "BPM",
        f"Tempo & sinkronisasi ({label}): {bpm:.2f} BPM (offset ketukan {offset:.3f}s, skor {score:.2f})",
        progress=progress,
    )
    return bpm, offset


def format_srt_time(seconds: float) -> str:
    millis = int(round(seconds * 1000))
    hours = millis // 3_600_000
    millis %= 3_600_000
    minutes = millis // 60_000
    millis %= 60_000
    secs = millis // 1000
    ms = millis % 1000
    return f"{hours:02}:{minutes:02}:{secs:02},{ms:03}"


# ===================== SUBTITLE KARAOKE (khusus Tab 1) =====================
HALLUCINATION_RE = re.compile(
    r"(thanks? for watching|terima kasih (telah|sudah) menonton|subtitles? by|"
    r"amara\.org|like and subscribe|subscribe|www\.)",
    re.IGNORECASE,
)
MAX_LINE_CHARS = 42
MAX_CUE_SEC = 6.0
GAP_BREAK_SEC = 1.0
LEAD_SEC = 0.35   # subtitle muncul sedikit sebelum dinyanyikan
HOLD_SEC = 0.35   # ditahan sedikit setelah selesai
MIN_CUE_SEC = 0.6


def detect_sung_language(model: WhisperModel, audio_path: Path) -> Optional[str]:
    """Deteksi bahasa dari 30 detik vokal paling keras (bukan intro yang hening)."""
    try:
        from faster_whisper.audio import decode_audio

        sr = 16000
        audio = decode_audio(str(audio_path), sampling_rate=sr)
        win = 30 * sr
        if audio.size <= win:
            chunk = audio
        else:
            n = audio.size // sr
            energy = np.array(
                [float(np.mean(audio[i * sr:(i + 1) * sr] ** 2)) for i in range(n)]
            )
            csum = np.concatenate([[0.0], np.cumsum(energy)])
            window = csum[30:] - csum[:-30]
            best = int(np.argmax(window))
            chunk = audio[best * sr:(best + 30) * sr]
        lang, prob, *_ = model.detect_language(audio=chunk)
        return lang if prob >= 0.4 else None
    except Exception as exc:
        print(f"[WHISPER] deteksi bahasa gagal: {exc}", flush=True)
        return None


VOCAL_SR = 16000
ENERGY_HOP = 0.05  # resolusi peta energi vokal (50 ms)


def _vocal_activity(audio: "np.ndarray") -> "np.ndarray":
    """Peta 'kapan vokal benar-benar berbunyi' dari trek vokal Demucs (per 50 ms)."""
    hop = int(VOCAL_SR * ENERGY_HOP)
    n = audio.size // hop
    if n <= 0:
        return np.zeros(0, dtype=bool)
    rms = np.sqrt(np.mean(audio[: n * hop].reshape(n, hop) ** 2, axis=1))
    thr = max(1e-4, float(np.percentile(rms, 95)) * 0.06)
    mask = rms >= thr
    # Tutup lubang pendek (< ~0.35 dtk) supaya nada panjang / napas tidak memutus kata
    k = 7
    ones = np.ones(k)
    dil = np.convolve(mask.astype(float), ones, mode="same") > 0
    return np.convolve(dil.astype(float), ones, mode="same") >= (k - 0.5)


def _mask_runs(mask: "np.ndarray", min_len_sec: float) -> list[tuple[float, float]]:
    runs: list[tuple[float, float]] = []
    i, n = 0, len(mask)
    while i < n:
        if mask[i]:
            j = i
            while j < n and mask[j]:
                j += 1
            if (j - i) * ENERGY_HOP >= min_len_sec:
                runs.append((i * ENERGY_HOP, j * ENERGY_HOP))
            i = j
        else:
            i += 1
    return runs


def _active_ratio(mask: "np.ndarray", start: float, end: float) -> float:
    a = max(0, int(start / ENERGY_HOP))
    b = min(len(mask), int(math.ceil(end / ENERGY_HOP)))
    if b <= a:
        return 0.0
    return float(mask[a:b].mean())


def _run_whisper(model: WhisperModel, audio: "np.ndarray", language: Optional[str], use_vad: bool):
    kwargs = dict(
        language=language,
        task="transcribe",
        beam_size=5,
        temperature=[0.0, 0.2, 0.4],
        condition_on_previous_text=False,
        word_timestamps=True,
        # 1.0 = jangan pernah melewati bagian yang dianggap "bukan ucapan".
        # Nyanyian + sisa musik sering dinilai begitu, itulah yang membuat lirik hilang.
        no_speech_threshold=1.0,
        log_prob_threshold=-1.5,
        compression_ratio_threshold=2.4,
    )
    if use_vad:
        kwargs["vad_filter"] = True
        kwargs["vad_parameters"] = {
            "threshold": 0.2,
            "min_silence_duration_ms": 800,
            "speech_pad_ms": 400,
        }
    else:
        kwargs["vad_filter"] = False
    return model.transcribe(audio, **kwargs)


def _segments_to_words(segments, offset: float, mask: "np.ndarray", on_progress=None) -> list[dict]:
    words: list[dict] = []
    for seg in segments:
        s0 = float(seg.start) + offset
        e0 = float(seg.end) + offset
        if on_progress:
            on_progress(e0)

        text = (seg.text or "").strip()
        if not text or HALLUCINATION_RE.search(text):
            continue
        # Buang halusinasi: Whisper "mendengar" teks padahal vokal sebenarnya hening
        if len(mask) and _active_ratio(mask, s0, e0) < 0.15:
            continue

        seg_words: list[dict] = []
        if seg.words:
            for w in seg.words:
                t = (w.word or "").strip()
                if t and re.search(r"\w", t):
                    seg_words.append(
                        {"start": float(w.start) + offset, "end": float(w.end) + offset, "text": t}
                    )
        else:
            toks = [t for t in text.split() if re.search(r"\w", t)]
            if toks:
                span = max(0.2, e0 - s0) / len(toks)
                for i, t in enumerate(toks):
                    seg_words.append({"start": s0 + i * span, "end": s0 + (i + 1) * span, "text": t})
        if seg_words:
            seg_words[0]["new_seg"] = True
            words.extend(seg_words)
    return words


def _refine_with_energy(words: list[dict], mask: "np.ndarray") -> list[dict]:
    """Rapatkan waktu tiap kata ke bunyi vokal sebenarnya, supaya warna karaoke pas dengan nyanyian."""
    for w in words:
        a = min(len(mask), int(max(0.0, w["start"]) / ENERGY_HOP))
        b = min(len(mask), int(math.ceil(w["end"] / ENERGY_HOP)))
        seg = mask[a:b]
        if seg.size and seg.any():
            idx = np.flatnonzero(seg)
            w["start"] = max(w["start"], (a + int(idx[0])) * ENERGY_HOP)
            w["end"] = min(w["end"], (a + int(idx[-1]) + 1) * ENERGY_HOP)
        w["end"] = max(w["end"], w["start"] + 0.08)
        w["end"] = min(w["end"], w["start"] + 6.0)

    # Hilangkan tumpang tindih dengan memangkas akhir kata sebelumnya
    # (awal kata berikutnya TIDAK digeser, agar warna tidak telat).
    for i in range(1, len(words)):
        prev, cur = words[i - 1], words[i]
        if prev["end"] > cur["start"]:
            prev["end"] = max(prev["start"] + 0.05, cur["start"])
        if cur["start"] < prev["end"]:
            cur["start"] = prev["end"]
            cur["end"] = max(cur["end"], cur["start"] + 0.08)
    return words


def transcribe_words(job_id: str, model: WhisperModel, vocal_path: Path, language: Optional[str]) -> list[dict]:
    from faster_whisper.audio import decode_audio

    audio = decode_audio(str(vocal_path), sampling_rate=VOCAL_SR)
    total = audio.size / float(VOCAL_SR)
    mask = _vocal_activity(audio)

    def on_progress(t: float):
        if total > 0 and job_id in jobs:
            frac = min(1.0, t / total)
            jobs[job_id]["progress"] = int(round(70 + 12 * frac))
            jobs[job_id]["message"] = f"Transkripsi lirik ({int(frac * 100)}%)"

    # ---- Tahap 1: transkripsi utama (dengan VAD longgar) ----
    segments, _ = _run_whisper(model, audio, language, use_vad=True)
    words = _segments_to_words(segments, 0.0, mask, on_progress)
    words.sort(key=lambda w: w["start"])

    # ---- Tahap 2: isi bagian yang vokalnya terdengar tapi liriknya terlewat ----
    covered: list[list[float]] = []
    for w in words:
        if covered and w["start"] - covered[-1][1] <= 1.5:
            covered[-1][1] = max(covered[-1][1], w["end"])
        else:
            covered.append([w["start"], w["end"]])

    missing: list[tuple[float, float]] = []
    for run_start, run_end in _mask_runs(mask, 1.5):
        cur = run_start
        for cs, ce in covered:
            if ce + 0.3 <= cur:
                continue
            if cs - 0.3 >= run_end:
                break
            if cs - 0.3 > cur:
                missing.append((cur, cs - 0.3))
            cur = max(cur, ce + 0.3)
        if run_end - cur > 0:
            missing.append((cur, run_end))
    missing = [(a, b) for a, b in missing if b - a >= 2.5][:40]

    if missing:
        log_step(
            job_id,
            "3/4 WHISPER",
            f"Mengisi {len(missing)} bagian lirik yang terlewat (vokal terdengar tapi belum ada teks)...",
            progress=82,
        )
    for a, b in missing:
        try:
            a0 = max(0.0, a - 0.5)
            b0 = min(total, b + 0.5)
            chunk = audio[int(a0 * VOCAL_SR): int(b0 * VOCAL_SR)]
            segs, _ = _run_whisper(model, chunk, language, use_vad=False)
            extra = _segments_to_words(segs, a0, mask)
            words.extend(w for w in extra if a - 0.3 <= w["start"] <= b + 0.3)
        except Exception as exc:
            print(f"[WHISPER] isi-ulang {a:.1f}-{b:.1f}s gagal: {exc}", flush=True)

    words.sort(key=lambda w: w["start"])
    return _refine_with_energy(words, mask)


def build_cues(words: list[dict]) -> list[list[dict]]:
    """Pecah kata menjadi baris pendek yang enak dibaca untuk karaoke."""
    cues: list[list[dict]] = []
    cur: list[dict] = []
    cur_len = 0
    for w in words:
        if cur:
            gap = w["start"] - cur[-1]["end"]
            new_len = cur_len + 1 + len(w["text"])
            soft_break = cur[-1]["text"][-1:] in ",.;:!?" and cur_len >= MAX_LINE_CHARS * 0.6
            seg_break = bool(w.get("new_seg")) and cur_len >= 12
            if (
                gap > GAP_BREAK_SEC
                or new_len > MAX_LINE_CHARS
                or (w["end"] - cur[0]["start"]) > MAX_CUE_SEC
                or soft_break
                or seg_break
            ):
                cues.append(cur)
                cur, cur_len = [], 0
        cur_len = len(w["text"]) if not cur else cur_len + 1 + len(w["text"])
        cur.append(w)
    if cur:
        cues.append(cur)
    return cues


def layout_cues(cues: list[list[dict]]) -> list[dict]:
    out: list[dict] = []
    prev_end = 0.0
    for i, c in enumerate(cues):
        first, last = c[0]["start"], c[-1]["end"]
        start = min(first, max(prev_end + 0.02, first - LEAD_SEC))
        nxt_first = cues[i + 1][0]["start"] if i + 1 < len(cues) else None
        end = last + HOLD_SEC
        if nxt_first is not None:
            end = min(end, max(last, nxt_first - LEAD_SEC - 0.02))
        end = max(end, start + MIN_CUE_SEC)
        if nxt_first is not None:
            end = min(end, max(last, nxt_first - 0.02))
        words = [dict(w) for w in c]
        words[0]["text"] = words[0]["text"][:1].upper() + words[0]["text"][1:]
        out.append({"start": start, "end": end, "first": first, "words": words})
        prev_end = end
    return out


def write_srt(path: Path, laid: list[dict]):
    with open(path, "w", encoding="utf-8") as f:
        for i, c in enumerate(laid, 1):
            text = " ".join(w["text"] for w in c["words"])
            f.write(f"{i}\n{format_srt_time(c['start'])} --> {format_srt_time(c['end'])}\n{text}\n\n")


def _ass_time(sec: float) -> str:
    cs = int(round(max(0.0, sec) * 100))
    h, cs = divmod(cs, 360000)
    m, cs = divmod(cs, 6000)
    s, cs = divmod(cs, 100)
    return f"{h}:{m:02}:{s:02}.{cs:02}"


def _ass_escape(text: str) -> str:
    return text.replace("\\", "").replace("{", "(").replace("}", ")")


def write_ass(path: Path, laid: list[dict], width: int, height: int, karaoke: bool):
    fs = max(28, round(height * 0.06))
    outline = max(2, round(height * 0.0035))
    margin_v = round(height * 0.07)
    margin_x = round(width * 0.05)
    primary = "&H0000D7FF" if karaoke else "&H00FFFFFF"  # emas = sudah dinyanyikan
    header = (
        "[Script Info]\nScriptType: v4.00+\n"
        f"PlayResX: {width}\nPlayResY: {height}\nWrapStyle: 2\nScaledBorderAndShadow: yes\n\n"
        "[V4+ Styles]\n"
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, "
        "Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, "
        "Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n"
        f"Style: Default,Arial,{fs},{primary},&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,"
        f"{outline},1,2,{margin_x},{margin_x},{margin_v},1\n\n"
        "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
    )
    lines = [header]
    for c in laid:
        words = c["words"]
        if karaoke:
            parts: list[str] = []
            t0 = c["start"]
            cum = 0
            for i, w in enumerate(words):
                start_cs = max(cum, int(round((w["start"] - t0) * 100)))
                if start_cs > cum:
                    parts.append(f"{{\\k{start_cs - cum}}}")  # jeda: warna menunggu kata berikutnya
                    cum = start_cs
                end_cs = max(cum + 1, int(round((w["end"] - t0) * 100)))
                label = _ass_escape(w["text"]) + ("" if i + 1 == len(words) else " ")
                parts.append(f"{{\\kf{end_cs - cum}}}{label}")
                cum = end_cs
            text = "".join(parts)
        else:
            text = _ass_escape(" ".join(w["text"] for w in words))
        lines.append(
            f"Dialogue: 0,{_ass_time(c['start'])},{_ass_time(c['end'])},Default,,0,0,0,,{{\\fad(150,150)}}{text}\n"
        )
    path.write_text("".join(lines), encoding="utf-8")


def probe_video_size(path: Path) -> tuple[int, int]:
    try:
        out = subprocess.run(
            ["ffprobe", "-v", "error", "-select_streams", "v:0",
             "-show_entries", "stream=width,height", "-of", "csv=s=x:p=0", str(path)],
            capture_output=True, text=True, timeout=30,
        ).stdout.strip().splitlines()[0]
        w, h = out.split("x")
        return int(w), int(h)
    except Exception:
        return 1920, 1080


def probe_video_codec(path: Path) -> Optional[str]:
    try:
        out = subprocess.run(
            ["ffprobe", "-v", "error", "-select_streams", "v:0",
             "-show_entries", "stream=codec_name", "-of", "csv=p=0", str(path)],
            capture_output=True, text=True, timeout=30,
        ).stdout.strip().splitlines()
        return out[0].strip().lower() if out else None
    except Exception:
        return None
# ===========================================================================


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
    try:
        if subtitle_style not in ("karaoke", "classic", "none"):
            subtitle_style = "karaoke"
        treat_as_video = is_video and (output_mode != "audio")

        wav_path = job_dir / "source.wav"
        run_cmd_with_log(
            job_id,
            "1/4 EXTRACT",
            ["ffmpeg", "-i", str(input_path), "-vn", "-acodec", "pcm_s16le", "-ar", "44100", "-ac", "2", str(wav_path), "-y"],
            "ekstraksi audio WAV",
            start_pct=15,
            end_pct=22,
        )

        demucs_out = job_dir / "demucs_out"
        run_cmd_with_log(
            job_id,
            "2/4 DEMUCS",
            ["demucs", "-n", "htdemucs", "--two-stems=vocals", str(wav_path), "-o", str(demucs_out)],
            "pemisahan vokal Demucs",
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
                ["ffmpeg", "-i", str(no_vocal_wav), "-codec:a", "libmp3lame", "-q:a", "2", str(out_mp3), "-y"],
                "encode MP3 instrumental",
                start_pct=88,
                end_pct=99,
            )
            total_s = time.perf_counter() - total_start
            log_step(job_id, "DONE", f"Semua selesai dalam {total_s:.1f}s", progress=100)
            jobs[job_id]["status"] = "completed"
            jobs[job_id]["result"] = {
                "job_id": job_id,
                "type": "audio",
                "download_file": "instrumental.mp3",
            }
            return

        # ---------- Transkripsi lirik ----------
        t_wh = time.perf_counter()
        log_step(job_id, "3/4 WHISPER", f"Memuat model Whisper ({WHISPER_MODEL_NAME})...", progress=70)
        model = get_whisper_model()

        lang: Optional[str] = None if (not language or language == "auto") else language
        if lang is None:
            lang = detect_sung_language(model, vocal_wav)
            log_step(job_id, "3/4 WHISPER", f"Bahasa lagu terdeteksi: {lang or 'tidak pasti (otomatis)'}", progress=71)
        else:
            log_step(job_id, "3/4 WHISPER", f"Bahasa dipilih manual: {lang}", progress=71)

        words = transcribe_words(job_id, model, vocal_wav, lang)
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

        # ---------- Render video ----------
        if subtitle_style == "none":
            # Video bersih: subtitle TIDAK ditempel ke gambar, file .srt/.ass tetap dibuat terpisah
            out_video = job_dir / "output_no_vocal.mp4"
            # Video H.264 cukup disalin (cepat, tanpa penurunan kualitas); codec lain di-encode ulang
            if probe_video_codec(abs_input) == "h264":
                vcodec = ["-c:v", "copy"]
            else:
                vcodec = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
                          "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2"]
            run_cmd_with_log(
                job_id,
                "4/4 MUXING",
                [
                    "ffmpeg",
                    "-i", str(abs_input),
                    "-i", str(no_vocal_wav.resolve()),
                    "-map", "0:v:0",
                    "-map", "1:a:0",
                    *vcodec,
                    "-c:a", "aac",
                    "-b:a", "192k",
                    "-movflags", "+faststart",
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
                    "-i", str(abs_input),
                    "-i", str(no_vocal_wav.resolve()),
                    # path relatif + cwd=job_dir => bebas masalah escape path Windows
                    "-vf", "ass=subtitle.ass,scale=trunc(iw/2)*2:trunc(ih/2)*2",
                    "-map", "0:v:0",
                    "-map", "1:a:0",
                    "-c:v", "libx264",
                    "-preset", "veryfast",
                    "-crf", "20",
                    "-pix_fmt", "yuv420p",
                    "-c:a", "aac",
                    "-b:a", "192k",
                    "-movflags", "+faststart",
                    str(out_video.resolve()),
                    "-y",
                ],
                "render video + audio + subtitle",
                start_pct=85,
                end_pct=99,
                cwd=job_dir,
            )

        total_s = time.perf_counter() - total_start
        log_step(job_id, "DONE", f"Semua selesai dalam {total_s:.1f}s", progress=100)
        jobs[job_id]["status"] = "completed"
        jobs[job_id]["result"] = {
            "job_id": job_id,
            "type": "video",
            "download_file": out_video.name,
            "subtitle_file": "subtitle.srt",
            "ass_file": "subtitle.ass",
        }

    except Exception as exc:
        log_step(job_id, "ERROR", str(exc))
        jobs[job_id]["status"] = "failed"
        jobs[job_id]["error"] = str(exc)


def execute_stem_job(job_id: str, input_path: Path, job_dir: Path):
    total_start = time.perf_counter()
    try:
        wav_path = job_dir / "source.wav"
        run_cmd_with_log(
            job_id,
            "1/3 EXTRACT",
            ["ffmpeg", "-i", str(input_path), "-vn", "-acodec", "pcm_s16le", "-ar", "44100", "-ac", "2", str(wav_path), "-y"],
            "konversi/ekstraksi audio WAV untuk mixer",
            start_pct=15,
            end_pct=22,
        )

        # Nilai awal sementara; hasil akhir dihitung setelah stem drum tersedia
        jobs[job_id]["detected_bpm"] = 120.0
        jobs[job_id]["beat_offset_sec"] = 0.0

        demucs_out = job_dir / "demucs_out"
        run_cmd_with_log(
            job_id,
            "2/3 DEMUCS_6S",
            ["demucs", "-n", "htdemucs_6s", "--shifts", "2", str(wav_path), "-o", str(demucs_out)],
            "pemisahan 6 stem (drums, bass, guitar, piano, other, vocals)",
            start_pct=25,
            end_pct=92,
        )

        stem_dir = demucs_out / "htdemucs_6s" / "source"
        available_stems = [s for s in STEMS_6S if (stem_dir / f"{s}.wav").exists()]

        try:
            grid = best_grid_for_job(job_id, job_dir, progress=96)
        except Exception as bpm_exc:
            grid = None
            log_step(job_id, "BPM", f"Analisis beat error ({bpm_exc}); memakai default 120 BPM.", progress=96)
        if grid is not None:
            jobs[job_id]["detected_bpm"], jobs[job_id]["beat_offset_sec"] = grid

        final_bpm = jobs[job_id].get("detected_bpm", 120)
        final_offset = jobs[job_id].get("beat_offset_sec", 0.0)
        library_entry = {
            "job_id": job_id,
            "title": jobs[job_id].get("source_label") or f"Track {job_id[:8]}",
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
            log_step(job_id, "LIBRARY", f"Gagal menyimpan ke library ({lib_exc}), tetap lanjutkan ke mixer.", progress=98)

        total_s = time.perf_counter() - total_start
        log_step(job_id, "DONE", f"Pemisahan stem selesai dalam {total_s:.1f}s", progress=100)
        jobs[job_id]["stems"] = available_stems
        jobs[job_id]["status"] = "completed"
    except Exception as exc:
        log_step(job_id, "ERROR", str(exc))
        jobs[job_id]["status"] = "failed"
        jobs[job_id]["error"] = str(exc)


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
            source_path, yt_is_video = download_from_youtube(job_id, youtube_url.strip(), job_dir, prefer_audio)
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
    except Exception as exc:
        log_step(job_id, "ERROR", str(exc))
        jobs[job_id]["status"] = "failed"
        jobs[job_id]["error"] = str(exc)


def run_stem_wrapper(
    job_id: str,
    job_dir: Path,
    uploaded_path: Optional[Path],
    youtube_url: Optional[str],
):
    try:
        if youtube_url and youtube_url.strip():
            source_path, _ = download_from_youtube(job_id, youtube_url.strip(), job_dir, prefer_audio_only=True)
            execute_stem_job(job_id, source_path, job_dir)
        elif uploaded_path:
            execute_stem_job(job_id, uploaded_path, job_dir)
        else:
            raise RuntimeError("Pilih file atau masukkan link YouTube terlebih dahulu.")
    except Exception as exc:
        log_step(job_id, "ERROR", str(exc))
        jobs[job_id]["status"] = "failed"
        jobs[job_id]["error"] = str(exc)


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
        video_exts = {".mp4", ".mkv", ".mov", ".webm"}
        audio_exts = {".mp3", ".wav", ".m4a", ".flac", ".ogg"}
        if ext not in video_exts | audio_exts:
            raise HTTPException(status_code=400, detail="Format file tidak didukung.")
        is_video = ext in video_exts
        uploaded_path = job_dir / f"input{ext}"
        with open(uploaded_path, "wb") as f:
            shutil.copyfileobj(file.file, f)
    elif not (youtube_url and youtube_url.strip()):
        raise HTTPException(status_code=400, detail="Wajib mengunggah file atau mengisi link YouTube.")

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
        uploaded_path,
        is_video,
        youtube_url,
        output_mode,
        language,
        subtitle_style,
    )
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
        allowed = {".mp3", ".wav", ".m4a", ".flac", ".ogg", ".mp4", ".mkv", ".mov", ".webm"}
        if ext not in allowed:
            raise HTTPException(status_code=400, detail="Format file tidak didukung.")
        source_label = file.filename
        uploaded_path = job_dir / f"input{ext}"
        with open(uploaded_path, "wb") as f:
            shutil.copyfileobj(file.file, f)
    elif youtube_url and youtube_url.strip():
        source_label = youtube_url.strip()
    else:
        raise HTTPException(status_code=400, detail="Wajib mengunggah file atau mengisi link YouTube.")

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
    background_tasks.add_task(run_stem_wrapper, job_id, job_dir, uploaded_path, youtube_url)
    return {"job_id": job_id}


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
    """Hitung ulang BPM desimal + offset beat dari stem drum (tanpa memisah ulang stem)."""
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


# ===================== DETEKSI KEY (NADA DASAR) =====================
# Profil Krumhansl-Kessler untuk memperkirakan nada dasar dari chroma.
_KS_MAJOR = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
_KS_MINOR = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
_KEY_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]


def detect_musical_key(job_dir: Path) -> dict:
    """Perkirakan key dari stem harmonik (bass, piano, gitar, other); fallback ke mix asli."""
    stem_dir = job_dir / "demucs_out" / "htdemucs_6s" / "source"
    signals = []
    for name in ("bass", "piano", "guitar", "other"):
        p = stem_dir / f"{name}.wav"
        if p.exists():
            y, _ = librosa.load(str(p), sr=ANALYSIS_SR, mono=True, duration=300)
            signals.append(y)

    if signals:
        n = min(len(y) for y in signals)
        y = np.sum([y[:n] for y in signals], axis=0)
    else:
        mix = job_dir / "source.wav"
        if not mix.exists():
            raise RuntimeError("File audio lagu tidak ditemukan.")
        y, _ = librosa.load(str(mix), sr=ANALYSIS_SR, mono=True, duration=300)

    if y.size == 0 or float(np.max(np.abs(y))) < 1e-4:
        raise RuntimeError("Audio terlalu hening untuk mendeteksi key.")

    chroma = librosa.feature.chroma_cqt(y=y, sr=ANALYSIS_SR, hop_length=2048)
    profile = chroma.mean(axis=1)
    if float(np.std(profile)) == 0.0:
        raise RuntimeError("Tidak ada informasi nada yang cukup untuk mendeteksi key.")

    best = None
    for mode, prof in (("major", _KS_MAJOR), ("minor", _KS_MINOR)):
        for tonic in range(12):
            r = float(np.corrcoef(profile, np.roll(prof, tonic))[0, 1])
            if best is None or r > best[0]:
                best = (r, tonic, mode)

    r, tonic, mode = best
    relative_idx = (tonic + 9) % 12 if mode == "major" else (tonic + 3) % 12
    relative_mode = "minor" if mode == "major" else "major"
    return {
        "tonic_index": int(tonic),
        "mode": mode,
        "label": f"{_KEY_NAMES[tonic]} {mode}",
        "relative_label": f"{_KEY_NAMES[relative_idx]} {relative_mode}",
        "confidence": round(max(0.0, min(1.0, r)), 3),
    }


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
    """Deteksi key (hanya beberapa detik, tidak perlu job latar belakang) lalu simpan ke key.json."""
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


# ===================== LIRIK KARAOKE UNTUK MIXER (TAB 2) =====================
ALLOWED_LYRIC_LANGS = {"auto", "id", "en", "ja", "ko", "zh", "es", "ar", "ms"}
lyrics_state: dict[str, dict] = {}
lyrics_lock = threading.Lock()


def _lyrics_path(job_id: str) -> Path:
    return BASE_DIR / job_id / "lyrics.json"


def run_lyrics_job(job_id: str, language: str):
    """Transkripsi stem vokal (Faster-Whisper, kata per kata) lalu simpan ke lyrics.json."""
    try:
        vocal = BASE_DIR / job_id / "demucs_out" / "htdemucs_6s" / "source" / "vocals.wav"
        if not vocal.exists():
            raise RuntimeError("Stem vokal tidak ditemukan.")
        model = get_whisper_model()
        lang: Optional[str] = None if language == "auto" else language
        if lang is None:
            lang = detect_sung_language(model, vocal)
        # Kunci job palsu agar tidak menimpa status job pemisahan stem di dict `jobs`
        words = transcribe_words(f"lyrics-{job_id}", model, vocal, lang)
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
        _lyrics_path(job_id).write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        with lyrics_lock:
            lyrics_state[job_id] = {"status": "ready"}
    except Exception as exc:
        print(f"[LYRICS] gagal untuk {job_id[:8]}: {exc}", flush=True)
        with lyrics_lock:
            lyrics_state[job_id] = {"status": "error", "error": str(exc)}


def _lyrics_response(safe_id: str) -> dict:
    with lyrics_lock:
        state = lyrics_state.get(safe_id)
    if state and state.get("status") == "processing":
        return {"status": "processing"}
    path = _lyrics_path(safe_id)
    if path.exists():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            return {"status": "ready", **data}
        except Exception:
            pass
    if state and state.get("status") == "error":
        return {"status": "error", "error": state.get("error", "Transkripsi lirik gagal.")}
    return {"status": "none"}


@app.get("/stem-library/{job_id}/lyrics")
def get_stem_lyrics(job_id: str):
    return _lyrics_response(os.path.basename(job_id))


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
            return {"status": "processing"}
        if _lyrics_path(safe_id).exists() and not force:
            pass  # kembalikan hasil tersimpan di bawah
        else:
            lyrics_state[safe_id] = {"status": "processing"}
            background_tasks.add_task(run_lyrics_job, safe_id, lang)
            return {"status": "processing"}
    return _lyrics_response(safe_id)


@app.get("/status/{job_id}")
def get_status(job_id: str):
    if job_id not in jobs:
        raise HTTPException(status_code=404, detail="Job tidak ditemukan.")
    return jobs[job_id]


@app.get("/stem/{job_id}/{stem_name}")
def get_stem_file(job_id: str, stem_name: str):
    safe_stem = os.path.basename(stem_name)
    if safe_stem not in STEMS_6S:
        raise HTTPException(status_code=400, detail="Nama stem tidak valid.")
    file_path = BASE_DIR / job_id / "demucs_out" / "htdemucs_6s" / "source" / f"{safe_stem}.wav"
    if not file_path.exists():
        raise HTTPException(status_code=404, detail="File stem tidak ditemukan.")
    return FileResponse(path=str(file_path), media_type="audio/wav", filename=f"{safe_stem}.wav")


@app.get("/download/{job_id}/{filename}")
def download_file(job_id: str, filename: str):
    safe_name = os.path.basename(filename)
    file_path = BASE_DIR / job_id / safe_name
    if not file_path.exists():
        raise HTTPException(status_code=404, detail="File tidak ditemukan.")
    return FileResponse(path=str(file_path), filename=safe_name)