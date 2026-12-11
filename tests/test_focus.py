import json
import math
import shutil
import subprocess

import cv2
import numpy as np
import pytest

from tm import config
from tm.focus import attention, face_center, fit_for, frame_on, plan, prepared_size, subject

FIXTURES = config.REPO / "tests" / "fixtures"
DETS = json.loads((FIXTURES / "kenburns-subjects.json").read_text())
SIZES = {"h1": (1800, 1350), "v1": (1350, 1800), "h3": (1800, 1350)}  # las fotos de la página de referencia
FRAMES = [(1920, 1080), (1080, 1920)]


def test_face_center_is_the_middle_of_all_faces():
    det = {"faces": [[0.2, 0.2, 0.2, 0.2], [0.6, 0.3, 0.2, 0.2]]}  # origen arriba a la izquierda
    assert face_center(det) == pytest.approx((0.5, 0.35))
    assert face_center({"faces": []}) is None


def test_vertical_photo_is_cropped_around_the_group_and_zooms_to_its_center():
    crop, focus = frame_on(3000, 4000, 1920, 1080, (0.5, 0.3))
    assert crop[0] == pytest.approx(0.5)
    assert focus == pytest.approx((0.5, 0.5), abs=1e-3)  # el grupo queda centrado en el cuadro


def test_group_at_the_edge_keeps_the_crop_inside_the_photo():
    crop, focus = frame_on(3000, 4000, 1920, 1080, (0.5, 0.02))
    assert crop[1] == 0.0  # recorte pegado arriba
    assert focus[1] < 0.5  # y el zoom va hacia donde está el grupo, no al centro del cuadro


def test_without_focus_everything_stays_centered():
    assert frame_on(4000, 3000, 1920, 1080, None) == ((0.5, 0.5), (0.5, 0.5))


# --- lo que importa en la foto ---------------------------------------------------------------------------------

def test_subject_is_the_faces_with_hair_and_chin_else_the_people_else_nothing():
    face = [0.4, 0.4, 0.1, 0.1]
    assert subject({"faces": [face], "people": [[0.1, 0.1, 0.8, 0.8]]}) == pytest.approx(
        [0.4 - 0.015, 0.4 - 0.035, 0.4 - 0.015 + 0.13, 0.4 - 0.035 + 0.185])
    assert subject({"faces": [], "people": [[0.1, 0.2, 0.3, 0.4]]}) == pytest.approx([0.1, 0.2, 0.4, 0.6])
    assert subject({"faces": [], "people": [], "salient": [[0.1, 0.1, 0.2, 0.2]]}) is None
    assert subject({"faces": [[-0.01, 0.0, 0.1, 0.1]]})[:2] == [0, 0]  # dentro de la foto


def test_attention_is_the_faces_when_there_are_faces(monkeypatch, tmp_path):
    import tm.focus

    monkeypatch.setattr(tm.focus, "detect", lambda path: {"faces": [[0.7, 0.2, 0.1, 0.1]], "people": [],
                                                          "salient": [[0.0, 0.6, 0.3, 0.3]]})
    x, y = attention(tmp_path / "x.jpg")
    assert x == pytest.approx(0.75, abs=0.01) and y < 0.4  # las caras, no la zona llamativa


def test_attention_without_faces_is_the_most_striking_area(tmp_path):
    img = np.full((1500, 2000, 3), (60, 60, 60), np.uint8)
    cv2.circle(img, (1400, 450), 220, (40, 80, 230), -1)  # un círculo de color arriba a la derecha, sin caras
    cv2.imwrite(str(tmp_path / "c.jpg"), img)
    x, y = attention(tmp_path / "c.jpg")
    assert x > 0.5 and y < 0.5


# --- encuadre: la foto entera o con fondo desenfocado ----------------------------------------------------------

def test_fit_contains_only_photos_whose_shape_differs_by_over_half():
    assert fit_for(3000, 4000, 1920, 1080) == "contain"  # vertical en horizontal
    assert fit_for(4032, 3024, 1920, 1080) == "cover"  # 4:3 del iPhone en 16:9
    assert fit_for(4032, 3024, 1080, 1920) == "contain"
    assert fit_for(3024, 4032, 1080, 1920) == "cover"


def test_prepared_photo_is_big_enough_for_the_final_zoom():
    w, h = prepared_size(4032, 3024, 1920, 1080)  # cover: a ×1,30 llena 1920 de ancho con 1920 × 1,30 de foto
    assert w >= 1.30 * 1920 and w / h == pytest.approx(4032 / 3024, abs=1e-3)
    w, h = prepared_size(3000, 4000, 1920, 1080)  # contain: arranca a ×1,40 de 1080 de alto y suma ×1,30
    assert h >= 1.40 * 1.30 * 1080 and w / h == pytest.approx(0.75, abs=1e-3)


# --- la cámara: dos encuadres y una trayectoria comprobada -----------------------------------------------------

def _path(p, n=120):
    """Encuadres (cx, cy, w, h en px de la foto) a lo largo del plano, con la curva easeInOutSine de PhotoShot."""
    (ax, ay, aw), (bx, by, bw) = p["start"], p["end"]
    out = []
    for i in range(n + 1):
        e = -(math.cos(math.pi * i / n) - 1) / 2
        out.append((ax + (bx - ax) * e, ay + (by - ay) * e, aw + (bw - aw) * e))
    return out


def _px(r, iw, ih, W, H):
    cx, cy, w = r[0] * iw, r[1] * ih, r[2] * iw
    return cx, cy, w, w * H / W


@pytest.mark.parametrize("W,H", FRAMES)
def test_group_selfie_never_leaves_a_face_out(W, H):
    iw, ih = SIZES["h1"]
    det = DETS["h1"]
    p = plan(iw, ih, W, H, subject(det), None)
    assert p["end"][2] < p["start"][2]  # sí se acerca
    for r in _path(p):
        cx, cy, w, h = _px(r, iw, ih, W, H)
        for fx, fy, fw, fh in det["faces"]:
            assert cx - w / 2 <= fx * iw + 0.5 and cx + w / 2 >= min(iw, (fx + fw) * iw) - 0.5
            assert cy - h / 2 <= fy * ih + 0.5 and cy + h / 2 >= min(ih, (fy + fh) * ih) - 0.5


@pytest.mark.parametrize("name", list(SIZES))
@pytest.mark.parametrize("W,H", FRAMES)
def test_the_move_never_stops_halfway_and_the_photo_never_shrinks(name, W, H):
    iw, ih = SIZES[name]
    p = plan(iw, ih, W, H, subject(DETS[name]), None)
    base = max(W / iw, H / ih) if p["fit"] == "cover" else min(W / iw, H / ih)
    path = _path(p)
    for k in range(3):  # centro y ancho: siempre en el mismo sentido
        steps = [b[k] - a[k] for a, b in zip(path, path[1:])]
        assert all(s >= -1e-12 for s in steps) or all(s <= 1e-12 for s in steps)
    for r in path:
        cx, cy, w, h = _px(r, iw, ih, W, H)
        assert W / w >= base * (1 - 1e-9)  # zoom ≥ 1: nunca más pequeña que el cuadro
        if p["fit"] == "cover":  # sin bordes
            assert cx - w / 2 >= -0.5 and cx + w / 2 <= iw + 0.5 and cy - h / 2 >= -0.5 and cy + h / 2 <= ih + 0.5


def test_without_dimensions_the_photo_stays_still_and_centred():
    assert plan(0, 0, 1920, 1080, [0.1, 0.1, 0.5, 0.5], (0.2, 0.2)) == {
        "fit": "cover", "start": [0.5, 0.5, 1.0], "end": [0.5, 0.5, 1.0]}


def test_image_size_is_the_upright_size_of_the_file(tmp_path):
    from tm.focus import image_size

    cv2.imwrite(str(tmp_path / "a.jpg"), np.zeros((300, 200, 3), np.uint8))
    assert image_size(tmp_path / "a.jpg") == (200, 300)
    assert image_size(tmp_path / "nada.jpg") is None


def test_without_subject_the_zoom_goes_to_the_attention_point():
    p = plan(4000, 3000, 1920, 1080, None, (0.8, 0.3))
    assert p["start"] == pytest.approx([0.5, 0.5, 1.0])
    assert p["end"][0] > 0.6 and p["end"][1] < 0.5 and p["end"][2] == pytest.approx(1 / 1.3)
    still = plan(4000, 3000, 1920, 1080, None, None)
    assert still["end"][:2] == pytest.approx([0.5, 0.5])


@pytest.mark.skipif(not shutil.which("node"), reason="sin node")
def test_same_frames_as_the_reference_page_albert_approved():
    """`subject()` y `camera()` de la página de prueba, ejecutados tal cual con node, dan los mismos encuadres."""
    html = (FIXTURES / "kenburns-reference.html").read_text()
    script = html.split("<script>")[1].split("const boxes = [];")[0]
    cases = [(n, W, H) for n in SIZES for W, H in FRAMES]
    js = script + f"""
const DET = {json.dumps(DETS)}, SIZES = {json.dumps(SIZES)}, CASES = {json.dumps(cases)};
const out = CASES.map(([n, W, H]) => {{
  const photo = {{ src: n, subject: subject(DET[n]) }};
  const img = {{ naturalWidth: SIZES[n][0], naturalHeight: SIZES[n][1] }};
  return [0, 1].map((t) => {{
    const c = camera(true, photo, img, W, H, t);
    return [(W / 2 - c.x) / c.s, (H / 2 - c.y) / c.s, W / c.s];
  }});
}});
console.log(JSON.stringify(out));
"""
    ref = json.loads(subprocess.run(["node", "-e", js], capture_output=True, text=True, check=True).stdout)
    for (n, W, H), (r0, r1) in zip(cases, ref):
        iw, ih = SIZES[n]
        p = plan(iw, ih, W, H, subject(DETS[n]), None)
        for got, want in ((p["start"], r0), (p["end"], r1)):
            assert got == pytest.approx([want[0] / iw, want[1] / ih, want[2] / iw], abs=1e-4), (n, W, H)
