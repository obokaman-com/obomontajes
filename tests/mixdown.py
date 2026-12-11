"""El audio del render sin renderizar: lo que hace Remotion con el sonido, a partir de los props de `prepare`.

En el render, todo el audio llega ya hecho por tm (recortado, con sus fundidos y bajado bajo los clips, con ffmpeg):
la canción (`audio`) suena desde el principio y cada tramo de otros audios (`tracks`) en su fotograma `from`, con su
ganancia (`fx/tracks.ts:trackVolume` sin `trimBefore`). Aquí se colocan igual y se suman. El sonido de los clips no
entra: los tests miden la banda de su propio tono. Que Remotion coloca y suena así lo comprueba un render de verdad
por técnica, en la pasada lenta (`-m slow`)."""
import json
import subprocess
from pathlib import Path

import numpy as np
import soundfile as sf

SR = 48000


def _mono(path: Path) -> np.ndarray:
    """Decodificado con ffmpeg, como en el render (la canción llega en AAC)."""
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-vn", "-ac", "1", "-ar", str(SR), "-f", "f32le",
                          "-"], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32)


def mixdown(props_path: Path) -> Path:
    """FLAC mono a 48 kHz con la mezcla que oiría el render de `props_path`, junto a él."""
    props = json.loads(props_path.read_text())
    pub, fps = props_path.parent, props["fps"]
    out = np.zeros(round(props["durationInFrames"] / fps * SR), np.float32)

    def add(y, at_frame, gain):
        k = round(at_frame / fps * SR)
        n = max(0, min(len(y), len(out) - k))
        out[k:k + n] += gain * y[:n]

    if props.get("audio"):
        add(_mono(pub / props["audio"]), 0, 1.0)
    for t in props.get("tracks") or []:
        y = _mono(pub / t["file"])[: round(t["durationInFrames"] / fps * SR)]
        add(y, t["from"], t["gain"])
    path = pub / "mixdown.flac"  # sin pérdida, y no .wav: algún test lo convierte a un .wav de al lado
    sf.write(path, out, SR)
    return path
