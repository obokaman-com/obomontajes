"""El render nativo (`tm/native/render.swift`: AVFoundation, Core Image y Core Text) frente a Remotion, que es la
referencia: el mismo props.json, sintético, renderizado con los dos motores y medido fotograma a fotograma. Los dos
tienen que dar lo mismo: la vista previa de la app es Remotion.

Dos montajes: «piezas» (540p: clip, foto, par, foto entera, tarjetas, rótulo, entrada desde negro, fundido cruzado,
barrido, destello, zoom de golpe, fundido a negro, fundido final, canción y sonido de los clips) y «1080p» (lo que el
primero no tiene: 1080p, fundido a negro entre dos planos, zoom de golpe y destello sobre clips, un clip que entra con
barrido, un negro, un fundido cruzado sobre él, dos rótulos y uno sin sub, sin fundido final, y el sonido en tramos:
canción, otro tema que la sustituye y otro encima). Las medidas generales valen para los dos; las de cada pieza, cada
uno con las suyas (`meta`)."""
import json
import shutil
import subprocess
from pathlib import Path
from typing import NamedTuple

import cv2
import numpy as np
import pytest

from test_render import fixture_project, fixture_project_fx  # noqa: F401  (fixtures)
from tm.config import project_dir as config_dir
from tm.render import RENDER_DIR

FPS = 30
GAP = 2


def ff(*args):
    subprocess.run(["ffmpeg", "-v", "error", "-y", *map(str, args)], check=True)


def _photo(path: Path, w: int, h: int, base: int, mark: tuple[int, int, int]) -> None:
    """Gris `base` con un cuadrado de color y una rejilla: estructura para comparar, brillo medio conocido."""
    img = np.full((h, w, 3), base, np.uint8)
    img[::40, :] = min(255, base + 40)
    img[:, ::40] = min(255, base + 40)
    cv2.rectangle(img, (w // 3, h // 3), (2 * w // 3, 2 * h // 3), mark, -1)
    cv2.imwrite(str(path), img, [cv2.IMWRITE_JPEG_QUALITY, 95])


def _clip(path: Path, w: int, h: int, step: int, seconds: float = 3) -> None:
    """`seconds` s que enseñan su número de fotograma (una barra blanca en x = step·n), con un tono de 440 Hz."""
    ff("-f", "lavfi", "-i", f"color=black:s={w}x{h}:r={FPS}:d={seconds},format=yuv420p,"
       f"geq=lum='if(between(X\\,{step}*N\\,{step}*N+{step * 3 // 2})\\,235\\,16)':cb=128:cr=128",
       "-f", "lavfi", "-i", f"sine=f=440:d={seconds}:sample_rate=48000", "-c:v", "libx264", "-pix_fmt", "yuv420p",
       "-c:a", "aac", "-shortest", path)


def _tone(path: Path, hz: int, seconds: float) -> None:
    ff("-f", "lavfi", "-i", f"sine=f={hz}:d={seconds}:sample_rate=48000", "-af", "volume=0.25", "-c:a", "aac",
       "-b:a", "256k", path)


ITEM = {"natural_audio": 0, "extend": 0, "transitionFrames": 0, "accent": "none", "transition_in": "cut"}


def _pieces(pub: Path) -> tuple[dict, dict]:
    """Un montaje de 7 s a 540p con todas las piezas."""
    W, H = 960, 540
    _clip(pub / "clip.mp4", W, H, 10)
    _tone(pub / "music.m4a", 220, 7)
    _photo(pub / "a.jpg", W, H, 60, (40, 160, 230))
    _photo(pub / "c.jpg", 600, 800, 170, (200, 60, 60))
    half = (W - GAP) // 2
    _photo(pub / "l.jpg", half, H, 100, (60, 200, 60))
    _photo(pub / "r.jpg", half, H, 200, (90, 40, 160))
    items = [
        {**ITEM, "uuid": "v1", "kind": "video", "from": 0, "durationInFrames": 40, "file": "clip.mp4",
         "motion": {"type": "none"}, "transition_in": "dip", "transitionFrames": 12, "natural_audio": 0.8, "extend": 10},
        {**ITEM, "uuid": "a", "kind": "photo", "from": 40, "durationInFrames": 30, "file": "a.jpg", "accent": "flash",
         "motion": {"type": "kenburns", "fit": "cover", "aspect": W / H, "start": [0.5, 0.5, 1], "end": [0.45, 0.5, 0.8]},
         "transition_in": "crossfade", "transitionFrames": 10, "extend": 8},
        {**ITEM, "uuid": "l", "kind": "pair", "from": 70, "durationInFrames": 30, "file": "l.jpg", "pair_file": "r.jpg",
         "motion": {"type": "kenburns", "from": 1.08, "to": 1.0, "pan": "center"}, "transition_in": "whip",
         "transitionFrames": 8},
        {**ITEM, "uuid": "c", "kind": "photo", "from": 100, "durationInFrames": 30, "file": "c.jpg", "accent": "punch",
         "motion": {"type": "kenburns", "fit": "contain", "aspect": 0.75, "start": [0.5, 0.5, 1.7], "end": [0.5, 0.45, 1.3]},
         "fadeBlack": 10},
        {**ITEM, "uuid": "card-1", "kind": "card", "from": 130, "durationInFrames": 30, "file": None,
         "motion": {"type": "none"}, "fadeIn": 6, "fadeOut": 6,
         "card": {"text": "Aquel verano aprendimos que los mejores días no se planean: se encuentran por el camino"}},
        {**ITEM, "uuid": "card-2", "kind": "card", "from": 160, "durationInFrames": 30, "file": None,
         "motion": {"type": "none"}, "fadeIn": 0, "fadeOut": 0, "card": {"text": "Primera línea\nY la segunda"}},
        {**ITEM, "uuid": "v2", "kind": "video", "from": 190, "durationInFrames": 20, "file": "clip.mp4",
         "motion": {"type": "none"}, "natural_audio": 0.5},
    ]
    props = {"fps": FPS, "width": W, "height": H, "durationInFrames": 210, "audio": "music.m4a", "items": items,
             "titles": [{"text": "Prueba nativa", "sub": "junio de 2026", "t_in": 0.3, "t_out": 2.0}],
             "style": {}, "pairGap": GAP, "fadeOutFrames": 15}
    # la barra: tras la entrada desde negro y bajo el fundido cruzado mientras la foto que entra no pasa de la mitad
    # (luego la barra apenas se ve y la medida cae en la rejilla de la foto: ese tramo lo mide el píxel a píxel)
    meta = {"bar": [*range(6, 45), *range(190, 200)], "bar_rows": (40, 200), "bar_step": 10,
            "titles": [(30, 2)], "cards": [145, 175]}
    return props, meta


def _hd(pub: Path) -> tuple[dict, dict]:
    """Un montaje de 5 s a 1080p con lo que el de las piezas no tiene."""
    W, H = 1920, 1080
    _clip(pub / "clip.mp4", W, H, 20)
    _photo(pub / "b.jpg", W, H, 90, (220, 120, 40))
    half = (W - GAP) // 2
    _photo(pub / "l.jpg", half, H, 100, (60, 200, 60))
    _photo(pub / "r.jpg", half, H, 150, (90, 40, 160))
    for name, hz in (("song", 220), ("rep", 330), ("over", 550)):
        _tone(pub / f"{name}.m4a", hz, 3)
    items = [
        {**ITEM, "uuid": "v1", "kind": "video", "from": 0, "durationInFrames": 40, "file": "clip.mp4",
         "motion": {"type": "none"}, "accent": "punch", "natural_audio": 0.6},
        {**ITEM, "uuid": "b", "kind": "photo", "from": 40, "durationInFrames": 30, "file": "b.jpg",
         "motion": {"type": "kenburns", "fit": "cover", "aspect": W / H, "start": [0.5, 0.5, 1], "end": [0.55, 0.5, 0.85]},
         "transition_in": "dip", "transitionFrames": 12, "extend": 8},
        {**ITEM, "uuid": "v2", "kind": "video", "from": 70, "durationInFrames": 30, "file": "clip.mp4",
         "motion": {"type": "none"}, "accent": "flash", "transition_in": "whip", "transitionFrames": 8},
        {**ITEM, "uuid": "k", "kind": "black", "from": 100, "durationInFrames": 15, "file": None,
         "motion": {"type": "none"}, "extend": 10},
        {**ITEM, "uuid": "p", "kind": "pair", "from": 115, "durationInFrames": 35, "file": "l.jpg", "pair_file": "r.jpg",
         "motion": {"type": "kenburns", "from": 1.0, "to": 1.06, "pan": "center"}, "transition_in": "crossfade",
         "transitionFrames": 10},
    ]
    props = {"fps": FPS, "width": W, "height": H, "durationInFrames": 150, "audio": None, "items": items,
             "titles": [{"text": "Sin subtítulo", "sub": None, "t_in": 0.2, "t_out": 1.8},
                        {"text": "Con su sub", "sub": "segunda parte", "t_in": 3.9, "t_out": 4.95}],
             "tracks": [{"file": "song.m4a", "kind": "song", "from": 0, "durationInFrames": 80, "gain": 1.0},
                        {"file": "rep.m4a", "kind": "replace", "from": 80, "durationInFrames": 70, "gain": 0.7},
                        {"file": "over.m4a", "kind": "over", "from": 30, "durationInFrames": 60, "gain": 0.5}],
             "style": {}, "pairGap": GAP, "fadeOutFrames": 0}
    # la barra: con el zoom de golpe del principio (en el fotograma 1 la saca del cuadro: x = 20 se va a -34), hasta el
    # fundido a negro; y el segundo clip, ya parado el barrido
    meta = {"bar": [0, *range(2, 34), *range(80, 100)], "bar_rows": (80, 400), "bar_step": 20,
            "titles": [(30, 1), (135, 2)], "cards": []}
    return props, meta


def _pairs(pub: Path) -> tuple[dict, dict]:
    """Pantallas partidas con vídeo, a 540p: vídeo a la izquierda (mudo) y foto; luego, con fundido cruzado, foto y a la
    derecha un vídeo de 1 s con su sonido, que se queda quieto en su último fotograma. Fotos oscuras: la barra se lee sin dudas."""
    W, H = 960, 540
    half = (W - GAP) // 2
    _clip(pub / "lv.mp4", half + half % 2, H, 5)  # libx264 pide ancho par (aquí GAP es 2; en tm, 4 u 8)
    _clip(pub / "rv.mp4", half + half % 2, H, 5, seconds=1)
    _tone(pub / "music.m4a", 220, 4)
    _photo(pub / "r.jpg", half, H, 30, (50, 40, 70))
    _photo(pub / "l.jpg", half, H, 40, (70, 50, 40))
    items = [
        {**ITEM, "uuid": "lv", "kind": "pair", "from": 0, "durationInFrames": 60, "file": "lv.mp4", "pair_file": "r.jpg",
         "sides": ["video", "photo"], "motion": {"type": "kenburns", "from": 1.0, "to": 1.06, "pan": "center"},
         "extend": 10},
        {**ITEM, "uuid": "l", "kind": "pair", "from": 60, "durationInFrames": 60, "file": "l.jpg", "pair_file": "rv.mp4",
         "sides": ["photo", "video"], "motion": {"type": "kenburns", "from": 1.06, "to": 1.0, "pan": "center"},
         "transition_in": "crossfade", "transitionFrames": 10, "natural_audio": 0.8, "soundSide": 1},
    ]
    props = {"fps": FPS, "width": W, "height": H, "durationInFrames": 120, "audio": "music.m4a", "items": items,
             "titles": [], "style": {}, "pairGap": GAP, "fadeOutFrames": 0}
    # la barra: el vídeo de la izquierda (hasta antes del fundido) y el de la derecha, ya entrado, y quieto
    meta = {"bar": [*range(2, 56), *range(72, 118)], "bar_rows": (40, 500), "bar_step": 5, "titles": [], "cards": [],
            "half": half}
    return props, meta


def _vertical(pub: Path) -> tuple[dict, dict]:
    """Un montaje vertical (9:16, 540×960): clip, foto horizontal entera sobre su fondo desenfocado, foto vertical que
    llena, tarjeta y rótulo, con fundido cruzado y barrido."""
    W, H = 540, 960
    _clip(pub / "clip.mp4", W, H, 5)
    _tone(pub / "music.m4a", 220, 5)
    _photo(pub / "h.jpg", 1600, 900, 70, (40, 160, 230))
    _photo(pub / "v.jpg", 900, 1600, 150, (200, 60, 60))
    items = [
        {**ITEM, "uuid": "v1", "kind": "video", "from": 0, "durationInFrames": 40, "file": "clip.mp4",
         "motion": {"type": "none"}, "natural_audio": 0.8, "extend": 10},
        {**ITEM, "uuid": "h", "kind": "photo", "from": 40, "durationInFrames": 40, "file": "h.jpg",
         "motion": {"type": "kenburns", "fit": "contain", "aspect": 16 / 9, "start": [0.5, 0.5, 1.4], "end": [0.5, 0.5, 1.1]},
         "transition_in": "crossfade", "transitionFrames": 10, "extend": 8},
        {**ITEM, "uuid": "v", "kind": "photo", "from": 80, "durationInFrames": 30, "file": "v.jpg",
         "motion": {"type": "kenburns", "fit": "cover", "aspect": 9 / 16, "start": [0.5, 0.5, 1], "end": [0.5, 0.45, 0.85]},
         "transition_in": "whip", "transitionFrames": 8},
        {**ITEM, "uuid": "card-1", "kind": "card", "from": 110, "durationInFrames": 30, "file": None,
         "motion": {"type": "none"}, "fadeIn": 6, "fadeOut": 6,
         "card": {"text": "Aquel verano aprendimos que los mejores días no se planean"}},
    ]
    props = {"fps": FPS, "width": W, "height": H, "durationInFrames": 140, "audio": "music.m4a", "items": items,
             "titles": [{"text": "En vertical", "sub": "junio de 2026", "t_in": 0.2, "t_out": 1.2}],
             "style": {}, "pairGap": GAP, "fadeOutFrames": 10}
    meta = {"bar": [*range(2, 42)], "bar_rows": (300, 700), "bar_step": 5, "titles": [(20, 1)], "cards": [125]}
    return props, meta


def _tall_pairs(pub: Path) -> tuple[dict, dict]:
    """Pares en vertical (540×960), una mitad encima de la otra: vídeo arriba y foto debajo; luego, con fundido
    cruzado, foto arriba y debajo un vídeo de 1 s con su sonido, que se queda quieto en su último fotograma."""
    W, H = 540, 960
    half = (H - GAP) // 2
    _clip(pub / "tv.mp4", W, half + half % 2, 5)
    _clip(pub / "bv.mp4", W, half + half % 2, 5, seconds=1)
    _tone(pub / "music.m4a", 220, 4)
    _photo(pub / "b.jpg", W, half, 30, (50, 40, 70))
    _photo(pub / "t.jpg", W, half, 40, (70, 50, 40))
    items = [
        {**ITEM, "uuid": "tv", "kind": "pair", "from": 0, "durationInFrames": 60, "file": "tv.mp4", "pair_file": "b.jpg",
         "sides": ["video", "photo"], "motion": {"type": "kenburns", "from": 1.0, "to": 1.06, "pan": "center"},
         "extend": 10},
        {**ITEM, "uuid": "t", "kind": "pair", "from": 60, "durationInFrames": 60, "file": "t.jpg", "pair_file": "bv.mp4",
         "sides": ["photo", "video"], "motion": {"type": "kenburns", "from": 1.06, "to": 1.0, "pan": "center"},
         "transition_in": "crossfade", "transitionFrames": 10, "natural_audio": 0.8, "soundSide": 1},
    ]
    props = {"fps": FPS, "width": W, "height": H, "durationInFrames": 120, "audio": "music.m4a", "items": items,
             "titles": [], "style": {}, "pairGap": GAP, "fadeOutFrames": 0}
    meta = {"bar": [*range(2, 56)], "bar_rows": (40, 400), "bar_step": 5, "titles": [], "cards": [], "tall_half": half}
    return props, meta


MONTAGES = {"piezas": _pieces, "1080p": _hd, "pares": _pairs, "vertical": _vertical, "pares-vertical": _tall_pairs}


def test_the_sound_mix_always_ends(tmp_path):
    """La mezcla del sonido (amix, rellenar con silencio hasta el final, recortar) acaba siempre: con `apad` sin
    duración y `atrim` detrás, ffmpeg 9.1 se quedaba girando al 100 % de CPU una de cada 7-8 veces, y el render no
    acababa nunca. Sin Remotion: la mezcla sola, 30 veces, sobre la imagen de un vídeo cualquiera."""
    import os
    import signal
    import sys

    pub = tmp_path / "pub"
    pub.mkdir()
    props, _ = _hd(pub)
    (pub / "props.json").write_text(json.dumps(props))
    video = tmp_path / "imagen.mp4"
    ff("-f", "lavfi", "-i", f"color=gray:s=320x180:r={FPS}:d=5", "-c:v", "libx264", "-pix_fmt", "yuv420p", video)
    loop = ("import sys; from pathlib import Path; from tm.native import mux\n"
            "for i in range(30): mux(Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3]))")
    proc = subprocess.Popen([sys.executable, "-c", loop, pub / "props.json", video, tmp_path / "out.mp4"],
                            start_new_session=True)
    try:
        assert proc.wait(timeout=90) == 0
    except subprocess.TimeoutExpired:
        os.killpg(proc.pid, signal.SIGKILL)  # el ffmpeg colgado también
        pytest.fail("la mezcla del sonido no acabó")
    seconds = float(subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a", "-show_entries",
                                    "stream=duration", "-of", "csv=p=0", tmp_path / "out.mp4"],
                                   capture_output=True, text=True, check=True).stdout)
    assert seconds == pytest.approx(5, abs=0.03)


class Both(NamedTuple):
    ref: Path  # Remotion
    nat: Path  # nativo
    props: dict
    meta: dict


@pytest.fixture(scope="module")
def rendered(tmp_path_factory):
    """Renderiza cada montaje con los dos motores una sola vez por módulo."""
    from tm.native import render as native

    done = {}

    def get(name: str) -> Both:
        if name not in done:
            pub = tmp_path_factory.mktemp(f"native-{name}") / "pub"
            pub.mkdir()
            props, meta = MONTAGES[name](pub)
            shutil.copyfile("/System/Library/Fonts/SFNS.ttf", pub / "SFNS.ttf")
            props["titleFont"] = "SFNS.ttf"
            path = pub / "props.json"
            path.write_text(json.dumps(props, ensure_ascii=False))
            ref = pub.parent / "remotion.mp4"
            subprocess.run(["npx", "remotion", "render", "src/index.ts", "Montage", str(ref), f"--props={path}",
                            f"--public-dir={pub}", "--codec=h264", "--crf=16", "--concurrency=6"], cwd=RENDER_DIR,
                           check=True, capture_output=True)
            nat = pub.parent / "nativo.mp4"
            native(path, nat)
            done[name] = Both(ref, nat, props, meta)
        return done[name]

    return get


@pytest.fixture
def pieces(rendered) -> Both:
    return rendered("piezas")


@pytest.fixture(params=list(MONTAGES))
def each(request, rendered) -> Both:
    return rendered(request.param)


def _frames(path: Path, props: dict, fmt: str = "gray") -> np.ndarray:
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-f", "rawvideo", "-pix_fmt", fmt, "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, props["height"], props["width"], *([3] if fmt == "rgb24" else []))


def _probe(path: Path) -> dict:
    out = subprocess.run(["ffprobe", "-v", "error", "-show_streams", "-of", "json", str(path)], capture_output=True,
                         text=True, check=True).stdout
    return {s["codec_type"]: s for s in json.loads(out)["streams"]}


@pytest.mark.slow
def test_native_matches_remotion_frame_by_frame(each):
    """Mismo número de fotogramas, y en cada uno el mismo color medio, canal a canal (±3 de 255): cada transición,
    acento, fundido y tarjeta con su curva."""
    ref, nat = (_frames(p, each.props, "rgb24") for p in (each.ref, each.nat))
    n = each.props["durationInFrames"]
    assert len(ref) == len(nat) == n
    diff = np.abs(ref.reshape(n, -1, 3).mean(1) - nat.reshape(n, -1, 3).mean(1)).max(1)
    assert diff.max() <= 3, {int(k): round(float(diff[k]), 1) for k in np.flatnonzero(diff > 3)}


@pytest.mark.slow
def test_native_draws_the_same_picture(each):
    """Píxel a píxel (a 192×108, donde la compresión de cada uno ya no cuenta): en cada fotograma, la diferencia media
    ≤ 3 de 255 y el percentil 99 ≤ 32. Lo que se mueve o se coloca distinto sí cuenta: un par sin su zoom da 5,4 y 86;
    los dos motores, 1,4 y 16 (los bordes del texto)."""
    def small(path):
        raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-vf", "scale=192:108:flags=area", "-f", "rawvideo",
                              "-pix_fmt", "rgb24", "-"], capture_output=True, check=True).stdout
        return np.frombuffer(raw, np.uint8).reshape(-1, 108, 192, 3).astype(float)

    ref, nat = small(each.ref), small(each.nat)
    diff = np.abs(ref - nat).max(3).reshape(len(ref), -1)
    mean, p99 = diff.mean(1), np.percentile(diff, 99, axis=1)
    assert mean.max() <= 3 and p99.max() <= 32, (int(mean.argmax()), mean.max(), int(p99.argmax()), p99.max())


@pytest.mark.slow
def test_native_keeps_the_colours(pieces):
    """Los cuadrados de color de las fotos, del mismo color en los dos (±3 por canal, decodificados como los lee
    ffmpeg): el paso de RGB a YUV, con la misma matriz que Remotion. El color medio del fotograma no lo ve: con otra
    matriz, un verde saturado se va 20 niveles."""
    ref, nat = (_frames(p, pieces.props, "rgb24") for p in (pieces.ref, pieces.nat))
    for k, y, x in ((55, 270, 480), (85, 270, 175), (85, 270, 730), (115, 270, 480)):
        a, b = (f[k, y - 20:y + 20, x - 25:x + 25].reshape(-1, 3).mean(0) for f in (ref, nat))
        assert np.abs(a - b).max() <= 3, (k, x, a.round(1), b.round(1))


@pytest.mark.slow
def test_native_shows_the_same_clip_frame_as_remotion(each):
    """La barra del clip (x = paso·n) dice qué fotograma del clip se ve: el mismo en los dos, también bajo un fundido
    cruzado (`extend`), con el zoom de golpe y en el segundo uso del clip."""
    ref, nat = (_frames(p, each.props) for p in (each.ref, each.nat))
    top, bottom = each.meta["bar_rows"]  # una franja sin rótulos

    def bar(f):  # el borde izquierdo de la barra; None si no se ve
        m = f[top:bottom].astype(float).mean(0)
        xs = np.flatnonzero(m > (m.max() + m.min()) / 2)
        return int(xs[0]) if m.max() - m.min() > 40 else None

    tol = each.meta["bar_step"] // 5  # un quinto de lo que avanza por fotograma
    for k in each.meta["bar"]:
        assert bar(ref[k]) is not None and abs(bar(ref[k]) - bar(nat[k])) <= tol, (k, bar(ref[k]), bar(nat[k]))


@pytest.mark.slow
def test_each_video_of_a_pair_plays_in_its_half_and_holds_its_last_frame(rendered):
    """Medido en los dos motores: a la izquierda, la barra del vídeo avanza un fotograma de clip por fotograma (x = 5·k)
    sin salirse de su mitad; a la derecha, el vídeo de 1 s avanza hasta su fotograma 29 y se queda ahí, quieto, hasta
    el final del plano. La foto de al lado no tiene barra."""
    both = rendered("pares")
    half, gap = both.meta["half"], GAP
    for path in (both.ref, both.nat):
        frames = _frames(path, both.props)

        def bar(f, x0, x1):
            m = f[40:500, x0:x1].astype(float).mean(0)
            xs = np.flatnonzero(m > 128)
            return int(xs[0]) if len(xs) else None

        for k in range(2, 56):
            f = frames[k]
            assert bar(f, 0, half) == pytest.approx(5 * k, abs=2), (path.name, k, bar(f, 0, half))
            assert bar(f, half + gap, 960) is None, (path.name, k)
        for k in range(72, 118):
            f = frames[k]
            n = min(k - 60, 29)
            assert bar(f, half + gap, 960) == pytest.approx(5 * n, abs=2), (path.name, k, bar(f, half + gap, 960))
            assert bar(f, 0, half) is None, (path.name, k)


@pytest.mark.slow
def test_in_a_vertical_montage_a_pair_is_stacked_and_each_video_plays_in_its_half(rendered):
    """En vertical, las dos mitades de un par van una encima de la otra: el vídeo de arriba avanza en la de arriba (y
    nada en la de abajo), y luego el de abajo, en la suya, hasta quedarse quieto. En los dos motores."""
    both = rendered("pares-vertical")
    half, gap = both.meta["tall_half"], GAP
    for path in (both.ref, both.nat):
        frames = _frames(path, both.props)

        def bar(f, y0, y1):
            m = f[y0 + 20:y1 - 20, :].astype(float).mean(0)
            xs = np.flatnonzero(m > 128)
            return int(xs[0]) if len(xs) else None

        for k in range(2, 56):
            f = frames[k]
            assert bar(f, 0, half) == pytest.approx(5 * k, abs=2), (path.name, k, bar(f, 0, half))
            assert bar(f, half + gap, 960) is None, (path.name, k)
        for k in range(72, 118):
            f = frames[k]
            n = min(k - 60, 29)
            assert bar(f, half + gap, 960) == pytest.approx(5 * n, abs=2), (path.name, k, bar(f, half + gap, 960))
            assert bar(f, 0, half) is None, (path.name, k)


def _lines(f: np.ndarray, level: int) -> list[tuple[int, int, int, int]]:
    """La caja de lo escrito en cada línea (arriba, abajo, izquierda, derecha): filas con tinta separadas por filas sin."""
    ink = f > level
    rows = np.flatnonzero(ink.any(1))
    out = []
    for band in np.split(rows, np.flatnonzero(np.diff(rows) > 1) + 1):
        cols = np.flatnonzero(ink[band].any(0))
        out.append((int(band[0]), int(band[-1]), int(cols[0]), int(cols[-1])))
    return out


@pytest.mark.slow
def test_native_lays_out_cards_and_titles_like_the_browser(each):
    """Las tarjetas parten las líneas como el navegador (una larga, a lo ancho del 80 %; un salto de línea no parte) y
    los rótulos van en el mismo sitio y con la misma letra, con sub y sin ella: la caja de cada línea escrita, igual
    (±2 px a 540p, ±4 a 1080p)."""
    ref, nat = (_frames(p, each.props) for p in (each.ref, each.nat))
    W, H = each.props["width"], each.props["height"]
    tol = 2 * H // 540
    for k in each.meta["cards"]:  # tarjetas, enteras
        r, n = _lines(ref[k], 128), _lines(nat[k], 128)
        assert len(r) == len(n) and np.allclose(r, n, atol=tol), (k, r, n)
    corner = (slice(int(H * 0.7), H), slice(0, int(W * 0.28)))  # los rótulos, sin la barra del clip
    for k, count in each.meta["titles"]:
        r, n = _lines(ref[k][corner], 200), _lines(nat[k][corner], 200)
        assert len(r) == len(n) == count and np.allclose(r, n, atol=tol), (k, r, n)


@pytest.mark.slow
def test_native_file_is_interchangeable_with_remotions(each):
    """Mismo tamaño, cadencia, duración y etiquetas de color (lo que un reproductor con gestión de color lee), y sonido."""
    ref, nat = _probe(each.ref), _probe(each.nat)
    for k in ("width", "height", "r_frame_rate", "pix_fmt", "color_space", "color_transfer", "color_primaries",
              "color_range"):
        assert ref["video"].get(k) == nat["video"].get(k), k
    assert float(nat["video"]["duration"]) == pytest.approx(float(ref["video"]["duration"]), abs=0.04)
    assert "audio" in nat and nat["audio"]["sample_rate"] == ref["audio"]["sample_rate"]


def _mono(path: Path) -> np.ndarray:
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-vn", "-ac", "1", "-ar", "48000", "-f", "f32le",
                          "-"], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32)


@pytest.mark.slow
def test_native_sound_matches_remotions(each):
    """La canción (o sus tramos, cada uno desde su fotograma y con su ganancia) y el sonido de cada clip en su sitio y a
    su volumen, también bajo un fundido: sin desfase (correlación) y con el mismo nivel cada 100 ms (±1 dB donde suena)."""
    ref, nat = _mono(each.ref), _mono(each.nat)
    assert abs(len(ref) - len(nat)) <= 48000 // FPS
    n = min(len(ref), len(nat))
    ref, nat = ref[:n], nat[:n]
    corr = np.correlate(nat[:48000], ref[:48000], "full")
    assert abs(int(np.argmax(corr)) - (48000 - 1)) <= 48  # ≤ 1 ms
    win = 4800
    for k in range(0, n - win, win):
        a, b = (np.sqrt(np.mean(x[k:k + win] ** 2)) for x in (ref, nat))
        if a > 1e-3:
            assert 20 * np.log10(b / a) == pytest.approx(0, abs=1), k / 48000


@pytest.mark.slow
@pytest.mark.parametrize("quality", ["draft", "final"])
def test_tm_renders_natively(fixture_project_fx, monkeypatch, quality):
    """`tm render` de un borrador y de un final con el motor nativo encendido: sus intermedios de verdad, sin caer en
    Remotion, con todos los fotogramas y con sonido."""
    from tm.project import save
    from tm.render import read_status, run

    monkeypatch.setenv("TM_ENGINE", "nativo")
    save(fixture_project_fx)
    out = run(fixture_project_fx, quality)
    assert read_status(fixture_project_fx.slug, quality)["engine"] == "nativo"
    props = json.loads((config_dir(fixture_project_fx.slug) / "cache" / quality / "props.json").read_text())
    got = _probe(out)
    assert int(got["video"]["nb_frames"]) == props["durationInFrames"] and "audio" in got


@pytest.mark.slow
def test_the_native_renderer_compiles_inside_the_app_sandbox():
    """Las sesiones de la app (Clawd) van en un sandbox que no deja escribir en la carpeta temporal del sistema
    (/private/var/folders), y swiftc deja ahí sus intermedios si TMPDIR no dice otra cosa: tras cambiar render.swift, el
    primer render lo recompila, y en el sandbox caería en Remotion."""
    import sys
    import tempfile

    out = Path(tempfile.mkdtemp(dir="/private/tmp"))  # fuera de /private/var/folders
    try:
        code = f"from pathlib import Path; import tm.native as n; n._BIN = Path({str(out / 'render')!r}); n._bin()"
        got = subprocess.run(["sandbox-exec", "-p", '(version 1)(allow default)(deny file-write* (subpath "/private/var/folders"))',
                              sys.executable, "-c", code], capture_output=True, text=True)
        assert got.returncode == 0, got.stderr[-600:]
        assert (out / "render").is_file()
    finally:
        shutil.rmtree(out)
