import json
import math
import threading
from typing import Optional

from .config import ANALYSIS_VERSION, BASE_DIR, LIBRARY_FILE
from .models import clean_mixer_settings

library_lock = threading.RLock()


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
