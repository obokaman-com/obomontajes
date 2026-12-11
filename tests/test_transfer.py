"""tm title, tm export y tm import: un montaje de un Mac a otro con la misma fototeca de iCloud."""
import json
import zipfile
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone

import pytest

from conftest import make_project
from test_photos_source import FakePhoto
from test_timeline_bars import _analysis
from tm import collection, config
from tm.errors import Refused
from tm.project import AudioTrack, EditItem, EditSpec, MusicCandidate, Source, load, save

CET = timezone(timedelta(hours=1))
T0 = datetime(2026, 11, 29, 10, 0, tzinfo=CET)
OLD = [f"AAAAAAAA-0000-4000-8000-00000000000{i}" for i in range(6)]  # uuids del Mac que exporta
NEW = [f"BBBBBBBB-1111-4111-9111-11111111111{i}" for i in range(6)]  # los mismos, en el otro Mac
FOREIGN = "C0FFEE00-2222-4222-a222-222222222222"  # un uuid en un nombre de archivo: no es de Fotos


@dataclass
class CloudPhoto(FakePhoto):
    cloud_guid: str | None = None


class FakeDB:
    def __init__(self, photos):
        self._photos = photos
        self.library_path = "/nonexistent"

    def photos(self, uuid=None, from_date=None, to_date=None):
        return [p for p in self._photos if uuid is None or p.uuid in uuid]


def _photos(uuids, previews=None, guids=True, skip=()):
    """Los seis elementos del montaje (cinco fotos y un vídeo) con estos uuids; el mismo id de iCloud en los dos Macs."""
    out = []
    for i, u in enumerate(uuids):
        if i in skip:
            continue
        video = i == 4
        name = f"{FOREIGN}.jpg" if i == 5 else (f"IMG_{i}.MOV" if video else f"IMG_{i}.HEIC")
        out.append(CloudPhoto(u, name, T0 + timedelta(minutes=i), ismovie=video, width=4000, height=3000,
                              path_derivatives=[previews[i]] if previews else [],
                              cloud_guid=f"guid-{i}" if guids is True or i in guids else None))
    return out


def _jpg(path):
    import cv2
    import numpy as np

    cv2.imwrite(str(path), np.full((30, 40, 3), (90, 140, 200), np.uint8))
    return str(path)


@pytest.fixture
def mac_a(tmp_path, monkeypatch):
    """El montaje en el primer Mac: material, guion con un par, motivo, imprescindible, qué escuchar, Material vuelto
    a abrir, otro audio, dos canciones y lo que no debe viajar (renders, línea de tiempo, saved_photos)."""
    home = tmp_path / "a"
    monkeypatch.setenv("TM_HOME", str(home))
    monkeypatch.setenv("TM_DOWNLOADS", str(tmp_path / "Descargas"))
    from tm.photos_source import query

    prev = [_jpg(tmp_path / f"a{i}.jpg") for i in range(6)]
    db = FakeDB(_photos(OLD, prev))
    source = Source(kind="photos", date_from=date(2026, 11, 29), date_to=date(2026, 11, 29))
    assets = query(source, db)
    for a in assets:
        a.description = f"foto {a.filename}"
        a.pantry = True
        a.original = str(tmp_path / "material" / a.filename)
    by = {a.uuid: a for a in assets}
    by[OLD[4]].duration, by[OLD[4]].story = 8.0, [{"start": 0, "end": 8, "text": f"sale {OLD[0][:8]}"}]
    by[OLD[4]].use_sound, by[OLD[4]].heard, by[OLD[4]].fps = True, True, 60.0
    by[OLD[2]].sure = True
    items = [EditItem(uuid=OLD[0], bars=1, act="Llegada", why="abre"),
             EditItem(uuid=OLD[4], bars=2, window=(1.0, 5.0)),
             EditItem(uuid=OLD[1], bars=2, emphasis="hero", pair_with=OLD[2],
                      pair_was={"item": {"uuid": OLD[2], "bars": 1}, "why": "par"}),
             EditItem(uuid=OLD[3], bars=1, act="Cumbre"),
             EditItem(uuid=OLD[5], bars=1)]
    p = make_project("sant-pau").model_copy(update={
        "source": source, "assets": assets, "flow": 2, "kind": "trailer",
        "music": [MusicCandidate(id="m", title="Canción", url="https://y/m", reason="sube", analysis=_analysis(),
                                 window=(10.0, 40.0), status="chosen", path=str(tmp_path / "m.webm")),
                  MusicCandidate(id="m2", title="Otra", url="https://y/m2", reason="final", analysis=_analysis(),
                                 window=(0.0, 30.0), status="rejected", path=str(tmp_path / "m2.webm"))],
        "edit": EditSpec(style="epic-trailer", opening="best_shot", items=items, lengths="steps",
                         motif_from=OLD[0], motif_to=OLD[3], idea="un día"),
        "edit_rev": 7, "pantry_ok": True, "musts_ok": True, "musts_searched": True, "listen_ok": True,
        "must_haves": [{"text": "la cumbre", "uuid": OLD[2]}], "listen": [{"uuid": OLD[4], "why": "habla"}],
        "approved": {"guion": "2026-12-01T10:00:00.000Z"},
        "review": ["board"], "reopened": {"step": "material", "at": "x", "was": {"pantry": sorted(OLD)}},
        "comments": [{"id": 1, "version": 1, "t": 2.0, "text": "más corto", "by": "albert"}],
        "renders": [{"quality": "draft", "path": str(home / "b.mp4"), "at": "2026-12-01T10:00:00"}],
        "saved_photos": [{"at": "x", "path": str(home / "f.mp4"), "saved": 1}],
    })
    p.audio = [AudioTrack(id="m2", window=(0.0, 8.0), at={"shot": 4})]
    p.title = "Sant Pau en familia"
    cdir = collection.create("sant-pau", "Sant Pau en familia")
    collection._place(cdir, p)
    from tm.project import export_montaje

    export_montaje(p)
    (config.project_dir("sant-pau") / "app.json").write_text(json.dumps({"session": "abc", "started": "2026-12-01",
                                                                          "feed": [{"text": "conversación"}]}))
    return {"db": db, "home": home, "tmp": tmp_path}


def _to_b(tmp_path, monkeypatch, **photos):
    """El otro Mac: otra carpeta de montajes y su fototeca, con otros uuids locales y los mismos ids de iCloud."""
    monkeypatch.setenv("TM_HOME", str(tmp_path / "b"))
    prev = [_jpg(tmp_path / f"b{i}.jpg") for i in range(6)]
    return FakeDB(_photos(NEW, prev, **photos))


@pytest.fixture
def songs(monkeypatch, tmp_path):
    """`tm music add` sin red: la descarga deja un archivo con el id de la canción y el análisis es el de siempre."""
    import tm.music

    got = []

    def fetch(url):
        got.append(url)
        if "fail" in url:
            raise RuntimeError("sin red")
        path = tmp_path / "musica" / f"{url.rsplit('/', 1)[-1]}.webm"
        path.parent.mkdir(exist_ok=True)
        path.write_bytes(b"")
        return path

    monkeypatch.setattr(tm.music, "fetch", fetch)
    monkeypatch.setattr(tm.music, "analyze", lambda path: _analysis())
    return got


def _strip_paths(x):
    if isinstance(x, dict):
        return {k: _strip_paths(v) for k, v in x.items() if k not in ("thumb", "pair_thumb")}
    if isinstance(x, list):
        return [_strip_paths(v) for v in x]
    return "<ruta>" if isinstance(x, str) and x.startswith("/") else x


def _board(slug):
    from tm.board import board
    from tm.render import style_for

    p = load(slug)
    return board(p, style_for(p))


def _strings(x):
    if isinstance(x, dict):
        for v in x.values():
            yield from _strings(v)
    elif isinstance(x, list):
        for v in x:
            yield from _strings(v)
    elif isinstance(x, str):
        yield x


# Exportar


def test_export_writes_the_state_without_media_paths_or_what_tm_rebuilds(mac_a):
    from tm.transfer import export

    path = export("sant-pau", db=mac_a["db"])
    assert path == mac_a["tmp"] / "Descargas" / "Sant Pau en familia.montaje"
    with zipfile.ZipFile(path) as z:
        assert sorted(z.namelist()) == ["ids.json", "manifest.json", "montaje.json", "state.json"]
        manifest, state, ids = (json.loads(z.read(m)) for m in ("manifest.json", "state.json", "ids.json"))
        montaje = json.loads(z.read("montaje.json"))
    assert manifest["format"] == 1 and manifest["title"] == "Sant Pau en familia" and manifest["slug"] == "sant-pau"
    assert manifest["exported_at"] and "commit" in manifest
    for gone in ("timeline", "renders", "saved_photos", "step", "slug"):
        assert gone not in state
    assert state["collection_title"] == "Sant Pau en familia"
    assert state["app"] == {"started": "2026-12-01"}  # ni la sesión ni la conversación
    a = state["assets"][4]
    assert a["use_sound"] is True and a["fps"] == 60.0 and a["story"]
    for gone in ("previews", "scores", "original"):
        assert all(gone not in x for x in state["assets"])
    assert state["edit"]["motif_from"] == OLD[0] and state["reopened"]["was"]["pantry"] == sorted(OLD)
    assert montaje["rev"] == 7
    # ids: cada uuid del estado (no el de un nombre de archivo), con su id de iCloud, nombre y fecha
    assert sorted(ids) == sorted(OLD)
    assert ids[OLD[1]] == {"cloud_guid": "guid-1", "filename": "IMG_1.HEIC", "created": (T0 + timedelta(minutes=1)).isoformat()}


def test_export_carries_only_the_references_of_the_songs(mac_a):
    from tm.transfer import export

    with zipfile.ZipFile(export("sant-pau", db=mac_a["db"])) as z:
        names = z.namelist()
        music = json.loads(z.read("state.json"))["music"]
    assert not [n for n in names if not n.endswith(".json")]  # ni audio ni análisis
    assert music == [{"id": "m", "title": "Canción", "url": "https://y/m", "window": [10.0, 40.0], "reason": "sube",
                      "status": "chosen", "chosen": True},
                     {"id": "m2", "title": "Otra", "url": "https://y/m2", "window": [0.0, 30.0], "reason": "final",
                      "status": "rejected", "chosen": False}]


def test_export_has_no_absolute_path(mac_a):
    from tm.transfer import export

    with zipfile.ZipFile(export("sant-pau", db=mac_a["db"])) as z:
        texts = [s for m in z.namelist() for s in _strings(json.loads(z.read(m)))]
    assert not [s for s in texts if s.startswith("/") or str(mac_a["tmp"]) in s]


def test_export_takes_a_free_name_in_downloads(mac_a):
    from tm.transfer import export

    first, second = export("sant-pau", db=mac_a["db"]), export("sant-pau", db=mac_a["db"])
    assert (first.name, second.name) == ("Sant Pau en familia.montaje", "Sant Pau en familia 2.montaje")


# Importar


def test_round_trip_remaps_every_uuid_and_the_board_is_the_same(mac_a, tmp_path, monkeypatch, songs):
    from tm.transfer import export, import_file, rewrite

    before = _board("sant-pau")
    assert before["ready"] and before["missing"] is None and len(before["shots"]) == 5
    original = load("sant-pau")
    path = export("sant-pau", db=mac_a["db"])
    db_b = _to_b(tmp_path, monkeypatch)
    got = import_file(path, db=db_b)

    assert got["slug"] == "sant-pau" and got["title"] == "Sant Pau en familia"
    assert (got["total"], got["found"], got["missing_items"], got["missing_songs"]) == (6, 6, [], [])
    assert got["step"] == original.step and got["started"] == "2026-12-01"
    p = load("sant-pau")
    moves = dict(zip(OLD, NEW))
    raw = (config.project_dir("sant-pau") / "project.json").read_text()
    assert not [u for u in OLD if u in raw]  # nada de los uuids del otro Mac
    assert [a.uuid for a in p.assets] == NEW
    assert p.assets[5].filename == f"{FOREIGN}.jpg"  # un nombre de archivo no se toca
    assert all(a.previews and a.previews[0].startswith(str(tmp_path / "b")) for a in p.assets)
    assert all(a.original is None for a in p.assets)  # el material se baja cuando haga falta
    assert p.assets[4].story[0]["text"] == f"sale {OLD[0][:8]}"
    assert (p.assets[4].use_sound, p.assets[4].fps, p.assets[2].sure) == (True, 60.0, True)
    assert p.edit.items[2].pair_with == NEW[2] and p.edit.items[2].pair_was["item"]["uuid"] == NEW[2]
    assert (p.edit.motif_from, p.edit.motif_to) == (NEW[0], NEW[3])
    assert p.must_haves == [{"text": "la cumbre", "uuid": NEW[2]}]
    assert p.listen == [{"uuid": NEW[4], "why": "habla"}]
    assert p.reopened["was"]["pantry"] == [moves[u] for u in sorted(OLD)] and p.review == ["board"]
    assert p.comments == original.comments and p.approved == original.approved and p.edit_rev == 7
    assert (p.timeline, p.renders, p.saved_photos) == (None, [], [])
    assert [(m.id, m.status, m.window) for m in p.music] == [("m", "chosen", (10.0, 40.0)), ("m2", "rejected", (0.0, 30.0))]
    assert all(m.analysis is not None for m in p.music) and songs == ["https://y/m", "https://y/m2"]
    assert p.audio[0].id == "m2"
    montaje = json.loads((config.project_dir("sant-pau") / "montaje.json").read_text())
    assert montaje["items"][0]["uuid"] == NEW[0] and montaje["rev"] == 7
    assert collection.info(config.collection_dir("sant-pau"))["title"] == "Sant Pau en familia"
    assert _strip_paths(_board("sant-pau")) == _strip_paths(rewrite(before, moves))


def test_import_falls_back_to_the_filename_and_the_second(mac_a, tmp_path, monkeypatch, songs):
    from tm.transfer import export, import_file

    path = export("sant-pau", db=mac_a["db"])
    got = import_file(path, db=_to_b(tmp_path, monkeypatch, guids={0, 2, 3}))  # 1, 4 y 5 sin id de iCloud aquí
    assert got["found"] == 6
    assert [a.uuid for a in load("sant-pau").assets] == NEW


def test_two_copies_of_the_same_shot_go_one_to_each():
    """Dos copias compartidas de la misma toma (sin id de iCloud): cada una para una, nunca las dos a la misma; el
    mismo uuid de antes, si esta fototeca lo tiene, es el suyo."""
    from tm.transfer import match

    when = T0.isoformat()
    ids = {OLD[0]: {"cloud_guid": None, "filename": "IMG_8459.JPG", "created": when},
           OLD[1]: {"cloud_guid": None, "filename": "IMG_8459.JPG", "created": when}}
    here = [CloudPhoto(NEW[0], "IMG_8459.JPG", T0, shared=True), CloudPhoto(NEW[1], "IMG_8459.JPG", T0, shared=True)]
    got = match(ids, FakeDB(here))
    assert sorted(ph.uuid for ph in got.values()) == sorted(NEW[:2])
    same_mac = [CloudPhoto(OLD[1], "IMG_8459.JPG", T0, shared=True), CloudPhoto(OLD[0], "IMG_8459.JPG", T0, shared=True)]
    assert {u: ph.uuid for u, ph in match(ids, FakeDB(same_mac)).items()} == {OLD[0]: OLD[0], OLD[1]: OLD[1]}


def test_import_json_is_alone_on_stdout(mac_a, tmp_path, monkeypatch, songs, capfd):
    """Lo que escriben la descarga y el análisis de una canción no se mezcla con el JSON para la app."""
    import tm.music
    import tm.photos_source
    from tm.cli import main
    from tm.transfer import export

    path = export("sant-pau", db=mac_a["db"])
    db_b = _to_b(tmp_path, monkeypatch)
    monkeypatch.setattr(tm.photos_source, "_db", lambda db=None: db_b)
    noisy = tm.music.analyze

    def analyze(p):
        print("[download] 100% of 4.36MiB")
        import os
        os.system("echo '=> Found 0 tracks already analyzed'")
        return noisy(p)

    monkeypatch.setattr(tm.music, "analyze", analyze)
    capfd.readouterr()
    assert main(["import", str(path), "--json"]) == 0
    out = capfd.readouterr()
    assert json.loads(out.out)["found"] == 6
    assert "[download]" in out.err and "Found 0 tracks" in out.err


def test_import_reports_what_it_does_not_find_and_the_board_still_reads(mac_a, tmp_path, monkeypatch, songs, capsys):
    from tm.cli import main
    from tm.transfer import export, import_file

    path = export("sant-pau", db=mac_a["db"])
    got = import_file(path, db=_to_b(tmp_path, monkeypatch, skip={3}))
    assert got["found"] == 5 and got["total"] == 6
    assert got["missing_items"] == [{"uuid": OLD[3], "filename": "IMG_3.HEIC",
                                     "created": (T0 + timedelta(minutes=3)).isoformat()}]
    p = load("sant-pau")
    assert OLD[3] in [a.uuid for a in p.assets]  # se queda, con su uuid de antes: sus planos se siguen leyendo
    capsys.readouterr()
    assert main(["board", "sant-pau", "--json"]) == 0 and json.loads(capsys.readouterr().out)["ready"]
    assert main(["status", "sant-pau", "--json"]) == 0


def test_a_song_that_fails_to_download_is_reported_and_stays_chosen(mac_a, tmp_path, monkeypatch, songs, capsys):
    from tm.cli import main
    from tm.project import update
    from tm.transfer import export, import_file

    update("sant-pau", lambda p: setattr(p.music[0], "url", "https://y/fail"))
    path = export("sant-pau", db=mac_a["db"])
    got = import_file(path, db=_to_b(tmp_path, monkeypatch))
    assert got["missing_songs"] == [{"id": "m", "title": "Canción", "url": "https://y/fail", "window": [10.0, 40.0],
                                     "chosen": True, "why": "sin red"}]
    p = load("sant-pau")
    assert (p.music[0].status, p.music[0].analysis) == ("chosen", None)
    assert got["step"] == p.step != "music"  # la canción sigue elegida: no vuelve atrás
    capsys.readouterr()
    assert main(["board", "sant-pau", "--json"]) == 0  # sin la canción, el storyboard lo dice; no se cae


def test_import_takes_a_free_slug_and_name_when_they_are_used(mac_a, tmp_path, songs):
    from tm.transfer import export, import_file

    path = export("sant-pau", db=mac_a["db"])
    got = import_file(path, db=mac_a["db"])  # en el mismo Mac: el montaje ya está
    assert (got["slug"], got["title"]) == ("sant-pau-2", "Sant Pau en familia 2")
    assert config.collection_dir("sant-pau-2") != config.collection_dir("sant-pau")
    assert collection.info(config.collection_dir("sant-pau-2"))["title"] == "Sant Pau en familia 2"



def test_import_shortens_a_long_name_from_before_names_at_a_word(mac_a, songs):
    """Un montaje de antes de los nombres se exporta con lo que escribió la persona, que no tiene límite: al importarlo,
    el nombre se corta en una palabra para caber en 40 caracteres, en vez de rechazar el archivo."""
    from tm.transfer import export, import_file

    p = load("sant-pau")
    p.title = None
    save(p)
    (config.project_dir("sant-pau") / "app.json").write_text(
        json.dumps({"draft": {"text": "Viaje a Marruecos con amigos en Septiembre"}}))
    got = import_file(export("sant-pau", db=mac_a["db"]), db=mac_a["db"])
    assert got["title"] == "Viaje a Marruecos con amigos en"
    assert load(got["slug"]).title == "Viaje a Marruecos con amigos en"

def _zip(path, members):
    with zipfile.ZipFile(path, "w") as z:
        for name, data in members.items():
            z.writestr(name, json.dumps(data))
    return path


@pytest.mark.parametrize("make, said", [
    (lambda d: _zip(d / "sant-pau.zip", {}), "Ese archivo no es un montaje: tiene que acabar en .montaje."),
    (lambda d: (d / "roto.montaje").write_bytes(b"PK\x03\x04 nada") and d / "roto.montaje",
     "El archivo .montaje está dañado: no se puede abrir."),
    (lambda d: _zip(d / "sin.montaje", {"state.json": {}}), "El archivo .montaje está dañado: no se puede abrir."),
    (lambda d: _zip(d / "nuevo.montaje", {"manifest.json": {"format": 2}, "state.json": {}, "ids.json": {}}),
     "Este montaje viene de una versión más nueva de Montajes: actualiza la app en este Mac para importarlo."),
])
def test_import_refusals(tmp_path, tmp_tm_home, make, said, capsys):
    from tm.cli import main

    path = make(tmp_path)
    assert main(["import", str(path), "--json"]) == 2
    assert capsys.readouterr().err.strip() == said
    assert not config.collections_dir().exists() or not any(config.collections_dir().iterdir())


# tm title


def _alone(slug, title=None):
    p = make_project(slug)
    p.title = title
    collection.new_alone(p)


def test_title_is_trimmed_and_the_lone_collection_follows(tmp_tm_home, capsys):
    from tm.cli import main

    _alone("viaje-a-marruecos-con-amigos-en-septiemb")
    assert main(["title", "viaje-a-marruecos-con-amigos-en-septiemb", "--", "  Marruecos ", " con amigos "]) == 0
    assert capsys.readouterr().out.strip() == "Marruecos con amigos"
    assert load("viaje-a-marruecos-con-amigos-en-septiemb").title == "Marruecos con amigos"
    cdir = config.collection_dir("viaje-a-marruecos-con-amigos-en-septiemb")
    assert collection.info(cdir)["title"] == "Marruecos con amigos"


def test_title_of_a_montaje_with_siblings_leaves_the_collection_alone(tmp_tm_home):
    _alone("disney")
    p = make_project("disney-corto")
    save_in = collection._place(config.collection_dir("disney"), p)
    assert save_in.exists()
    collection.set_title("disney-corto", "Disney en corto")
    assert collection.info(config.collection_dir("disney"))["title"] == "disney"


@pytest.mark.parametrize("text, said", [
    ("Marruecos", "Ya tienes un montaje con ese nombre"),
    ("  marruecos ", "Ya tienes un montaje con ese nombre"),
    ("   ", "El nombre no puede quedar vacío."),
    ("x" * 41, "El nombre puede tener como mucho 40 caracteres."),
])
def test_title_refusals(tmp_tm_home, text, said, capsys):
    from tm.cli import main

    _alone("marruecos", "Marruecos")
    _alone("laia")
    capsys.readouterr()
    assert main(["title", "laia", "--", text]) == 2
    assert capsys.readouterr().err.strip() == said
    assert load("laia").title is None


def test_title_keeps_its_own_name_and_takes_forty_characters(tmp_tm_home):
    _alone("marruecos", "Marruecos")
    assert collection.set_title("marruecos", "marruecos") == "marruecos"  # el suyo no cuenta como de otro
    assert collection.set_title("marruecos", "x" * 40) == "x" * 40


def test_new_with_a_title(tmp_tm_home, capsys):
    from tm.cli import main

    assert main(["new", "cumple", "--from", "2026-05-01", "--to", "2026-05-01", "--title", "Cumple de Laia"]) == 0
    assert load("cumple").title == "Cumple de Laia"
    assert collection.info(config.collection_dir("cumple"))["title"] == "Cumple de Laia"
    capsys.readouterr()
    assert main(["new", "otro", "--from", "2026-05-01", "--to", "2026-05-01", "--title", "cumple de laia"]) == 2
    assert capsys.readouterr().err.strip() == "Ya tienes un montaje con ese nombre"
    assert not (config.project_dir("otro") / "project.json").exists()


def test_summary_has_the_title(tmp_tm_home):
    from tm.summary import summary

    _alone("laia", "Cumple de Laia")
    assert summary(load("laia"))["title"] == "Cumple de Laia"
