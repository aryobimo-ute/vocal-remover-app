import math
from pathlib import Path
from typing import TYPE_CHECKING, Callable, Optional

from .config import ANALYSIS_HOP, ANALYSIS_SR

if TYPE_CHECKING:
    import numpy as np

_KS_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
_KS_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]
_KEY_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]


def _fold_phase_score(
    times: "np.ndarray",
    weights: "np.ndarray",
    period: float,
    bin_s: float = 0.004,
) -> tuple[float, float]:
    import numpy as np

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
    """Cari BPM (resolusi 0.01) + fase terbaik untuk grid tempo konstan."""
    import numpy as np

    lo = max(40.0, bpm_center * (1.0 - span))
    hi = min(240.0, bpm_center * (1.0 + span))
    best_score, best_bpm, best_phase = -1.0, bpm_center, 0.0
    for bpm in np.arange(lo, hi + step, step):
        period = 60.0 / float(bpm)
        score, phase = _fold_phase_score(times, weights, period)
        if score > best_score:
            best_score, best_bpm, best_phase = score, float(bpm), phase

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
    """Inti analisis tempo grid. Mengembalikan (bpm, offset_detik, skor) atau None."""
    try:
        import librosa
        import numpy as np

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


def best_grid_for_job(
    job_id: str,
    job_dir: Path,
    log_fn: Optional[Callable[[str, str, str, Optional[int]], None]] = None,
    hint_bpm: Optional[float] = None,
    fallback_bpm: float = 120.0,
    progress: Optional[int] = None,
) -> Optional[tuple[float, float]]:
    """Menganalisis stem drum dan mix asli, lalu memilih grid yang paling cocok."""
    drums_wav = job_dir / "demucs_out" / "htdemucs_6s" / "source" / "drums.wav"
    mix_wav = job_dir / "source.wav"

    candidates: list[tuple[float, str, tuple[float, float, float]]] = []
    ref_bpm = hint_bpm

    if drums_wav.exists():
        res = _analyze_tempo_grid_or_none(drums_wav, fallback_bpm, hint_bpm)
        if res:
            candidates.append((res[2] * 1.15, "drum", res))
            ref_bpm = res[0]

    if mix_wav.exists():
        res = _analyze_tempo_grid_or_none(mix_wav, fallback_bpm, ref_bpm)
        if res:
            candidates.append((res[2], "mix", res))

    if not candidates:
        if log_fn:
            log_fn(job_id, "BPM", "Semua analisis beat gagal; nilai sinkron lama dipertahankan.", progress)
        return None

    _, label, (bpm, offset, score) = max(candidates, key=lambda c: c[0])
    if log_fn:
        log_fn(
            job_id,
            "BPM",
            f"Tempo & sinkronisasi ({label}): {bpm:.2f} BPM (offset ketukan {offset:.3f}s, skor {score:.2f})",
            progress,
        )
    return bpm, offset


def detect_musical_key(job_dir: Path) -> dict:
    """Perkirakan key dari stem harmonik (bass, piano, gitar, other); fallback ke mix asli."""
    import librosa
    import numpy as np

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

    assert best is not None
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
