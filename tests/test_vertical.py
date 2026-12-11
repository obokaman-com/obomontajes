"""Montajes en vertical (9:16, historias de Instagram): el formato se elige al crear el montaje y no cambia; el vídeo
sale de 1080×1920 (borrador, 540×960), y lo que no tiene su forma se trata como hoy en horizontal, al revés."""
import json

import pytest

from conftest import make_project
from tm.cli import main
from tm.project import load
from tm.render import PAIR_GAP, _size
from test_render import fixture_project, fixture_project_fx  # noqa: F401  (fixtures)
from test_board import fuera, pairs, board_project  # noqa: F401  (fixtures)


def _new(*extra):
    return main(["new", "demo", "--kind", "trailer", "--seconds", "30", "--from", "2026-11-29", "--to", "2026-11-29",
                 *extra])


def test_a_montage_is_horizontal_unless_made_vertical(tmp_tm_home):
    assert _new() == 0
    assert load("demo").format == "horizontal"


def test_tm_new_makes_a_vertical_montage(tmp_tm_home, capsys):
    assert _new("--format", "vertical") == 0
    assert load("demo").format == "vertical"
    assert main(["status", "demo"]) == 0
    assert "vertical" in capsys.readouterr().out


def test_vertical_has_no_4k(tmp_tm_home, capsys):
    """Instagram no pasa de 1920 px: un vertical en 4K no sirve para nada."""
    assert _new("--format", "vertical", "--resolution", "4k") != 0
    assert "4K" in capsys.readouterr().err
    assert not (tmp_tm_home / "colecciones").exists() or not list(tmp_tm_home.glob("**/demo/project.json"))


def test_an_old_project_without_a_format_is_horizontal():
    data = json.loads(make_project("viejo").model_dump_json())
    data.pop("format", None)
    from tm.project import Project

    assert Project.model_validate(data).format == "horizontal"


@pytest.mark.parametrize("fmt,draft,final", [("horizontal", (960, 540), (1920, 1080)),
                                             ("vertical", (540, 960), (1080, 1920))])
def test_the_frame_size_follows_the_format(fmt, draft, final):
    p = make_project("x").model_copy(update={"format": fmt})
    assert _size(p, "draft") == draft
    assert _size(p, "final") == final


def test_horizontal_4k_is_unchanged():
    assert _size(make_project("x").model_copy(update={"resolution": "4k"}), "final") == (3840, 2160)


def test_the_pair_gap_scales_with_the_long_side():
    """8 px a 1080p: en vertical, la misma raya que en horizontal (el lado largo, 1920)."""
    from tm.render import pair_gap

    assert pair_gap(1920, 1080) == PAIR_GAP and pair_gap(960, 540) == 4
    assert pair_gap(1080, 1920) == PAIR_GAP and pair_gap(540, 960) == 4


# --- lo que no tiene la forma del vídeo: como en horizontal, al revés ---------------------------------------------

def _ramp_clip(path, w=1920, h=1080, seconds=1.0):
    """Un clip horizontal cuyo brillo dice de qué columna del original sale cada píxel: luma = 16 + 219·x/w."""
    import subprocess

    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i",
                    f"color=black:s={w}x{h}:r=30:d={seconds},format=yuv420p,geq=lum='16+219*X/{w}':cb=128:cr=128",
                    "-c:v", "libx264", "-crf", "4", "-pix_fmt", "yuv420p", str(path)], check=True)


def _source_x(path, w=1920) -> tuple[float, float]:
    """La x del original (0–1) que se ve en la primera y la última columna del intermedio."""
    import cv2

    ok, f = cv2.VideoCapture(str(path)).read()
    assert ok
    g = cv2.cvtColor(f, cv2.COLOR_BGR2GRAY).astype(float)
    rows = g[g.shape[0] // 3: 2 * g.shape[0] // 3]
    return tuple(float(rows[:, c].mean() / 255) for c in (0, g.shape[1] - 1))  # OpenCV ya lo da en rango completo


@pytest.mark.parametrize("cx", [0.5, 0.2, 0.9])
def test_a_landscape_video_is_cropped_to_9_16_where_frame_says(tmp_path, cx):
    """Un vídeo horizontal en un montaje vertical se recorta a 9:16, como uno vertical en horizontal se recorta a 16:9:
    `frame[0]` decide qué franja se ve. A 540×960, el original escalado mide 1707 de ancho: se ven 540 de ellos, desde
    (1707 − 540)·cx."""
    from tm.prep import intermediate

    src = tmp_path / "h.mp4"
    _ramp_clip(src)
    out = intermediate(src, "video", 0.0, 1.0, (540, 960), tmp_path / "out.mp4", crop_center=(cx, 0.5), quality="draft")
    scaled = 1920 * 960 / 1080
    want_left = (scaled - 540) * cx / scaled
    want_right = ((scaled - 540) * cx + 540) / scaled
    left, right = _source_x(out)
    # ±0,015 (25 de los 1707 px): el intermedio del borrador sale 1–3 niveles más oscuro que el original (compresión),
    # y en la rampa eso es hasta 0,01; dos `frame` que se distinguen a la vista están a cientos de píxeles
    assert left == pytest.approx(want_left, abs=0.015)
    assert right == pytest.approx(want_right, abs=0.015)


def test_a_landscape_photo_goes_whole_over_its_blur_and_a_portrait_one_fills():
    """Como una foto vertical sola en horizontal: una horizontal sola en vertical va entera, sobre su propio fondo
    desenfocado; una vertical (de móvil, 3:4) llena el cuadro."""
    from tm.focus import fit_for

    assert fit_for(4032, 3024, 540, 960) == "contain"
    assert fit_for(1920, 1080, 1080, 1920) == "contain"
    assert fit_for(3024, 4032, 540, 960) == "cover"
    assert fit_for(1080, 1920, 1080, 1920) == "cover"


def test_a_vertical_montage_props_are_9_16(fixture_project):
    """props.json de un montaje vertical: 540×960 en el borrador, la raya de los pares como en horizontal."""
    from tm.render import prepare

    p = fixture_project.model_copy(update={"format": "vertical"})
    props = json.loads(prepare(p, "draft").read_text())
    assert (props["width"], props["height"], props["pairGap"]) == (540, 960, 4)


def test_a_vertical_pair_is_two_halves_one_above_the_other(fixture_project_fx):
    """Las mitades de un par en vertical: todo el ancho y la mitad del alto, menos la raya (540×478 en el borrador)."""
    from PIL import Image

    from tm.prep import PHOTO_MARGIN
    from tm.render import prepare

    p = fixture_project_fx.model_copy(update={"format": "vertical"})
    path = prepare(p, "draft")
    pair = next(it for it in json.loads(path.read_text())["items"] if it["kind"] == "pair")
    for name in (pair["file"], pair["pair_file"]):
        assert "_540x478_" in name
        # una foto lleva margen para su zoom suave (`PHOTO_MARGIN`), como en horizontal
        assert Image.open(path.parent / name).size == (round(540 * PHOTO_MARGIN), round(478 * PHOTO_MARGIN))


# --- avisos del storyboard y mensajes: lo que no casa con la forma del montaje ----------------------------------

def _lint(fmt, w, h, kind):
    from test_storyboard import EPIC, T0, _it, _project
    from tm.project import Asset
    from tm.storyboard import lint

    p = _project([_it("x", kind, 0, 3.2, 0.0 if kind == "video" else None)])
    p.assets = [Asset(uuid="x", kind=kind, filename="x", created=T0, width=w, height=h, duration=20.0)]
    p.format = fmt
    return [i for i in lint(p, EPIC) if "plano 1 (x)" in i]


def test_in_a_vertical_montage_a_lone_landscape_video_is_flagged_as_cropped_to_9_16():
    said = _lint("vertical", 3840, 2160, "video")
    assert len(said) == 1 and "vídeo horizontal solo" in said[0] and "9:16" in said[0] and "frame" in said[0]
    assert "pair_with" in said[0] and "otra horizontal" in said[0]


def test_in_a_vertical_montage_a_lone_landscape_photo_goes_whole():
    said = _lint("vertical", 4032, 3024, "photo")
    assert len(said) == 1 and "foto horizontal sola" in said[0] and "entera" in said[0] and "arriba y abajo" in said[0]


def test_in_a_vertical_montage_portrait_material_is_quiet():
    assert _lint("vertical", 1080, 1920, "video") == [] and _lint("vertical", 3024, 4032, "photo") == []


def test_a_horizontal_montage_still_warns_about_portrait_material_as_before():
    assert "16:9" in _lint("horizontal", 1080, 1920, "video")[0]
    assert _lint("horizontal", 3840, 2160, "video") == [] and _lint("horizontal", 4032, 3024, "photo") == []


def test_in_a_vertical_montage_the_halves_of_a_pair_are_top_and_bottom(fuera, capsys):
    """Las mismas órdenes (`--side left|right`: el primero y el segundo del par); lo que se dice, arriba y abajo."""
    from test_pair_video import _two_videos
    from test_board import _shot
    from tm.project import load, save

    p = load("t")
    p.format = "vertical"
    save(p)
    _two_videos()
    code, out = _shot(capsys, "2", "--sound", "on", "--side", "right")
    assert code == 0 and out["said"].startswith("Plano 2 (w, abajo) con su sonido")
    code, err = _shot(capsys, "2", "--sound", "on", "--side", "left")
    assert code == 2 and "El plano 2 ya suena por abajo: quítale antes ese sonido." in err


def test_in_a_vertical_montage_a_photo_half_is_the_top_or_bottom_one(pairs, capsys):
    from test_board import _shot
    from tm.project import load, save

    p = load("t")
    p.format = "vertical"
    save(p)
    assert _shot(capsys, "1", "--group", "right")[0] == 0  # p0 y v
    code, err = _shot(capsys, "1", "--sound", "on", "--side", "left")
    assert code == 2 and "El lado de arriba del plano 1 es una foto: no tiene sonido." in err


# --- la app lo elige en el primer paso, con «Empezar»: `tm set --format`, solo mientras no hay nada hecho ----------

def test_the_format_can_be_set_before_anything_is_made(tmp_tm_home, capsys):
    assert _new() == 0
    assert main(["set", "demo", "--format", "vertical"]) == 0
    assert load("demo").format == "vertical"
    assert main(["status", "demo", "--json"]) == 0
    assert json.loads(capsys.readouterr().out.strip().splitlines()[-1])["format"] == "vertical"


def test_the_format_is_fixed_once_the_montage_has_an_edit(tmp_tm_home, capsys):
    from tm.project import EditSpec, EditItem, save

    assert _new() == 0
    p = load("demo")
    p.edit = EditSpec(style="epic-trailer", opening="title", items=[EditItem(uuid="x")])
    save(p)
    assert main(["set", "demo", "--format", "vertical"]) == 2
    assert "no cambia" in capsys.readouterr().err
    assert load("demo").format == "horizontal"


def test_a_4k_montage_cannot_be_made_vertical(tmp_tm_home, capsys):
    assert _new("--resolution", "4k") == 0
    assert main(["set", "demo", "--format", "vertical"]) == 2
    assert "4K" in capsys.readouterr().err
