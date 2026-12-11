"""Preparación de material: todo sale en SDR BT.709, 30 fps constantes y llenando el cuadro (sin bandas).

HDR (HLG/PQ, vídeos del iPhone) → SDR con AVFoundation (tools/sdr_export), el mismo tone mapping que usa Fotos.
Fotos (HEIC/Display P3) → sRGB con ImageIO y ColorSync, en memoria.
"""
import json
import subprocess
import threading
import tempfile
from pathlib import Path

import cv2
import numpy as np

from tm import config
from tm.speed import screen_seconds, source_end

FPS = 30
HDR_TRANSFERS = {"arib-std-b67", "smpte2084"}
PHOTO_MARGIN = 1.12  # margen para el movimiento lento sobre las fotos de un par
SDR_TAGS = ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"]
# ffmpeg 9 toma el color de los fotogramas: hay que etiquetarlos también en el filtro.
SETPARAMS = "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv"

_SWIFT = config.REPO / "tm" / "native" / "sdr_export.swift"
_SDR_EXPORT = config.REPO / "tools" / "sdr_export"


def _run(cmd: list) -> None:
    r = subprocess.run([str(c) for c in cmd], capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(f"falló {Path(str(cmd[0])).name}: {r.stderr.strip()[-800:]}")


_BUILD_LOCK = threading.Lock()  # varios intermedios a la vez no compilan el binario a la vez


def _sdr_export_bin() -> Path:
    with _BUILD_LOCK:
        return _sdr_export_bin_locked()


def _sdr_export_bin_locked() -> Path:
    if not _SDR_EXPORT.exists() or _SDR_EXPORT.stat().st_mtime < _SWIFT.stat().st_mtime:
        _SDR_EXPORT.parent.mkdir(parents=True, exist_ok=True)
        _run(["xcrun", "swiftc", "-O", _SWIFT, "-o", _SDR_EXPORT])
    return _SDR_EXPORT


def probe(src: Path) -> dict:
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                          "stream=width,height,color_transfer,r_frame_rate,avg_frame_rate:format=duration", "-of",
                          "json", str(src)],
                         capture_output=True, text=True, check=True).stdout
    d = json.loads(out)
    s = d["streams"][0]
    return {"width": s["width"], "height": s["height"], "transfer": s.get("color_transfer"),
            "duration": float(d["format"].get("duration", 0) or 0), "fps": _rate(s.get("r_frame_rate")),
            "rates": (s.get("r_frame_rate"), s.get("avg_frame_rate"))}


def _rate(r: str | None) -> float:
    num, _, den = (r or "30/1").partition("/")
    return float(num) / float(den or 1) if float(num) else 30.0


def _fraction(r: str | None) -> float | None:
    """«60000/1001» → 59,94; None si falta, es cero o es N/0 (ffprobe lo da así cuando no lo sabe)."""
    num, _, den = (r or "").partition("/")
    try:
        v = float(num) / float(den or 1)
    except (ValueError, ZeroDivisionError):
        return None
    return v if v > 0 else None


def clip_fps(src: Path) -> float | None:
    """Fotogramas por segundo de un vídeo: el menor de r_frame_rate y avg_frame_rate (en los de frecuencia variable
    del móvil, r_frame_rate puede exagerar). None si no se puede leer."""
    try:
        rates = [v for v in map(_fraction, probe(src)["rates"]) if v]
    except (OSError, subprocess.CalledProcessError, KeyError, IndexError, ValueError):
        return None
    return min(rates) if rates else None


def is_hdr(src: Path) -> bool:
    return probe(src)["transfer"] in HDR_TRANSFERS


def upright_hdr(src: Path) -> bool:
    """Un vídeo HDR grabado en vertical (el iPhone lo gira con su matriz, 90° o 270°): `sdr_export` lo sacaba tumbado
    en un cuadro horizontal entre su arreglo para el modo Cine y su arreglo del cuadro (11-12-2026). Sus intermedios
    llevan otra clave para no reutilizar uno de esos. Si no se puede leer, no: solo cambia la clave."""
    try:
        if not is_hdr(src):
            return False
        rot = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                              "stream_side_data=rotation", "-of", "csv=p=0", str(src)], capture_output=True, text=True)
        return rot.stdout.strip().lstrip("-").split(",")[0] in ("90", "270")
    except Exception:  # noqa: BLE001  una sonda que falla no tumba el render
        return False


LOUDNESS = "loudnorm=I=-16:TP=-1.5:LRA=11"  # nivel de voz (EBU R128) para el sonido real de los clips
CLIP_FADE_S = 0.5  # el sonido real de un clip entra y sale con este fundido de igual potencia (Final Cut,
# «Apply Fades»: medio segundo), nunca más de un cuarto de lo que suena; la música se cruza con él


def clip_fade(seconds: float) -> float:
    """El fundido de entrada y de salida del sonido de un clip que suena `seconds`: `CLIP_FADE_S`, o un cuarto de lo
    que suena si es más corto (que no se coma el plano)."""
    return max(0.0, min(CLIP_FADE_S, seconds / 4))


def clip_sound_filter(seconds: float) -> str:
    """Tras llevarlo a nivel de voz: el sonido recortado a lo que suena en el montaje y fundido en sus dos bordes, en
    un cuarto de seno (igual potencia, `qsin`: como las pistas de `mix`); la música baja y sube encima (`_clip_spans`)."""
    f = clip_fade(seconds)
    fades = f",afade=t=in:d={f:.6f}:curve=qsin,afade=t=out:st={seconds - f:.6f}:d={f:.6f}:curve=qsin" if f > 0 else ""
    return f"{LOUDNESS},atrim=0:{seconds:.6f}{fades}"

# La música baja bajo el sonido real de un clip solo mientras suena (ducking), como el Auto Duck de Audacity y el
# Ducking de Premiere y Audition: se analiza el sonido del clip, se marcan los tramos en que suena y la música baja
# con fundidos fuera de esos tramos (ya está abajo cuando empieza la frase). Ver `references/edit-spec.md`.
DUCK_DB = -12.0  # cuánto baja (Audacity: −12 dB; con −6 dB una frase se entendía a medias)
DUCK_FADE_S = 0.5  # bajada y subida (Audacity: 0,5 s), en coseno
DUCK_HOLD_S = 1.0  # una pausa más corta no la deja subir: no bombea entre palabras (Audacity, «Maximum pause»)
DUCK_GATE_DB = -30.0  # por debajo no suena nada (Audacity: −30 dB RMS), medido a nivel de voz, antes del volumen
DUCK_MARGIN_DB = 6.0  # una voz sobre un ambiente más bajo tiene que sobresalir esto del fondo del propio clip (la cola
# de un parque, tras loudnorm, ya pasa de −30 dB entera); el fondo es el percentil 10 de su nivel. Medido en los cuatro
# clips con sonido de Disney con las palabras de Whisper: con 10 dB, 10 de 44 palabras sonaban con la música arriba;
# con 6 dB, ninguna salvo la cortada al final del plano. Un sonido que llena el plano (el mar, una cascada, una
# ovación) no sobresale de su fondo, pero el fondo mismo pasa de −30 + 6 dB: entonces cuenta todo lo que pasa de −30
DUCK_SMOOTH_S = 0.03  # el nivel se mide en ventanas de 30 ms (la constante de tiempo de ITU-T P.56)
DUCK_STEP_S = 0.01  # la curva va cada 10 ms y se interpola muestra a muestra al aplicarla
_DUCK_SR = 48000


def sound_levels(path: Path) -> np.ndarray:
    """Nivel del sonido de un archivo (el intermedio, a nivel de voz; sin el volumen de `natural_audio`, que no decide
    si suena): dBFS RMS cada 10 ms, en ventanas de 30 ms centradas. Vacío si no tiene sonido (un clip con la velocidad
    cambiada lo pierde) o no existe."""
    if not Path(path).is_file():
        return np.zeros(0)
    r = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-vn", "-ac", "1", "-ar", str(_DUCK_SR),
                        "-f", "f32le", "-"], capture_output=True)
    x = np.frombuffer(r.stdout, np.float32).astype(np.float64) if r.returncode == 0 else np.zeros(0)
    step = round(DUCK_STEP_S * _DUCK_SR)
    n = len(x) // step
    if n == 0:
        return np.zeros(0)
    power = (x[:n * step].reshape(n, step) ** 2).mean(axis=1)
    k = max(1, round(DUCK_SMOOTH_S / DUCK_STEP_S))
    power = np.convolve(power, np.ones(k) / k, mode="same")
    return 10 * np.log10(power + 1e-12)


def sound_spans(levels: np.ndarray) -> list[tuple[float, float]]:
    """Tramos (segundos desde el inicio del archivo) en que suena algo: el nivel pasa de `DUCK_GATE_DB` y, si el
    fondo del clip es bajo, sobresale `DUCK_MARGIN_DB` de él (una voz sobre el ambiente); si el fondo ya pasa de
    `DUCK_GATE_DB + DUCK_MARGIN_DB`, el clip entero suena (el mar, una ovación de borde a borde) y basta el umbral."""
    if len(levels) == 0:
        return []
    floor = float(np.percentile(levels, 10))
    on = levels > DUCK_GATE_DB
    if floor <= DUCK_GATE_DB + DUCK_MARGIN_DB:
        on &= levels > floor + DUCK_MARGIN_DB
    edges = np.flatnonzero(np.diff(np.concatenate([[0], on.astype(np.int8), [0]])))
    return [(a * DUCK_STEP_S, b * DUCK_STEP_S) for a, b in zip(edges[::2], edges[1::2])]


def duck_curve(spans: list[tuple[float, float]], duration: float) -> np.ndarray:
    """dB de la música cada 10 ms (de 0 a `duration`): `DUCK_DB` en los tramos con sonido, unidos si los separa
    menos de `DUCK_HOLD_S`, y fundidos en coseno de `DUCK_FADE_S` antes de cada tramo y después; 0 en lo demás."""
    t = np.arange(int(np.ceil(duration / DUCK_STEP_S)) + 1) * DUCK_STEP_S
    curve = np.zeros_like(t)
    merged: list[list[float]] = []
    for a, b in sorted(spans):
        if merged and a - merged[-1][1] < DUCK_HOLD_S:
            merged[-1][1] = max(merged[-1][1], b)
        else:
            merged.append([a, b])
    for a, b in merged:
        g = np.zeros_like(t)
        down = (t >= a - DUCK_FADE_S) & (t < a)
        g[down] = (1 - np.cos(np.pi * (t[down] - (a - DUCK_FADE_S)) / DUCK_FADE_S)) / 2
        g[(t >= a) & (t <= b)] = 1
        up = (t > b) & (t < b + DUCK_FADE_S)
        g[up] = (1 + np.cos(np.pi * (t[up] - b) / DUCK_FADE_S)) / 2
        curve = np.minimum(curve, DUCK_DB * g)
    return curve


def ducked_music(src: Path, offset: float, duration: float, fade: float, curve: np.ndarray, out: Path) -> Path:
    """El tramo de la canción con su fundido final (ninguno con `fade` 0: acaba sola) y la curva de `duck_curve`
    aplicada muestra a muestra."""
    dec = ["ffmpeg", "-v", "error", "-ss", f"{offset:.3f}", "-t", f"{duration:.3f}", "-i", str(src), "-af",
           f"afade=t=out:st={max(0, duration - fade):.3f}:d={fade}" if fade else "anull", "-ac", "2", "-ar", str(_DUCK_SR), "-f", "f32le",
           "-"]
    x = np.frombuffer(subprocess.run(dec, capture_output=True, check=True).stdout, np.float32).reshape(-1, 2)
    t = np.arange(len(x)) / _DUCK_SR
    gain = 10 ** (np.interp(t, np.arange(len(curve)) * DUCK_STEP_S, curve) / 20)
    y = (x * gain[:, None]).astype(np.float32)
    tmp = out.with_name(f".{out.stem}.part{out.suffix}")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(_DUCK_SR), "-ac", "2", "-i", "-",
                    "-c:a", "aac", "-b:a", "256k", str(tmp)], input=y.tobytes(), check=True)
    tmp.replace(out)
    return out


def ducked_wav(src: Path, curve: np.ndarray, start: float, out: Path) -> Path:
    """Un tramo de otros audios (`tm.render._render_tracks`, WAV a 48 kHz) con la curva de `duck_curve` aplicada
    muestra a muestra; `curve` va en segundos del montaje y el tramo empieza en el segundo `start`."""
    dec = ["ffmpeg", "-v", "error", "-i", str(src), "-ac", "2", "-ar", str(_DUCK_SR), "-f", "f32le", "-"]
    x = np.frombuffer(subprocess.run(dec, capture_output=True, check=True).stdout, np.float32).reshape(-1, 2)
    t = start + np.arange(len(x)) / _DUCK_SR
    gain = 10 ** (np.interp(t, np.arange(len(curve)) * DUCK_STEP_S, curve) / 20)
    y = (x * gain[:, None]).astype(np.float32)
    tmp = out.with_name(f".{out.stem}.part{out.suffix}")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(_DUCK_SR), "-ac", "2", "-i", "-",
                    "-c:a", "pcm_s16le", str(tmp)], input=y.tobytes(), check=True)
    tmp.replace(out)
    return out


def _blend(speed: float) -> str:
    """En cámara rápida, funde los fotogramas que se saltarían: el paso de la cámara en mano deja de vibrar."""
    n = min(8, round(speed))
    return f"tmix=frames={n}," if n >= 2 else ""


def _retime(source: Path, seek: float | None, start: float, dur: float, ramp: dict, fill: str, post: str,
            encode: list, out: Path) -> None:
    """Rampa de velocidad calculada fotograma a fotograma, como el «frame blending» de los editores.

    Cada fotograma de salida cubre un trozo del clip que depende de la velocidad en ese instante (la curva de
    `tm.speed`): a ×5, cinco fotogramas; a ×1, uno. Se promedian los fotogramas del clip que caen en ese trozo,
    pesados por cuánto caen dentro: la estela de movimiento crece y mengua con la velocidad y la curva no tiene
    escalones. Con la velocidad a ×1 o menos se toma el fotograma del centro, nítido."""
    src_fps = probe(source)["fps"]
    w, h = (int(v) for v in fill.split("crop=")[1].split(":")[:2])
    size = w * h * 3 // 2  # yuv420p
    n_out = round(screen_seconds(start, start + dur, ramp=ramp) * FPS)
    # Si acaba a un fotograma del clip por fotograma del montaje (a ×1 en un vídeo de 30 fps, a ×¼ en uno de 120), lo
    # del final, sobre los fotogramas del clip (se adelanta menos de uno): así, al frenar, mezclar un fotograma y tomar
    # el del centro son lo mismo, y el paso de un modo al otro no salta medio fotograma atrás (un diente).
    end = (source_end(start, n_out / FPS, ramp=ramp) - start) * src_fps
    shift = (-end) % 1.0 if abs(ramp.get("to", 1.0) * src_fps - FPS) < 0.5 else 0.0
    at = lambda k: (source_end(start, k / FPS, ramp=ramp) - start) * src_fps + shift  # en fotogramas del clip
    dec = ["ffmpeg", "-v", "error"] + (["-ss", f"{seek:.3f}"] if seek else []) + ["-t", f"{dur:.3f}", "-i", str(source),
           "-vf", f"{fill},fps={src_fps:g}", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-"]
    enc = ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", f"{w}x{h}", "-r", str(FPS),
           "-i", "-", "-vf", post, "-an", *encode, str(out)]
    reader = subprocess.Popen(dec, stdout=subprocess.PIPE)
    writer = subprocess.Popen(enc, stdin=subprocess.PIPE)
    frames: dict[int, np.ndarray] = {}
    read = 0

    def frame(j: int) -> np.ndarray:
        nonlocal read
        while read <= j:
            buf = reader.stdout.read(size)
            if len(buf) < size:  # se acabó el clip: se repite el último
                return frames[read - 1] if read else np.zeros(size, np.uint8)
            frames[read] = np.frombuffer(buf, np.uint8)
            read += 1
        return frames[j]

    try:
        for k in range(n_out):
            a, b = at(k), at(k + 1)
            if b - a <= 1.0001:
                img = frame(int((a + b) / 2))
            else:
                acc, total = np.zeros(size, np.float32), 0.0
                for j in range(int(a), int(np.ceil(b))):
                    wgt = min(b, j + 1) - max(a, j)
                    if wgt > 0:
                        acc += wgt * frame(j)
                        total += wgt
                img = np.clip(acc / total + 0.5, 0, 255).astype(np.uint8)
            for j in [j for j in frames if j < int(a) - 1]:
                del frames[j]
            writer.stdin.write(img.tobytes())
    finally:
        writer.stdin.close()
        reader.stdout.close()
        reader.wait()
        if writer.wait():
            raise RuntimeError(f"ffmpeg no pudo escribir {out}")


def _fill(w: int, h: int, crop_center: tuple[float, float]) -> str:
    cx, cy = crop_center
    return (f"scale={w}:{h}:force_original_aspect_ratio=increase:flags=lanczos,"
            f"crop={w}:{h}:(in_w-{w})*{cx}:(in_h-{h})*{cy},setsar=1")


def _sdr_source(src: Path, start: float | None, dur: float | None, tmp: Path) -> tuple[Path, float | None]:
    """Si es HDR, lo convierte a SDR con AVFoundation (recortando ya el tramo). Devuelve (fuente, inicio restante)."""
    if not is_hdr(src):
        return src, start
    out = tmp / "sdr.mov"
    cmd = [_sdr_export_bin(), src, out]
    if start is not None and dur is not None:
        cmd += [f"{start:.3f}", f"{dur:.3f}"]
    _run(cmd)
    return out, None


def grade_filter(color: dict | None) -> str | None:
    """Tratamiento de color del estilo, igual para todo el material (contraste, saturación, calidez)."""
    if not color:
        return None
    parts = []
    c, sat = color.get("contrast", 1.0), color.get("saturation", 1.0)
    if c != 1.0 or sat != 1.0:
        parts.append(f"eq=contrast={c}:saturation={sat}")
    w = color.get("warmth", 0.0)
    if w:
        parts.append(f"colorbalance=rm={w}:bm={-w}:rh={w / 2}:bh={-w / 2}")
    if color.get("lut"):
        parts.append(f"lut3d=file='{color['lut']}'")
    return ",".join(parts) or None


def to_sdr_proxy(src: Path, out: Path, width: int = 640) -> Path:
    """Copia ligera para analizar: SDR, 30 fps constantes, con audio."""
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        source, _ = _sdr_source(Path(src), None, None, Path(tmp))
        _run(["ffmpeg", "-v", "error", "-y", "-i", source, "-i", src, "-map", "0:v:0", "-map", "1:a:0?",
              "-vf", f"scale={width}:-2,fps={FPS},{SETPARAMS}", "-c:v", "libx264", "-preset", "veryfast", "-crf", "28",
              "-pix_fmt", "yuv420p", *SDR_TAGS, "-c:a", "aac", "-b:a", "96k", out])
    return out


def intermediate(src: Path, kind: str, src_in: float | None, src_out: float | None, size: tuple[int, int],
                 out: Path, crop_center: tuple[float, float] = (0.5, 0.5), quality: str = "final",
                 grade: str | None = None, speed: float = 1.0, ramp: dict | None = None, hold: float = 0.0,
                 whole: bool = False, sdr: Path | None = None, plays: float | None = None) -> Path:
    """Material listo para Remotion. Vídeo: tramo recortado, SDR, 30 fps, llenando `size`, a su velocidad (constante o
    en rampa; con la velocidad cambiada se quita el sonido) y, si `hold`, con el último fotograma quieto esos segundos
    más (un clip que no llena su plano; `sdr`: el tramo ya convertido a SDR por `_sdr_source`, si era HDR). Su sonido,
    a nivel de voz, dura lo que suena en el montaje (`plays`, segundos de plano; menos si el tramo acaba antes) y entra
    y sale con un fundido corto (`clip_sound_filter`). Foto: sRGB; con `whole`, entera y con resolución para el zoom final en un
    vídeo de `size` (el encuadre lo hace PhotoShot); si no (mitad de un par), recortada a `size` con margen."""
    out.parent.mkdir(parents=True, exist_ok=True)
    w, h = size
    if kind == "photo":
        _photo(Path(src), out, w, h, crop_center, whole)
        if grade:
            graded = out.with_name(out.stem + ".grade" + out.suffix)
            _run(["ffmpeg", "-v", "error", "-y", "-i", out, "-vf", grade, "-q:v", "2", graded])
            graded.replace(out)
        return out
    start = src_in or 0.0
    dur = (src_out - start) if src_out is not None else None
    with tempfile.TemporaryDirectory() as tmp:
        source, seek = (sdr, None) if sdr else _sdr_source(Path(src), start, dur, Path(tmp))
        cmd = ["ffmpeg", "-v", "error", "-y"]
        if seek:
            cmd += ["-ss", f"{seek:.3f}"]
        if dur is not None:  # en la entrada: es tiempo del clip, no de pantalla (la velocidad lo estira o encoge)
            cmd += ["-t", f"{dur:.3f}"]
        cmd += ["-i", source]
        crf = "18" if quality == "final" else "24"
        chain = f"{_fill(w, h, crop_center)},fps={FPS}" + (f",{grade}" if grade else "") + f",{SETPARAMS}"
        if hold > 0:
            chain += f",tpad=stop_mode=clone:stop_duration={hold:.3f}"
        encode = ["-fps_mode", "cfr", "-c:v", "libx264", "-preset", "medium" if quality == "final" else "veryfast",
                  "-crf", crf, "-pix_fmt", "yuv420p", *SDR_TAGS, "-movflags", "+faststart"]
        if ramp:
            whole = dur if dur is not None else probe(source)["duration"] - (seek or 0.0)
            _retime(source, seek, start, whole, ramp, _fill(w, h, crop_center), chain.split(",", 1)[1], encode, out)
            return out
        elif speed != 1.0:
            cmd += ["-vf", f"{_blend(speed)}setpts=(PTS-STARTPTS)/{speed},{chain}", "-an"]
        else:
            # el móvil graba una frase dicha bajito casi en silencio: se lleva a nivel de voz para que se oiga bajo la música
            sounds = min(x for x in (dur, plays) if x is not None) if dur is not None or plays is not None else None
            cmd += ["-vf", chain, "-af", clip_sound_filter(sounds) if sounds else LOUDNESS, "-ar", "48000",
                    "-c:a", "aac", "-b:a", "160k"]
        cmd += [*encode, out]
        _run(cmd)
    return out


_QUARTZ_LOCK = threading.Lock()
_QUARTZ_NAMES = ("CGImageSourceCreateWithURL", "CGImageSourceGetCount", "CGImageSourceCopyPropertiesAtIndex",
                 "CGImageSourceCreateThumbnailAtIndex", "CGImageGetWidth", "CGImageGetHeight", "CGBitmapContextCreate",
                 "CGColorSpaceCreateWithName", "CGContextDrawImage", "CGRectMake", "CGBitmapContextCreateImage",
                 "CGImageGetBytesPerRow", "CGDataProviderCopyData", "CGImageGetDataProvider",
                 "kCGImagePropertyPixelWidth", "kCGImagePropertyPixelHeight",
                 "kCGImageSourceCreateThumbnailFromImageAlways", "kCGImageSourceCreateThumbnailWithTransform",
                 "kCGImageSourceThumbnailMaxPixelSize", "kCGImageSourceShouldCacheImmediately", "kCGColorSpaceSRGB",
                 "kCGImageAlphaNoneSkipLast", "kCGBitmapByteOrder32Big")
_quartz_ready = False


def _quartz():
    """Quartz y NSURL, con todo lo que usa `_srgb` ya cargado: pyobjc carga cada función la primera vez que se pide, y
    si la piden dos hilos a la vez (prepare prepara las fotos en paralelo) uno se queda con KeyError. Se cargan una vez,
    con candado."""
    global _quartz_ready
    import Quartz
    from Foundation import NSURL

    if not _quartz_ready:
        with _QUARTZ_LOCK:
            if not _quartz_ready:
                for name in _QUARTZ_NAMES:
                    getattr(Quartz, name)
                _quartz_ready = True
    return Quartz, NSURL


def _srgb(src: Path, max_side: int | None = None) -> np.ndarray | None:
    """La foto (HEIC, JPEG…, en su perfil: Display P3 en las del iPhone) en sRGB y derecha, BGR, en memoria, con
    ImageIO y ColorSync, como la ve Fotos: se lee con la orientación EXIF aplicada (la miniatura a tamaño completo con
    `WithTransform`) y se dibuja en un lienzo sRGB, que convierte el color con el perfil que lleva. Antes era `sips`,
    que escribe siempre un temporal en la carpeta del sistema (no hace caso de TMPDIR) y en una sesión con sandbox no
    podía convertir ninguna foto. Con `max_side`, como mucho ese lado largo (ImageIO decodifica ya a ese tamaño).
    None si no se puede leer."""
    Quartz, NSURL = _quartz()
    source = Quartz.CGImageSourceCreateWithURL(NSURL.fileURLWithPath_(str(src)), None)
    if source is None or Quartz.CGImageSourceGetCount(source) == 0:
        return None
    props = Quartz.CGImageSourceCopyPropertiesAtIndex(source, 0, None) or {}
    side = max(int(props.get(Quartz.kCGImagePropertyPixelWidth, 0)), int(props.get(Quartz.kCGImagePropertyPixelHeight, 0)))
    img = Quartz.CGImageSourceCreateThumbnailAtIndex(source, 0, {
        Quartz.kCGImageSourceCreateThumbnailFromImageAlways: True,
        Quartz.kCGImageSourceCreateThumbnailWithTransform: True,
        Quartz.kCGImageSourceThumbnailMaxPixelSize: min(side, max_side) if max_side else side,
        Quartz.kCGImageSourceShouldCacheImmediately: True,
    }) if side else None
    if img is None:
        return None
    w, h = Quartz.CGImageGetWidth(img), Quartz.CGImageGetHeight(img)
    ctx = Quartz.CGBitmapContextCreate(None, w, h, 8, w * 4, Quartz.CGColorSpaceCreateWithName(Quartz.kCGColorSpaceSRGB),
                                       Quartz.kCGImageAlphaNoneSkipLast | Quartz.kCGBitmapByteOrder32Big)
    Quartz.CGContextDrawImage(ctx, Quartz.CGRectMake(0, 0, w, h), img)
    drawn = Quartz.CGBitmapContextCreateImage(ctx)
    row = Quartz.CGImageGetBytesPerRow(drawn)
    data = Quartz.CGDataProviderCopyData(Quartz.CGImageGetDataProvider(drawn))
    rgba = np.frombuffer(bytes(data), np.uint8).reshape(h, row // 4, 4)[:, :w]
    return np.ascontiguousarray(rgba[..., 2::-1])


def _photo(src: Path, out: Path, w: int, h: int, crop_center: tuple[float, float], whole: bool = False) -> Path:
    img = _srgb(src)
    if img is None:
        raise RuntimeError(f"no se pudo leer la foto {src}")
    if whole:
        from tm.focus import prepared_size

        ih, iw = img.shape[:2]
        pw, ph = prepared_size(iw, ih, w, h)
        img = cv2.resize(img, (pw, ph), interpolation=cv2.INTER_AREA if pw < iw else cv2.INTER_LANCZOS4)
        cv2.imwrite(str(out), img, [cv2.IMWRITE_JPEG_QUALITY, 92])
        return out
    tw, th = int(round(w * PHOTO_MARGIN)), int(round(h * PHOTO_MARGIN))
    ih, iw = img.shape[:2]
    scale = max(tw / iw, th / ih)
    img = cv2.resize(img, (max(tw, int(round(iw * scale))), max(th, int(round(ih * scale)))),
                     interpolation=cv2.INTER_AREA if scale < 1 else cv2.INTER_LANCZOS4)
    ih, iw = img.shape[:2]
    x = int((iw - tw) * crop_center[0])
    y = int((ih - th) * crop_center[1])
    cv2.imwrite(str(out), img[y:y + th, x:x + tw], [cv2.IMWRITE_JPEG_QUALITY, 92])
    return out
