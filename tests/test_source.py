from datetime import datetime

import pytest
from conftest import make_project, project_file
from test_photos_source import CET, FakePhoto, FakePhotosDB
from tm.cli import main
from tm.project import EditItem, EditSpec, load, save


def day(d, h=12):
    return datetime(2026, 11, d, h, tzinfo=CET)


@pytest.fixture
def photos(monkeypatch):
    import tm.photos_source as ps

    db = FakePhotosDB([FakePhoto(f"u{d}", f"IMG_{d}.HEIC", day(d)) for d in (27, 28, 29, 30)]
                      + [FakePhoto("v29", "V.MOV", day(29, 15), ismovie=True)])
    monkeypatch.setattr(ps, "_db", lambda given=None: given or db)
    return db


def ingested(tmp_tm_home, photos):
    save(make_project("demo"))
    assert main(["source", "demo", "--from", "2026-11-27", "--to", "2026-11-30"]) == 0
    return load("demo")


def test_source_narrows_and_keeps_descriptions(tmp_tm_home, photos, capsys):
    p = ingested(tmp_tm_home, photos)
    assert len(p.assets) == 5
    keep = next(a for a in p.assets if a.uuid == "u29")
    keep.description, keep.sure, keep.pantry = "una torre", True, True
    save(p)
    capsys.readouterr()
    assert main(["source", "demo", "--from", "2026-11-29", "--to", "2026-11-29"]) == 0
    q = load("demo")
    assert {a.uuid for a in q.assets} == {"u29", "v29"}
    assert q.source.date_from.isoformat() == "2026-11-29" and q.source.date_to.isoformat() == "2026-11-29"
    kept = next(a for a in q.assets if a.uuid == "u29")
    assert (kept.description, kept.sure, kept.pantry) == ("una torre", True, True)
    assert "Ahora hay 1 fotos y 1 vídeos (+0, −3)." in capsys.readouterr().out
    # ampliar vuelve a traer lo nuevo y no pisa lo que había
    assert main(["source", "demo", "--from", "2026-11-28", "--to", "2026-11-29"]) == 0
    r = load("demo")
    assert {a.uuid for a in r.assets} == {"u28", "u29", "v29"}
    assert next(a for a in r.assets if a.uuid == "u29").description == "una torre"
    assert "(+1, −0)" in capsys.readouterr().out


def test_source_keeps_edit_items_and_says_so(tmp_tm_home, photos, capsys):
    p = ingested(tmp_tm_home, photos)
    p.edit = EditSpec(style="x", opening="title", items=[EditItem(uuid="u29"), EditItem(uuid="u27")])
    save(p)
    capsys.readouterr()
    assert main(["source", "demo", "--from", "2026-11-29", "--to", "2026-11-29"]) == 0
    out = capsys.readouterr().out
    assert "El plano 2 se queda aunque es de fuera de las fechas." in out
    assert {a.uuid for a in load("demo").assets} == {"u27", "u29", "v29"}
    assert "(+0, −2)" in out


def test_source_refuses_bad_range_and_writes_nothing(tmp_tm_home, photos, capsys):
    ingested(tmp_tm_home, photos)
    before = project_file("demo").read_bytes()
    assert main(["source", "demo", "--from", "2026-11-30", "--to", "2026-11-29"]) == 2
    assert main(["source", "demo", "--from", "ayer"]) == 2
    assert project_file("demo").read_bytes() == before
    assert "fechas" in capsys.readouterr().err


def test_source_stores_place_names_from_photos(tmp_tm_home, monkeypatch, capsys):
    import tm.photos_source as ps
    from types import SimpleNamespace

    ph = FakePhoto("u29", "a.HEIC", day(29))
    ph.place = SimpleNamespace(names=SimpleNamespace(city=["Barcelona"]), name="Sant Pau, Barcelona")
    db = FakePhotosDB([ph, FakePhoto("u28", "b.HEIC", day(28))])
    monkeypatch.setattr(ps, "_db", lambda given=None: given or db)
    save(make_project("demo"))
    assert main(["source", "demo", "--from", "2026-11-28", "--to", "2026-11-29"]) == 0
    assert {a.uuid: a.place for a in load("demo").assets} == {"u29": "Barcelona", "u28": None}


def test_set_kind_seconds(tmp_tm_home, capsys):
    save(make_project("demo"))
    assert main(["set", "demo", "--kind", "summary", "--seconds", "120"]) == 0
    p = load("demo")
    assert p.kind == "summary" and p.target_seconds == 120
    assert main(["set", "demo", "--seconds", "45"]) == 0
    assert load("demo").kind == "summary" and load("demo").target_seconds == 45
    before = project_file("demo").read_bytes()
    for bad in ("0", "-5", "nan", "inf", "-inf"):
        assert main(["set", "demo", f"--seconds={bad}"]) == 2
    assert main(["set", "demo"]) == 2
    assert project_file("demo").read_bytes() == before


def test_pantry_propose_bad_file_exits_2(tmp_tm_home, tmp_path, capsys):
    save(make_project("demo"))
    before = project_file("demo").read_bytes()
    bad = tmp_path / "p.json"
    bad.write_text("{")
    assert main(["pantry", "demo", "--propose", str(bad)]) == 2
    assert main(["pantry", "demo", "--propose", str(tmp_path / "nada.json")]) == 2
    assert project_file("demo").read_bytes() == before
    assert "La propuesta no se puede leer" in capsys.readouterr().err


def test_source_unlocates_musts_of_removed_assets(tmp_tm_home, photos, capsys):
    p = ingested(tmp_tm_home, photos)
    p.must_haves = [{"text": "la torre", "uuid": "u27", "window": [1, 2]}, {"text": "el mar", "uuid": "u29"},
                    {"text": "algo"}]
    save(p)
    capsys.readouterr()
    assert main(["source", "demo", "--from", "2026-11-29", "--to", "2026-11-29"]) == 0
    assert load("demo").must_haves == [{"text": "la torre"}, {"text": "el mar", "uuid": "u29"}, {"text": "algo"}]
    assert "El imprescindible «la torre» ya no está en las fechas nuevas: hay que buscarlo otra vez." \
        in capsys.readouterr().out


def test_source_does_not_hold_the_lock_during_the_query(tmp_tm_home, photos, monkeypatch):
    import tm.photos_source as ps
    from tm.project import update

    ingested(tmp_tm_home, photos)
    real = ps.query

    def slow(source, db=None):
        update("demo", lambda q: q.must_haves.append({"text": "mientras"}))  # edición concurrente durante la consulta
        return real(source, db)

    monkeypatch.setattr(ps, "query", slow)
    assert main(["source", "demo", "--from", "2026-11-29", "--to", "2026-11-29"]) == 0
    assert load("demo").must_haves == [{"text": "mientras"}]


def _with_a_shared_copy(*extra):
    """Un montaje con la copia compartida de IMG_8297 ya trabajada (descrita, en la despensa, «sí o sí», con guion) y
    usada en todas partes: plano, pareja, motivo, imprescindible y «qué escuchar»."""
    from tm.project import Asset

    when = day(29)
    copy = Asset(uuid="copy", kind="photo", filename="IMG_8297.HEIC", created=when, width=2049, height=1536,
                 description="una torre", pantry=True, sure=True, story=[{"start": 0, "end": 1, "text": "torre"}],
                 original="/ruta/de/la/copia.jpeg", previews=[])
    old = Asset(uuid="old", kind="photo", filename="IMG_1.HEIC", created=day(29, 10), width=10, height=10, previews=[])
    p = make_project("demo")
    p.assets = [copy, old, *extra]
    p.edit = EditSpec(style="s", opening="best_shot", motif_from="copy",
                      items=[EditItem(uuid="copy", bars=1), EditItem(uuid="old", bars=1, pair_with="copy")])
    p.must_haves = [{"text": "la torre", "uuid": "copy"}]
    p.listen = [{"uuid": "copy", "why": "suena el viento"}]
    save(p)
    return when


def _the_own_photo_took_its_place():
    q = load("demo")
    assert '"copy"' not in project_file("demo").read_text()  # ninguna referencia a la copia
    own = next(a for a in q.assets if a.uuid == "own")
    assert (own.description, own.pantry, own.sure, own.story) == ("una torre", True, True,
                                                                   [{"start": 0, "end": 1, "text": "torre"}])
    assert (own.width, own.height, own.original) == (4000, 3000, None)  # la del original, que se exporta entero
    assert [i.uuid for i in q.edit.items] == ["own", "old"] and q.edit.items[1].pair_with == "own"
    assert q.edit.motif_from == "own" and q.must_haves[0]["uuid"] == "own" and q.listen[0]["uuid"] == "own"
    return q


def test_ingest_swaps_the_shared_copy_for_its_own_photo_and_keeps_its_work(tmp_tm_home, monkeypatch, tmp_path,
                                                                            capsys):
    import tm.photos_source as ps

    when = _with_a_shared_copy()
    prev = tmp_path / "p.jpeg"
    prev.write_bytes(b"x")
    # la consulta trae ahora la propia de la copia, una compartida nueva y la foto que no tenía miniatura
    db = FakePhotosDB([FakePhoto("own", "IMG_8297.HEIC", when),
                       FakePhoto("new", "IMG_9001.HEIC", day(29, 15)),
                       FakePhoto("old", "IMG_1.HEIC", day(29, 10), path_derivatives=[str(prev)])])
    monkeypatch.setattr(ps, "_db", lambda given=None: given or db)
    assert main(["ingest", "demo"]) == 0
    q = _the_own_photo_took_its_place()
    assert [a.uuid for a in q.assets] == ["own", "old", "new"]  # en su sitio
    assert next(a for a in q.assets if a.uuid == "old").previews == [str(prev)]
    out = capsys.readouterr().out
    assert "1 miniaturas" in out and "1 copias de álbumes compartidos cambiadas por su original" in out


def test_source_swaps_the_shared_copy_for_its_own_photo_too(tmp_tm_home, monkeypatch):
    import tm.photos_source as ps

    when = _with_a_shared_copy()
    db = FakePhotosDB([FakePhoto("own", "IMG_8297.HEIC", when), FakePhoto("old", "IMG_1.HEIC", day(29, 10))])
    monkeypatch.setattr(ps, "_db", lambda given=None: given or db)
    assert main(["source", "demo", "--from", "2026-11-29", "--to", "2026-11-29"]) == 0
    assert [a.uuid for a in _the_own_photo_took_its_place().assets] == ["own", "old"]


def test_ingest_merges_a_copy_that_came_in_next_to_its_own_photo(tmp_tm_home, monkeypatch):
    # un montaje de antes del arreglo: entraron las dos; queda la propia, con lo trabajado en la copia
    import tm.photos_source as ps
    from tm.project import Asset

    when = day(29)
    _with_a_shared_copy(Asset(uuid="own", kind="photo", filename="IMG_8297.HEIC", created=when, width=4000,
                              height=3000, previews=[]))
    db = FakePhotosDB([FakePhoto("own", "IMG_8297.HEIC", when), FakePhoto("old", "IMG_1.HEIC", day(29, 10))])
    monkeypatch.setattr(ps, "_db", lambda given=None: given or db)
    assert main(["ingest", "demo"]) == 0
    assert [a.uuid for a in _the_own_photo_took_its_place().assets] == ["own", "old"]


def test_source_takes_loose_days_and_from_to_takes_them_away(tmp_tm_home, photos, capsys):
    ingested(tmp_tm_home, photos)
    assert main(["source", "demo", "--days", "2026-11-27,2026-11-29"]) == 0
    q = load("demo")
    assert {a.uuid for a in q.assets} == {"u27", "u29", "v29"}
    assert [(a.isoformat(), b.isoformat()) for a, b in q.source.ranges] == [
        ("2026-11-27", "2026-11-27"), ("2026-11-29", "2026-11-29")]
    assert main(["source", "demo", "--from", "2026-11-28", "--to", "2026-11-30"]) == 0
    r = load("demo")
    assert r.source.ranges == [] and {a.uuid for a in r.assets} == {"u28", "u29", "v29", "u30"}
    assert main(["source", "demo", "--days", "2026-11-27", "--from", "2026-11-28"]) == 2
    assert main(["source", "demo", "--days", "ayer"]) == 2


def test_new_takes_loose_days(tmp_tm_home, capsys):
    from tm.summary import summary

    assert main(["new", "cumples", "--kind", "summary", "--seconds", "120",
                 "--days", "2016-04-02,2016-04-03,2025-05-18"]) == 0
    p = load("cumples")
    assert (p.source.date_from.isoformat(), p.source.date_to.isoformat()) == ("2016-04-02", "2025-05-18")
    assert summary(p)["material"]["days"] == [["2016-04-02", "2016-04-03"], ["2025-05-18", "2025-05-18"]]
    assert main(["new", "otro", "--days", "2016-04-02", "--from", "2016-04-02", "--to", "2016-04-02"]) == 2
