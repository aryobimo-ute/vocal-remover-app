import math
import re
import threading
import time
from pathlib import Path
from typing import TYPE_CHECKING, Any, Callable, Optional

from .config import detect_hardware

if TYPE_CHECKING:
    import numpy as np
    from faster_whisper import WhisperModel

HALLUCINATION_RE = re.compile(
    r"(thanks? for watching|terima kasih (telah|sudah) menonton|subtitles? by|"
    r"amara\.org|like and subscribe|subscribe|www\.)",
    re.IGNORECASE,
)
MAX_LINE_CHARS = 42
MAX_CUE_SEC = 6.0
GAP_BREAK_SEC = 1.0
LEAD_SEC = 0.35
HOLD_SEC = 0.35
MIN_CUE_SEC = 0.6

VOCAL_SR = 16000
ENERGY_HOP = 0.05

_whisper_model: Optional[Any] = None
_whisper_lock = threading.Lock()


class JobCancelledError(RuntimeError):
    """Dilempar ketika job dibatalkan oleh pengguna."""


def get_whisper_model() -> "WhisperModel":
    """Dimuat sekali saat pertama dipakai agar startup sidecar tetap instan."""
    global _whisper_model
    with _whisper_lock:
        if _whisper_model is None:
            from faster_whisper import WhisperModel

            hw = detect_hardware()
            model_name = hw["whisper_model"]
            device = hw["whisper_device"]
            compute_type = hw["whisper_compute_type"]
            print(
                f"[INIT] Memuat Faster-Whisper ({model_name}) di {device.upper()} ({compute_type})...",
                flush=True,
            )
            t0 = time.perf_counter()
            _whisper_model = WhisperModel(model_name, device=device, compute_type=compute_type)
            print(f"[INIT] Whisper siap dalam {time.perf_counter() - t0:.1f}s", flush=True)
        return _whisper_model


def format_srt_time(seconds: float) -> str:
    millis = int(round(seconds * 1000))
    hours = millis // 3_600_000
    millis %= 3_600_000
    minutes = millis // 60_000
    millis %= 60_000
    secs = millis // 1000
    ms = millis % 1000
    return f"{hours:02}:{minutes:02}:{secs:02},{ms:03}"


def detect_sung_language(model: "WhisperModel", audio_path: Path) -> Optional[str]:
    """Deteksi bahasa dari 30 detik vokal paling keras (bukan intro yang hening)."""
    try:
        import numpy as np
        from faster_whisper.audio import decode_audio

        sr = 16000
        audio = decode_audio(str(audio_path), sampling_rate=sr)
        win = 30 * sr
        if audio.size <= win:
            chunk = audio
        else:
            n = audio.size // sr
            energy = np.array(
                [float(np.mean(audio[i * sr : (i + 1) * sr] ** 2)) for i in range(n)]
            )
            csum = np.concatenate([[0.0], np.cumsum(energy)])
            window = csum[30:] - csum[:-30]
            best = int(np.argmax(window))
            chunk = audio[best * sr : (best + 30) * sr]
        lang, prob, *_ = model.detect_language(audio=chunk)
        return lang if prob >= 0.4 else None
    except Exception as exc:
        print(f"[WHISPER] deteksi bahasa gagal: {exc}", flush=True)
        return None


def _vocal_activity(audio: "np.ndarray") -> "np.ndarray":
    import numpy as np

    hop = int(VOCAL_SR * ENERGY_HOP)
    n = audio.size // hop
    if n <= 0:
        return np.zeros(0, dtype=bool)
    rms = np.sqrt(np.mean(audio[: n * hop].reshape(n, hop) ** 2, axis=1))
    thr = max(1e-4, float(np.percentile(rms, 95)) * 0.06)
    mask = rms >= thr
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


def _run_whisper(model: "WhisperModel", audio: "np.ndarray", language: Optional[str], use_vad: bool):
    kwargs = dict(
        language=language,
        task="transcribe",
        beam_size=5,
        temperature=[0.0, 0.2, 0.4],
        condition_on_previous_text=False,
        word_timestamps=True,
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


def _segments_to_words(
    segments,
    offset: float,
    mask: "np.ndarray",
    on_progress: Optional[Callable[[float], None]] = None,
    cancel_check: Optional[Callable[[], bool]] = None,
) -> list[dict]:
    words: list[dict] = []
    for seg in segments:
        if cancel_check and cancel_check():
            raise JobCancelledError("Transkripsi dibatalkan oleh pengguna.")
        s0 = float(seg.start) + offset
        e0 = float(seg.end) + offset
        if on_progress:
            on_progress(e0)

        text = (seg.text or "").strip()
        if not text or HALLUCINATION_RE.search(text):
            continue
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
    import numpy as np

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

    for i in range(1, len(words)):
        prev, cur = words[i - 1], words[i]
        if prev["end"] > cur["start"]:
            prev["end"] = max(prev["start"] + 0.05, cur["start"])
        if cur["start"] < prev["end"]:
            cur["start"] = prev["end"]
            cur["end"] = max(cur["end"], cur["start"] + 0.08)
    return words


def transcribe_words(
    model: "WhisperModel",
    vocal_path: Path,
    language: Optional[str],
    progress_cb: Optional[Callable[[int, str], None]] = None,
    cancel_check: Optional[Callable[[], bool]] = None,
) -> list[dict]:
    from faster_whisper.audio import decode_audio

    audio = decode_audio(str(vocal_path), sampling_rate=VOCAL_SR)
    total = audio.size / float(VOCAL_SR)
    mask = _vocal_activity(audio)

    def on_progress(t: float):
        if total > 0 and progress_cb:
            frac = min(1.0, t / total)
            pct = int(round(70 + 12 * frac))
            progress_cb(pct, f"Transkripsi lirik ({int(frac * 100)}%)")

    segments, _ = _run_whisper(model, audio, language, use_vad=True)
    words = _segments_to_words(segments, 0.0, mask, on_progress, cancel_check)
    words.sort(key=lambda w: w["start"])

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

    if missing and progress_cb:
        progress_cb(
            82,
            f"Mengisi {len(missing)} bagian lirik yang terlewat...",
        )

    for a, b in missing:
        if cancel_check and cancel_check():
            raise JobCancelledError("Transkripsi dibatalkan oleh pengguna.")
        try:
            a0 = max(0.0, a - 0.5)
            b0 = min(total, b + 0.5)
            chunk = audio[int(a0 * VOCAL_SR) : int(b0 * VOCAL_SR)]
            segs, _ = _run_whisper(model, chunk, language, use_vad=False)
            extra = _segments_to_words(segs, a0, mask, cancel_check=cancel_check)
            words.extend(w for w in extra if a - 0.3 <= w["start"] <= b + 0.3)
        except JobCancelledError:
            raise
        except Exception as exc:
            print(f"[WHISPER] isi-ulang {a:.1f}-{b:.1f}s gagal: {exc}", flush=True)

    words.sort(key=lambda w: w["start"])
    return _refine_with_energy(words, mask)


def build_cues(words: list[dict]) -> list[list[dict]]:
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
    primary = "&H0000D7FF" if karaoke else "&H00FFFFFF"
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
                    parts.append(f"{{\\k{start_cs - cum}}}")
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
