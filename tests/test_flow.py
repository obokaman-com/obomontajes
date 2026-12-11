"""Aprobaciones guardadas (`tm approve`, `tm reopen`) y el paso guardado en cada escritura de project.json."""
import json
from datetime import datetime

import pytest

from conftest import make_project, project_file
from test_board import _cli, board_project  # noqa: F401  (fixtures)
from test_summary import asset, chosen_song, edit_with, timeline_of
from tm.project import _step, load, montaje_path, save


def test_flow2_step_in_each_state(tmp_tm_home):
    p = make_project("nuevo")
    p.flow = 2
    assert _step(p) == "nuevo"
    p.assets = [asset("a1", "photo")]
    assert _step(p) == "material"
    p.pantry_ok = True
    assert _step(p) == "listen"
    p.listen_ok = True
    assert _step(p) == "music"
    p.music = [chosen_song()]
    assert _step(p) == "guion"
    p.approved = {"guion": "2026-12-08T10:00:00"}
    assert _step(p) == "guion"  # aprobado, pero sin montaje: sigue en el guion
    p.approved = {}
    p.edit = edit_with(["a1"])
    assert _step(p) == "guion"  # con montaje, falta la aprobación
    p.approved["guion"] = "2026-12-08T10:00:00"
    assert _step(p) == "board"
    p.timeline = timeline_of(12.0)
    assert _step(p) == "board"  # la línea de tiempo no lo hace avanzar: solo la aprobación
    p.approved["board"] = "2026-12-08T10:05:00"
    assert _step(p) == "style"
    p.approved["style"] = "2026-12-08T10:10:00"
    assert _step(p) == "draft"
    p.renders = [{"quality": "draft", "path": "/x.mp4", "at": "2026-12-08T11:00:00.000Z", "version": 1}]
    assert _step(p) == "draft"  # el borrador avanza por la aprobación de la persona, no por el render
    p.approved["draft"] = "2026-12-08T11:30:00.000Z"
    assert _step(p) == "final"
    p.renders.append({"quality": "final", "path": "/y.mp4", "at": "2026-12-08T11:00:00.000Z"})
    assert _step(p) == "final"  # un final de antes de la aprobación no cuenta
    p.renders.append({"quality": "final", "path": "/y.mp4", "at": "2026-12-08T12:00:00.000Z"})
    assert _step(p) == "done"


def test_flow2_never_goes_back_before_the_song(tmp_tm_home):
    p = make_project("nuevo")
    p.flow = 2
    p.assets = [asset("a1", "photo")]
    p.music = [chosen_song()]
    p.must_haves = [{"text": "el quad"}]  # pantry_ok, musts_ok y listen_ok a False: con canción no importa
    assert _step(p) == "guion"


def test_flow0_ignores_approvals(tmp_tm_home):
    p = make_project("viejo")
    p.assets = [asset("a1", "photo")]
    p.music = [chosen_song()]
    p.edit = edit_with(["a1"])
    p.approved = {"guion": "x", "board": "x", "style": "x"}
    assert _step(p) == "board"  # como hoy: sin línea de tiempo
    p.timeline = timeline_of(12.0)
    assert _step(p) == "draft"
    p.pantry_ok = False
    p.edit = None
    assert _step(p) == "material"  # el de antes sí vuelve atrás, como hoy


def test_tm_new_is_flow_2_and_saves_its_step(tmp_tm_home):
    assert _cli("new", "demo", "--from", "2026-11-29", "--to", "2026-11-29") == 0
    raw = json.loads(project_file("demo").read_text())
    assert raw["flow"] == 2 and raw["step"] == "nuevo" and raw["approved"] == {}


@pytest.fixture
def flow2(board_project):
    p = load("t")
    p.flow = 2
    save(p)
    return p


def _err(capsys, *args):
    capsys.readouterr()
    code = _cli(*args)
    return code, capsys.readouterr().err.strip()


def test_approve_walks_the_steps(flow2, capsys):
    assert _step(load("t")) == "guion"
    assert _cli("approve", "t", "guion") == 0
    p = load("t")
    assert set(p.approved) == {"guion"} and _step(p) == "board"
    at = p.approved["guion"]  # como `new Date().toISOString()` de la app: 2026-12-08T10:00:00.123Z
    assert len(at) == 24 and at.endswith("Z") and datetime.fromisoformat(at).tzinfo is not None
    assert _cli("approve", "t", "board") == 0
    assert _cli("approve", "t", "style") == 0
    p = load("t")
    assert set(p.approved) == {"guion", "board", "style"} and _step(p) == "draft"


def test_approve_out_of_step_is_refused(flow2, capsys):
    before = project_file("t").read_bytes()
    assert _err(capsys, "approve", "t", "board") == (2, "Ese paso no es el de ahora.")
    assert project_file("t").read_bytes() == before


def test_approve_twice_does_nothing(flow2, capsys):
    assert _cli("approve", "t", "guion") == 0
    at = load("t").approved["guion"]
    before = project_file("t").read_bytes()
    assert _cli("approve", "t", "guion") == 0
    assert project_file("t").read_bytes() == before and load("t").approved["guion"] == at


def test_approve_on_an_old_project_is_refused(board_project, capsys):
    assert _err(capsys, "approve", "t", "guion") == (2, "Este montaje es de antes: no tiene aprobaciones.")
    assert load("t").approved == {}


def test_approve_guion_needs_the_script(flow2, capsys):
    p = load("t")
    p.edit = None
    save(p)
    assert _step(load("t")) == "guion"
    code, err = _err(capsys, "approve", "t", "guion")
    assert code == 2 and err == "Falta el guion del montaje."
    assert load("t").approved == {}


def test_approve_board_needs_rounded_lengths(flow2, capsys):
    from test_board import _unrounded

    assert _cli("approve", "t", "guion") == 0
    _unrounded()
    code, err = _err(capsys, "approve", "t", "board")
    assert code == 2 and "redondear" in err
    assert set(load("t").approved) == {"guion"}


def test_reopen_removes_the_step_and_the_ones_after(flow2, capsys):
    for step in ("guion", "board", "style"):
        assert _cli("approve", "t", step) == 0
    assert _cli("reopen", "t", "board") == 0
    p = load("t")
    assert set(p.approved) == {"guion"} and _step(p) == "board"
    assert _err(capsys, "reopen", "t", "style") == (2, "Ese paso no está aprobado.")
    assert _cli("reopen", "t", "guion") == 0
    assert load("t").approved == {} and _step(load("t")) == "guion"


def test_reopen_on_an_old_project_is_refused(board_project, capsys):
    assert _err(capsys, "reopen", "t", "guion") == (2, "Este montaje es de antes: no tiene aprobaciones.")


def _edit_from_montaje(tmp_path, **over):
    data = json.loads(montaje_path("t").read_text())
    data.update(over)
    f = tmp_path / "spec.json"
    f.write_text(json.dumps(data))
    return _cli("edit", "t", str(f))


def test_board_approval_survives_claude_and_the_storyboard(flow2, tmp_path, capsys):
    assert _cli("approve", "t", "guion") == 0
    assert _cli("approve", "t", "board") == 0
    assert _cli("shot", "t", "2", "--bars", "1") == 0  # una orden del storyboard (la de Claude, en el terminal)
    assert _edit_from_montaje(tmp_path, title="Otro título") == 0  # tm edit borra la línea de tiempo
    p = load("t")
    assert p.timeline is None and set(p.approved) == {"guion", "board"} and _step(p) == "style"


def test_pantry_propose_after_the_song_does_not_go_back(flow2, tmp_path, capsys):
    assert _cli("approve", "t", "guion") == 0
    f = tmp_path / "pantry.json"
    f.write_text(json.dumps({"in": ["p0", "p1"], "sure": []}))
    assert _cli("pantry", "t", "--propose", str(f)) == 0
    assert _cli("must", "t", "--add", "otra cosa") == 0
    p = load("t")
    assert not p.pantry_ok and not p.musts_ok and _step(p) == "board"


def test_every_write_saves_the_step(flow2, tmp_path, capsys):
    def check():
        raw = json.loads(project_file("t").read_text())
        assert raw["step"] == _step(load("t"))
        return raw["step"]

    steps = []
    for args in (("approve", "t", "guion"), ("shot", "t", "2", "--bars", "1"), ("approve", "t", "board"),
                 ("style", "t", "--", "ritmo"), ("approve", "t", "style"), ("reopen", "t", "style"),
                 ("set", "t", "--seconds", "40")):
        assert _cli(*args) == 0
        steps.append(check())
    assert _edit_from_montaje(tmp_path, title="Otro") == 0
    steps.append(check())
    assert steps == ["board", "board", "style", "style", "draft", "style", "style", "style"]
