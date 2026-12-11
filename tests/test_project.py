import json

import pytest

from conftest import make_project, project_file
from tm.project import load, save


def test_roundtrip(tmp_tm_home):
    p = make_project("sant-pau")
    save(p)
    assert load("sant-pau") == p


def test_unknown_fields_survive_roundtrip(tmp_tm_home):
    p = make_project("x")
    save(p)
    raw = json.loads(project_file("x").read_text())
    raw["ui"] = {"zoom": 2}
    project_file("x").write_text(json.dumps(raw))
    save(load("x"))
    assert json.loads(project_file("x").read_text())["ui"] == {"zoom": 2}


def test_atomic_save(tmp_tm_home, monkeypatch):
    p = make_project("x")
    save(p)
    before = project_file("x").read_text()

    def boom(_):
        raise RuntimeError("fallo a mitad")

    monkeypatch.setattr("tm.project._serialize", boom)
    with pytest.raises(RuntimeError):
        save(p)
    assert project_file("x").read_text() == before
    assert [f.name for f in project_file("x").parent.iterdir() if f.name.startswith(".")] == []


def test_load_missing_project_raises(tmp_tm_home):
    with pytest.raises(FileNotFoundError):
        load("no-existe")
