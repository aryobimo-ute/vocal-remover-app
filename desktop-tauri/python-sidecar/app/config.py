import os
import shutil
from functools import lru_cache
from pathlib import Path

STEMS_6S = ["drums", "bass", "guitar", "piano", "other", "vocals"]
ANALYSIS_VERSION = 2
ANALYSIS_SR = 22050
ANALYSIS_HOP = 128
MAX_USER_PRESETS = 12

ALLOWED_LYRIC_LANGS = {"auto", "id", "en", "ja", "ko", "zh", "es", "ar", "ms"}
VIDEO_EXTS = {".mp4", ".mkv", ".mov", ".webm"}
AUDIO_EXTS = {".mp3", ".wav", ".m4a", ".flac", ".ogg"}


def get_base_dir() -> Path:
    env_dir = os.environ.get("VOCAL_REMOVER_WORK_DIR", "").strip()
    if env_dir:
        base = Path(env_dir)
    else:
        base = Path(__file__).resolve().parent.parent / "work"
    base.mkdir(parents=True, exist_ok=True)
    return base


BASE_DIR = get_base_dir()
LIBRARY_FILE = BASE_DIR / "stem_library.json"


def get_session_token() -> str:
    return os.environ.get("VOCAL_REMOVER_SESSION_TOKEN", "").strip()


@lru_cache(maxsize=1)
def detect_hardware() -> dict:
    import torch

    forced_device = os.environ.get("VOCAL_REMOVER_DEVICE", "auto").strip().lower()
    raw_cuda = bool(torch.cuda.is_available())
    raw_mps = bool(
        getattr(torch.backends, "mps", None) and torch.backends.mps.is_available()
    )

    if forced_device == "cpu":
        cuda_available = False
        mps_available = False
    else:
        cuda_available = raw_cuda
        mps_available = raw_mps

    if cuda_available:
        device = "cuda"
        whisper_compute_type = "float16"
        try:
            gpu_name = torch.cuda.get_device_name(0)
        except Exception:
            gpu_name = "NVIDIA CUDA GPU"
    elif mps_available:
        device = "mps"
        whisper_compute_type = "int8"
        gpu_name = "Apple Silicon MPS"
    else:
        device = "cpu"
        whisper_compute_type = "int8"
        gpu_name = None

    whisper_device = "cuda" if cuda_available else "cpu"
    whisper_model_name = os.environ.get("WHISPER_MODEL") or (
        "large-v3" if cuda_available else "medium"
    )

    return {
        "demucs_device": device,
        "whisper_device": whisper_device,
        "whisper_compute_type": whisper_compute_type,
        "whisper_model": whisper_model_name,
        "cuda_available": cuda_available,
        "gpu_name": gpu_name,
        "torch_version": torch.__version__,
        "ffmpeg_available": shutil.which("ffmpeg") is not None,
        "ffprobe_available": shutil.which("ffprobe") is not None,
    }
