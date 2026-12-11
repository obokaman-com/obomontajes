"""tm free: borra los originales de vídeo descargados que ya no se van a usar."""
import json
import os
from datetime import datetime
from pathlib import Path

from tm import config
from tm.cli import main
from tm.project import Asset, EditItem, EditSpec, load, now_at, save


def _new(slug, *extra):
    dates = [] if "--in" in extra else ["--from", "2026-11-29", "--to", "2026-11-29"]
    assert main(["new", slug, *dates, *extra]) == 0


def _video(uuid, original=None, **kw):
    return Asset(uuid=uuid, kind="video", filename=f"{uuid}.mov", created=datetime(2026, 11, 29), width=1, height=1,
                 duration=10, original=original, **kw)


def _orig(slug, uuid, size=4096) -> str:
    path = config.material_dir(slug) / uuid[:8] / f"{uuid}.mov"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"v" * size)
    return str(path)


def _setup(tmp_tm_home):
    """roma (despensa aprobada): IN dentro, OUT fuera, SIB fuera pero en la despensa de roma-b, EDIT fuera pero en el
    montaje de roma-c, PHOTO fuera (una foto: nunca), GONE fuera y sin descargar."""
    _new("roma")
    _new("roma-b", "--in", "roma")
    _new("roma-c", "--in", "roma")
    files = {u: _orig("roma", u) for u in ("INXXXXXX", "OUTXXXXX", "SIBXXXXX", "EDITXXXX")}
    photo = _orig("roma", "PHOTOXXX")
    proxy = config.project_dir("roma") / "cache" / "proxy" / "OUTXXXXX.mp4"
    proxy.parent.mkdir(parents=True)
    proxy.write_bytes(b"p")
    p = load("roma")
    p.assets = [_video("INXXXXXX", files["INXXXXXX"], pantry=True), _video("OUTXXXXX", files["OUTXXXXX"], pantry=False,
                                                                           story=[{"start": 0, "end": 1, "text": "x"}]),
                _video("SIBXXXXX", files["SIBXXXXX"], pantry=False), _video("EDITXXXX", files["EDITXXXX"]),
                Asset(uuid="PHOTOXXX", kind="photo", filename="p.heic", created=datetime(2026, 11, 29), width=1,
                      height=1, original=photo, pantry=False), _video("GONEXXXX")]
    p.pantry_ok = True
    save(p)
    b = load("roma-b")
    b.assets = [_video("SIBXXXXX", files["SIBXXXXX"], pantry=True), _video("OUTXXXXX", files["OUTXXXXX"], pantry=False)]
    b.pantry_ok = True
    save(b)
    c = load("roma-c")
    c.assets = [_video("EDITXXXX", files["EDITXXXX"], pantry=False)]
    c.pantry_ok = True
    c.edit = EditSpec(style="epic-trailer", opening="title", items=[EditItem(uuid="EDITXXXX")])
    save(c)
    return files, photo, proxy


def test_free_deletes_unused_video_originals_and_forgets_them(tmp_tm_home, capsys):
    files, photo, proxy = _setup(tmp_tm_home)
    capsys.readouterr()
    assert main(["free", "roma", "--dry-run", "--json"]) == 0
    plan = json.loads(capsys.readouterr().out)
    assert plan["files"] == [files["OUTXXXXX"]] and plan["bytes"] > 0
    assert Path(files["OUTXXXXX"]).exists()

    assert main(["free", "roma", "--json"]) == 0
    got = json.loads(capsys.readouterr().out)
    assert got["files"] == [files["OUTXXXXX"]] and got["bytes"] == plan["bytes"]
    assert not Path(files["OUTXXXXX"]).exists()
    for u in ("INXXXXXX", "SIBXXXXX", "EDITXXXX"):
        assert Path(files[u]).exists()
    assert Path(photo).exists() and proxy.exists()
    by = {a.uuid: a for a in load("roma").assets}
    assert by["OUTXXXXX"].original is None and by["OUTXXXXX"].story  # lo que hizo Claude se queda
    assert {a.uuid: a.original for a in load("roma-b").assets}["OUTXXXXX"] is None  # nadie apunta a lo borrado


def test_free_refuses_without_an_approved_pantry(tmp_tm_home, capsys):
    _new("roma")
    p = load("roma")
    p.assets = [_video("OUTXXXXX", _orig("roma", "OUTXXXXX"), pantry=False)]
    save(p)
    assert main(["free", "roma", "--json"]) == 2
    assert "despensa" in capsys.readouterr().err


def test_free_refuses_while_a_render_of_the_collection_runs(tmp_tm_home, capsys):
    files, _, _ = _setup(tmp_tm_home)
    (config.project_dir("roma-b") / "render-draft.json").write_text(
        json.dumps({"state": "running", "pid": os.getpid(), "started": now_at()}))
    assert main(["free", "roma", "--json"]) == 2
    assert Path(files["OUTXXXXX"]).exists()


def test_free_keeps_what_a_sibling_has_not_decided_yet(tmp_tm_home, capsys):
    files, _, _ = _setup(tmp_tm_home)
    capsys.readouterr()
    b = load("roma-b")
    b.pantry_ok = False  # roma-b aún está eligiendo su material: todo el suyo puede hacerle falta
    save(b)
    main(["free", "roma", "--json"])
    assert json.loads(capsys.readouterr().out)["files"] == []


def test_free_keeps_videos_proposed_for_listening_until_heard(tmp_tm_home, capsys):
    files, _, _ = _setup(tmp_tm_home)
    capsys.readouterr()
    p = load("roma")
    p.listen = [{"uuid": "OUTXXXXX", "why": "habla alguien"}]
    save(p)
    main(["free", "roma", "--dry-run", "--json"])
    assert json.loads(capsys.readouterr().out)["files"] == []
    p = load("roma")
    next(a for a in p.assets if a.uuid == "OUTXXXXX").heard = True
    save(p)
    main(["free", "roma", "--dry-run", "--json"])
    assert json.loads(capsys.readouterr().out)["files"] == [files["OUTXXXXX"]]


def test_free_keeps_a_must_have_video(tmp_tm_home, capsys):
    files, _, _ = _setup(tmp_tm_home)
    capsys.readouterr()
    p = load("roma")
    p.must_haves = [{"text": "el salto", "uuid": "OUTXXXXX"}]
    save(p)
    main(["free", "roma", "--dry-run", "--json"])
    assert json.loads(capsys.readouterr().out)["files"] == []
