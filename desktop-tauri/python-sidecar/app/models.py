import math
from typing import Optional
from pydantic import BaseModel

from .config import MAX_USER_PRESETS, STEMS_6S


def _num(v, lo: float, hi: float, default: float) -> float:
    try:
        f = float(v)
        return max(lo, min(hi, f)) if math.isfinite(f) else default
    except (TypeError, ValueError):
        return default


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


class LocalProcessRequest(BaseModel):
    local_path: str
    output_mode: str = "auto"
    language: str = "auto"
    subtitle_style: str = "karaoke"


class LocalStemRequest(BaseModel):
    local_path: str
