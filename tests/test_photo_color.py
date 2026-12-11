"""Fotos de Fotos (HEIC o JPEG, en Display P3, con orientación EXIF) → sRGB, sin depender de la carpeta temporal del
sistema: `sips` escribe siempre un temporal propio en /var/folders/…/T (ignora TMPDIR) y en una sesión con sandbox,
que solo deja escribir en TMPDIR y el proyecto, no puede convertir ninguna foto."""
import subprocess

import cv2
import numpy as np
import pytest
import Quartz
from Foundation import NSURL

from tm import prep

# parches de color (BGR, 0–255, en el espacio de la foto): gris, piel, cielo y verde y rojo P3 saturados, fuera de sRGB
PATCHES = [(128, 128, 128), (140, 170, 220), (220, 160, 90), (0, 255, 0), (0, 0, 255), (30, 200, 60)]


def _write(path, bgr: np.ndarray, space, kind: str = "public.jpeg", orientation: int = 1) -> None:
    """Una foto con su perfil de color y su orientación EXIF, escrita con ImageIO como la escribe un iPhone."""
    h, w = bgr.shape[:2]
    rgba = np.dstack([bgr[..., ::-1], np.full((h, w), 255, np.uint8)]).astype(np.uint8)
    provider = Quartz.CGDataProviderCreateWithData(None, rgba.tobytes(), rgba.nbytes, None)
    cs = Quartz.CGColorSpaceCreateWithName(space)
    img = Quartz.CGImageCreate(w, h, 8, 32, w * 4, cs, Quartz.kCGImageAlphaNoneSkipLast, provider, None, False,
                               Quartz.kCGRenderingIntentDefault)
    dest = Quartz.CGImageDestinationCreateWithURL(NSURL.fileURLWithPath_(str(path)), kind, 1, None)
    Quartz.CGImageDestinationAddImage(dest, img, {Quartz.kCGImagePropertyOrientation: orientation,
                                                  Quartz.kCGImageDestinationLossyCompressionQuality: 1.0})
    assert Quartz.CGImageDestinationFinalize(dest)


def _card() -> np.ndarray:
    """Una carta de color de 600×400: un parche por columna arriba, y una marca blanca arriba a la izquierda."""
    img = np.zeros((400, 600, 3), np.uint8)
    for i, c in enumerate(PATCHES):
        img[:300, i * 100:(i + 1) * 100] = c
    img[300:] = (60, 60, 60)
    img[0:40, 0:40] = (255, 255, 255)
    return img


def _sips(src, tmp_path) -> np.ndarray:
    """Lo que daba `sips` (ColorSync, al perfil sRGB), la referencia."""
    out = tmp_path / f"{src.stem}-sips.jpg"
    subprocess.run(["sips", "-s", "format", "jpeg", "-m", "/System/Library/ColorSync/Profiles/sRGB Profile.icc",
                    str(src), "--out", str(out)], check=True, capture_output=True)
    return cv2.imread(str(out))


def _patches(img: np.ndarray) -> np.ndarray:
    h, w = img.shape[:2]
    return np.array([img[int(h * .35):int(h * .65), int(w * (i + .3) / 6):int(w * (i + .7) / 6)].reshape(-1, 3).mean(0)
                     for i in range(6)])


@pytest.fixture
def no_sips(monkeypatch):
    real = prep._run

    def run(cmd, *a, **k):
        assert "sips" not in str(cmd[0]), "sips escribe en la carpeta temporal del sistema"
        return real(cmd, *a, **k)

    monkeypatch.setattr(prep, "_run", run)


@pytest.mark.parametrize("kind,ext", [("public.jpeg", "jpg"), ("public.heic", "heic")])
def test_a_display_p3_photo_comes_out_in_srgb_like_colorsync_without_sips(tmp_path, no_sips, kind, ext):
    src = tmp_path / f"p3.{ext}"
    _write(src, _card(), Quartz.kCGColorSpaceDisplayP3, kind)
    out = prep.intermediate(src, "photo", None, None, (600, 400), tmp_path / "out.jpg", whole=True)
    got, ref = cv2.imread(str(out)), _sips(src, tmp_path)
    assert got.shape[0] * ref.shape[1] == ref.shape[0] * got.shape[1]  # misma forma
    ref = cv2.resize(ref, (got.shape[1], got.shape[0]), interpolation=cv2.INTER_AREA)
    assert np.abs(_patches(got) - _patches(ref)).max() < 3, (_patches(got).round(), _patches(ref).round())
    # y no es la foto sin convertir: los mismos números en P3 son otros colores en sRGB
    assert np.abs(_patches(got) - np.array(PATCHES, float)).max() > 10


def test_a_srgb_photo_keeps_its_colours(tmp_path, no_sips):
    src = tmp_path / "srgb.jpg"
    _write(src, _card(), Quartz.kCGColorSpaceSRGB)
    out = prep.intermediate(src, "photo", None, None, (600, 400), tmp_path / "out.jpg", whole=True)
    assert np.abs(_patches(cv2.imread(str(out))) - np.array(PATCHES, float)).max() < 4


def test_a_rotated_photo_comes_out_upright(tmp_path, no_sips):
    """Orientación EXIF 6 (el iPhone en vertical): los píxeles van tumbados y la foto se ve girada 90° a la derecha.
    La marca de arriba a la izquierda acaba arriba a la derecha, y la foto, vertical."""
    src = tmp_path / "rot.jpg"
    _write(src, _card(), Quartz.kCGColorSpaceSRGB, orientation=6)
    out = prep.intermediate(src, "photo", None, None, (400, 600), tmp_path / "out.jpg", whole=True)
    img = cv2.imread(str(out))
    h, w = img.shape[:2]
    assert h > w
    corner = lambda y, x: img[int(y * h):int(y * h) + 5, int(x * w):int(x * w) + 5].mean()
    assert corner(0.01, 0.95) > 240 and corner(0.01, 0.01) < 200


def test_photos_convert_in_parallel_threads_from_a_fresh_start(tmp_path):
    """prepare prepara las fotos en varios hilos a la vez, y pyobjc carga las funciones de Quartz la primera vez que se
    usan, sin aguantar que lo hagan dos hilos a la vez (KeyError: 'CGImageSourceCreateWithURL'). Cada intento, en un
    intérprete nuevo, con ocho hilos de golpe."""
    import sys

    src = tmp_path / "p3.jpg"
    _write(src, _card(), Quartz.kCGColorSpaceDisplayP3)
    code = (
        "import sys, threading\n"
        "from tm.prep import _srgb\n"
        "errs = []\n"
        "def go():\n"
        "    try:\n"
        f"        assert _srgb({str(src)!r}) is not None\n"
        "    except Exception as e:\n"
        "        errs.append(repr(e))\n"
        "ts = [threading.Thread(target=go) for _ in range(8)]\n"
        "[t.start() for t in ts]; [t.join() for t in ts]\n"
        "sys.exit(errs[0] if errs else 0)\n"
    )
    for _ in range(6):
        r = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True)
        assert r.returncode == 0, r.stderr[-400:]
