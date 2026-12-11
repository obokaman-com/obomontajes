"""Colecciones: el material descargado una vez por colección y sus montajes dentro."""
import json
import os
from datetime import datetime
from pathlib import Path

import pytest

from tm import config
from tm.cli import main
from tm.project import Asset, EditItem, EditSpec, load, now_at, save


def _new(slug, *extra):
    dates = [] if "--in" in extra else ["--from", "2026-11-29", "--to", "2026-11-29"]
    assert main(["new", slug, *dates, *extra]) == 0


def _video(uuid, **kw):
    return Asset(uuid=uuid, kind="video", filename=f"{uuid}.mov", created=datetime(2026, 11, 29, 12), width=1,
                 height=1, duration=10, **kw)


def _photo(uuid, **kw):
    return Asset(uuid=uuid, kind="photo", filename=f"{uuid}.heic", created=datetime(2026, 11, 29, 12), width=1,
                 height=1, **kw)


def _material(slug, uuid, data=b"x" * 5000) -> str:
    path = config.material_dir(slug) / uuid[:8] / f"{uuid}.mov"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return str(path)


def _running(slug):
    """Un render vivo: el proceso de los tests, que arrancó antes de esta hora."""
    (config.project_dir(slug) / "render-draft.json").write_text(json.dumps(
        {"state": "running", "pid": os.getpid(), "started": now_at()}))


def _json(capsys):
    return json.loads(capsys.readouterr().out.strip().splitlines()[-1])


# Disposición en disco


def test_new_creates_a_collection_named_after_the_montaje(tmp_tm_home):
    _new("roma")
    c = tmp_tm_home / "colecciones" / "roma"
    assert json.loads((c / "coleccion.json").read_text())["id"] == "roma"
    assert (c / "montajes" / "roma" / "project.json").exists()
    assert config.project_dir("roma") == c / "montajes" / "roma"
    assert config.material_dir("roma") == c / "material"


def test_new_never_joins_an_existing_collection_on_its_own(tmp_tm_home):
    _new("roma")
    _new("roma-b", "--in", "roma")
    import shutil

    shutil.rmtree(config.project_dir("roma"))  # la colección «roma» sigue, con roma-b
    _new("roma")
    assert config.collection_dir("roma") != config.collection_dir("roma-b")


def test_renders_live_in_the_montaje_folder(tmp_tm_home):
    from tm.draft import draft_path
    from tm.render import output_path

    _new("roma")
    p = load("roma")
    folder = config.project_dir("roma")
    assert draft_path(p, 2) == folder / "roma-borrador-v2.mp4"
    assert output_path(p, "final") == folder / "roma.mp4"
    assert output_path(p, "draft", "calido") == folder / "roma-calido-borrador.mp4"


def test_a_project_not_yet_migrated_still_resolves(tmp_tm_home):
    from conftest import make_project

    old = tmp_tm_home / "proyectos" / "viejo"
    old.mkdir(parents=True)
    (old / "project.json").write_text(make_project("viejo").model_dump_json())
    assert config.project_dir("viejo") == old
    assert load("viejo").slug == "viejo"
    from tm.draft import draft_path
    from tm.render import output_path

    p = load("viejo")  # sus renders siguen sueltos en TM_HOME hasta migrar: tm review y la app los encuentran
    assert output_path(p, "draft") == tmp_tm_home / "viejo-borrador.mp4"
    assert draft_path(p, 1) == tmp_tm_home / "viejo-borrador-v1.mp4"


def test_fetch_videos_downloads_into_the_collection_material_once(tmp_tm_home, monkeypatch, capsys):
    import tm.photos_source as ps

    _new("roma")
    _new("roma-b", "--in", "roma")
    for slug in ("roma", "roma-b"):
        p = load(slug)
        p.assets = [_video("V1AAAAAA-1")]
        save(p)
    calls = []

    def export(uuids, dest, **kw):
        calls.append((list(uuids), dest))
        out = {}
        for u in uuids:
            f = dest / u[:8] / f"{u}.mov"
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_bytes(b"v")
            out[u] = f
        return out

    monkeypatch.setattr(ps, "export_originals", export)
    assert main(["fetch-videos", "roma", "--all"]) == 0
    assert calls == [(["V1AAAAAA-1"], config.material_dir("roma"))]
    assert main(["fetch-videos", "roma-b", "--all"]) == 0
    assert len(calls) == 1  # roma-b reutiliza lo que bajó roma
    assert load("roma-b").assets[0].original == load("roma").assets[0].original


# tm new --in


def test_new_in_starts_from_the_material_of_the_most_described_sibling(tmp_tm_home, capsys):
    _new("roma")
    _new("roma-b", "--in", "roma")
    p = load("roma")
    p.assets = [_video("V1", description="poco")]
    save(p)
    b = load("roma-b")
    orig = _material("roma-b", "V2XXXXXX")
    b.assets = [
        _video("V2XXXXXX", original=orig, story=[{"start": 0, "end": 1, "text": "sube"}], windows=[],
               transcript=[{"start": 0, "text": "hola"}], heard=True, pantry=True, sure=True, use_sound=True,
               sound_hint=True, status="chosen", reason="elegida para el montaje"),
        _photo("P1", description="una plaza", group="g1", status="suggested"),
    ]
    b.music = []
    b.must_haves = [{"text": "el dron"}]
    b.pantry_ok = True
    b.approved = {"guion": now_at()}
    b.edit = EditSpec(style="epic-trailer", opening="title", items=[EditItem(uuid="V2XXXXXX")])
    b.source.album = "Roma"
    save(b)

    assert main(["new", "roma-c", "--kind", "summary", "--seconds", "120", "--in", "roma"]) == 0
    c = load("roma-c")
    assert config.collection_dir("roma-c") == config.collection_dir("roma")
    assert c.kind == "summary" and c.target_seconds == 120
    assert c.source.album == "Roma"
    v, ph = c.assets
    assert v.original == orig and v.story and v.transcript and v.heard
    assert ph.description == "una plaza" and ph.group == "g1" and ph.status == "suggested"
    assert v.pantry is None and not v.sure and v.use_sound is None and v.sound_hint is None
    assert v.status == "candidate" and v.reason is None
    assert c.edit is None and c.must_haves == [] and c.approved == {} and c.renders == [] and not c.pantry_ok
    assert c.flow == 2 and c.step == "material"


def test_new_in_an_unknown_collection_is_refused(tmp_tm_home, capsys):
    assert main(["new", "x", "--in", "nada"]) != 0
    assert "nada" in capsys.readouterr().err


# tm collections


def test_collections_lists_each_with_its_montajes_and_sizes(tmp_tm_home, capsys):
    _new("roma")
    _new("roma-b", "--in", "roma")
    _new("lima")
    data = _material("roma", "V1XXXXXX", b"x" * 100_000)
    os.link(data, Path(data).with_name("copia.mov"))  # un enlace duro cuenta una vez
    (config.project_dir("roma-b") / "roma-b-borrador-v1.mp4").write_bytes(b"y" * 50_000)
    assert main(["collections", "--json"]) == 0
    got = {c["id"]: c for c in _json(capsys)}
    assert set(got) == {"roma", "lima"}
    roma = got["roma"]
    assert set(roma) >= {"id", "title", "cover", "bytes", "montajes"}
    by_slug = {m["slug"]: m for m in roma["montajes"]}
    assert set(by_slug) == {"roma", "roma-b"}
    assert by_slug["roma-b"]["step"] == "nuevo"  # el summary de siempre
    assert by_slug["roma-b"]["bytes"] >= 50_000
    assert by_slug["roma"]["bytes"] < 50_000  # sin el material compartido
    assert 150_000 <= roma["bytes"] < 250_000


def test_collection_cover_comes_from_its_montajes(tmp_tm_home, capsys):
    _new("roma")
    p = load("roma")
    p.assets = [_photo("P1", previews=["/x/p1.jpg"])]
    save(p)
    main(["collections", "--json"])
    assert _json(capsys)[0]["cover"] == "/x/p1.jpg"


# tm overlap


def test_overlap_names_collections_that_hold_most_of_the_material(tmp_tm_home, capsys):
    for slug, uuids in (("roma", ["a", "b", "c"]), ("lima", ["x", "y"]), ("nuevo", ["a", "b", "z"])):
        _new(slug)
        p = load(slug)
        p.assets = [_photo(u) for u in uuids]
        save(p)
    assert main(["overlap", "nuevo", "--json"]) == 0
    got = _json(capsys)
    assert [c["id"] for c in got] == ["roma"]
    assert got[0]["share"] == pytest.approx(2 / 3)
    assert got[0]["montajes"] == ["roma"]


# tm join


def test_join_moves_the_montaje_and_its_material_into_the_collection(tmp_tm_home, capsys):
    _new("roma")
    _new("roma2")
    shared = _material("roma", "SHAREDXX")
    r = load("roma")
    r.assets = [_video("SHAREDXX", original=shared)]
    save(r)
    own = _material("roma2", "OWNXXXXX")
    dup = _material("roma2", "SHAREDXX")
    p = load("roma2")
    draft = config.project_dir("roma2") / "roma2-borrador-v1.mp4"
    draft.write_bytes(b"d")
    p.assets = [_video("SHAREDXX", original=dup), _video("OWNXXXXX", original=own), _video("NOTYET")]
    p.renders = [{"quality": "draft", "path": str(draft), "version": 1}]
    save(p)
    old = config.collection_dir("roma2")

    assert main(["join", "roma2", "roma"]) == 0
    assert config.collection_dir("roma2") == config.collection_dir("roma")
    assert not old.exists()
    p = load("roma2")
    material = config.material_dir("roma")
    by = {a.uuid: a for a in p.assets}
    assert by["SHAREDXX"].original == shared
    assert Path(by["OWNXXXXX"].original).parent.parent == material and Path(by["OWNXXXXX"].original).exists()
    assert p.renders[0]["path"] == str(config.project_dir("roma2") / "roma2-borrador-v1.mp4")
    assert Path(p.renders[0]["path"]).exists()


def test_join_refuses_while_rendering(tmp_tm_home, capsys):
    _new("roma")
    _new("roma2")
    _running("roma2")
    assert main(["join", "roma2", "roma"]) == 2
    assert "render" in capsys.readouterr().err.lower()


# tm delete / delete-collection


def test_delete_removes_the_montaje_and_the_collection_with_its_last_one(tmp_tm_home, capsys):
    (tmp_tm_home / "musica").mkdir(parents=True)
    (tmp_tm_home / "musica" / "song.m4a").write_bytes(b"m")
    _new("roma")
    _new("roma-b", "--in", "roma")
    _material("roma", "V1XXXXXX")
    c = config.collection_dir("roma")
    assert main(["delete", "roma-b"]) == 0
    assert not (c / "montajes" / "roma-b").exists() and (c / "material").exists()
    assert main(["delete", "roma"]) == 0
    assert not c.exists()
    assert (tmp_tm_home / "musica" / "song.m4a").exists()


def test_delete_refuses_while_one_of_its_renders_runs(tmp_tm_home, capsys):
    _new("roma")
    _running("roma")
    assert main(["delete", "roma"]) == 2
    assert config.project_dir("roma").exists()


def test_delete_collection_removes_everything_in_it(tmp_tm_home, capsys):
    _new("roma")
    _new("roma-b", "--in", "roma")
    _new("lima")
    c = config.collection_dir("roma")
    _running("roma-b")
    assert main(["delete-collection", "roma"]) == 2
    (config.project_dir("roma-b") / "render-draft.json").unlink()
    assert main(["delete-collection", "roma"]) == 0
    assert not c.exists() and config.collection_dir("lima").exists()


# tm list keeps working


def test_list_reads_montajes_from_every_collection(tmp_tm_home, capsys):
    _new("roma")
    _new("roma-b", "--in", "roma")
    _new("lima")
    capsys.readouterr()
    main(["list", "--json"])
    assert sorted(r["slug"] for r in _json(capsys)) == ["lima", "roma", "roma-b"]


def test_new_keeps_the_folder_the_app_made_before_the_project(tmp_tm_home):
    """La app crea la carpeta del montaje (con su app.json) antes de que exista el proyecto."""
    pre = config.project_dir("roma")
    pre.mkdir(parents=True)
    (pre / "app.json").write_text("{}")
    _new("roma")
    assert config.project_dir("roma") == pre and (pre / "app.json").exists()
    assert config.collection_dir("roma").name == "roma"
    assert [c.name for c in (tmp_tm_home / "colecciones").iterdir()] == ["roma"]

    pre_b = config.project_dir("lima")
    pre_b.mkdir(parents=True)
    (pre_b / "app.json").write_text("{}")
    _new("lima", "--in", "roma")
    assert config.project_dir("lima").parent.parent == config.collection_dir("roma")
    assert (config.project_dir("lima") / "app.json").exists()
    assert not (tmp_tm_home / "colecciones" / "lima").exists()

    # «Otro montaje» makes its folder in the collection already: tm makes the project there, nothing moves (the app
    # follows that folder), and an unmade one isn't a sibling to start from
    pre_c = tmp_tm_home / "colecciones" / "roma" / "montajes" / "quito"
    pre_c.mkdir(parents=True)
    (pre_c / "app.json").write_text('{"draft": 1}')
    _new("quito", "--in", "roma")
    assert config.project_dir("quito") == pre_c
    assert (pre_c / "project.json").exists() and (pre_c / "app.json").read_text() == '{"draft": 1}'
    assert not (tmp_tm_home / "colecciones" / "quito").exists()


# Montajes de antes (proyectos/<slug>): se listan y se borran desde la app


def _old(home, slug, assets=(), renders=(), title=None):
    from conftest import make_project

    d = home / "proyectos" / slug
    d.mkdir(parents=True, exist_ok=True)
    p = make_project(slug)
    p.assets, p.renders = list(assets), list(renders)
    if title:
        p.edit = EditSpec(style="epic-trailer", opening="title", items=[], title=title)
    (d / "project.json").write_text(p.model_dump_json())
    (d / "app.json").write_text("{}")
    return d


def _two_old(home):
    """viejo es dueño de los originales; viejo-b apunta a uno y enlaza su caché de copias ligeras."""
    a = home / "proyectos" / "viejo" / "cache" / "originals" / "A.mov"
    b = home / "proyectos" / "viejo" / "cache" / "originals" / "B.mov"
    proxy = home / "proyectos" / "viejo" / "cache" / "proxy" / "A.mp4"
    for f in (a, b, proxy):
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(b"x" * 10_000)
    loose = home / "viejo-borrador.mp4"
    loose.write_bytes(b"d" * 20_000)
    other = home / "otra-cosa.mp4"
    other.write_bytes(b"o")
    _old(home, "viejo", [_video("A", original=str(a)), _video("B", original=str(b))],
         [{"quality": "draft", "path": str(loose)}], title="Viejo")
    vb = _old(home, "viejo-b", [_video("A", original=str(a))])
    (vb / "cache").mkdir()
    (vb / "cache" / "proxy").symlink_to(proxy.parent)
    return a, b, proxy, loose, other


def test_collections_lists_old_montajes_each_on_its_own(tmp_tm_home, capsys):
    _two_old(tmp_tm_home)
    _new("roma")
    main(["collections", "--json"])
    got = {c["id"]: c for c in _json(capsys)}
    assert set(got) == {"roma", "viejo", "viejo-b"}
    v = got["viejo"]
    assert v["legacy"] is True and v["title"] == "Viejo"
    assert v["folder"] == str(tmp_tm_home / "proyectos" / "viejo")
    assert [m["slug"] for m in v["montajes"]] == ["viejo"]
    assert v["bytes"] >= 50_000 and v["montajes"][0]["bytes"] == v["bytes"]  # su carpeta y sus renders sueltos
    assert got["roma"]["legacy"] is False and got["roma"]["folder"] == str(config.collection_dir("roma"))


def test_delete_an_old_montaje_keeps_what_another_one_still_uses(tmp_tm_home, capsys):
    a, b, proxy, loose, other = _two_old(tmp_tm_home)
    (tmp_tm_home / "musica").mkdir()
    assert main(["delete", "viejo"]) == 0
    assert not loose.exists() and other.exists() and (tmp_tm_home / "musica").exists()
    assert not (tmp_tm_home / "proyectos" / "viejo" / "project.json").exists()
    assert a.exists() and proxy.exists() and not b.exists()  # A y la copia ligera los usa viejo-b
    assert config.project_dir("viejo") != tmp_tm_home / "proyectos" / "viejo"
    assert main(["delete", "viejo-b"]) == 0
    assert not (tmp_tm_home / "proyectos" / "viejo").exists()
    assert not (tmp_tm_home / "proyectos" / "viejo-b").exists()


def test_delete_an_old_montaje_refuses_while_it_renders(tmp_tm_home, capsys):
    _two_old(tmp_tm_home)
    _running("viejo")
    assert main(["delete", "viejo"]) == 2
    assert (tmp_tm_home / "proyectos" / "viejo" / "project.json").exists()
