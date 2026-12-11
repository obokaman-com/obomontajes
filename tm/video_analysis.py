"""Análisis de vídeo sobre la copia ligera: cambios de plano, movimiento y volumen, y ventanas candidatas."""
import subprocess
import tempfile
from pathlib import Path

import cv2
import numpy as np

from tm.project import Window
from tm.sheets import contact_sheet


def _scenes(proxy: Path) -> list[float]:
    from scenedetect import ContentDetector, detect

    return [float(start.seconds) for start, _ in detect(str(proxy), ContentDetector())[1:]]


def _motion(proxy: Path, seconds: int) -> list[float]:
    cap = cv2.VideoCapture(str(proxy))
    fps = cap.get(cv2.CAP_PROP_FPS) or 30
    per_sec = [[] for _ in range(seconds)]
    prev, n = None, 0
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        g = cv2.cvtColor(cv2.resize(frame, (160, 90)), cv2.COLOR_BGR2GRAY).astype(np.float32)
        if prev is not None:
            i = min(seconds - 1, int(n / fps))
            per_sec[i].append(float(np.abs(g - prev).mean()))
        prev, n = g, n + 1
    cap.release()
    return [float(np.mean(v)) if v else 0.0 for v in per_sec]


def _loudness(proxy: Path, seconds: int) -> list[float]:
    """Nivel por segundo en dB (RMS) del audio del clip; -90 si no hay audio."""
    sr = 8000
    r = subprocess.run(["ffmpeg", "-v", "error", "-i", str(proxy), "-vn", "-ac", "1", "-ar", str(sr), "-f", "s16le", "-"],
                       capture_output=True)
    pcm = np.frombuffer(r.stdout, np.int16).astype(np.float32) / 32768.0
    out = []
    for i in range(seconds):
        seg = pcm[i * sr:(i + 1) * sr]
        rms = float(np.sqrt(np.mean(seg ** 2))) if len(seg) else 0.0
        out.append(20 * np.log10(rms) if rms > 1e-5 else -90.0)
    return out


def signals(proxy: Path) -> dict:
    cap = cv2.VideoCapture(str(proxy))
    duration = (cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0) / (cap.get(cv2.CAP_PROP_FPS) or 30)
    cap.release()
    seconds = max(1, int(round(duration)))
    return {"duration": duration, "scenes": _scenes(proxy), "motion": _motion(proxy, seconds),
            "loudness": _loudness(proxy, seconds)}


def _norm(x: np.ndarray) -> np.ndarray:
    span = x.max() - x.min()
    return (x - x.min()) / span if span > 1e-9 else np.zeros_like(x)


def windows(sig: dict, duration: float, lengths=(2, 3, 4, 6), step: float = 0.5, top: int = 4) -> list[Window]:
    """Ventanas puntuadas por movimiento y picos de volumen, sin cruzar cambios de plano y sin solaparse."""
    motion = _norm(np.asarray(sig["motion"], float))
    loud = np.asarray(sig["loudness"], float)
    peaks = np.clip(loud - np.median(loud) - 6, 0, None)  # dB por encima de lo normal del clip
    peaks = _norm(peaks)
    per_sec = motion + 1.5 * peaks
    cands = []
    for L in lengths:
        if L > duration:
            continue
        for s in np.arange(0, duration - L + 1e-6, step):
            e = s + L
            if any(s + 0.2 < c < e - 0.2 for c in sig["scenes"]):
                continue
            idx = range(int(s), max(int(s) + 1, int(np.ceil(e))))
            vals = [per_sec[i] for i in idx if i < len(per_sec)]
            if not vals:
                continue
            score = float(np.mean(vals)) + 0.05 * L / max(lengths)  # ligera preferencia por planos que respiren
            reasons = []
            pk = [i for i in idx if i < len(peaks) and peaks[i] > 0.5]
            if pk:
                reasons.append(f"pico de volumen en {pk[0]} s")
            if np.mean([motion[i] for i in idx if i < len(motion)]) > 0.6:
                reasons.append("mucho movimiento")
            cands.append(Window(start=float(s), end=float(e), score=round(score, 4), reasons=reasons or ["tramo estable"]))
    chosen: list[Window] = []
    for w in sorted(cands, key=lambda w: w.score, reverse=True):
        if all(w.end <= c.start or c.end <= w.start for c in chosen):
            chosen.append(w)
        if len(chosen) == top:
            break
    return chosen


def frames_for_review(src: Path, wins: list[Window], out_dir: Path) -> Path:
    """Hoja de contactos con 3 fotogramas por ventana (inicio, medio, final) para que el agente elija."""
    out_dir.mkdir(parents=True, exist_ok=True)
    frames = []
    with tempfile.TemporaryDirectory() as tmp:
        for k, w in enumerate(wins):
            for j, t in enumerate((w.start + 0.1, (w.start + w.end) / 2, w.end - 0.1)):
                f = Path(tmp) / f"w{k}_{j}_{t:.1f}s.jpg"
                subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{t:.2f}", "-i", str(src), "-frames:v", "1",
                                "-vf", "scale=480:-2", str(f)], check=True)
                frames.append(f)
        return contact_sheet(frames, out_dir / f"{Path(src).stem}_ventanas.jpg", cols=3,
                             label=lambda p: p.stem.replace("_", " "))
