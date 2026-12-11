"""Órdenes para la app: tm board, tm shot y tm props --preview (y que tm render siga dando las mismas props)."""
import json
import os
import subprocess
from pathlib import Path

import pytest

from test_render import fixture_project, fixture_project_fx  # noqa: F401  (fixtures)
from tm import config
from tm.project import Timeline, TimelineItem

GOLDEN = config.REPO / "tests" / "fixtures"


@pytest.fixture
def fixture_project_speed(fixture_project):  # noqa: F811
    """Velocidades, rampa, clips que no llenan su plano y un fundido sin material: todas las ramas de las props."""
    kb = {"type": "kenburns", "from": 1.0, "to": 1.08, "pan": "center", "easing": "easeInOutCubic"}
    ramp = {"until": 2.0, "speed": 2.0}
    from tm.speed import source_end

    tl = Timeline(fps=30, duration=14.0, music_id="m", music_offset=0.0, items=[
        TimelineItem(uuid="c1", kind="video", t_in=0, t_out=3.0, src_in=0.0, src_out=2.4, speed=0.8,
                     motion={"type": "none"}),
        TimelineItem(uuid="p1", kind="photo", t_in=3.0, t_out=5.0, motion=kb, transition_in="crossfade"),
        TimelineItem(uuid="c1", kind="video", t_in=5.0, t_out=9.5, src_in=1.0, src_out=4.0, speed=0.8,
                     motion={"type": "none"}, transition_in="whip"),
        TimelineItem(uuid="c1", kind="video", t_in=9.5, t_out=12.0, src_in=0.0,
                     src_out=round(source_end(0.0, 2.5, 1.0, ramp), 4), ramp=ramp, motion={"type": "none"},
                     transition_in="crossfade"),
        TimelineItem(uuid="c1", kind="video", t_in=12.0, t_out=12.9, src_in=3.0, src_out=3.9, motion={"type": "none"}),
        TimelineItem(uuid="p2", kind="photo", t_in=12.9, t_out=14.0, motion=kb, transition_in="crossfade",
                     accent="punch"),
    ])
    return fixture_project.model_copy(update={"timeline": tl})


@pytest.mark.parametrize("name", ["fixture_project", "fixture_project_fx", "fixture_project_speed"])
def test_render_props_unchanged(name, request, monkeypatch):
    """props.json de tm render, byte a byte igual que los ficheros de referencia: un cambio en las props tiene que ser
    a propósito. Con TM_WRITE_GOLDEN=1 se regeneran (revisando antes que el cambio es solo el que se buscaba)."""
    import tm.focus
    from tm.render import prepare

    # sin caras ni personas; la zona llamativa, fija: los números de Vision pueden cambiar con macOS
    monkeypatch.setattr(tm.focus, "detect", lambda path: {"faces": [], "people": [], "salient": [[0.3, 0.2, 0.4, 0.5]]})
    got = prepare(request.getfixturevalue(name), "draft").read_text()
    golden = GOLDEN / f"props_{name}.json"
    if os.environ.get("TM_WRITE_GOLDEN"):
        golden.write_text(got)
    assert got == golden.read_text()


# --- tm board / tm shot / tm props --preview -------------------------------------------------------------------

def _cli(*args):
    from tm.cli import main

    return main(list(args))


def _jpg(path, color=(90, 140, 200)):
    import cv2
    import numpy as np

    cv2.imwrite(str(path), np.full((300, 400, 3), color, np.uint8))
    return str(path)


_CLIPS: dict[float, str] = {}  # un clip codificado por duración y sesión de tests; cada test recibe su copia


def _clip(path, seconds=6):
    import atexit
    import shutil
    import tempfile

    made = _CLIPS.get(seconds)
    if made is None:
        d = tempfile.mkdtemp(prefix="tm-clips-")
        atexit.register(shutil.rmtree, d, True)
        made = _CLIPS[seconds] = f"{d}/clip-{seconds}.mp4"
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i",
                        f"testsrc2=size=640x360:rate=30:duration={seconds}", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                        made], check=True)
    shutil.copyfile(made, path)
    return str(path)


@pytest.fixture
def board_project(tmp_path, tmp_tm_home):
    """120 bpm en 4/4 desde el segundo 10 (golpe a los 20 de la canción): Corto/Normal/Largo = 4/8/12 tiempos."""
    from test_timeline_bars import _photo, _project, _video
    from tm.project import EditItem, save

    src = tmp_path / "src"
    src.mkdir()
    photos = [_photo(f"p{i}", i).model_copy(update={"previews": [_jpg(src / f"p{i}.jpg")]}) for i in range(4)]
    video = _video("v", 6.0, 10).model_copy(update={"original": _clip(src / "v.mp4"), "previews": [_jpg(src / "v.jpg")],
                                                    "story": [{"start": 0.0, "end": 1.0, "text": "no", "avoid": True},
                                                              {"start": 1.0, "end": 5.0, "text": "bien"},
                                                              {"start": 5.0, "end": 6.0, "text": "no", "avoid": True}]})
    # (el window es justo el tramo limpio: no hay por dónde ampliar; la ampliación tiene sus tests en test_timeline_bars)
    items = [EditItem(uuid="p0", bars=1, act="Llegada", why="abre el día", shot="general"),
             EditItem(uuid="v", bars=2, window=(1.0, 5.0), shot="medio"),
             EditItem(uuid="p1", bars=2, emphasis="hero"),
             EditItem(uuid="p2", bars=1, act="Cumbre"),
             EditItem(uuid="p3", bars=3)]
    p = _project(items, photos + [video])
    (src / "song.m4a").write_bytes(b"")  # basta con que exista: ni el tablero ni la vista previa la leen
    p.music[0].path = str(src / "song.m4a")
    p.must_haves = [{"text": "la cumbre", "uuid": "p2"}]
    save(p)
    return p


def _board(capsys, *extra):
    capsys.readouterr()
    assert _cli("board", "t", *extra, "--json") == 0
    return json.loads(capsys.readouterr().out)


def test_board_shape(board_project, capsys):
    b = _board(capsys)
    assert set(b) == {"ready", "missing", "needs_normalize", "shots", "parts", "song", "total_s", "target_s",
                      "overflow_s", "warnings", "look", "unused", "intro", "end", "song_fit", "xxs", "unit", "by"}
    assert b["overflow_s"] == 0 and b["by"] == "Albert"
    assert b["ready"] is True and b["missing"] is None and b["needs_normalize"] is False
    assert b["total_s"] == pytest.approx(18.0) and b["target_s"] == 30
    shot = b["shots"][0]
    assert set(shot) == {"n", "uuid", "kind", "bars", "beats", "seconds", "t_in", "t_out", "act", "hero", "must",
                         "thumb", "pair_uuid", "pair_thumb", "pair_bars", "why", "shot", "footage_s", "speed", "hold_s",
                         "max_bars", "transition", "clip_s", "src_in", "src_out", "bars_exact", "max_exact", "natural_audio", "clip_bars",
                         "intro", "end", "unit", "bar_s", "theme", "xxs_block", "silent", "card", "slowmo"}
    assert (shot["speed"], shot["hold_s"]) == (None, None)
    assert (shot["clip_s"], shot["src_in"], shot["src_out"]) == (None, None, None)
    assert (b["shots"][1]["speed"], b["shots"][1]["hold_s"]) == (1.0, 0.0)
    assert [s["n"] for s in b["shots"]] == [1, 2, 3, 4, 5]
    assert [s["bars"] for s in b["shots"]] == [1, 2, 2, 1, 3]
    assert [s["beats"] for s in b["shots"]] == [4, 8, 8, 4, 12]
    assert [s["seconds"] for s in b["shots"]] == pytest.approx([2, 4, 4, 2, 6])
    assert [s["t_in"] for s in b["shots"]] == pytest.approx([0, 2, 6, 10, 12])
    assert (shot["act"], shot["why"], shot["shot"], shot["kind"]) == ("Llegada", "abre el día", "general", "photo")
    assert [s["hero"] for s in b["shots"]] == [False, False, True, False, False]
    assert [s["must"] for s in b["shots"]] == [False, False, False, True, False]
    assert b["shots"][1]["footage_s"] == pytest.approx(4.0) and shot["footage_s"] is None
    assert shot["thumb"] == board_project.assets[0].previews[0] and shot["pair_thumb"] is None
    thumb = b["shots"][1]["thumb"]  # vídeo: fotograma del principio del tramo (src_in + 0,3 s), en cache/board, 480 px de ancho
    assert thumb == str(config.project_dir("t") / "cache" / "board" / "v_1.30.jpg")
    import cv2

    assert cv2.imread(thumb).shape[1] == 480
    assert b["parts"] == [{"title": "Llegada", "first": 1}, {"title": "Cumbre", "first": 4}]
    song = b["song"]
    assert set(song) == {"title", "bpm", "bpb", "offset", "duration", "sections", "drop"}
    assert (song["bpb"], song["offset"], song["duration"], song["drop"]) == (4, 10.0, 18.0, 10.0)
    assert song["sections"] == [{"label": "verse", "start": 0.0, "end": 10.0, "kind": "calm"},
                                {"label": "chorus", "start": 10.0, "end": 18.0, "kind": "high"}]
    assert "El plano estrella (nº 3) empieza 4 s antes del golpe" in b["warnings"]


def test_board_does_not_write_the_project(board_project, capsys):
    from conftest import project_file

    before = project_file("t").read_bytes()
    _board(capsys)
    assert project_file("t").read_bytes() == before


def test_board_says_what_is_missing(board_project, capsys):
    from tm.project import load, save

    p = load("t")
    p.music[0].status = "proposed"
    save(p)
    b = _board(capsys)
    assert (b["ready"], b["missing"], b["shots"], b["song"]) == (False, "Falta elegir la canción.", [], None)
    p.music[0].status, p.edit = "chosen", None
    save(p)
    b = _board(capsys)
    assert (b["ready"], b["missing"]) == (False, "Falta el guion del montaje.")


def _wall(p):
    """Todo el clip `v` en avoid: su window no se puede ampliar (las ampliaciones tienen sus propios tests)."""
    p.assets[4] = p.assets[4].model_copy(update={"story": [{"start": 0.0, "end": 6.0, "text": "no", "avoid": True}]})


def _unrounded(slug="t"):
    from tm.project import load, save

    p = load(slug)
    for i in p.edit.items:
        i.bars = None
    p.edit.lengths = None
    save(p)


def test_board_needs_normalize_with_null_bars(board_project, capsys):
    _unrounded()
    b = _board(capsys)
    assert b["ready"] and b["needs_normalize"] and len(b["shots"]) == 5
    assert all(s["bars"] is None and s["beats"] is None for s in b["shots"])

    from tm.project import load, save

    p = load("t")
    p.music[0].status = "proposed"
    save(p)
    b = _board(capsys)  # sin canción no hay nada que redondear todavía: la app enseña lo que falta
    assert (b["ready"], b["needs_normalize"], b["missing"]) == (False, False, "Falta elegir la canción.")


def test_board_normalize_rounds_and_saves(board_project, capsys):
    from tm.project import load
    from tm.timeline import fixed

    _unrounded()
    out = _board(capsys, "normalize")
    assert [c["n"] for c in out["changed"]] == [1, 2, 3, 4, 5]
    assert all(c["from"] is None and c["to"] in (1, 2, 3) for c in out["changed"])
    assert out["board"]["needs_normalize"] is False
    q = load("t")
    assert fixed(q) and q.timeline is not None and q.timeline.duration == pytest.approx(out["board"]["total_s"])


def test_shot_bars_changes_seconds_and_total(board_project, capsys):
    from tm.project import load

    capsys.readouterr()
    assert _cli("shot", "t", "4", "--bars", "3", "--json") == 0
    out = json.loads(capsys.readouterr().out)
    assert out["said"] == "Plano 4 pasa a Largo (12 tiempos)."
    assert out["board"]["shots"][3]["seconds"] == pytest.approx(6.0)
    assert out["board"]["total_s"] == pytest.approx(22.0)
    q = load("t")
    assert q.edit.items[3].bars == 3 and q.timeline.duration == pytest.approx(22.0)


def test_shot_to_moves_the_shot(board_project, capsys):
    from tm.project import load

    capsys.readouterr()
    assert _cli("shot", "t", "5", "--to", "1", "--json") == 0
    out = json.loads(capsys.readouterr().out)
    assert out["said"] == "Plano 5 pasa a ser el 1, en «Llegada»."  # cae en el primer hueco: nueva cabeza
    assert [s["uuid"] for s in out["board"]["shots"]] == ["p3", "p0", "v", "p1", "p2"]
    assert out["board"]["parts"] == [{"title": "Llegada", "first": 1}, {"title": "Cumbre", "first": 5}]
    q = load("t")
    assert [i.uuid for i in q.edit.items] == ["p3", "p0", "v", "p1", "p2"]
    assert [i.uuid for i in q.timeline.items] == ["p3", "p0", "v", "p1", "p2"]


def test_shot_that_runs_out_of_song_changes_nothing_when_nothing_can_make_room(board_project, capsys):
    from conftest import project_file
    from tm.project import load, save

    p = load("t")
    for i in p.edit.items:
        i.bars = 3  # 5 × 12 = 60 tiempos de los 100 que quedan desde el segundo 10
    p.edit.items += [p.edit.items[0].model_copy(update={"bars": 3}) for _ in range(3)] + [
        p.edit.items[0].model_copy(update={"bars": 1})]  # 96 + 4 = 100: justo
    p.must_haves += [{"text": x, "uuid": x} for x in ("p0", "v", "p1", "p2", "p3")]  # todo ★: nada que acortar
    save(p)
    before = project_file("t").read_bytes()
    capsys.readouterr()
    assert _cli("shot", "t", "9", "--bars", "2", "--json") == 2
    err = capsys.readouterr()
    assert err.out == "" and "La canción se acaba" in err.err
    assert project_file("t").read_bytes() == before


def test_shot_on_unrounded_montage_asks_to_normalize(board_project, capsys):
    from conftest import project_file
    from tm.project import load, save

    p = load("t")
    p.edit.items[0].bars = None
    save(p)
    before = project_file("t").read_bytes()
    capsys.readouterr()
    assert _cli("shot", "t", "1", "--bars", "2", "--json") == 2
    assert "Primero hay que redondear las duraciones: tm board t normalize." in capsys.readouterr().err
    assert project_file("t").read_bytes() == before


def test_shot_out_of_range_changes_nothing(board_project, capsys):
    from conftest import project_file

    before = project_file("t").read_bytes()
    assert _cli("shot", "t", "6", "--bars", "2", "--json") == 2
    assert _cli("shot", "t", "1", "--to", "9", "--json") == 2
    assert project_file("t").read_bytes() == before


# Mover planos: las cabeceras de las partes se quedan con sus partes.
# board_project: «Llegada» = p0, v, p1; «Cumbre» = p2, p3.

def _shot(capsys, *args):
    capsys.readouterr()
    code = _cli("shot", "t", *args, "--json")
    out = capsys.readouterr()
    return code, (json.loads(out.out) if code == 0 else out.err)


def _membership(board):
    heads = {p["first"]: p["title"] for p in board["parts"]}
    part, out = None, []
    for s in board["shots"]:
        part = heads.get(s["n"], part)
        out.append((s["uuid"], part))
    return out


def test_move_across_a_header_joins_the_part_it_lands_in(board_project, capsys):
    from conftest import project_file

    start = project_file("t").read_bytes()
    _, out = _shot(capsys, "3", "--to", "4")  # hacia abajo, al medio de «Cumbre»
    assert out["said"] == "Plano 3 pasa a ser el 4, en «Cumbre»."
    assert _membership(out["board"]) == [("p0", "Llegada"), ("v", "Llegada"), ("p2", "Cumbre"), ("p1", "Cumbre"),
                                         ("p3", "Cumbre")]
    project_file("t").write_bytes(start)
    _, out = _shot(capsys, "5", "--to", "3")  # hacia arriba, al medio de «Llegada»
    assert out["said"] == "Plano 5 pasa a ser el 3, en «Llegada»."
    assert _membership(out["board"]) == [("p0", "Llegada"), ("v", "Llegada"), ("p3", "Llegada"), ("p1", "Llegada"),
                                         ("p2", "Cumbre")]


def test_dropping_just_before_a_head_gives_the_same_part_from_both_sides(board_project, capsys):
    from conftest import project_file

    start = project_file("t").read_bytes()
    _, down = _shot(capsys, "2", "--to", "3")  # justo antes de la cabeza de «Cumbre», bajando
    project_file("t").write_bytes(start)
    _, up = _shot(capsys, "5", "--to", "4")  # justo antes de la cabeza de «Cumbre», subiendo
    assert down["said"] == "Plano 2 pasa a ser el 3, en «Cumbre»."
    assert up["said"] == "Plano 5 pasa a ser el 4."  # p3 ya era de «Cumbre»: no cambia de parte
    # en los dos casos el plano movido pasa a ser la cabeza de «Cumbre» y la de antes queda segunda
    assert _membership(down["board"])[2:4] == [("v", "Cumbre"), ("p2", "Cumbre")]
    assert _membership(up["board"])[3:5] == [("p3", "Cumbre"), ("p2", "Cumbre")]
    assert down["board"]["parts"][1] == {"title": "Cumbre", "first": 3}
    assert up["board"]["parts"][1] == {"title": "Cumbre", "first": 4}


def test_part_chooses_the_side_at_a_boundary(board_project, capsys):
    from conftest import project_file

    _, out = _shot(capsys, "5", "--to", "4", "--part", "Llegada")
    assert out["said"] == "Plano 5 pasa a ser el 4, en «Llegada»."
    assert _membership(out["board"])[3:] == [("p3", "Llegada"), ("p2", "Cumbre")]
    before = project_file("t").read_bytes()
    code, err = _shot(capsys, "1", "--to", "2", "--part", "Cumbre")  # el hueco 2 está dentro de «Llegada»
    assert code == 2 and "La posición 2 no está en «Cumbre»." in err
    code, err = _shot(capsys, "1", "--to", "2", "--part", "Nada")
    assert code == 2 and "No hay ninguna parte «Nada»." in err
    assert project_file("t").read_bytes() == before


def test_moving_a_head_hands_its_title_to_the_next_shot(board_project, capsys):
    _, out = _shot(capsys, "1", "--to", "2")  # la cabeza de «Llegada» pasa a segunda: v hereda la cabecera
    assert out["said"] == "Plano 1 pasa a ser el 2."
    assert [s["uuid"] for s in out["board"]["shots"]][:2] == ["v", "p0"]
    assert out["board"]["parts"] == [{"title": "Llegada", "first": 1}, {"title": "Cumbre", "first": 4}]
    _shot(capsys, "5", "--to", "1")  # p3 sale de «Cumbre»: le queda solo p2
    _, out = _shot(capsys, "5", "--to", "2")  # y p2, su cabeza, también: la parte desaparece
    assert out["said"] == "Plano 5 pasa a ser el 2, en «Llegada»."
    assert out["board"]["parts"] == [{"title": "Llegada", "first": 1}]


def test_moving_to_the_same_place_saves_nothing(board_project, capsys):
    from conftest import project_file

    before = project_file("t").read_bytes()
    code, out = _shot(capsys, "3", "--to", "3")  # p1, el último de «Llegada»: no pasa a cabeza de «Cumbre»
    assert code == 0 and out["said"] == "" and out["board"]["ready"]
    code, out = _shot(capsys, "3", "--to", "3", "--part", "Llegada")  # ya está en «Llegada»: nada que cambiar
    assert code == 0 and out["said"] == ""
    assert project_file("t").read_bytes() == before
    _, out = _shot(capsys, "3", "--to", "3", "--part", "Cumbre")  # en la frontera, --part sí lo cambia de parte
    assert out["said"] == "Plano 3 pasa a ser el 3, en «Cumbre»."
    assert _membership(out["board"])[2:4] == [("p1", "Cumbre"), ("p2", "Cumbre")]


# Un montaje que se pasa de la canción: se enseña entero y se deja acortar, no alargar; el render lo rechaza.

def _late_start(start):
    from tm.project import load, save

    p = load("t")
    p.music[0].window = (start, 58.0)
    save(p)


def test_board_shows_a_montage_that_runs_past_the_song(board_project, capsys):
    _late_start(44.0)  # quedan 16 s (32 tiempos) para 18 s (36 tiempos) de montaje
    b = _board(capsys)
    assert b["ready"] and len(b["shots"]) == 5
    assert b["overflow_s"] == pytest.approx(2.0) and b["total_s"] == pytest.approx(18.0)
    assert b["warnings"][0] == "La canción se acaba 2 s antes que el montaje: acorta algún plano."


def test_shortening_saves_while_still_too_long_and_lengthening_is_refused(board_project, capsys):
    from conftest import project_file
    from tm.project import load, save

    _late_start(46.0)  # quedan 14 s: se pasa 4 s
    code, out = _shot(capsys, "5", "--bars", "2")  # 4 tiempos menos: sigue pasándose 2 s, pero se guarda
    assert code == 0 and out["said"] == "Plano 5 pasa a Normal (8 tiempos)."
    assert out["board"]["overflow_s"] == pytest.approx(2.0)
    assert load("t").edit.items[4].bars == 2 and load("t").timeline.duration == pytest.approx(16.0)
    _, out = _shot(capsys, "5", "--to", "1")  # reordenar no cambia cuánto se pasa: se guarda
    assert out["board"]["overflow_s"] == pytest.approx(2.0)
    p = load("t")
    p.must_haves += [{"text": x, "uuid": x} for x in ("p0", "v", "p1", "p2", "p3")]  # todo ★: nada que acortar
    save(p)
    before = project_file("t").read_bytes()
    code, err = _shot(capsys, "2", "--bars", "2")  # alargar: se pasaría 4 s
    assert code == 2 and "La canción se acaba 4 s antes que el montaje: acorta algún plano." in err
    assert project_file("t").read_bytes() == before

    capsys.readouterr()
    assert _cli("render", "t", "draft") == 1  # el render no hace un vídeo cuya música se acaba antes
    assert "la canción se acaba 2 s antes que el montaje" in capsys.readouterr().err


def test_short_clip_is_slowed_then_held(board_project, capsys):
    from test_timeline_bars import _video
    from tm.project import EditItem, load, save

    p = load("t")
    p.assets += [_video("m", 5.5, 40), _video("s", 3.2, 50)]
    p.edit.items += [EditItem(uuid="m", bars=3), EditItem(uuid="s", bars=3)]  # dos Largos de 6 s
    save(p)
    m, s = _board(capsys)["shots"][-2:]
    assert m["speed"] == pytest.approx(5.5 / 6, abs=1e-3) and m["hold_s"] == 0  # frena hasta llenar el plano
    assert s["speed"] == pytest.approx(0.8) and s["hold_s"] == pytest.approx(6 - 4 + 1 / 30, abs=1e-3)  # tope 0,8


# Cada plano dura como mucho lo que da su vídeo. board_project: v da 4 s (tramo 1–5) y es el plano 2.

def test_board_shot_has_max_bars(board_project, capsys):
    from tm.project import load, save

    b = _board(capsys)
    assert [s["max_bars"] for s in b["shots"]] == [3, 2, 3, 3, 3]  # 4 s llenan un Normal, no un Largo de 6
    p = load("t")
    _wall(p)
    p.edit.items[1].window = (1.0, 2.5)  # 1,5 s: ni el Normal (3,2 s a ×0,8); Corto siempre se puede
    save(p)
    assert _board(capsys)["shots"][1]["max_bars"] == 1
    _unrounded()
    assert all(s["max_bars"] is None for s in _board(capsys)["shots"])


def test_shot_refuses_beyond_footage(board_project, capsys):
    from conftest import project_file
    from tm.project import load, save

    before = project_file("t").read_bytes()
    code, err = _shot(capsys, "2", "--bars", "3")
    assert code == 2 and err.strip() == "El vídeo del plano 2 solo da para 4,0 s: como mucho Normal."
    assert project_file("t").read_bytes() == before
    p = load("t")
    _wall(p)
    p.edit.items[1].window = (1.0, 3.0)  # 2 s: solo Corto
    save(p)
    before = project_file("t").read_bytes()
    code, err = _shot(capsys, "2", "--bars", "2")
    assert code == 2 and err.strip() == "El vídeo del plano 2 solo da para 2,0 s: como mucho Corto."
    assert project_file("t").read_bytes() == before
    code, out = _shot(capsys, "2", "--bars", "1")
    assert code == 0 and out["said"] == "Plano 2 pasa a Corto (4 tiempos)."


def _two_songs():
    """La canción elegida va a 120 bpm (Largo de 6 s); la otra, a 100 (Largo de 7,2 s). v da 5 s: llena el Largo
    de la primera a ×0,83 y no el de la segunda (pediría ×0,69)."""
    from test_timeline_bars import _analysis, _photo, _project, _video
    from tm.project import EditItem, MusicCandidate, save

    assets = [_photo("p0"), _video("v", 5.0, 10), _photo("p1", 20)]
    p = _project([EditItem(uuid="p0", bars=1), EditItem(uuid="v", bars=3), EditItem(uuid="p1", bars=3)], assets)
    p.music.append(MusicCandidate(id="n", title="lenta", url="u", reason="r", analysis=_analysis(bpm=100),
                                  window=(10.0, 40.0)))
    save(p)


def test_song_change_lowers_and_warns(tmp_tm_home, capsys):
    from tm.project import load

    _two_songs()
    notice = "El plano 2 pasa a Normal: con la canción nueva, el vídeo no da para Largo."
    assert _cli("music", "choose", "t", "n") == 0
    assert notice in capsys.readouterr().out  # Claude lo lee en la salida de la orden
    q = load("t")
    assert [i.bars for i in q.edit.items] == [1, 2, 3]  # guardado: board, tm shot y tm render cuentan igual
    b = _board(capsys)
    assert b["warnings"].count(notice) == 1 and b["shots"][1]["bars"] == 2
    assert notice not in _board(capsys)["warnings"]  # una vez, no para siempre


def test_song_change_keeps_shots_that_still_fit(tmp_tm_home, capsys):
    from tm.project import load

    _two_songs()
    assert _cli("music", "choose", "t", "n") == 0
    capsys.readouterr()
    assert _cli("music", "choose", "t", "m") == 0  # de vuelta a la rápida: todo cabe y nada crece solo
    assert "pasa a" not in capsys.readouterr().out
    assert [i.bars for i in load("t").edit.items] == [1, 2, 3]


def test_move_lowers_a_shot_that_no_longer_fits(tmp_tm_home, capsys):
    from test_timeline_bars import _photo, _project, _uneven, _video
    from tm.project import EditItem, load, save

    assets = [_photo("p0"), _photo("p1", 1), _video("v", 5.0, 10)]
    save(_project([EditItem(uuid="v", bars=3), EditItem(uuid="p0", bars=2), EditItem(uuid="p1", bars=3)], assets,
                  analysis=_uneven()))
    notice = "El plano 3 pasa a Normal: donde cae ahora, el vídeo no da para Largo."
    code, out = _shot(capsys, "1", "--to", "3")  # el vídeo pasa a caer donde los tiempos son más largos
    assert code == 0 and out["said"] == "Plano 1 pasa a ser el 3."  # el aviso va solo en `warnings`
    assert out["board"]["warnings"].count(notice) == 1 and out["board"]["shots"][2]["bars"] == 2
    assert load("t").edit.items[2].bars == 2
    assert notice not in _board(capsys)["warnings"]


def test_lengthening_a_shot_lowers_a_later_one_that_no_longer_fits(tmp_tm_home, capsys):
    from test_timeline_bars import _photo, _project, _uneven, _video
    from tm.project import EditItem, load, save

    assets = [_photo("p0"), _photo("p1", 1), _video("v", 5.0, 10)]
    save(_project([EditItem(uuid="p0", bars=1), EditItem(uuid="p1", bars=1), EditItem(uuid="v", bars=3)], assets,
                  analysis=_uneven()))
    notice = "El plano 3 pasa a Normal: tras el cambio de duración de otro plano, el vídeo no da para Largo."
    code, out = _shot(capsys, "2", "--bars", "3")  # el vídeo pasa a empezar a los 18 s: su Largo dura 6,8 s
    assert code == 0 and out["said"] == "Plano 2 pasa a Largo (12 tiempos)."
    assert out["board"]["warnings"].count(notice) == 1
    assert [i.bars for i in load("t").edit.items] == [1, 3, 2]
    assert notice not in _board(capsys)["warnings"]


def test_text_shot_prints_the_notice_and_leaves_it_for_the_app(tmp_tm_home, capsys):
    from test_timeline_bars import _photo, _project, _uneven, _video
    from tm.project import EditItem, save

    assets = [_photo("p0"), _photo("p1", 1), _video("v", 5.0, 10)]
    save(_project([EditItem(uuid="p0", bars=1), EditItem(uuid="p1", bars=1), EditItem(uuid="v", bars=3)], assets,
                  analysis=_uneven()))
    notice = "El plano 3 pasa a Normal: tras el cambio de duración de otro plano, el vídeo no da para Largo."
    capsys.readouterr()
    assert _cli("shot", "t", "2", "--bars", "3") == 0
    assert capsys.readouterr().out.splitlines() == ["Plano 2 pasa a Largo (12 tiempos).", notice]
    assert _board(capsys)["warnings"].count(notice) == 1


def test_an_over_cap_shot_can_be_shortened(board_project, capsys):
    from tm.project import load, save

    p = load("t")
    _wall(p)
    p.edit.items[1].window, p.edit.items[1].bars = (1.0, 2.5), 3  # un Largo de antes con 1,5 s de vídeo: solo Corto
    save(p)
    code, out = _shot(capsys, "2", "--bars", "2")
    assert code == 0 and out["said"] == "Plano 2 pasa a Normal (8 tiempos)."
    assert load("t").edit.items[1].bars == 2  # acortarlo no lo baja más de lo que se ha pedido
    code, err = _shot(capsys, "2", "--bars", "3")
    assert code == 2 and err.strip() == "El vídeo del plano 2 solo da para 1,5 s: como mucho Corto."


def test_corrupt_notices_start_fresh(board_project):
    from tm.board import keep_notices, take_notices

    path = config.project_dir("t") / "notices.json"
    path.write_text("{roto")
    assert take_notices("t") == [] and not path.exists()
    path.write_text("{roto")
    keep_notices("t", ["aviso"])
    assert take_notices("t") == ["aviso"]


@pytest.fixture
def no_subprocess(monkeypatch):
    def boom(*a, **k):
        raise AssertionError(f"la vista previa no debe lanzar procesos: {a[:1]}")

    for name in ("run", "Popen", "call", "check_call", "check_output"):
        monkeypatch.setattr(subprocess, name, boom)


def test_preview_shows_a_photo_from_its_exported_original_at_good_size(board_project, capsys, no_subprocess):
    """La vista previa de Fotos de la biblioteca compartida se queda en unos 550 px: con el original ya exportado (lo
    baja el render), la vista previa usa una copia sRGB suya de 2048 px de lado largo, guardada en la caché (el
    navegador no pinta HEIC). Sin original, la vista previa de Fotos, como siempre."""
    import cv2
    import numpy as np

    from tm.project import load, save
    from tm.render import PREVIEW_PHOTO_SIDE

    p = load("t")
    src = config.project_dir("t").parent / "orig"
    src.mkdir()
    big = src / "IMG_1.JPG"
    cv2.imwrite(str(big), np.full((3000, 4000, 3), (90, 140, 200), np.uint8))
    p.assets[0] = p.assets[0].model_copy(update={"original": str(big)})
    save(p)
    capsys.readouterr()
    assert _cli("props", "t", "--preview", "--json") == 0
    items = json.loads(capsys.readouterr().out)["items"]
    first = next(i for i in items if i["uuid"] == p.assets[0].uuid)
    assert first["file"] != p.assets[0].previews[0] and first["file"].endswith(".jpg")
    assert str(config.project_dir("t")) in first["file"]  # en la caché del montaje, no junto al original
    assert cv2.imread(first["file"]).shape[:2] == (PREVIEW_PHOTO_SIDE * 3 // 4, PREVIEW_PHOTO_SIDE)
    others = [i for i in items if i["kind"] == "photo" and i["uuid"] != p.assets[0].uuid]
    assert others and all(i["file"] in [a.previews[0] for a in p.assets if a.previews] for i in others)  # sin original
    assert _cli("props", "t", "--preview", "--json") == 0  # la segunda vez, la misma copia
    assert json.loads(capsys.readouterr().out)["items"][items.index(first)]["file"] == first["file"]
    # un original ya bajado a `material/` que el proyecto aún no apunta (el render lo apunta al acabar, y si falla
    # antes, no): también
    second = p.assets[1]
    own = config.material_dir("t") / second.uuid[:8]
    own.mkdir(parents=True)
    cv2.imwrite(str(own / "IMG_2.JPG"), np.full((2400, 1800, 3), (40, 200, 90), np.uint8))
    assert _cli("props", "t", "--preview", "--json") == 0
    got = next(i for i in json.loads(capsys.readouterr().out)["items"] if i["uuid"] == second.uuid)
    assert "/cache/preview/" in got["file"] and cv2.imread(got["file"]).shape[:2] == (PREVIEW_PHOTO_SIDE, 1536)


def test_preview_props_without_ffmpeg(board_project, capsys, no_subprocess):
    from test_timeline_bars import _video
    from tm.project import EditItem, load, save
    from tm.render import style_for
    from tm.speed import screen_seconds
    from tm.timeline import build

    p = load("t")
    src = config.project_dir("t").parent / "src-preview"
    src.mkdir()
    for u in ("w", "s"):
        (src / f"{u}.mp4").write_bytes(b"")
    p.assets += [_video("w", 10.0, 20).model_copy(update={"original": str(src / "w.mp4")}),
                 _video("s", 3.2, 30).model_copy(update={"original": str(src / "s.mp4")})]
    p.edit.items = [EditItem(uuid="p0", bars=1),
                    EditItem(uuid="v", bars=1, window=(2.0, 6.0), speed=0.5),
                    EditItem(uuid="w", bars=2, ramp={"until": 4.0, "speed": 2.0}),
                    EditItem(uuid="s", bars=3, natural_audio=0.5)]  # 3,2 s de clip para 6 s: no frena, se queda quieto
    save(p)
    capsys.readouterr()
    assert _cli("props", "t", "--preview", "--json") == 0
    props = json.loads(capsys.readouterr().out)
    assert (props["width"], props["height"], props["fps"]) == (960, 540, 30)
    assert props["audio"] == p.music[0].path
    assert props["audioTrimBefore"] == 300  # la canción empieza en el segundo 10
    items = props["items"]
    assert [i["uuid"] for i in items] == ["p0", "v", "w", "s"]
    assert items[0]["file"] == p.assets[0].previews[0] and "trimBefore" not in items[0]
    assert "crop" not in items[0] and items[0]["motion"]["start"] == [0.5, 0.5, 1.0]  # la foto entera, como el render
    v = items[1]
    assert v["file"] == p.assets[4].original
    assert (v["trimBefore"], v["playbackRate"], v["hold"]) == (60, 0.5, 0)
    tl_w = next(it for it in build(p, style_for(p)).items if it.uuid == "w")
    w = items[2]
    assert w["trimBefore"] == 0 and w["playbackRate"] > 1
    assert w["playbackRate"] == pytest.approx(tl_w.src_out / screen_seconds(0.0, tl_w.src_out, 1.0, tl_w.ramp), abs=1e-3)
    # la rampa, fotograma a fotograma: de qué fotograma del clip sale cada uno del plano (y el siguiente al último),
    # con la curva del render; el Player la sigue y frena como el borrador
    from tm.speed import source_end

    n = round(screen_seconds(tl_w.src_in, tl_w.src_out, 1.0, tl_w.ramp) * 30)
    assert w["speedCurve"] == pytest.approx([source_end(tl_w.src_in, k / 30, 1.0, tl_w.ramp) * 30 for k in range(n + 1)],
                                            abs=1e-3)
    assert w["speedCurve"][1] - w["speedCurve"][0] == pytest.approx(2.0, abs=1e-3)  # empieza a ×2
    s = items[3]
    assert "speedCurve" not in v and "speedCurve" not in s
    assert (s["trimBefore"], s["playbackRate"], s["hold"]) == (0, 1.0, 85)  # 6 − 3,2 s + un fotograma


def test_board_says_which_part_of_each_clip_a_shot_uses(board_project, capsys):
    """src_in/src_out del tablero = lo que da la vista previa (trimBefore / fps, más duración × playbackRate); congelado:
    acaba en el último fotograma; fotos: null; al cambiar la duración, el tramo nuevo."""
    from tm.project import EditItem, load, save

    p = load("t")
    p.edit.items = [EditItem(uuid="p0", bars=1),
                    EditItem(uuid="v", bars=2, window=(1.0, 5.0)),
                    EditItem(uuid="v", bars=1, window=(2.0, 6.0), speed=0.5)]
    save(p)
    b = _board(capsys)
    capsys.readouterr()
    assert _cli("props", "t", "--preview", "--json") == 0
    items = json.loads(capsys.readouterr().out)["items"]
    assert b["shots"][0]["clip_s"] is None and b["shots"][0]["src_in"] is None
    for shot, it in list(zip(b["shots"], items))[1:]:
        assert shot["clip_s"] == pytest.approx(6.0)
        assert shot["src_in"] == pytest.approx(it["trimBefore"] / 30, abs=0.02)
        assert shot["src_out"] == pytest.approx(shot["src_in"] + shot["seconds"] * it["playbackRate"], abs=0.03)
    last = b["shots"][2]
    assert (last["speed"], last["src_in"], last["src_out"]) == (0.5, 2.0, pytest.approx(3.0, abs=0.03))
    # Largo en un vídeo que no da para tanto: baja o se congela, y el tramo acaba donde acaba el material
    capsys.readouterr()
    assert _cli("shot", "t", "2", "--bars", "1", "--json") == 0
    short = _board(capsys)["shots"][1]
    assert short["src_out"] == pytest.approx(1.0 + 2.0, abs=0.03)  # Corto: 2 s desde el 1,0
    # la miniatura sigue a src_in, no a la duración: la misma con Corto que con Normal
    assert Path(short["thumb"]).name == "v_1.30.jpg"


def test_a_pair_shows_both_photos(board_project, capsys):
    """Un par (foto + `pair_with`) da las dos miniaturas: la suya en `thumb` y la de la segunda en `pair_thumb`."""
    from tm.project import load, save

    p = load("t")
    p.edit.items[2].pair_with = "p3"
    p.edit.items.pop(4)
    save(p)
    s = _board(capsys)["shots"][2]
    assert s["kind"] == "pair"
    assert (s["thumb"], s["pair_thumb"]) == (p.assets[1].previews[0], p.assets[3].previews[0])
    assert s["pair_uuid"] == "p3"


def test_board_removes_old_thumbnails_no_shot_uses(board_project, capsys):
    folder = config.project_dir("t") / "cache" / "board"
    folder.mkdir(parents=True)
    stale = [folder / "v_1.00_5.00.jpg", folder / "v_9.00.jpg"]  # el nombre de antes y un tramo que ya no se usa
    fresh = folder / "v_8.00.jpg"  # sin usar, pero de ahora: puede ser de otro proceso
    temp = folder / ".v_2.00.123.jpg"
    for f in [*stale, fresh, temp]:
        f.write_bytes(b"x")
    for f in [*stale, temp]:
        os.utime(f, (1, 1))
    b = _board(capsys)
    assert sorted(f.name for f in folder.iterdir()) == [".v_2.00.123.jpg", "v_1.30.jpg", "v_8.00.jpg"]
    assert b["shots"][1]["thumb"] == str(folder / "v_1.30.jpg")
    assert _board(capsys)["shots"][1]["thumb"] == str(folder / "v_1.30.jpg")  # y la que usa se queda


def test_board_does_not_prune_through_a_symlinked_cache(board_project, capsys, tmp_path):
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    (elsewhere / "old.jpg").write_bytes(b"x")
    os.utime(elsewhere / "old.jpg", (1, 1))
    cache = config.project_dir("t") / "cache"
    cache.mkdir(parents=True)
    (cache / "board").symlink_to(elsewhere)
    _board(capsys)
    assert (elsewhere / "old.jpg").exists()


def test_focus_cache_keeps_vision_answers_not_its_failures(board_project, monkeypatch):
    import cv2
    import numpy as np

    import tm.focus
    from tm.render import _cached_look

    photo = board_project.assets[0]
    src = Path(photo.previews[0])
    cache = config.project_dir("t") / "cache" / "focus"
    seen = {"faces": [[0.4, 0.2, 0.1, 0.1]], "people": [], "salient": []}

    def broken(path):
        raise RuntimeError("sin Vision")

    monkeypatch.setattr(tm.focus, "detect", broken)
    assert _cached_look(board_project, photo, src) is None and not cache.exists()  # se vuelve a intentar
    monkeypatch.setattr(tm.focus, "detect", lambda path: seen)  # lo que dice Vision, caras y todo, sí se guarda
    assert _cached_look(board_project, photo, src) == seen and len(list(cache.glob(f"{photo.uuid}-*.json"))) == 1
    monkeypatch.setattr(tm.focus, "detect", broken)
    assert _cached_look(board_project, photo, src) == seen  # del archivo, sin llamar a Vision
    cv2.imwrite(str(src), np.zeros((500, 400, 3), np.uint8))  # otra exportación del mismo elemento: se vuelve a mirar
    assert _cached_look(board_project, photo, src) is None


def test_preview_and_render_frame_photos_the_same(fixture_project, monkeypatch):  # noqa: F811
    import tm.focus
    from tm.render import prepare, preview_props

    monkeypatch.setattr(tm.focus, "detect", lambda path: {"faces": [[0.6, 0.1, 0.1, 0.12]], "people": [],
                                                          "salient": []})
    render = json.loads(prepare(fixture_project, "draft").read_text())["items"]
    preview = preview_props(fixture_project)["items"]
    photos = [k for k, i in enumerate(render) if i["kind"] == "photo"]
    for k in photos:  # la foto preparada y la que dibuja la vista previa: la misma, a otro tamaño
        r, v = render[k]["motion"], preview[k]["motion"]
        assert r["fit"] == v["fit"] and r["aspect"] == pytest.approx(v["aspect"], abs=1e-3)
        assert r["start"] == pytest.approx(v["start"], abs=1e-3) and r["end"] == pytest.approx(v["end"], abs=1e-3)
    assert photos
    assert all("crop" not in preview[k] for k in photos)


def test_board_survives_a_photo_without_dimensions(board_project, capsys):
    from tm.project import load, save

    p = load("t")
    p.assets[0] = p.assets[0].model_copy(update={"width": 0, "height": 0})
    save(p)
    assert _board(capsys)["ready"]


def test_song_change_drops_the_saved_timeline(tmp_tm_home, capsys):
    from tm.board import timeline_for
    from tm.project import load, save
    from tm.render import style_for

    _two_songs()
    p = load("t")
    p.timeline = timeline_for(p, style_for(p))
    save(p)
    assert load("t").timeline is not None
    assert _cli("music", "choose", "t", "m") == 0  # la que ya estaba elegida: no se toca nada
    assert load("t").timeline is not None
    assert _cli("music", "choose", "t", "n") == 0
    assert load("t").timeline is None


def test_normalize_that_changes_no_length_still_bumps_rev(board_project, capsys, monkeypatch):
    from tm import timeline
    from tm.project import load, montaje_path, save

    def only_marks(project, style):  # los planos ya valían 1, 2 o 3: solo se marca `lengths`
        project.edit.lengths = "steps"
        return []

    monkeypatch.setattr(timeline, "normalize", only_marks)

    p = load("t")
    p.edit.lengths = None
    save(p)
    rev = load("t").edit_rev
    assert _cli("board", "t", "normalize", "--json") == 0
    assert json.loads(capsys.readouterr().out)["changed"] == []
    q = load("t")
    assert q.edit.lengths == "steps" and q.edit_rev == rev + 1
    assert json.loads(montaje_path("t").read_text())["lengths"] == "steps"


def test_text_board_says_the_cap_the_fit_and_the_warnings_and_keeps_the_notices(board_project, capsys):
    from tm.board import keep_notices

    _late_start(44.0)  # se pasa 2 s de la canción
    keep_notices("t", ["El plano 2 pasa a Normal: con la canción nueva, el vídeo no da para Largo."])
    capsys.readouterr()
    assert _cli("board", "t") == 0
    out = capsys.readouterr().out
    assert "aviso: La canción se acaba 2 s antes que el montaje: acorta algún plano." in out
    assert "objetivo" in out.split("total", 1)[1].splitlines()[0]
    assert "como mucho Normal" in out and "como mucho Largo" not in out
    assert _board(capsys)["warnings"].count("El plano 2 pasa a Normal: con la canción nueva, el vídeo no da para Largo.") == 1


def test_board_and_preview_agree_on_a_widened_window(board_project, capsys):
    """`window` [1, 2] de un clip de 6 s, en Largo y sin avoid: el plano se amplía, lo dice el tablero y lo da la vista
    previa (no se frena ni se congela)."""
    from tm.project import load, save

    p = load("t")
    p.assets[4] = p.assets[4].model_copy(update={"story": []})  # el vídeo `v`
    p.edit.items[1].window, p.edit.items[1].bars = (1.0, 2.0), 3
    save(p)
    b = _board(capsys)
    shot = b["shots"][1]
    assert shot["max_bars"] == 3 and shot["hold_s"] == 0 and shot["speed"] == 1.0
    assert shot["footage_s"] == pytest.approx(6.0)  # lo que da el clip entero, sin guion
    assert (shot["src_in"], shot["src_out"]) == (pytest.approx(0.0), pytest.approx(6.0))  # 1–2 s + 1 s antes + 4 después
    capsys.readouterr()
    assert _cli("props", "t", "--preview", "--json") == 0
    it = json.loads(capsys.readouterr().out)["items"][1]
    assert shot["src_in"] == pytest.approx(it["trimBefore"] / 30, abs=0.02)
    assert shot["src_out"] == pytest.approx(shot["src_in"] + shot["seconds"] * it["playbackRate"], abs=0.03)
    assert it["hold"] == 0


def test_a_crossfade_does_not_read_into_an_avoid(board_project):
    """Con el material limpio acabando en el 5 (el 5–6 es avoid), el plano que acaba justo ahí no lee del avoid bajo el
    fundido siguiente: lo cubre con su último fotograma quieto y el fundido se queda."""
    from tm.project import load
    from tm.render import preview_props, style_for
    from tm.timeline import build

    p = load("t")
    p.timeline = build(p, style_for(p))
    assert p.timeline.items[1].src_limit == 5.0 and p.timeline.items[1].src_out == pytest.approx(5.0)
    p.timeline.items[2].transition_in = "crossfade"
    got = preview_props(p)["items"]
    assert got[2]["transition_in"] == "crossfade" and got[1]["extend"] > 0
    assert got[1]["hold"] >= got[1]["extend"]  # el fotograma quieto cubre el fundido
    p.assets[4] = p.assets[4].model_copy(update={"story": []})  # sin avoid: el clip da hasta el 6 y el fundido se queda
    p.timeline = build(p, style_for(p))
    p.timeline.items[2].transition_in = "crossfade"
    got = preview_props(p)["items"]
    assert got[2]["transition_in"] == "crossfade" and got[1]["extend"] > 0


# «Fuera del montaje»: lo de la despensa que ningún plano usa, y quitar, cambiar y añadir planos desde la app.
# board_project: «Llegada» = p0, v, p1; «Cumbre» = p2 (★), p3.

@pytest.fixture
def fuera(board_project, tmp_path):
    """La despensa decidida: lo del montaje dentro, y además p4 y p5 (fotos) y w (un vídeo con guion) sin usar; p6 fuera."""
    from test_timeline_bars import _photo, _video
    from tm.project import load, save

    p = load("t")
    for a in p.assets:
        a.pantry = True
    src = tmp_path / "src"
    extra = [_photo("p4", 30).model_copy(update={"previews": [_jpg(src / "p4.jpg")], "pantry": True}),
             _photo("p5", -5).model_copy(update={"previews": [_jpg(src / "p5.jpg")], "pantry": True}),
             _photo("p6", 40).model_copy(update={"previews": [_jpg(src / "p6.jpg")], "pantry": False}),
             _video("w", 12.0, 50).model_copy(update={
                 "original": _clip(src / "w.mp4", 12), "previews": [_jpg(src / "w.jpg")], "pantry": True,
                 "story": [{"start": 0.0, "end": 2.0, "text": "tiembla", "avoid": True},
                           {"start": 2.0, "end": 6.0, "text": "la cumbre"},
                           {"start": 6.0, "end": 9.0, "text": "el salto", "star": True}]})]
    p.assets += extra
    save(p)
    return p


def test_board_lists_what_the_pantry_has_and_no_shot_uses(fuera, capsys):
    from tm.project import load, save

    b = _board(capsys)
    assert [x["uuid"] for x in b["unused"]] == ["p5", "p4", "w"]  # por hora; p6 no está en la despensa
    p5 = b["unused"][0]
    assert set(p5) == {"uuid", "kind", "thumb", "created", "duration", "what", "window", "original"}
    assert (p5["kind"], p5["thumb"], p5["duration"]) == ("photo", fuera.assets[-3].previews[0], None)
    assert (b["unused"][2]["kind"], b["unused"][2]["duration"]) == ("video", 12.0)
    p = load("t")
    p.edit.items[0].pair_with = "p4"  # la segunda foto de un par también la usa un plano
    save(p)
    assert [x["uuid"] for x in _board(capsys)["unused"]] == ["p5", "w"]


def test_remove_takes_a_shot_out_and_its_item_goes_to_fuera(fuera, capsys):
    from tm.project import load

    rev = load("t").edit_rev
    code, out = _shot(capsys, "1", "--remove")  # la cabeza de «Llegada»: v hereda la cabecera
    assert code == 0 and out["said"] == "Plano 1 (p0) fuera del montaje."
    b = out["board"]
    assert [s["uuid"] for s in b["shots"]] == ["v", "p1", "p2", "p3"]
    assert b["parts"] == [{"title": "Llegada", "first": 1}, {"title": "Cumbre", "first": 3}]
    assert "p0" in [x["uuid"] for x in b["unused"]]
    q = load("t")
    assert q.edit_rev == rev + 1 and [i.uuid for i in q.timeline.items] == ["v", "p1", "p2", "p3"]
    assert json.loads((config.project_dir("t") / "montaje.json").read_text())["rev"] == rev + 1


def test_removing_a_pair_sends_both_photos_to_fuera(fuera, capsys):
    from tm.project import load, save

    p = load("t")
    p.edit.items[2].pair_with = "p4"
    save(p)
    code, out = _shot(capsys, "3", "--remove")
    assert out["said"] == "Plano 3 (p1 y p4) fuera del montaje."
    assert {"p1", "p4"} <= {x["uuid"] for x in out["board"]["unused"]}


def test_a_must_and_the_last_shot_cannot_be_removed(fuera, capsys):
    from conftest import project_file
    from tm.project import load, save

    before = project_file("t").read_bytes()
    code, err = _shot(capsys, "4", "--remove")
    assert code == 2 and "El plano 4 no puede faltar (★): no se puede quitar." in err
    code, err = _shot(capsys, "4", "--replace", "p5")
    assert code == 2 and "El plano 4 no puede faltar (★): no se puede cambiar." in err
    assert project_file("t").read_bytes() == before
    p = load("t")
    p.edit.items[0].pair_with = "p2"  # la ★ como segunda foto de un par
    p.edit.items[3].uuid = "p5"
    save(p)
    code, err = _shot(capsys, "1", "--remove")
    assert code == 2 and "no puede faltar" in err
    p = load("t")
    p.edit.items = p.edit.items[1:2]
    save(p)
    before = project_file("t").read_bytes()
    code, err = _shot(capsys, "1", "--remove")
    assert code == 2 and "Es el único plano del montaje: no se puede quitar." in err
    assert project_file("t").read_bytes() == before


def test_replace_puts_the_new_item_in_the_shots_place_part_and_length(fuera, capsys):
    from tm.project import load, save

    p = load("t")
    p.edit.items[0].pair_with = "p4"
    p.edit.motif_from = "p0"
    save(p)
    code, out = _shot(capsys, "1", "--replace", "w")  # el vídeo: su ventana es el tramo estrella del guion
    assert out["said"] == "Plano 1 cambiado: ahora es w (antes p0 y p4). El motivo pasa al plano nuevo."
    s = out["board"]["shots"][0]
    assert (s["uuid"], s["kind"], s["act"], s["bars"], s["why"]) == ("w", "video", "Llegada", 1, "Cambiado por Albert")
    assert s["src_in"] == pytest.approx(6.0)
    assert {"p0", "p4"} <= {x["uuid"] for x in out["board"]["unused"]}
    q = load("t")
    i = q.edit.items[0]
    assert (i.window, i.pair_with, i.natural_audio, q.edit.motif_from) == ((6.0, 9.0), None, 0.0, "w")


def test_replace_keeps_the_named_length(fuera, capsys):
    """El nuevo se queda la duración del de antes, también lo que es: «Hasta que entra el ritmo» sigue siéndolo."""
    from tm.project import load, save

    p = load("t")
    p.music[0].analysis, p.music[0].window = _intro_song(), (0.0, 30.0)
    save(p)
    assert _shot(capsys, "1", "--intro")[0] == 0
    code, out = _shot(capsys, "1", "--replace", "p5")
    assert code == 0 and out["board"]["shots"][0]["intro"] is True
    assert load("t").edit.items[0].named == "intro"


def test_replace_and_add_refuse_what_is_not_in_the_pantry(fuera, capsys):
    from conftest import project_file

    before = project_file("t").read_bytes()
    for args in (["1", "--replace", "p6"], ["--add", "p6", "--part", "Cumbre"]):
        code, err = _shot(capsys, *args)
        assert code == 2 and "p6 no está en el material del montaje." in err, args
    code, err = _shot(capsys, "1", "--replace", "zz")
    assert code == 2 and "No encuentro zz en este montaje." in err
    assert project_file("t").read_bytes() == before


def test_add_goes_to_the_end_of_a_part_or_where_it_is_dropped(fuera, capsys):
    from tm.project import load

    code, out = _shot(capsys, "--add", "p4", "--part", "Llegada")  # al final de «Llegada», no cabeza de «Cumbre»
    assert out["said"] == "p4 entra como plano 4, en «Llegada»."
    assert _membership(out["board"])[3] == ("p4", "Llegada")
    s = out["board"]["shots"][3]
    assert (s["bars"], s["why"]) == (1, "Añadido por Albert")
    assert "p4" not in [x["uuid"] for x in out["board"]["unused"]]
    code, out = _shot(capsys, "--add", "p5", "--to", "5", "--part", "Cumbre")  # soltado sobre la cabeza de «Cumbre»
    assert out["said"] == "p5 entra como plano 5, en «Cumbre»."
    assert out["board"]["parts"][1] == {"title": "Cumbre", "first": 5}
    code, out = _shot(capsys, "--add", "w", "--to", "8")  # al final del todo; un vídeo: su tramo estrella
    assert out["said"] == "w entra como plano 8, en «Cumbre»."
    assert load("t").edit.items[-1].window == (6.0, 9.0)
    code, err = _shot(capsys, "--add", "p0", "--part", "Nada")
    assert code == 2 and "No hay ninguna parte «Nada»." in err
    code, err = _shot(capsys, "--add", "p0", "--to", "10")
    assert code == 2 and "No hay plano 10: el montaje tiene 8." in err


def test_a_video_without_a_star_gets_its_first_clean_stretch(fuera, capsys):
    from tm.project import load, save

    p = load("t")
    w = next(a for a in p.assets if a.uuid == "w")
    w.story = [b for b in w.story if not b.get("star")]
    save(p)
    _shot(capsys, "--add", "w", "--part", "Cumbre")
    assert load("t").edit.items[-1].window == (2.0, 6.0)


@pytest.fixture
def full(fuera):
    """fuera con la canción justa: 36 + 60 + 4 = 100 tiempos. Lo que entre (Corto, 4 tiempos) se pasa."""
    from tm.project import load, save

    p = load("t")
    p.edit.items += [p.edit.items[0].model_copy(update={"bars": 3, "act": None}) for _ in range(5)] + [
        p.edit.items[0].model_copy(update={"bars": 1, "act": None})]
    save(p)
    return p


def _lengths(board):
    return [(s["uuid"], s["bars"]) for s in board["shots"]]


def test_an_add_that_runs_out_of_song_makes_room_by_shortening_the_longest_farthest_shot(full, capsys):
    """Sin preguntar: baja un paso el plano más largo que se puede tocar; entre iguales, el más lejos del nuevo."""
    code, out = _shot(capsys, "--add", "p4", "--part", "Cumbre")
    assert code == 0
    assert out["said"] == "p4 entra como plano 12, en «Cumbre». Para hacerle sitio: plano 5 a Normal."
    assert _lengths(out["board"]) == [("p0", 1), ("v", 2), ("p1", 2), ("p2", 1), ("p3", 2), *[("p0", 3)] * 5,
                                      ("p0", 1), ("p4", 1)]
    assert sum(s["beats"] for s in out["board"]["shots"]) == 100
    assert out["board"]["overflow_s"] == 0


def test_making_room_never_touches_a_must_the_new_shot_or_a_corto(full, capsys):
    from tm.project import load, save

    p = load("t")
    p.must_haves += [{"text": "el inicio", "uuid": "p0"}, {"text": "el final", "uuid": "p3"}]
    save(p)
    code, out = _shot(capsys, "--add", "p4", "--part", "Cumbre")
    assert code == 0 and out["said"].endswith("Para hacerle sitio: plano 2 a Corto.")  # v (2), lejos del nuevo; p1 también es Normal
    shots = out["board"]["shots"]
    assert [(s["uuid"], s["bars"]) for s in shots[:5]] == [("p0", 1), ("v", 1), ("p1", 2), ("p2", 1), ("p3", 3)]
    assert all(s["bars"] == 3 for s in shots[5:10])


def test_making_room_shortens_what_albert_hasnt_touched_first_even_if_shorter(full, capsys):
    """Lo que la persona ha puesto a mano es lo último que se toca: antes, lo que sigue como lo propuso Claude."""
    for n in (5, 6, 7, 8, 9, 10):
        assert _shot(capsys, str(n), "--bars", "3")[0] == 0
    code, out = _shot(capsys, "--add", "p4", "--part", "Cumbre")
    assert code == 0 and out["said"].endswith("Para hacerle sitio: plano 2 a Corto.")  # Normal, pero sin tocar


def test_making_room_among_what_albert_touched_takes_what_he_touched_longest_ago(full, capsys):
    from tm.project import load, save

    p = load("t")
    p.must_haves += [{"text": x, "uuid": x} for x in ("v", "p1")]
    save(p)
    for n in (10, 9, 8, 7, 6, 5):  # el 10, lo primero que tocó; el 5, lo último
        assert _shot(capsys, str(n), "--bars", "3")[0] == 0
    code, out = _shot(capsys, "--add", "p4", "--part", "Cumbre")
    assert code == 0 and out["said"].endswith("Para hacerle sitio: plano 10 a Normal.")
    items = load("t").edit.items
    assert items[9].touched is None  # lo acortó tm: ya no es una decisión de la persona
    assert items[4].touched > items[5].touched > items[8].touched


def test_making_room_shortens_what_comes_after_the_change_first(full, capsys):
    """Lo primero, lo que va detrás de lo que cambia (o de donde entra lo nuevo): la persona va ajustando de delante
    hacia atrás y lo que ya dejó hecho no se mueve, mientras detrás haya de dónde sacar. Por delante de «lo que no ha
    tocado»: aquí, detrás todo lo tocó ella, y delante el 5 (Largo) sigue como lo propuso Claude."""
    for n in (6, 7, 8, 9, 10):  # el 6, lo primero que tocó
        assert _shot(capsys, str(n), "--bars", "3")[0] == 0
    code, out = _shot(capsys, "--add", "p4", "--to", "6")
    assert code == 0 and out["said"].endswith("Para hacerle sitio: plano 7 a Normal."), out["said"]  # el antiguo 6
    assert _lengths(out["board"])[4] == ("p3", 3)  # el de delante, como estaba
    code, out = _shot(capsys, "--undo-room")
    assert code == 0
    code, out = _shot(capsys, "11", "--bars", "2")  # el último de los que pueden bajar: detrás no hay nada, delante sí
    assert code == 0 and out["said"].endswith(". Para hacerle sitio: plano 5 a Normal."), out["said"]


def test_lengthening_a_shot_makes_room_too(full, capsys):
    from tm.project import load

    code, out = _shot(capsys, "11", "--bars", "2")
    assert code == 0 and out["said"].endswith(". Para hacerle sitio: plano 5 a Normal.")
    assert _lengths(out["board"])[4] == ("p3", 2) and _lengths(out["board"])[10] == ("p0", 2)
    assert sum(s["beats"] for s in out["board"]["shots"]) == 100
    assert load("t").edit.items[10].touched is not None  # lo eligió la persona


def test_ungrouping_makes_room_too(full, capsys):
    assert _shot(capsys, "4", "--group", "right")[0] == 0  # p2 (Corto) + p3 (Largo): el par, Corto
    assert _shot(capsys, "--add", "p4", "--part", "Cumbre")[0] == 0
    assert _shot(capsys, "11", "--bars", "3")[0] == 0  # p4 a Largo: lo que dejó el par
    code, out = _shot(capsys, "4", "--ungroup")  # p3 vuelve en Largo: no cabe sin acortar otros
    assert code == 0 and "Para hacerle sitio: " in out["said"], out
    assert sum(s["beats"] for s in out["board"]["shots"]) == 100
    code, out = _shot(capsys, "--undo-room")
    assert code == 0 and out["said"] == "Deshecho: el plano 4 vuelve a tener dos fotos; los demás, su duración.", out
    assert sum(s["beats"] for s in out["board"]["shots"]) == 100


def test_no_room_when_nothing_can_be_shortened(full, capsys):
    from conftest import project_file
    from tm.project import load, save

    p = load("t")
    p.must_haves += [{"text": x, "uuid": x} for x in ("p0", "p1", "p3", "v")]
    save(p)
    before = project_file("t").read_bytes()
    code, err = _shot(capsys, "--add", "p4", "--part", "Cumbre")
    assert code == 2 and "La canción se acaba" in err
    code, err = _shot(capsys, "11", "--bars", "2")
    assert code == 2 and "La canción se acaba" in err
    assert project_file("t").read_bytes() == before


def test_undo_room_takes_the_shot_out_and_puts_the_lengths_back(full, capsys):
    from tm.project import load

    was = [(i.uuid, i.bars) for i in load("t").edit.items]
    assert _shot(capsys, "--add", "p4", "--part", "Cumbre")[0] == 0
    code, out = _shot(capsys, "--undo-room")
    assert code == 0 and out["said"] == "Deshecho: fuera el plano 12; los demás vuelven a su duración."
    assert [(i.uuid, i.bars) for i in load("t").edit.items] == was
    assert "p4" in [x["uuid"] for x in out["board"]["unused"]]
    code, err = _shot(capsys, "--undo-room")  # ya deshecho
    assert code == 2 and "No hay nada que deshacer" in err


def test_undo_room_after_lengthening_puts_every_length_back_and_who_touched_it(full, capsys):
    from tm.project import load

    assert _shot(capsys, "5", "--bars", "3")[0] == 0
    was = [(i.uuid, i.bars, i.touched) for i in load("t").edit.items]
    assert _shot(capsys, "11", "--bars", "2")[0] == 0
    code, out = _shot(capsys, "--undo-room")
    assert code == 0 and out["said"] == "Deshecho: el plano 11 y los demás vuelven a su duración."
    assert [(i.uuid, i.bars, i.touched) for i in load("t").edit.items] == was


def test_undo_room_refuses_once_the_storyboard_changed(full, capsys):
    from conftest import project_file

    assert _shot(capsys, "--add", "p4", "--part", "Cumbre")[0] == 0
    assert _shot(capsys, "2", "--bars", "1")[0] == 0
    before = project_file("t").read_bytes()
    code, err = _shot(capsys, "--undo-room")
    assert code == 2 and "El storyboard ha cambiado desde entonces: ya no se puede deshacer." in err
    assert project_file("t").read_bytes() == before


# «Muy corto»: medio Corto (`bars` 0.5), solo si Corto son dos compases (canciones rápidas); los montajes de antes, igual.

@pytest.fixture
def fast(board_project):
    """La misma, con una canción de 140 bpm: el compás dura 1,7 s, así que Corto son 2 compases (8 tiempos)."""
    from test_timeline_bars import _analysis
    from tm.project import load, save

    p = load("t")
    p.music[0].analysis = _analysis(bpm=140)
    p.edit.items[1].bars = 1
    save(p)
    return p


def test_muy_corto_is_half_of_corto_on_a_fast_song(fast, capsys):
    from tm.project import load
    from tm.timeline import fixed

    corto = _board(capsys)["shots"][0]
    assert (corto["bars"], corto["beats"]) == (1, 8)
    code, out = _shot(capsys, "1", "--bars", "0.5")
    assert code == 0 and out["said"] == "Plano 1 pasa a Muy corto (4 tiempos)."
    s = out["board"]["shots"][0]
    assert (s["bars"], s["beats"]) == (0.5, 4)
    assert s["seconds"] == pytest.approx(corto["seconds"] / 2, abs=0.02)
    assert out["board"]["shots"][1]["t_in"] == pytest.approx(s["seconds"], abs=0.02)
    assert out["board"]["needs_normalize"] is False
    q = load("t")
    assert q.edit.items[0].bars == 0.5 and fixed(q) and q.timeline.items[0].t_out == pytest.approx(s["seconds"], abs=0.001)
    _, out = _shot(capsys, "1", "--bars", "1")
    assert out["board"]["shots"][0]["beats"] == 8


def test_on_a_slow_song_half_a_corto_is_xxs(board_project, capsys):
    """Con una canción lenta (Corto = un compás), medio Corto es medio compás: Muy muy corto, no Muy corto."""
    code, out = _shot(capsys, "1", "--bars", "0.5")
    assert code == 0 and out["said"] == "Plano 1 pasa a Muy muy corto (2 tiempos)."


def test_a_montage_from_before_reads_the_same(fast, capsys):
    """Los `bars` guardados (1, 2, 3) se leen igual: enteros en el tablero, y un vídeo que no llena ni Corto sigue en
    Corto (como mucho Corto, y nada lo baja solo a Muy corto: eso lo elige la persona)."""
    from tm.project import load, save

    p = load("t")
    p.edit.items[1].window = (1.0, 2.0)
    _wall(p)
    save(p)
    b = _board(capsys)
    assert [s["bars"] for s in b["shots"]] == [1, 1, 2, 1, 3]
    assert all(type(s["bars"]) is int for s in b["shots"])
    assert [s["beats"] for s in b["shots"]] == [8, 8, 16, 8, 24]
    assert [s["bars_exact"] for s in b["shots"]] == [2, 2, 4, 2, 6]  # compases enteros: pasos × 2
    assert b["shots"][1]["max_bars"] == 1
    _, out = _shot(capsys, "5", "--to", "1")  # un cambio que repasa lo que llena cada vídeo (fit_footage)
    assert [s["bars"] for s in out["board"]["shots"]] == [3, 1, 1, 2, 1]
    assert load("t").edit.items[2].bars == 1


def test_a_muy_corto_on_a_slow_song_lasts_half_a_corto(fast, capsys):
    """Si después se elige una canción lenta (Corto = un compás), el Muy corto que había dura medio compás: sigue
    cayendo en un golpe, y el montaje no pide redondear otra vez."""
    from test_timeline_bars import _analysis
    from tm.project import load, save

    _shot(capsys, "1", "--bars", "0.5")
    p = load("t")
    p.music[0].analysis = _analysis(bpm=120)
    save(p)
    b = _board(capsys)
    assert (b["needs_normalize"], b["shots"][0]["bars"], b["shots"][0]["beats"]) == (False, 0.5, 2)
    assert b["shots"][0]["seconds"] == pytest.approx(1.0)


# Mover el tramo de un vídeo («slip»): misma duración y velocidad, otro sitio del clip.

def _free_clip():
    """El vídeo `v` (6 s) sin guion: todo el clip se puede usar. Plano 2 = v en Normal (4 s), de 1 a 5."""
    from tm.project import load, save

    p = load("t")
    p.assets[4].story = []
    save(p)


def test_window_start_slides_the_window_keeping_its_length(board_project, capsys):
    from tm.project import load

    _free_clip()
    before = _board(capsys)["shots"][1]
    assert (before["src_in"], before["src_out"]) == (1.0, 5.0)
    code, out = _shot(capsys, "2", "--window-start", "2")
    assert code == 0 and out["said"] == "Plano 2 (v) usa ahora de 2 a 6 s del vídeo."
    s = out["board"]["shots"][1]
    assert (s["src_in"], s["src_out"], s["bars"], s["speed"]) == (2.0, 6.0, 2, 1.0)
    assert s["seconds"] == pytest.approx(before["seconds"]) and Path(s["thumb"]).name == "v_2.30.jpg"
    assert load("t").edit.items[1].window == (2.0, 6.0)
    _, out = _shot(capsys, "2", "--window-start", "0")
    assert (out["board"]["shots"][1]["src_in"], out["board"]["shots"][1]["src_out"]) == (0.0, 4.0)


def test_window_start_refuses_what_does_not_fit_in_the_clip_or_a_photo(board_project, capsys):
    from conftest import project_file

    _free_clip()
    before = project_file("t").read_bytes()
    code, err = _shot(capsys, "2", "--window-start", "2.5")
    assert code == 2 and "El tramo de 4 s no cabe si empieza en el 2,5: el vídeo dura 6 s." in err
    code, err = _shot(capsys, "2", "--window-start", "-0.5")
    assert code == 2 and "no cabe si empieza en el -0,5" in err
    code, err = _shot(capsys, "1", "--window-start", "1")
    assert code == 2 and "El plano 1 es una foto: no tiene tramo que mover." in err
    assert project_file("t").read_bytes() == before


def test_window_start_keeps_a_slow_shot_slow_and_moves_its_ramp(board_project, capsys):
    from tm.project import load, save

    _free_clip()
    p = load("t")
    p.edit.items[1].speed, p.edit.items[1].window = 0.5, (0.0, 2.0)  # Normal = 4 s de pantalla, 2 s de clip
    p.edit.items[3] = p.edit.items[1].model_copy(update={"speed": 1.0, "window": (0.0, 3.0),
                                                          "ramp": {"until": 1.0, "speed": 2.0}, "act": "Cumbre"})
    save(p)
    _, out = _shot(capsys, "2", "--window-start", "3")
    s = out["board"]["shots"][1]
    assert (s["speed"], s["src_in"], s["src_out"]) == (0.5, 3.0, 5.0)
    old = out["board"]["shots"][3]
    _, out = _shot(capsys, "4", "--window-start", str(old["src_in"] + 1))
    q = load("t").edit.items[3]
    assert q.ramp == {"until": 2.0, "speed": 2.0} and q.speed == 1.0
    s = out["board"]["shots"][3]
    assert s["src_out"] - s["src_in"] == pytest.approx(old["src_out"] - old["src_in"], abs=0.01)



# «Otro»: cualquier número entero de compases. `bars` sigue en pasos (× unidad): los nombres son k × unidad.

def test_any_whole_number_of_bars(board_project, capsys):
    from tm.project import load

    b = _board(capsys)
    assert [s["bars_exact"] for s in b["shots"]] == [1, 2, 2, 1, 3]  # Corto = un compás: los pasos de siempre
    code, out = _shot(capsys, "5", "--bars-exact", "5")
    assert code == 0 and out["said"] == "Plano 5 pasa a 5 compases (20 tiempos)."
    s = out["board"]["shots"][4]
    assert (s["bars"], s["bars_exact"], s["beats"]) == (5, 5, 20)
    assert s["seconds"] == pytest.approx(10.0) and out["board"]["needs_normalize"] is False
    assert load("t").edit.items[4].bars == 5
    _, out = _shot(capsys, "5", "--bars-exact", "3")
    assert out["said"] == "Plano 5 pasa a Largo (12 tiempos)."


def test_whole_bars_on_a_fast_song_are_half_steps(fast, capsys):
    from tm.project import load

    code, out = _shot(capsys, "1", "--bars-exact", "3")
    assert code == 0 and out["said"] == "Plano 1 pasa a 3 compases (12 tiempos)."
    s = out["board"]["shots"][0]
    assert (s["bars"], s["bars_exact"], s["beats"]) == (1.5, 3, 12)
    assert load("t").edit.items[0].bars == 1.5
    _, out = _shot(capsys, "1", "--bars-exact", "1")
    assert out["said"] == "Plano 1 pasa a Muy corto (4 tiempos)." and out["board"]["shots"][0]["bars"] == 0.5
    _, out = _shot(capsys, "1", "--bars-exact", "4")
    assert out["said"] == "Plano 1 pasa a Normal (16 tiempos)." and out["board"]["shots"][0]["bars"] == 2


def test_the_stepper_goes_from_one_bar_to_what_the_clip_and_the_song_give(board_project, capsys):
    from conftest import project_file

    b = _board(capsys)
    # el vídeo (4 s limpios, frenado hasta ×0,8: 5 s) da para 2 compases de 2 s; una foto, para lo que queda de canción:
    # 50 s desde el compás del 10 son 100 tiempos, el montaje usa 36: le caben 16 compases más que sus 3, y 2 más
    # haciendo sitio (v y p1, de Normal a Corto)
    assert (b["shots"][1]["max_exact"], b["shots"][4]["max_exact"]) == (2, 21)
    before = project_file("t").read_bytes()
    code, err = _shot(capsys, "2", "--bars-exact", "3")  # 3 compases es Largo: la frase de siempre
    assert code == 2 and "El vídeo del plano 2 solo da para 4,0 s: como mucho Normal." in err
    code, err = _shot(capsys, "2", "--bars-exact", "4")
    assert code == 2 and "El vídeo del plano 2 solo da para 4,0 s: como mucho 2 compases." in err
    code, err = _shot(capsys, "5", "--bars-exact", "0")
    assert code == 2 and "Un plano dura al menos un compás." in err
    code, err = _shot(capsys, "5", "--bars-exact", "22")
    assert code == 2 and "La canción se acaba 6 s antes que el montaje" in err
    assert project_file("t").read_bytes() == before
    code, out = _shot(capsys, "5", "--bars-exact", "21")
    assert code == 0 and out["said"].endswith("Para hacerle sitio: plano 2 a Corto, plano 3 a Corto.")


def test_a_whole_bar_length_the_clip_no_longer_fills_goes_down_by_itself(fast, capsys):
    from tm.project import load, save

    _free_clip()  # el vídeo entero (6 s, frenado: 7,5 s) llena 3 compases de 1,7 s
    assert _shot(capsys, "2", "--bars-exact", "3")[0] == 0
    p = load("t")
    p.assets[4].story = [{"start": 0.0, "end": 1.0, "text": "no", "avoid": True}, {"start": 1.0, "end": 5.0, "text": "bien"},
                         {"start": 5.0, "end": 6.0, "text": "no", "avoid": True}]  # 4 s limpios, frenados 5 s
    save(p)
    _, out = _shot(capsys, "1", "--bars", "2")  # un cambio que repasa lo que llena cada vídeo
    assert out["board"]["shots"][1]["bars"] == 1
    assert "El plano 2 pasa a Corto: tras el cambio de duración de otro plano, el vídeo no da para 3 compases." in \
        out["board"]["warnings"]


def _intro_song():
    """120 bpm en 4/4 (compás de 2 s), pero sin pulso hasta el 13,6: solo un golpe suelto al empezar y dos tiempos
    perdidos (lo que detecta el análisis en una intro sin ritmo)."""
    import numpy as np
    from test_timeline_bars import _analysis

    a = _analysis()
    beats = np.arange(13.6, 60, 0.5)
    return a.model_copy(update={"beats": [0.0, 4.1, 9.3, *beats.tolist()], "downbeats": [0.0, *beats[::4].tolist()]})


def test_a_beatless_intro_suggests_the_bars_until_the_beat_comes_in(board_project, capsys):
    from tm.project import load, save

    assert _board(capsys)["intro"] is None  # canción con pulso desde el principio
    p = load("t")
    p.music[0].analysis, p.music[0].window = _intro_song(), (0.0, 30.0)
    save(p)
    b = _board(capsys)
    intro, start = b["intro"], b["song"]["offset"]  # el montaje empieza en un compás de la rejilla (el pulso, hacia atrás)
    assert intro["seconds"] == pytest.approx(13.6 - start, abs=0.01)
    # lo que importa: con esos compases el primer plano acaba justo cuando entra el ritmo, el primer compás del 13,6
    code, out = _shot(capsys, "1", "--bars-exact", str(intro["bars"]))
    assert code == 0
    assert start + out["board"]["shots"][0]["t_out"] == pytest.approx(13.6, abs=1 / 30)
    p = load("t")
    p.music[0].window = (20.0, 50.0)  # el montaje empieza ya con el ritmo
    save(p)
    assert _board(capsys)["intro"] is None



def test_hasta_que_entra_el_ritmo_is_a_choice_not_a_matching_length(board_project, capsys):
    """«Hasta que entra el ritmo» se elige con --intro y se guarda; el mismo largo puesto a mano es solo su número de
    compases. Lo pierde si se cambia el largo o la canción."""
    from tm.project import load, save

    p = load("t")
    p.music[0].analysis, p.music[0].window = _intro_song(), (0.0, 30.0)
    save(p)
    k = _board(capsys)["intro"]["bars"]
    code, out = _shot(capsys, "1", "--bars-exact", str(k))
    assert code == 0 and out["board"]["shots"][0]["intro"] is False
    code, out = _shot(capsys, "1", "--intro")
    assert code == 0 and out["said"] == f"Plano 1 dura hasta que entra el ritmo ({k} compases)."
    first = out["board"]["shots"][0]
    assert first["intro"] is True and first["bars_exact"] == k
    assert [s["intro"] for s in out["board"]["shots"][1:]] == [False] * (len(out["board"]["shots"]) - 1)
    code, err = _shot(capsys, "2", "--intro")
    assert code == 2 and "Solo el plano 1" in err
    assert _shot(capsys, "1", "--bars", "1")[1]["board"]["shots"][0]["intro"] is False
    assert _shot(capsys, "1", "--intro")[0] == 0
    p = load("t")
    p.music[0].window = (20.0, 50.0)  # el montaje empieza ya con el ritmo: ya no hay intro
    save(p)
    assert _board(capsys)["shots"][0]["intro"] is False


# La ★: la persona se la quita a un plano desde el storyboard, y entonces se puede quitar o cambiar como los demás.

def test_unmust_takes_the_star_off_and_claude_does_not_bring_it_back(board_project, capsys):
    from conftest import project_file
    from tm.project import load

    code, err = _shot(capsys, "4", "--remove")
    assert code == 2 and "no puede faltar" in err
    rev = load("t").edit_rev
    code, out = _shot(capsys, "4", "--unmust", "--expect", "p2")
    assert code == 0 and out["said"] == "Plano 4 (p2) ya no es imprescindible: «la cumbre»."
    assert [s["must"] for s in out["board"]["shots"]] == [False] * 5
    p = load("t")
    # como «Quitar» en Imprescindibles: fuera de la lista, y un guardado de Claude no lo devuelve
    assert (p.must_haves, p.musts_removed, p.edit_rev) == ([], ["la cumbre"], rev + 1)
    assert _shot(capsys, "4", "--remove")[0] == 0
    before = project_file("t").read_bytes()
    code, err = _shot(capsys, "1", "--unmust")
    assert code == 2 and "El plano 1 no es imprescindible." in err
    assert project_file("t").read_bytes() == before


def test_unmust_on_a_pair_takes_off_the_star_of_either_photo(board_project, capsys):
    from tm.project import load, save

    p = load("t")
    p.edit.items[3].pair_with = "p3"
    p.edit.items.pop(4)
    p.must_haves = [{"text": "la cumbre", "uuid": "p2"}, {"text": "arriba", "uuid": "p3"}, {"text": "el río"}]
    save(p)
    code, out = _shot(capsys, "4", "--unmust")
    assert code == 0 and out["said"] == "Plano 4 (p2 y p3) ya no es imprescindible: «la cumbre» y «arriba»."
    assert load("t").must_haves == [{"text": "el río"}]


# El sonido del propio clip: quitarlo y volver a ponerlo, al volumen que tenía.

def test_sound_off_keeps_the_level_and_on_brings_it_back(board_project, capsys):
    from tm.project import load, save

    p = load("t")
    p.edit.items[1].natural_audio = 0.6
    save(p)
    b = _board(capsys)
    assert (b["shots"][1]["natural_audio"], b["shots"][0]["natural_audio"]) == (0.6, None)
    rev = load("t").edit_rev
    code, out = _shot(capsys, "2", "--sound", "off")
    assert code == 0 and out["said"] == "Plano 2 (v) sin su sonido: solo la música."
    assert out["board"]["shots"][1]["natural_audio"] == 0
    q = load("t")
    assert (q.edit.items[1].natural_audio, q.edit.items[1].natural_audio_was, q.edit_rev) == (0, 0.6, rev + 1)
    _, out = _shot(capsys, "2", "--sound", "on")
    assert out["said"] == "Plano 2 (v) con su sonido (al 60 %): la música baja por debajo."
    assert out["board"]["shots"][1]["natural_audio"] == 0.6 and load("t").edit.items[1].natural_audio == 0.6


def test_sound_on_with_no_level_before_is_80_and_a_photo_has_none(board_project, capsys):
    from conftest import project_file
    from tm.project import load

    _, out = _shot(capsys, "2", "--sound", "on")
    assert "(al 80 %)" in out["said"] and load("t").edit.items[1].natural_audio == 0.8
    before = project_file("t").read_bytes()
    code, err = _shot(capsys, "1", "--sound", "on")
    assert code == 2 and "El plano 1 es una foto: no tiene sonido." in err
    assert project_file("t").read_bytes() == before


def test_a_clip_with_its_sound_is_not_slowed_so_it_may_go_down(board_project, capsys):
    """Con su sonido un vídeo va a su velocidad (frenado, la voz sonaría rara): si frenado llenaba Normal y sin
    frenar no, baja a Corto y lo avisa."""
    from tm.project import load, save

    p = load("t")
    p.assets[4].story = [{"start": 0.0, "end": 1.0, "text": "no", "avoid": True}, {"start": 1.0, "end": 4.4, "text": "bien"},
                         {"start": 4.4, "end": 6.0, "text": "no", "avoid": True}]
    p.edit.items[1].window = (1.0, 4.4)  # 3,4 s: frenado a ×0,8 da 4,25 s, Normal son 4
    save(p)
    assert _board(capsys)["shots"][1]["bars"] == 2
    _, out = _shot(capsys, "2", "--sound", "on")
    assert out["board"]["shots"][1]["bars"] == 1
    assert "El plano 2 pasa a Corto: con su sonido no se frena, el vídeo no da para Normal." in out["board"]["warnings"]


# «Que dure lo que la canción»: el objetivo pasa a lo que dura la canción desde donde empieza el montaje.

def _fit(capsys, *extra):
    capsys.readouterr()
    code = _cli("music", "fit", "t", *extra, "--json")
    out = capsys.readouterr()
    return code, (json.loads(out.out) if code == 0 else out.err)


def test_the_board_says_how_long_the_whole_song_lasts(board_project, capsys):
    # desde el compás del 10 hasta el final: el último golpe es el 59,5 y la canción acaba medio tiempo después, en el
    # 60 (el render llega hasta ahí: la rejilla acaba en el final del fichero si cae a un tiempo del último golpe)
    assert _board(capsys)["song_fit"] == {"song_s": 50.0, "bar_s": 2.0, "was": None}


def test_fit_sets_the_target_to_the_song_and_undo_brings_it_back(board_project, capsys):
    from tm.project import load

    rev = load("t").edit_rev
    code, out = _fit(capsys)
    assert code == 0
    assert out["said"] == ("El objetivo pasa a 0:50, lo que dura la canción entera desde donde empieza el montaje "
                           "(antes 0:30): faltan 32 s de planos.")
    assert (out["board"]["target_s"], out["board"]["song_fit"]["was"]) == (50.0, 30.0)
    p = load("t")
    assert (p.target_seconds, p.music[0].window, p.edit_rev) == (50.0, (10.0, 60.0), rev + 1)
    assert p.song_fit == {"music_id": "m", "target_was": 30.0, "window_was": [10.0, 40.0]}
    _, out = _fit(capsys)  # otra vez: el de antes sigue siendo el primero
    assert load("t").song_fit["target_was"] == 30.0
    code, out = _fit(capsys, "--undo")
    assert code == 0 and out["said"] == "El objetivo vuelve a 0:30; la canción, al tramo de antes."
    p = load("t")
    assert (p.target_seconds, p.music[0].window, getattr(p, "song_fit", None)) == (30.0, (10.0, 40.0), None)
    assert out["board"]["song_fit"]["was"] is None
    code, err = _fit(capsys, "--undo")
    assert code == 2 and "No hay ningún ajuste a la canción que deshacer." in err


def test_fit_says_what_to_cut_when_the_montage_is_longer(board_project, capsys):
    from tm.project import load, save

    p = load("t")
    p.music[0].window = (40.0, 60.0)  # quedan 20 s de canción
    p.edit.items[4].bars = 1  # 14 s
    save(p)
    _, out = _fit(capsys)
    assert out["said"].endswith("faltan 6 s de planos.")
    p = load("t")
    p.edit.items[4].bars = 3
    p.edit.items[0].bars = 3  # 22 s: se pasa 2 s
    save(p)
    _, out = _fit(capsys)
    assert out["said"].endswith("sobran 2 s de planos.")


def test_fit_without_a_song_is_refused(board_project, capsys):
    from conftest import project_file
    from tm.project import load, save

    p = load("t")
    p.music[0].status = "proposed"
    save(p)
    before = project_file("t").read_bytes()
    code, err = _fit(capsys)
    assert code == 2 and "Falta elegir la canción: sin ella no hay a qué ajustar." in err
    assert project_file("t").read_bytes() == before


def test_in_an_old_selection_a_removed_shot_goes_to_fuera_and_comes_back(board_project, capsys):
    """Un montaje de antes (nada tiene la despensa decidida): quitar un plano lo deja en «Fuera», como en uno nuevo,
    y se puede volver a meter. Lo que usa el montaje pasa a la despensa antes del primer cambio (`pantry._settle`)."""
    from tm.pantry import _legacy
    from tm.project import load

    assert _legacy(load("t")) and _board(capsys)["unused"] == []
    code, out = _shot(capsys, "1", "--remove")
    assert code == 0 and [x["uuid"] for x in out["board"]["unused"]] == ["p0"]
    code, out = _shot(capsys, "--add", "p0", "--to", "1")
    assert code == 0 and out["board"]["shots"][0]["uuid"] == "p0" and out["board"]["unused"] == []
    p = load("t")
    assert all(a.pantry is True for a in p.assets if a.uuid in {"p0", "p1", "p2", "p3", "v"})


def _second_song():
    from tm.project import load, save

    p = load("t")
    p.music.append(p.music[0].model_copy(update={"id": "m2", "title": "otra", "window": (4.0, 34.0),
                                                  "status": "proposed"}))
    save(p)


def test_a_fit_is_forgotten_when_the_song_changes_and_the_target_stays(board_project, capsys):
    from tm.project import load

    _second_song()
    _fit(capsys)
    assert _cli("music", "choose", "t", "m2") == 0
    p = load("t")
    assert p.target_seconds == 50.0 and getattr(p, "song_fit", None) is None  # el objetivo de entonces, sin el ajuste
    assert [m.window for m in p.music] == [(10.0, 60.0), (4.0, 34.0)]
    b = _board(capsys)
    assert b["song_fit"]["was"] is None and b["target_s"] == 50.0  # nada de «Ajustado» con la otra canción
    code, err = _fit(capsys, "--undo")
    assert code == 2 and "No hay ningún ajuste a la canción que deshacer." in err
    assert [m.window for m in load("t").music] == [(10.0, 60.0), (4.0, 34.0)]  # el tramo de la nueva, intacto


def test_a_fit_only_counts_while_its_song_is_chosen(board_project, capsys):
    from tm.project import load, save

    _second_song()
    _fit(capsys)
    p = load("t")  # otra canción elegida por otro camino, con el ajuste aún guardado
    p.music[0].status, p.music[1].status = "rejected", "chosen"
    save(p)
    assert _board(capsys)["song_fit"]["was"] is None
    code, _ = _fit(capsys, "--undo")
    assert code == 2 and load("t").music[1].window == (4.0, 34.0)


def test_a_new_target_forgets_the_fit(board_project, capsys):
    from tm.project import load

    _fit(capsys)
    assert _cli("set", "t", "--seconds", "45") == 0
    p = load("t")
    assert p.target_seconds == 45 and getattr(p, "song_fit", None) is None
    assert _board(capsys)["song_fit"]["was"] is None


def test_undo_brings_back_a_hand_set_window_exactly(board_project, capsys):
    from tm.project import load, save

    p = load("t")
    p.music[0].window = (12.5, 33.0)  # elegido a mano, sin caer en compás
    save(p)
    _fit(capsys)
    _fit(capsys, "--undo")
    assert load("t").music[0].window == (12.5, 33.0)


# La app dice qué plano ve en el número que manda (`--expect`): si Claude ha guardado otro storyboard entretanto, no se
# toca otro plano.

STALE = "El storyboard ha cambiado: vuelve a mirarlo."


@pytest.mark.parametrize("args", [["2", "--remove"], ["2", "--replace", "p5"], ["2", "--bars", "1"],
                                  ["2", "--bars-exact", "1"], ["2", "--window-start", "1"], ["2", "--sound", "on"],
                                  ["2", "--to", "4"], ["--add", "p5", "--to", "2"]])
def test_a_stale_shot_number_changes_nothing(fuera, capsys, args):
    from conftest import project_file

    before = project_file("t").read_bytes()
    code, err = _shot(capsys, *args, "--expect", "p1")  # en el 2 está el vídeo v, no p1
    assert code == 2 and STALE in err
    assert project_file("t").read_bytes() == before


def test_the_shot_the_page_sees_is_changed(fuera, capsys):
    assert _shot(capsys, "2", "--sound", "on", "--expect", "v")[0] == 0
    assert _shot(capsys, "--add", "p5", "--to", "2", "--expect", "v")[0] == 0  # entra antes del que está en el 2
    n = len(_board(capsys)["shots"])
    last = _board(capsys)["shots"][-1]["uuid"]
    assert _shot(capsys, "--add", "w", "--to", str(n + 1), "--expect", "p1")[0] == 2  # al final: se mira el último
    assert _shot(capsys, "--add", "w", "--to", str(n + 1), "--expect", last)[0] == 0


def test_a_pair_is_expected_with_both_photos(fuera, capsys):
    from tm.project import load, save

    p = load("t")
    p.edit.items[0].pair_with = "p4"
    save(p)
    assert _shot(capsys, "1", "--bars", "2", "--expect", "p0")[0] == 2
    assert _shot(capsys, "1", "--bars", "2", "--expect", "p0+p4")[0] == 0


# «XXS», Muy muy corto: medio compás (2 tiempos en 4/4), en pasos de Corto: 0,25 si Corto son dos compases, 0,5 si es
# uno. Solo si medio compás dura al menos 0,8 s y el compás tiene mitad. El corte cae en el tiempo 3, un golpe real.

def _on_a_beat(capsys, t):
    """`t` (del montaje) cae en un tiempo de la canción: (cuál desde el inicio del montaje, distancia)."""
    from tm.project import load

    b = _board(capsys)
    beats = [x - b["song"]["offset"] for x in load("t").music[0].analysis.beats]
    j = min(range(len(beats)), key=lambda i: abs(beats[i] - t))
    return j - beats.index(min((x for x in beats if x >= -1e-6), key=abs)), abs(beats[j] - t)


def test_xxs_is_half_a_bar_on_a_fast_song_and_cuts_on_beat_3(fast, capsys):
    from tm.project import load
    from tm.timeline import fixed

    b = _board(capsys)
    assert b["xxs"]["bars"] == 0.25 and b["xxs"]["block"] is None
    assert b["xxs"]["seconds"] == pytest.approx(2 * 60 / 140, abs=0.01)
    code, out = _shot(capsys, "2", "--bars", "0.25")
    assert code == 0 and out["said"] == "Plano 2 pasa a Muy muy corto (2 tiempos)."
    s = out["board"]["shots"][1]
    assert (s["bars"], s["beats"], s["bars_exact"]) == (0.25, 2, None)
    assert fixed(load("t")) and out["board"]["needs_normalize"] is False
    j, off = _on_a_beat(capsys, s["t_out"])  # tras un Corto (2 compases): el tiempo 10, el 3 de su compás
    assert (j, j % 4) == (10, 2) and off < 1e-3
    assert out["board"]["shots"][2]["t_in"] == pytest.approx(s["t_out"])


def test_xxs_on_a_slow_song_and_on_an_uneven_grid_cuts_on_a_real_beat(board_project, capsys):
    from tm.project import load, save

    p = load("t")  # tiempos irregulares: el corte va al golpe de verdad, no a medio compás a ojo
    a = p.music[0].analysis
    a.beats = [x + (0.06 if k % 4 == 2 else 0.0) for k, x in enumerate(a.beats)]
    save(p)
    assert _board(capsys)["xxs"] == {"bars": 0.5, "seconds": pytest.approx(1.0, abs=0.05), "block": None}
    code, out = _shot(capsys, "1", "--bars", "0.5")
    assert code == 0
    j, off = _on_a_beat(capsys, out["board"]["shots"][0]["t_out"])
    assert (j, off) == (2, pytest.approx(0, abs=1e-3))


def test_xxs_needs_half_a_bar_of_at_least_0_8_s(board_project, capsys):
    from conftest import project_file
    from test_timeline_bars import _analysis
    from tm.project import load, save

    p = load("t")
    p.music[0].analysis = _analysis(bpm=150)  # medio compás: 0,8 s justos
    save(p)
    assert _board(capsys)["xxs"]["block"] is None
    p = load("t")
    p.music[0].analysis = _analysis(bpm=160)  # 0,75 s: demasiado rápido para verlo en la tele
    save(p)
    xxs = _board(capsys)["xxs"]
    assert xxs["bars"] == 0.25 and "demasiado rápido para verlo en la tele" in xxs["block"]
    before = project_file("t").read_bytes()
    code, err = _shot(capsys, "1", "--bars", "0.25")
    assert code == 2 and xxs["block"] in err
    assert project_file("t").read_bytes() == before


def test_xxs_needs_a_bar_with_a_middle_and_a_quarter_bar_is_refused(board_project, capsys):
    from conftest import project_file
    from test_timeline_bars import _analysis
    from tm.project import load, save

    before = project_file("t").read_bytes()
    code, err = _shot(capsys, "1", "--bars", "0.25")  # canción lenta: 0,25 sería un cuarto de compás
    assert code == 2 and "un cuarto de compás" in err
    assert project_file("t").read_bytes() == before
    p = load("t")
    p.music[0].analysis = _analysis(bpm=80, bpb=3)  # compás de 2,25 s: Corto es uno
    save(p)
    assert "no tiene mitad" in _board(capsys)["xxs"]["block"]
    assert _shot(capsys, "1", "--bars", "0.5")[0] == 2


@pytest.mark.parametrize("bpm, bars, cuts", [
    (120, [1, 2, 3, 7, 1], [(0.0, 2.0), (2.0, 6.0), (6.0, 12.0), (12.0, 26.0), (26.0, 28.0)]),
    (140, [0.5, 1, 2, 3.5, 3], [(0.0, 1.7143), (1.7143, 5.1429), (5.1429, 12.0), (12.0, 24.0), (24.0, 34.2857)]),
])
def test_old_step_values_cut_where_they_did_before_xxs(bpm, bars, cuts):
    """Los valores de antes (Muy corto, Corto, Normal, Largo y «Otro») cortan donde cortaban (medido antes de XXS)."""
    from test_timeline_bars import _analysis, _photo, _project
    from tm import timeline
    from tm.project import EditItem
    from tm.render import style_for

    items = [EditItem(uuid=f"p{i}", bars=b) for i, b in enumerate(bars)]
    p = _project(items, [_photo(f"p{i}", i) for i in range(len(bars))], analysis=_analysis(bpm=bpm), lengths="steps")
    assert timeline.fixed(p)
    tl = timeline.build(p, style_for(p))
    assert [(round(i.t_in, 4), round(i.t_out, 4)) for i in tl.items] == cuts


# Un XXS se guarda en pasos de Corto (0,25 si Corto son dos compases, 0,5 si es uno): al cambiar de canción se pasa al
# XXS de la nueva, para que siga siendo medio compás; si la nueva no lo tiene, a Muy corto o Corto, y se dice.

def _xxs_songs(bars, **songs):
    """Planos de foto con `bars`; la canción elegida «m» y las otras de `songs` (id → (bpm, bpb))."""
    from test_timeline_bars import _analysis, _photo, _project
    from tm.project import EditItem, MusicCandidate, save

    bpm, bpb = songs.pop("m")
    items = [EditItem(uuid=f"p{i}", bars=b) for i, b in enumerate(bars)]
    p = _project(items, [_photo(f"p{i}", i) for i in range(len(bars))], analysis=_analysis(bpm=bpm, bpb=bpb),
                 lengths="steps")
    for id, (bpm, bpb) in songs.items():
        p.music.append(MusicCandidate(id=id, title=id, url="u", reason="r", analysis=_analysis(bpm=bpm, bpb=bpb),
                                      window=(10.0, 40.0)))
    save(p)


def test_an_xxs_stays_half_a_bar_from_a_fast_song_to_a_slow_one_and_back(tmp_tm_home, capsys):
    from tm.project import load

    _xxs_songs([1, 0.25, 1], m=(140, 4), slow=(90, 4))
    rev = load("t").edit_rev
    assert _cli("music", "choose", "t", "slow") == 0
    assert "pasa a" not in capsys.readouterr().out  # sigue siendo XXS: no hay nada que decir
    q = load("t")
    assert [i.bars for i in q.edit.items] == [1, 0.5, 1] and q.edit_rev == rev + 1
    b = _board(capsys)
    assert (b["unit"], b["shots"][1]["beats"], b["xxs"]["bars"]) == (1, 2, 0.5)
    assert _cli("music", "choose", "t", "m") == 0
    assert [i.bars for i in load("t").edit.items] == [1, 0.25, 1]
    b = _board(capsys)
    assert (b["unit"], b["shots"][1]["beats"]) == (2, 2)


def test_an_xxs_the_new_song_has_not_becomes_xs_or_corto_and_says_so(tmp_tm_home, capsys):
    from tm.project import load

    _xxs_songs([1, 0.25, 1], m=(140, 4), rapid=(170, 4), waltz=(90, 3))
    assert _cli("music", "choose", "t", "rapid") == 0  # medio compás: 0,7 s, demasiado rápido
    out = capsys.readouterr().out
    assert "El plano 2 pasa a Muy corto: con la canción nueva no hay Muy muy corto." in out
    assert [i.bars for i in load("t").edit.items] == [1, 0.5, 1]
    assert "El plano 2 pasa a Muy corto: con la canción nueva no hay Muy muy corto." in _board(capsys)["warnings"]
    assert _cli("music", "choose", "t", "m") == 0  # vuelve la canción que lo tenía: vuelve a ser XXS
    assert [i.bars for i in load("t").edit.items] == [1, 0.25, 1]
    _xxs_songs([1, 0.5, 1], m=(120, 4), waltz=(90, 3))  # XXS en una lenta (0,5); un compás de 3 no tiene mitad
    capsys.readouterr()
    assert _cli("music", "choose", "t", "waltz") == 0
    assert "El plano 2 pasa a Corto: con la canción nueva no hay Muy muy corto." in capsys.readouterr().out
    assert [i.bars for i in load("t").edit.items] == [1, 1, 1]


def _round_trip(capsys, songs):
    """Cambia de canción por `songs` en orden; los pasos del plano 2 tras cada cambio y lo que dijo cada uno."""
    from tm.project import load

    out = []
    for song in songs:
        assert _cli("music", "choose", "t", song) == 0
        out.append((load("t").edit.items[1].bars, capsys.readouterr().out))
    return out


def test_an_xs_stays_xs_from_a_fast_song_to_a_slow_one_and_back(tmp_tm_home, capsys):
    """Un Muy corto (un compás en una rápida) no se queda en medio paso en una lenta, que ahí sería un XXS: pasa a
    Corto, que es un compás, y se dice; de vuelta en una rápida vuelve a ser Muy corto, y en la lenta otra vez Corto."""
    _xxs_songs([1, 0.5, 1], m=(140, 4), slow=(90, 4))
    capsys.readouterr()
    (slow, said), (back, quiet), (again, said2) = _round_trip(capsys, ["slow", "m", "slow"])
    assert slow == 1 and "El plano 2 pasa a Corto: con la canción nueva no hay Muy corto." in said
    assert back == 0.5 and "pasa a" not in quiet
    assert again == 1 and "El plano 2 pasa a Corto" in said2
    assert _board(capsys)["shots"][1]["beats"] == 4  # un compás en la lenta, como en la rápida


def test_an_xs_from_a_slow_song_and_an_xxs_both_ways_come_back_as_they_were(tmp_tm_home, capsys):
    _xxs_songs([1, 0.5, 1], m=(140, 4), slow=(90, 4))  # 90 → 140 → 90 con el Muy corto de una rápida
    capsys.readouterr()
    _round_trip(capsys, ["slow"])
    assert [b for b, _ in _round_trip(capsys, ["m", "slow", "m"])] == [0.5, 1, 0.5]
    _xxs_songs([1, 0.5, 1], m=(90, 4), fast=(140, 4))  # un XXS en la lenta (0,5) → rápida (0,25) → lenta
    capsys.readouterr()
    assert [b for b, _ in _round_trip(capsys, ["fast", "m", "fast", "m"])] == [0.25, 0.5, 0.25, 0.5]


def test_a_corto_chosen_on_the_slow_song_stays_corto(tmp_tm_home, capsys):
    """Si la persona elige Corto en la lenta, ya no es el Muy corto de antes: de vuelta en la rápida sigue Corto."""
    _xxs_songs([1, 0.5, 1], m=(140, 4), slow=(90, 4))
    capsys.readouterr()
    _round_trip(capsys, ["slow"])
    assert _shot(capsys, "2", "--bars", "1")[0] == 0
    assert [b for b, _ in _round_trip(capsys, ["m"])] == [1]


def test_a_slow_xxs_on_a_fast_song_without_xxs_says_it_becomes_muy_corto(tmp_tm_home, capsys):
    """En la lenta un XXS son 0,5 pasos; en una rápida sin XXS pasa a Muy corto, que también son 0,5 pasos pero un
    compás entero: los pasos no cambian, el plano sí, y se dice. Volver lo devuelve."""
    from tm.project import load

    _xxs_songs([1, 0.5, 1], m=(90, 4), rapid=(170, 4))
    capsys.readouterr()
    [(bars, said)] = _round_trip(capsys, ["rapid"])
    assert (bars, load("t").edit.items[1].named) == (0.5, "xxs")
    assert "El plano 2 pasa a Muy corto: con la canción nueva no hay Muy muy corto." in said
    assert _board(capsys)["shots"][1]["beats"] == 4
    assert [b for b, _ in _round_trip(capsys, ["m"])] == [0.5]


# «Añadir» sin --to ni --part: entra donde le toca por la hora de captura, detrás del último plano de antes, sin pasar
# por delante del gancho (el 1) ni por detrás del cierre (el último); y se queda la parte de ese vecino.

@pytest.fixture
def dated(fuera):
    """board_project en orden de captura: p0 0', v 10', p1 20' («Llegada»), p2 30', p3 40' («Cumbre»)."""
    from datetime import timedelta

    from test_timeline_bars import T0
    from tm.project import load, save

    p = load("t")
    at = {"p0": 0, "v": 10, "p1": 20, "p2": 30, "p3": 40, "p4": 25, "p5": -5, "w": 50}
    for a in p.assets:
        if a.uuid in at:
            a.created = T0 + timedelta(minutes=at[a.uuid])
    save(p)
    return p


def _added(capsys, uuid, *extra):
    code, out = _shot(capsys, "--add", uuid, *extra)
    assert code == 0, out
    return out["said"], _membership(out["board"])


def test_add_goes_after_the_last_shot_taken_before_it(dated, capsys):
    said, parts = _added(capsys, "p4")  # 25': detrás de p1 (20'), al final de «Llegada», no cabeza de «Cumbre»
    assert said == "p4 entra como plano 4, en «Llegada»."
    assert parts == [("p0", "Llegada"), ("v", "Llegada"), ("p1", "Llegada"), ("p4", "Llegada"), ("p2", "Cumbre"),
                     ("p3", "Cumbre")]


def test_add_never_goes_before_the_hook_nor_after_the_close(dated, capsys):
    said, parts = _added(capsys, "p5")  # -5': antes que todo, pero el 1 es el gancho
    assert said == "p5 entra como plano 2, en «Llegada»." and parts[1] == ("p5", "Llegada")
    said, parts = _added(capsys, "w")  # 50': después de todo, pero el último cierra; se queda la parte del cierre
    assert said == "w entra como plano 6, en «Cumbre»."
    assert [u for u, _ in parts][-2:] == ["w", "p3"] and parts[-2] == ("w", "Cumbre")


def _retime(**minutes):
    from datetime import timedelta

    from test_timeline_bars import T0
    from tm.project import load, save

    p = load("t")
    for a in p.assets:
        if a.uuid in minutes:
            a.created = T0 + timedelta(minutes=minutes[a.uuid])
    save(p)


def test_the_hook_and_the_close_are_not_date_anchors(dated, capsys):
    """El gancho suele ser un salto adelante y el cierre puede ser de cualquier hora: solo cuentan los planos de en
    medio (2…n-1)."""
    _retime(p0=32, p5=35)  # el gancho es de las 32'; p5, de las 35', va detrás de p2 (30'), no detrás del gancho
    said, parts = _added(capsys, "p5")
    assert said == "p5 entra como plano 5, en «Cumbre»." and parts[4] == ("p5", "Cumbre")


def test_an_early_close_does_not_pull_an_item_to_the_end(dated, capsys):
    _retime(p3=12, p4=13)  # el cierre es de las 12'; p4, de las 13', va detrás de v (10'), no delante del cierre
    said, parts = _added(capsys, "p4")
    assert said == "p4 entra como plano 3, en «Llegada»." and parts[2] == ("p4", "Llegada")


def test_add_takes_a_pair_by_its_first_photo_and_its_part(dated, capsys):
    from datetime import timedelta

    from test_timeline_bars import T0
    from tm.project import load, save

    p = load("t")
    p.edit.items[3].pair_with = "p4"  # p2 (30') + p4 (25'): el par cuenta por su primera foto, p2
    next(a for a in p.assets if a.uuid == "p5").created = T0 + timedelta(minutes=33)
    save(p)
    said, parts = _added(capsys, "p5")
    assert said == "p5 entra como plano 5, en «Cumbre»." and parts[4] == ("p5", "Cumbre")


def test_add_after_a_shot_with_no_part_stays_out_of_the_next_part(dated, capsys):
    from tm.project import load, save

    p = load("t")
    p.edit.items[0].act, p.edit.items[1].act = None, "Llegada"  # p0 sin parte; «Llegada» empieza en v
    save(p)
    said, parts = _added(capsys, "p5")  # detrás de p0 (el gancho), sin parte: no pasa a cabeza de «Llegada»
    assert said == "p5 entra como plano 2." and parts[:3] == [("p0", None), ("p5", None), ("v", "Llegada")]
    p = load("t")
    p.edit.items = p.edit.items[:1]
    p.edit.items[0].act = None
    save(p)
    assert _added(capsys, "w")[0] == "w entra como plano 2."  # un montaje de un plano: detrás de él


def test_add_by_date_checks_the_last_shot_the_page_sees(dated, capsys):
    from conftest import project_file

    before = project_file("t").read_bytes()
    code, err = _shot(capsys, "--add", "p4", "--expect", "p2")  # el último es p3
    assert code == 2 and STALE in err and project_file("t").read_bytes() == before
    code, out = _shot(capsys, "--add", "p4", "--expect", "p3")
    assert code == 0 and out["said"] == "p4 entra como plano 4, en «Llegada»."


def test_a_text_add_by_date_prints_where_it_went(dated, capsys):
    capsys.readouterr()
    assert _cli("shot", "t", "--add", "p4") == 0
    assert "p4 entra como plano 4, en «Llegada»." in capsys.readouterr().out


def test_a_removed_shot_lands_in_fuera_among_its_siblings_by_date(dated, capsys):
    code, out = _shot(capsys, "3", "--remove")  # p1, de las 20': entre p5 (-5') y p4 (25'), no al final
    assert code == 0 and [x["uuid"] for x in out["board"]["unused"]] == ["p5", "p1", "p4", "w"]


# Un XXS solo (o una racha impar) deja los cortes de después a mitad de compás: el cambio de parte cae medio compás tarde.

HALF = "Desde el plano {} los cortes caen a mitad de compás: pon otro XXS al lado o alarga uno medio compás."
EDGE = "Un XXS no abre ni cierra un montaje (plano {})."


@pytest.mark.parametrize("bars, said", [
    ([1, 0.25, 1, 1, 1], [HALF.format(3)]),
    ([1, 0.25, 0.25, 1, 1], []),  # dos seguidos: un compás entero, todo vuelve a caer en el 1
    ([1, 0.25, 1, 0.25, 1, 1], [HALF.format(3)]),  # el segundo lo arregla: un solo aviso, desde el 3
    ([1, 0.25, 1, 0.25, 1, 0.25, 1, 1], [HALF.format(3), HALF.format(7)]),
    ([0.25, 1, 1, 0.25], [EDGE.format(1), EDGE.format(4), HALF.format(2)]),
    ([1, 1, 1], []),
])
def test_a_lone_xxs_warns_that_later_cuts_fall_mid_bar(tmp_tm_home, capsys, bars, said):
    _xxs_songs(bars, m=(140, 4))
    warnings = _board(capsys)["warnings"]
    assert [w for w in warnings if "mitad de compás" in w or "XXS" in w] == said


def test_fuera_says_what_each_item_is_and_the_part_of_a_clip_add_would_use(fuera, capsys):
    from tm.project import load, save

    p = load("t")
    next(a for a in p.assets if a.uuid == "p4").description = "la mochila en la cima"
    save(p)
    by = {x["uuid"]: x for x in _board(capsys)["unused"]}
    assert (by["p4"]["what"], by["p4"]["window"], by["p4"]["original"]) == ("la mochila en la cima", None, None)
    assert by["p5"]["what"] is None
    w = by["w"]  # el tramo estrella del guion, el mismo que usará «Añadir» (`_story_window`)
    assert (w["what"], w["window"], w["original"]) == ("el salto", [6.0, 9.0], fuera.assets[-1].original)


def test_the_footage_limit_in_whole_bars_is_the_clips_alone(board_project, capsys):
    shots = _board(capsys)["shots"]
    assert shots[0]["clip_bars"] is None  # una foto no tiene tope de material
    assert shots[1]["clip_bars"] == 2  # v: su tramo da 4 s, dos compases de 2 s


# Agrupar dos fotos en un plano (un par) y desagruparlo: lo hace la persona desde el «…» del storyboard.
# board_project: p0 («Llegada»), v (vídeo), p1 (★ hero), p2 («Cumbre», imprescindible), p3; 120 bpm: un paso son 2 s.

@pytest.fixture
def pairs(board_project):
    """board_project con p2 y p3 de la misma duración y con su línea, y una foto p4 más en la despensa."""
    from test_timeline_bars import _photo
    from tm.project import load, save

    p = load("t")
    p.assets.append(_photo("p4", 50))
    p.edit.items[3].why, p.edit.items[4].why = "la cumbre", "arriba del todo"
    p.edit.items[4].bars = 1
    save(p)
    return p


def _items():
    from tm.project import load

    return [(i.uuid, i.pair_with, i.act, i.bars, i.named, i.why) for i in load("t").edit.items]


def test_group_right_joins_the_neighbour_into_the_left_shot(pairs, capsys):
    before = _board(capsys)["total_s"]
    code, out = _shot(capsys, "4", "--group", "right")
    assert code == 0 and out["said"] == "Plano 4 con dos fotos; el montaje dura 2 s menos."
    assert _items()[3:] == [("p2", "p3", "Cumbre", 1, None, "la cumbre · arriba del todo")]
    b = out["board"]
    s = b["shots"][3]
    assert (s["kind"], s["uuid"], s["pair_uuid"], s["act"], s["must"]) == ("pair", "p2", "p3", "Cumbre", True)
    assert b["total_s"] == pytest.approx(before - 2, abs=0.01)
    assert "p3" not in {x["uuid"] for x in b["unused"]}  # sigue en el montaje, dentro del par


def test_group_left_keeps_the_left_shots_place_and_length(pairs, capsys):
    from tm.project import load, save

    p = load("t")
    p.edit.items[4].bars = 2  # p3 dura más que p2: el par se queda lo de p2 (la de la izquierda)
    save(p)
    code, out = _shot(capsys, "5", "--group", "left")
    assert code == 0 and out["said"] == "Plano 4 con dos fotos; el montaje dura 4 s menos."
    assert _items()[3] == ("p2", "p3", "Cumbre", 1, None, "la cumbre · arriba del todo")


@pytest.mark.parametrize("n, side, said", [  # un vídeo sí entra (tests/test_pair_video.py)
    ("3", "right", "El plano 4 es de otra parte."),
    ("4", "left", "El plano 3 es de otra parte."),
    ("1", "left", "El plano 1 no tiene ningún plano a la izquierda."),
    ("5", "right", "El plano 5 no tiene ningún plano a la derecha."),
])
def test_group_refuses_what_cant_be_a_pair(pairs, capsys, n, side, said):
    from conftest import project_file

    before = project_file("t").read_bytes()
    code, err = _shot(capsys, n, "--group", side)
    assert code == 2 and said in err and project_file("t").read_bytes() == before


def test_group_refuses_a_shot_that_already_has_two_photos(pairs, capsys):
    from tm.project import load, save

    p = load("t")
    p.edit.items[4].pair_with = "p4"
    save(p)
    assert "El plano 5 ya tiene dos fotos." in _shot(capsys, "4", "--group", "right")[1]
    assert "El plano 5 ya tiene dos fotos." in _shot(capsys, "5", "--group", "left")[1]


def test_group_keeps_the_named_length_and_ungroup_gives_each_its_own(pairs, capsys):
    from tm.project import load, save

    p = load("t")
    p.edit.items[3].named = "xxs"  # un XXS que esta canción no tiene, en su Corto: el par lo sigue siendo
    save(p)
    assert _shot(capsys, "4", "--group", "right")[0] == 0
    assert _items()[3][3:5] == (1, "xxs")
    assert _shot(capsys, "4", "--ungroup")[0] == 0
    assert [x[3:5] for x in _items()[3:]] == [(1, "xxs"), (1, None)]  # la segunda, como era


def test_a_pair_from_claude_gives_its_length_to_both(pairs, capsys):
    from tm.project import load, save

    p = load("t")
    p.edit.items[3].pair_with, p.edit.items[3].named = "p4", "xxs"  # un par del guion: tm no sabe cómo era la segunda
    save(p)
    assert _shot(capsys, "4", "--ungroup")[0] == 0
    assert [x[3:5] for x in _items()[3:5]] == [(1, "xxs"), (1, "xxs")]


def test_deshacer_a_group_of_s_and_m_gives_back_s_and_m(pairs, capsys):
    from tm.project import load, save

    p = load("t")
    p.edit.items[4].bars = 2  # p2 en S, p3 en M
    save(p)
    before = _board(capsys)["total_s"]
    code, out = _shot(capsys, "4", "--group", "right")
    assert out["said"] == "Plano 4 con dos fotos; el montaje dura 4 s menos."
    assert out["board"]["shots"][3]["pair_bars"] == 2  # la app dice «en S y M» al desagrupar
    code, out = _shot(capsys, "4", "--ungroup")  # «Deshacer»
    assert out["said"] == "Plano 4 en dos planos (4 y 5); el montaje dura 4 s más."
    assert [x[3] for x in _items()[3:]] == [1, 2]
    assert out["board"]["total_s"] == pytest.approx(before, abs=0.01)
    assert load("t").edit.items[3].pair_was is None and out["board"]["shots"][3]["pair_bars"] is None


def test_a_star_on_either_photo_makes_the_pair_one(pairs, capsys):
    from tm.project import load, save

    p = load("t")
    p.must_haves = [{"text": "arriba", "uuid": "p3"}]  # la imprescindible es la de la derecha
    p.edit.items[4].emphasis = "hero"
    save(p)
    s = _shot(capsys, "4", "--group", "right")[1]["board"]["shots"][3]
    assert (s["must"], s["hero"]) == (True, True)


def test_ungroup_splits_the_pair_and_gives_each_its_own_line(pairs, capsys):
    before = _board(capsys)["total_s"]
    assert _shot(capsys, "4", "--group", "right")[0] == 0
    code, out = _shot(capsys, "4", "--ungroup")
    assert code == 0 and out["said"] == "Plano 4 en dos planos (4 y 5); el montaje dura 2 s más."
    assert _items()[3:] == [("p2", None, "Cumbre", 1, None, "la cumbre"), ("p3", None, None, 1, None, "arriba del todo")]
    assert out["board"]["total_s"] == pytest.approx(before, abs=0.01)


def test_ungroup_keeps_a_line_that_isnt_a_join_of_two_on_both(pairs, capsys):
    from tm.project import load, save

    p = load("t")
    p.edit.items[3].pair_with, p.edit.items[3].why = "p4", "las dos de arriba"  # un par del guion de Claude
    save(p)
    assert _shot(capsys, "4", "--ungroup")[0] == 0
    assert [(u, why) for u, _, _, _, _, why in _items()[3:5]] == [("p2", "las dos de arriba"), ("p4", "las dos de arriba")]


def test_ungroup_refuses_a_single_photo_and_doesnt_copy_the_intro(pairs, capsys):
    from tm.project import load, save

    assert "El plano 4 no tiene dos fotos." in _shot(capsys, "4", "--ungroup")[1]
    p = load("t")
    p.edit.items[0].pair_with, p.edit.items[0].named = "p4", "intro"  # «Hasta que entra el ritmo» es del plano 1
    save(p)
    assert _shot(capsys, "1", "--ungroup")[0] == 0
    assert [x[4] for x in _items()[:2]] == ["intro", None]


def test_group_then_ungroup_gives_back_the_same_shots(pairs, capsys):
    from tm.project import load

    before = _items()
    parts = [(s["uuid"], s["act"]) for s in _board(capsys)["shots"]]
    assert _shot(capsys, "5", "--group", "left")[0] == 0
    assert _shot(capsys, "4", "--ungroup")[0] == 0
    assert _items() == before
    assert [(s["uuid"], s["act"]) for s in _board(capsys)["shots"]] == parts
    assert load("t").edit_rev == 2


def test_group_checks_both_photos_the_page_sees(pairs, capsys):
    from conftest import project_file

    before = project_file("t").read_bytes()
    code, err = _shot(capsys, "4", "--group", "right", "--expect", "p2+p1")
    assert code == 2 and STALE in err and project_file("t").read_bytes() == before
    assert _shot(capsys, "4", "--group", "right", "--expect", "p2+p3")[0] == 0
    assert _shot(capsys, "4", "--ungroup", "--expect", "p2+p3")[0] == 0
    assert _shot(capsys, "4", "--group", "right", "--expect", "p2")[0] == 0  # el plano N solo, como en los demás


def test_a_text_group_prints_what_changed(pairs, capsys):
    capsys.readouterr()
    assert _cli("shot", "t", "4", "--group", "right") == 0
    assert "Plano 4 con dos fotos; el montaje dura 2 s menos." in capsys.readouterr().out


def test_undoing_an_ungroup_of_a_one_line_pair_gives_back_that_line(pairs, capsys):
    from tm.project import load, save

    p = load("t")
    p.edit.items[3].pair_with, p.edit.items[3].why = "p4", "las dos de arriba"  # un par del guion de Claude
    save(p)
    assert _shot(capsys, "4", "--ungroup")[0] == 0
    assert _shot(capsys, "4", "--group", "right")[0] == 0  # «Deshacer»
    assert load("t").edit.items[3].why == "las dos de arriba"  # no «las dos de arriba · las dos de arriba»


def test_ungroup_refuses_when_the_song_cant_hold_the_second_shot(pairs, capsys):
    from conftest import project_file
    from tm.project import load, save

    p = load("t")
    for i in p.edit.items:
        i.bars = 3  # 5 × 12 = 60 tiempos de los 100 que quedan desde el segundo 10
    p.edit.items += [p.edit.items[0].model_copy(update={"bars": 3, "act": None}) for _ in range(3)] + [
        p.edit.items[0].model_copy(update={"bars": 1, "act": None, "pair_with": "p4"})]  # 96 + 4 = 100: justo
    p.must_haves += [{"text": x, "uuid": x} for x in ("p0", "v", "p1", "p2", "p3")]  # todo ★: nada que acortar
    save(p)
    before = project_file("t").read_bytes()
    code, err = _shot(capsys, "9", "--ungroup")
    assert code == 2 and "La canción se acaba" in err and project_file("t").read_bytes() == before


# Revisión de la tarea 10: «Deshacer» devuelve los planos como eran (I-2, I-3, M-2)

def test_deshacer_gives_back_both_photos_as_they_were(pairs, capsys):
    """I-3: la estrella vuelve a la que la tenía, la que no tenía línea sigue sin ella, y el tipo de plano y el «sin
    golpe» de la absorbida no se pierden."""
    from tm.project import load, save

    p = load("t")
    p.edit.items[3].why = None
    p3 = p.edit.items[4]
    p3.emphasis, p3.shot, p3.accent = "hero", "detalle", "none"
    save(p)
    before = [i.model_dump() for i in load("t").edit.items]
    assert _shot(capsys, "4", "--group", "right")[0] == 0
    assert load("t").edit.items[3].emphasis == "hero"  # el par, con la estrella de una de las dos
    assert _shot(capsys, "4", "--ungroup")[0] == 0
    assert [i.model_dump() for i in load("t").edit.items] == before


@pytest.mark.parametrize("song", ["slow", "waltz"])
def test_a_remembered_xxs_comes_back_as_any_shot_would_after_a_song_change(tmp_tm_home, capsys, song):
    """I-2: el XXS de una rápida, dentro de un par, vuelve como vuelve un XXS que no estaba en un par (el plano 4, de
    control) al cambiar de canción: medio compás en una lenta de 4/4, lo más parecido en un vals sin medio compás."""
    from tm.project import load

    _xxs_songs([1, 0.25, 1, 0.25], m=(140, 4), slow=(90, 4), waltz=(90, 3))
    assert _cli("shot", "t", "1", "--group", "right") == 0
    assert _cli("music", "choose", "t", song) == 0
    assert _cli("shot", "t", "1", "--ungroup") == 0
    items = load("t").edit.items
    assert (items[1].bars, items[1].named) == (items[3].bars, items[3].named) != (0.25, None)


def test_a_pair_whose_memory_is_of_another_photo_splits_as_a_pair_from_claude(pairs, capsys):
    """M-2: si Claude cambia la segunda foto del par (o el recuerdo no se entiende), no se le da lo de otra."""
    from tm.project import load, save

    p = load("t")
    p.edit.items[3].pair_with = "p4"
    p.edit.items[3].pair_was = {"item": {"uuid": "p3", "bars": 2}}  # el recuerdo de otra foto
    save(p)
    assert _shot(capsys, "4", "--ungroup")[0] == 0
    assert [(i.uuid, i.bars) for i in load("t").edit.items[3:5]] == [("p2", 1), ("p4", 1)]
    p = load("t")
    p.edit.items[3].pair_with, p.edit.items[3].pair_was = "p3", {"bars": 2}  # uno que no se entiende
    del p.edit.items[4]
    save(p)
    assert _shot(capsys, "4", "--ungroup")[0] == 0
