"""La cámara lenta de los vídeos de alta frecuencia (los «Cámara lenta» del iPhone, a 120 o 240 fps).

Como iMovie («Automatic Speed» en Final Cut): un vídeo de 100 fps o más entra frenado a fps del montaje / fps del
vídeo (120 → ×¼, 240 → ×⅛): cada fotograma suyo, uno del montaje. Entre por Claude o por la persona desde el storyboard;
y en el storyboard, un interruptor por plano lo pone a velocidad normal o lo devuelve a cámara lenta.
"""
import json
import subprocess

import pytest

from test_board import _board, _cli, _shot, board_project, fuera  # noqa: F401  (fixtures)
from test_edit_rev import _spec, _write
from tm.project import export_montaje, load, save


def _fps(uuid, fps):
    p = load("t")
    next(a for a in p.assets if a.uuid == uuid).fps = fps
    save(p)


def _item(uuid):
    return next(i for i in load("t").edit.items if i.uuid == uuid)


def test_the_slow_speed_is_the_montage_rate_over_the_clip_rate():
    from tm.speed import slowmo_speed
    from test_timeline_bars import _video

    assert [slowmo_speed(_video("v", 3).model_copy(update={"fps": f})) for f in (30, 60, 99.9, 100, 120, 119.948, 240, 239.9)] == \
        [None, None, None, 0.3, 0.25, 0.25, 0.125, 0.125]  # el iPhone da 119,95: es 120
    assert slowmo_speed(_video("v", 3)) is None  # sin fps sabido, nada


@pytest.mark.parametrize("fps, speed", [(120, 0.25), (240, 0.125)])
def test_a_slow_motion_clip_added_from_the_storyboard_comes_in_slow(fuera, capsys, fps, speed):
    _fps("w", fps)
    code, out = _shot(capsys, "--add", "w", "--to", "6")
    assert code == 0 and out["said"].startswith("w entra como plano 6")
    assert _item("w").speed == speed
    assert out["board"]["shots"][5]["slowmo"] == {"on": True, "speed": speed}


def test_a_normal_clip_comes_in_at_its_speed_and_has_no_switch(fuera, capsys):
    _fps("w", 30)
    _, out = _shot(capsys, "--add", "w", "--to", "6")
    assert _item("w").speed == 1 and out["board"]["shots"][5]["slowmo"] is None
    code, err = _shot(capsys, "6", "--slow", "on")
    assert code == 2 and "El plano 6 no es un vídeo a cámara lenta." in err


def test_the_rate_is_read_from_the_original_when_unknown(fuera, capsys, tmp_path):
    """tm analyze-videos, que lo guardaba, ya no está en el flujo: se lee del original al necesitarlo y se guarda."""
    clip = tmp_path / "slomo.mov"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=120:duration=2",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", str(clip)], check=True)
    p = load("t")
    w = next(a for a in p.assets if a.uuid == "w")
    w.original, w.fps = str(clip), None
    save(p)
    _shot(capsys, "--add", "w", "--to", "6")
    assert _item("w").speed == 0.25
    assert next(a for a in load("t").assets if a.uuid == "w").fps == 120


def test_the_board_reads_the_rate_of_its_clips_once(board_project, capsys, tmp_path):
    """Un montaje de antes (sin fps): el storyboard lo lee de los originales la primera vez y lo apunta en su caché,
    no en el proyecto (leer el storyboard no lo escribe); y lo da también tras un cambio de otro plano."""
    from conftest import project_file
    from tm import config

    clip = tmp_path / "slomo.mov"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=240:duration=6",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", str(clip)], check=True)
    p = load("t")
    v = next(a for a in p.assets if a.uuid == "v")
    v.original, v.fps = str(clip), None
    save(p)
    before = project_file("t").read_bytes()
    assert _board(capsys)["shots"][1]["slowmo"] == {"on": False, "speed": 0.125}
    assert project_file("t").read_bytes() == before
    assert json.loads((config.project_dir("t") / "cache" / "fps.json").read_text()) == {"v": 240}
    clip.unlink()  # la segunda vez, de la caché
    assert _board(capsys)["shots"][1]["slowmo"] == {"on": False, "speed": 0.125}
    _, out = _shot(capsys, "1", "--bars", "2")
    assert out["board"]["shots"][1]["slowmo"] == {"on": False, "speed": 0.125}


def test_the_switch_turns_slow_motion_off_and_back_on(board_project, capsys):
    _fps("v", 120)
    p = load("t")
    p.edit.items[1].natural_audio = 0.6
    save(p)
    rev = load("t").edit_rev
    code, out = _shot(capsys, "2", "--slow", "on")
    assert code == 0 and out["said"] == "Plano 2 (v) a cámara lenta (×0,25), sin su sonido."
    assert out["board"]["shots"][1]["slowmo"] == {"on": True, "speed": 0.25}
    v = _item("v")
    assert (v.speed, v.natural_audio, v.natural_audio_was) == (0.25, 0, 0.6)  # su sonido, guardado para volver
    assert load("t").edit_rev == rev + 1
    code, out = _shot(capsys, "2", "--slow", "off")
    assert code == 0 and out["said"] == "Plano 2 (v) a velocidad normal."
    assert _item("v").speed == 1 and out["board"]["shots"][1]["slowmo"] == {"on": False, "speed": 0.25}
    _shot(capsys, "2", "--slow", "on")
    code, out = _shot(capsys, "2", "--sound", "on")  # con su sonido, a su velocidad: a cámara lenta sonaría raro
    assert out["said"] == "Plano 2 (v) con su sonido (al 60 %), a velocidad normal: la música baja por debajo."
    assert (_item("v").speed, _item("v").natural_audio) == (1, 0.6)


def test_a_ramp_keeps_its_own_speed_and_has_no_switch(board_project, capsys):
    _fps("v", 120)
    p = load("t")
    p.edit.items[1].ramp = {"until": 4.0, "speed": 4.0, "to": 0.25}
    save(p)
    assert _board(capsys)["shots"][1]["slowmo"] is None
    code, err = _shot(capsys, "2", "--slow", "off")
    assert code == 2 and "El plano 2 lleva una rampa" in err


def test_claude_s_new_slow_motion_clips_come_in_slow_unless_he_says_otherwise(fuera, capsys, tmp_path):
    """Al guardar el montaje de Claude: un vídeo de cámara lenta que entra sin `speed` va frenado (y tm lo dice);
    con `speed`, `ramp` o su sonido, como lo puso él; y los planos que ya estaban, como estaban (el interruptor de
    la persona se queda)."""
    for uuid in ("v", "w"):
        _fps(uuid, 120)
    export_montaje(load("t"))
    spec = _spec()
    new = {"uuid": "w", "bars": 1, "window": [6.0, 9.0]}
    spec["items"] = spec["items"] + [new, {**new, "window": [2.0, 4.0], "natural_audio": 0.5}]
    capsys.readouterr()
    assert _cli("edit", "t", _write(tmp_path, spec)) == 0
    said = capsys.readouterr().out
    items = load("t").edit.items
    assert [i.speed for i in items if i.uuid == "w"] == [0.25, 1]  # con sonido: a su velocidad
    assert "plano 6 (w): vídeo a 120 fps, a cámara lenta (×0,25)" in said
    assert items[1].speed == 1  # «v» ya estaba, a velocidad normal: así sigue


def test_each_new_video_side_of_a_pair_comes_in_slow_on_its_own(fuera, capsys, tmp_path):
    """En un par, cada lado de vídeo es como un plano de vídeo: entra frenado si no dice su velocidad (`speed` la
    izquierda, `pair_speed` la derecha)."""
    _fps("w", 120)
    export_montaje(load("t"))
    spec = _spec()
    spec["items"] = spec["items"] + [{"uuid": "p4", "pair_with": "w", "bars": 1, "pair_window": [6.0, 9.0]},
                                     {"uuid": "w", "pair_with": "p5", "bars": 1, "window": [2.0, 4.0]},
                                     {"uuid": "p6", "pair_with": "w", "bars": 1, "pair_window": [1.0, 3.0],
                                      "pair_speed": 1}]
    capsys.readouterr()
    assert _cli("edit", "t", _write(tmp_path, spec)) == 0
    said = capsys.readouterr().out
    right, left, kept = load("t").edit.items[-3:]
    assert (right.speed, right.pair_speed) == (1, 0.25) and (left.speed, left.pair_speed) == (0.25, 1)
    assert kept.pair_speed == 1
    assert "plano 6 (w, a la derecha): vídeo a 120 fps, a cámara lenta (×0,25)" in said


def test_a_pair_takes_no_ramp(fuera, capsys, tmp_path):
    export_montaje(load("t"))
    spec = _spec()
    spec["items"] = spec["items"] + [{"uuid": "w", "pair_with": "p4", "bars": 1, "window": [2.0, 9.0],
                                      "ramp": {"until": 3.0, "speed": 4}}]
    capsys.readouterr()
    assert _cli("edit", "t", _write(tmp_path, spec)) == 2
    assert "plano 6 es un par: sin rampa" in capsys.readouterr().err


def test_a_clip_already_in_the_montage_keeps_its_speed_when_claude_pairs_it(fuera, capsys, tmp_path):
    """w ya estaba, a velocidad normal (el interruptor de la persona): emparejado ahora, sigue a ×1."""
    _fps("w", 120)
    export_montaje(load("t"))
    spec = _spec()
    spec["items"] = spec["items"] + [{"uuid": "w", "bars": 1, "window": [6.0, 9.0], "speed": 1}]
    assert _cli("edit", "t", _write(tmp_path, spec)) == 0
    export_montaje(load("t"))
    spec = _spec()
    spec["items"][-1] = {"uuid": "p4", "pair_with": "w", "bars": 1, "pair_window": [6.0, 9.0]}
    capsys.readouterr()
    assert _cli("edit", "t", _write(tmp_path, spec)) == 0
    assert load("t").edit.items[-1].pair_speed == 1
    assert "cámara lenta" not in capsys.readouterr().out
