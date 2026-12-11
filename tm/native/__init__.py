"""El render nativo: el props.json de Remotion, compuesto con AVFoundation y Core Image (`render.swift`), mucho más
rápido que capturar Chrome fotograma a fotograma. La imagen la hace el binario; el sonido, ffmpeg, colocando lo mismo
que coloca Remotion: la canción (o sus tramos) y el sonido de cada clip a su volumen. El archivo sale con las mismas
etiquetas que el de Remotion: los dos se ven igual en cualquier reproductor."""
import json
import os
import shutil
import subprocess
import threading
from pathlib import Path
from typing import Callable

from tm import config

_SWIFT = Path(__file__).with_name("render.swift")
_BIN = config.REPO / "tools" / "native_render"
_LOCK = threading.Lock()
SR = 48000
# calidad constante del codificador, como el crf de Remotion (23 el borrador, 16 el final). Medido con Disney (varianza
# del laplaciano frente a Remotion; nitidez y peso): el borrador a 0,7, mediana ×1,02 y peor décimo ×0,91, 84 MB frente
# a 57 (a 2,5 Mbit/s fijos, 66 MB y peor décimo ×0,81); el final a 0,8, mediana ×0,98, 449 MB frente a 484 (a 0,85 y
# 0,9 apenas mejora y pesa 690 y 1111 MB)
QUALITY = {"draft": 0.7, "final": 0.8}
# las del vídeo de Remotion con su espacio de color por defecto (ffmpeg sin opciones de color: convierte con la matriz
# BT.601 y no la etiqueta; la curva sRGB y los primarios BT.709 los hereda de las capturas): en el flujo H.264 y en el MP4
_TAGS = ["-bsf:v", "h264_metadata=matrix_coefficients=2:colour_primaries=1:transfer_characteristics=13",
         "-colorspace", "unknown", "-color_primaries", "bt709", "-color_trc", "iec61966-2-1"]


def _bin() -> Path:
    with _LOCK:
        if not _BIN.exists() or _BIN.stat().st_mtime < _SWIFT.stat().st_mtime:
            _BIN.parent.mkdir(parents=True, exist_ok=True)
            tmp = _BIN.with_name(f"{_BIN.name}.{os.getpid()}.tmp")  # renombrado al acabar: ni a medias ni pisado por otro
            # sus intermedios y su caché de módulos, junto al binario: el sandbox de las sesiones de la app no deja
            # escribir en la carpeta temporal del sistema (/private/var/folders), donde swiftc los deja si no
            work = _BIN.parent / f".swiftc-{os.getpid()}"
            work.mkdir(exist_ok=True)
            try:
                subprocess.run(["xcrun", "swiftc", "-O", str(_SWIFT), "-module-cache-path", str(work / "modules"),
                                "-o", str(tmp)], check=True, capture_output=True, env={**os.environ, "TMPDIR": f"{work}/"})
            finally:
                shutil.rmtree(work, ignore_errors=True)
            tmp.replace(_BIN)
        return _BIN


def _has_audio(path: Path) -> bool:
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of",
                          "csv=p=0", str(path)], capture_output=True, text=True, check=True).stdout
    return bool(out.strip())


def _sounds(props: dict, pub: Path) -> list[tuple[Path, int, int | None, float]]:
    """Lo que suena, como lo pone Montage.tsx: (archivo, fotograma donde entra, fotogramas que dura o None, ganancia)."""
    out = []
    if props.get("tracks"):
        out += [(pub / t["file"], t["from"], t["durationInFrames"], t["gain"]) for t in props["tracks"]]
    elif props.get("audio"):
        out.append((pub / props["audio"], 0, None, 1.0))
    from tm.render import sounding

    for it in props["items"]:  # shots/ClipShot.tsx: el sonido del clip (o del lado de un par que suena) mientras dura
        f = sounding(it)       # su Sequence, a `natural_audio`
        if f and _has_audio(pub / f):
            out.append((pub / f, it["from"], it["durationInFrames"] + (it.get("extend") or 0), it["natural_audio"]))
    return out


def mux(props_path: Path, video: Path, out: Path) -> None:
    """La imagen de `video`, tal cual (con las etiquetas de Remotion), y el sonido mezclado."""
    props = json.loads(props_path.read_text())
    fps, total = props["fps"], props["durationInFrames"] / props["fps"]
    sounds = _sounds(props, props_path.parent)
    cmd = ["ffmpeg", "-v", "error", "-y", "-i", str(video)]
    chains = []
    for k, (path, start, frames, gain) in enumerate(sounds, 1):
        cmd += ["-i", str(path)]
        cut = f"atrim=0:{frames / fps:.6f}," if frames is not None else ""
        chains.append(f"[{k}:a]aresample={SR},aformat=channel_layouts=stereo,{cut}asetpts=N/SR/TB,"
                      f"adelay={start / fps * 1000:.3f}:all=1,volume={gain:.6f}[s{k}]")
    if chains:
        ins = "".join(f"[s{k}]" for k in range(1, len(sounds) + 1))
        chains.append(f"{ins}amix=inputs={len(sounds)}:normalize=0:dropout_transition=0,"
                      f"apad=whole_dur={total:.6f},atrim=end={total:.6f}[a]")
        cmd += ["-filter_complex", ";".join(chains), "-map", "0:v", "-map", "[a]", "-c:a", "aac", "-b:a", "320k",
                "-ar", str(SR)]
    else:
        cmd += ["-map", "0:v"]
    cmd += ["-c:v", "copy", *_TAGS, "-movflags", "+faststart", str(out)]
    subprocess.run(cmd, check=True, capture_output=True)


def render(props_path: Path, out: Path, quality: str = "draft",
           on_line: Callable[[str], None] = lambda line: None) -> Path:
    """Renderiza `props_path` (en su carpeta pública) a `out`, con la calidad de `quality` (draft o final). `on_line`
    recibe la salida del binario («Rendered n/m»)."""
    video = out.with_name(out.stem + ".imagen.mp4")
    try:  # también al pararlo (`__main__` convierte SIGTERM en una salida normal): no deja la imagen suelta
        proc = subprocess.Popen([str(_bin()), str(props_path), str(props_path.parent), str(video), str(QUALITY[quality])],
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        tail = []
        for line in proc.stdout:
            line = line.rstrip()
            tail = (tail + [line])[-20:]
            on_line(line)
        if proc.wait() != 0:
            why = next((t for t in reversed(tail) if t and not t.startswith("Rendered")), f"código {proc.returncode}")
            raise RuntimeError(why)
        mux(props_path, video, out)
    finally:
        video.unlink(missing_ok=True)
    return out
