"""Cómo se mueve la cámara en un tramo de vídeo: giro, temblor y velocidad.

En la tele se disfrutan los vuelos estables; un giro cerrado de FPV o una cámara que tiembla cansan aunque en una foto
fija se vean bien. Se mide con flujo óptico entre fotogramas (a ~10 por segundo) sobre la copia ligera.
"""
import math
from pathlib import Path

import cv2
import numpy as np

SAMPLE_FPS = 10.0


def _gray_frames(path: Path, t0: float, t1: float, width: int = 480):
    """Fotogramas en gris a SAMPLE_FPS con ffmpeg (lee también HEVC/HDR, que OpenCV no siempre abre)."""
    import subprocess

    if not Path(path).exists():
        raise FileNotFoundError(f"no existe el vídeo {path}")
    probe = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height",
                            "-of", "csv=p=0", str(path)], capture_output=True, text=True, check=True)
    w0, h0 = (int(x) for x in probe.stdout.strip().split(",")[:2])
    rot = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                          "stream_side_data=rotation", "-of", "csv=p=0", str(path)], capture_output=True, text=True)
    if rot.stdout.strip().lstrip("-").split(",")[0] in ("90", "270"):  # vídeo vertical del móvil: ffmpeg lo gira
        w0, h0 = h0, w0
    h = int(round(h0 * width / w0 / 2) * 2)
    raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{t0:.3f}", "-to", f"{t1:.3f}", "-i", str(path),
                          "-vf", f"fps={SAMPLE_FPS},scale={width}:{h},format=gray", "-f", "rawvideo", "-"],
                         capture_output=True, check=True).stdout
    n = len(raw) // (width * h)
    return [np.frombuffer(raw[i * width * h:(i + 1) * width * h], np.uint8).reshape(h, width) for i in range(n)]


def motion_profile(path: Path, t0: float, t1: float) -> dict:
    """{"turn": giro medio en grados/s, "shake": temblor en % del ancho, "speed": desplazamiento en % del ancho/s,
    "jolt": golpes, el percentil 95 del cambio brusco de movimiento entre muestras (% del ancho)}.

    Un giro o un vuelo rasante fluidos tienen jolt bajo aunque giren mucho; un golpe o una sacudida, alto."""
    frames = _gray_frames(path, t0, t1)
    if len(frames) < 2:
        raise ValueError(f"no hay fotogramas en {path} entre {t0:.1f} y {t1:.1f} s")
    width = frames[0].shape[1]
    angles, moves = [], []
    for prev, gray in zip(frames, frames[1:]):
        pts = cv2.goodFeaturesToTrack(prev, maxCorners=300, qualityLevel=0.01, minDistance=8)
        if pts is None or len(pts) < 8:
            continue
        nxt, st, _ = cv2.calcOpticalFlowPyrLK(prev, gray, pts, None)
        good = st.ravel() == 1
        if good.sum() < 8:
            continue
        m, _ = cv2.estimateAffinePartial2D(pts[good], nxt[good])
        if m is not None:
            angles.append(math.degrees(math.atan2(m[1, 0], m[0, 0])))
            moves.append((m[0, 2], m[1, 2]))
    if not moves:
        return {"turn": 0.0, "shake": 0.0, "speed": 0.0, "jolt": 0.0}
    dt = 1 / SAMPLE_FPS
    mv = np.array(moves) / width * 100  # % del ancho por muestra
    # Temblor: lo que queda del movimiento al quitarle su tendencia suave (media móvil de ~0,5 s).
    k = 5
    smooth = np.vstack([np.convolve(mv[:, i], np.ones(k) / k, mode="same") for i in range(2)]).T if len(mv) >= k else mv
    shake = float(np.sqrt(((mv - smooth) ** 2).sum(axis=1)).mean())
    jolt = float(np.percentile(np.linalg.norm(np.diff(mv, 2, axis=0), axis=1), 95)) if len(mv) >= 3 else 0.0
    return {"turn": float(np.mean(np.abs(angles)) / dt), "shake": shake,
            "speed": float(np.linalg.norm(mv, axis=1).mean() / dt), "jolt": jolt}
