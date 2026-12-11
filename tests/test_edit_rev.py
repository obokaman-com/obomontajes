"""edit_rev: Claude no puede pisar sin saberlo lo que la persona cambió en la app."""
import json

import pytest

from test_board import _cli, _unrounded, board_project, _two_songs  # noqa: F401  (fixtures)
from conftest import project_file
from tm import config
from tm.project import export_montaje, load, montaje_path


def _spec(slug="t", **over):
    """El montaje.json que Claude tiene delante (el exportado), con lo que se le cambie."""
    data = json.loads(montaje_path(slug).read_text())
    data.update(over)
    return data


def _write(tmp_path, data):
    f = tmp_path / "spec.json"
    f.write_text(json.dumps(data))
    return str(f)


def _app_change(slug="t"):
    assert _cli("shot", slug, "2", "--bars", "1") == 0


@pytest.fixture
def exported(board_project):
    p = load("t")
    export_montaje(p)
    return p


def test_old_project_first_edit_ok(board_project, tmp_path, capsys):
    raw = json.loads(project_file("t").read_text())
    raw.pop("edit_rev", None)
    project_file("t").write_text(json.dumps(raw))
    assert load("t").edit_rev == 0
    spec = load("t").edit.model_dump(mode="json", exclude_defaults=True)
    assert _cli("edit", "t", _write(tmp_path, spec)) == 0
    assert load("t").edit_rev == 1
    assert json.loads(montaje_path("t").read_text())["rev"] == 1


def test_shot_rewrites_montaje_json_with_rev(exported, capsys):
    assert load("t").edit_rev == 0
    _app_change()
    p = load("t")
    assert p.edit_rev == 1
    data = json.loads(montaje_path("t").read_text())
    assert data["rev"] == 1 and data["items"][1]["bars"] == 1
    assert "rev" not in (p.edit.model_extra or {})
    assert not list(config.project_dir("t").glob(".montaje.*"))  # sin temporales
    assert _cli("shot", "t", "1", "--to", "3") == 0
    assert json.loads(montaje_path("t").read_text())["rev"] == 2


def test_edit_refuses_stale_rev(exported, tmp_path, capsys):
    mine = _spec()  # rev 0
    _app_change()
    before = project_file("t").read_bytes()
    capsys.readouterr()
    assert _cli("edit", "t", _write(tmp_path, mine)) == 2
    assert capsys.readouterr().err.strip() == (
        "Albert ha cambiado el storyboard desde tu versión (la tuya es la 0, la actual la 1). "
        f"Vuelve a leer {montaje_path('t')} y aplica tus cambios sobre ella.")
    assert project_file("t").read_bytes() == before


def test_edit_refuses_missing_rev_after_app_change(exported, tmp_path, capsys):
    mine = _spec()
    del mine["rev"]
    _app_change()
    before = project_file("t").read_bytes()
    capsys.readouterr()
    assert _cli("edit", "t", _write(tmp_path, mine)) == 2
    assert capsys.readouterr().err.strip() == (
        f'Falta "rev" en el montaje: vuelve a leer {montaje_path("t")}, que lleva los cambios de Albert.')
    assert project_file("t").read_bytes() == before


def test_edit_current_rev_is_accepted_and_bumps(exported, tmp_path, capsys):
    _app_change()
    mine = _spec()
    mine["title"] = "Nuevo"
    assert _cli("edit", "t", _write(tmp_path, mine)) == 0
    p = load("t")
    assert p.edit_rev == 2 and p.edit.title == "Nuevo" and "rev" not in (p.edit.model_extra or {})
    assert json.loads(montaje_path("t").read_text())["rev"] == 2


def test_edit_force(exported, tmp_path, capsys):
    mine = _spec()
    _app_change()
    capsys.readouterr()
    assert _cli("edit", "t", _write(tmp_path, mine), "--force") == 0
    out = capsys.readouterr().out
    assert "--force" in out
    p = load("t")
    assert p.edit_rev == 2 and p.edit.items[1].bars == 2  # la versión de Claude ganó
    del mine["rev"]
    mine["title"] = "Otro"
    assert _cli("edit", "t", _write(tmp_path, mine), "--force") == 0
    assert load("t").edit_rev == 3


def test_normalize_and_lowering_bump_rev(board_project, capsys):
    _unrounded()
    assert _cli("board", "t", "normalize", "--json") == 0
    assert load("t").edit_rev == 1
    assert json.loads(montaje_path("t").read_text())["rev"] == 1
    assert _cli("board", "t", "normalize", "--json") == 0  # nada que redondear: no cambia
    assert load("t").edit_rev == 1


def test_song_lowering_bumps_rev(tmp_tm_home, capsys):
    _two_songs()
    assert _cli("music", "choose", "t", "n") == 0
    assert load("t").edit_rev == 1
    assert json.loads(montaje_path("t").read_text())["items"][1]["bars"] == 2
    assert _cli("music", "choose", "t", "m") == 0  # nada baja: no cambia
    assert load("t").edit_rev == 1


def test_invalid_rev_refused(exported, tmp_path, capsys):
    before = project_file("t").read_bytes()
    for bad, msg in (("2", '"rev" tiene que ser un número entero.'), (1.5, '"rev" tiene que ser un número entero.'),
                     (5, 'Ese "rev" no existe todavía (la actual es la 0).')):
        capsys.readouterr()
        assert _cli("edit", "t", _write(tmp_path, _spec(rev=bad))) == 2
        assert capsys.readouterr().err.strip() == msg
    assert project_file("t").read_bytes() == before


def test_export_round_trips_through_tm_edit(board_project, tmp_path, capsys):
    from tm.project import save

    p = load("t")
    p.edit.title, p.edit.opening, p.edit.idea, p.edit.motif = "T", "title", "una idea", "el sombrero"
    p.edit.items[2].pair_with = "p3"
    p.edit.items[0].natural_audio = 0.5
    p.edit.items[1].ramp = {"until": 2.0, "speed": 0.5}
    p.edit.items[1].frame = [0.3, 0.7]
    save(p)
    assert _cli("shot", "t", "4", "--bars", "2") == 0  # lo exporta
    after_shot = load("t").edit
    mine = json.loads(montaje_path("t").read_text())
    mine["title"] = "Otro"
    assert _cli("edit", "t", _write(tmp_path, mine)) == 0
    q = load("t")
    assert q.edit == after_shot.model_copy(update={"title": "Otro"}) and q.edit_rev == 2
    assert q.edit.items[1].ramp == {"until": 2.0, "speed": 0.5} and q.edit.items[2].pair_with == "p3"


def test_edit_that_matches_the_current_edit_is_refused(exported, tmp_path, capsys):
    _app_change()  # el motor reescribe montaje.json
    before = project_file("t").read_bytes()
    capsys.readouterr()
    assert _cli("edit", "t", str(montaje_path("t"))) == 2
    assert "es la versión actual" in capsys.readouterr().err
    assert project_file("t").read_bytes() == before
