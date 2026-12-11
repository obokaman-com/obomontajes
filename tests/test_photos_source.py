from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import cv2
import numpy as np
import pytest

from tm.photos_source import ExportError, edit_stamps, export_originals, query, same_timing
from tm.project import Source
from tm.sheets import contact_sheet

CET = timezone(timedelta(hours=1))
SANT_PAU_BBOX = (41.33, 1.72, 41.46, 1.86)


@dataclass
class FakeScore:
    values: dict

    def asdict(self):
        return self.values


@dataclass
class FakeExif:
    duration: float | None


@dataclass
class FakePhoto:
    uuid: str
    original_filename: str
    date: datetime
    ismovie: bool = False
    favorite: bool = False
    width: int = 4000
    height: int = 3000
    location: tuple = (None, None)
    score: FakeScore = field(default_factory=lambda: FakeScore({"overall": 0.5, "curation": 0.5, "behavioral": None}))
    path_derivatives: list = field(default_factory=list)
    exif_info: FakeExif = field(default_factory=lambda: FakeExif(None))
    hasadjustments: bool = False
    shared: bool = False  # la copia que guarda Fotos de una foto de un álbum compartido


class FakePhotosDB:
    def __init__(self, photos):
        self._photos = photos
        self.library_path = "/nonexistent"

    def photos(self, uuid=None, from_date=None, to_date=None):
        out = self._photos
        if uuid is not None:
            out = [p for p in out if p.uuid in uuid]
        return out


@pytest.fixture
def fake_db(tmp_path):
    prev = tmp_path / "prev.jpeg"
    cv2.imwrite(str(prev), np.zeros((30, 40, 3), np.uint8))
    return FakePhotosDB([
        FakePhoto("uuid-1", "IMG_1.HEIC", datetime(2026, 11, 29, 12, 25, tzinfo=CET), location=(41.384, 1.806),
                  score=FakeScore({"overall": 0.79, "curation": 0.9, "behavioral": None}), path_derivatives=[str(prev)]),
        FakePhoto("uuid-2", "dji_fly_20261129_163246_0126.mp4", datetime(2026, 11, 29, 16, 32, tzinfo=CET),
                  ismovie=True, width=3840, height=2880, exif_info=FakeExif(103.0)),
        FakePhoto("uuid-3", "IMG_0.HEIC", datetime(2026, 11, 28, 23, 30, tzinfo=CET), location=(41.384, 1.806)),
        FakePhoto("uuid-4", "IMG_BCN.HEIC", datetime(2026, 11, 29, 9, 0, tzinfo=CET), location=(41.38, 2.17)),
    ])


SRC = Source(kind="photos", date_from=date(2026, 11, 29), date_to=date(2026, 11, 29), bbox=SANT_PAU_BBOX)


def test_query_leaves_out_the_shared_album_copy_of_a_photo_already_in_the_library():
    own = FakePhoto("own", "IMG_8297.HEIC", datetime(2026, 11, 29, 14, 5, 53, 100000, tzinfo=CET), width=4032)
    # la misma foto en un álbum compartido: otra uuid, menos resolución y la hora en UTC (el mismo instante)
    copy = FakePhoto("copy", "IMG_8297.HEIC", datetime(2026, 11, 29, 13, 5, 53, tzinfo=timezone.utc), width=2049,
                     shared=True)
    theirs = FakePhoto("theirs", "IMG_9001.HEIC", datetime(2026, 11, 29, 15, 0, tzinfo=timezone.utc), shared=True)
    late = FakePhoto("late", "IMG_8297.HEIC", datetime(2026, 11, 29, 18, 0, tzinfo=CET), shared=True)  # otra foto
    got = query(SRC, db=FakePhotosDB([own, copy, theirs, late]))
    assert sorted(a.uuid for a in got) == ["late", "own", "theirs"]


def test_query_leaves_out_the_shared_copies_of_a_video_even_with_another_extension():
    own = FakePhoto("own", "IMG_8394.MOV", datetime(2026, 11, 29, 22, 40, 28, tzinfo=CET), ismovie=True)
    # Fotos guarda el vídeo de un álbum compartido como .mp4, y una vez por álbum
    a1 = FakePhoto("a1", "IMG_8394.mp4", datetime(2026, 11, 29, 21, 40, 28, tzinfo=timezone.utc), ismovie=True,
                   shared=True)
    a2 = FakePhoto("a2", "IMG_8394.mp4", datetime(2026, 11, 29, 21, 40, 28, tzinfo=timezone.utc), ismovie=True,
                   shared=True)
    assert [a.uuid for a in query(SRC, db=FakePhotosDB([own, a1, a2]))] == ["own"]


def test_query_keeps_one_of_the_copies_of_a_photo_shared_in_two_albums():
    b1 = FakePhoto("b1", "IMG_9001.HEIC", datetime(2026, 11, 29, 15, 0, tzinfo=timezone.utc), shared=True)
    b2 = FakePhoto("b2", "IMG_9001.HEIC", datetime(2026, 11, 29, 15, 0, tzinfo=timezone.utc), shared=True)
    assert [a.uuid for a in query(SRC, db=FakePhotosDB([b1, b2]))] == ["b1"]


def _share_library(tmp_path, share_uuids):
    """Fototeca mínima con la base de datos de Fotos: ZCOLLECTIONSHARE no nulo = copia de un álbum compartido."""
    import sqlite3

    lib = tmp_path / "Lib.photoslibrary"
    (lib / "database").mkdir(parents=True)
    con = sqlite3.connect(lib / "database" / "Photos.sqlite")
    con.execute("create table ZASSET (ZUUID text, ZCOLLECTIONSHARE integer, ZDURATION float)")
    con.execute("insert into ZASSET values ('own', null, null)")
    for u in share_uuids:
        con.execute("insert into ZASSET values (?, 7, null)", (u,))
    con.commit()
    con.close()
    return lib


def test_query_leaves_out_the_collection_share_copy_when_the_own_photo_exists(tmp_path):
    # desde macOS 26 las copias de álbumes compartidos no llevan shared=True: solo ZCOLLECTIONSHARE las delata
    own = FakePhoto("own", "IMG_8297.HEIC", datetime(2026, 11, 29, 14, 5, 53, 100000, tzinfo=CET))
    copy = FakePhoto("copy", "IMG_8297.HEIC", datetime(2026, 11, 29, 13, 5, 53, tzinfo=timezone.utc))
    db = FakePhotosDB([own, copy])
    db.library_path = str(_share_library(tmp_path, ["copy"]))
    assert [a.uuid for a in query(SRC, db=db)] == ["own"]


def test_query_keeps_one_collection_share_copy_when_there_is_no_own_photo(tmp_path):
    c1 = FakePhoto("c1", "IMG_9001.HEIC", datetime(2026, 11, 29, 15, 0, tzinfo=timezone.utc))
    c2 = FakePhoto("c2", "IMG_9001.HEIC", datetime(2026, 11, 29, 15, 0, tzinfo=timezone.utc))
    db = FakePhotosDB([c1, c2])
    db.library_path = str(_share_library(tmp_path, ["c1", "c2"]))
    assert [a.uuid for a in query(SRC, db=db)] == ["c1"]


def test_query_takes_previews_of_collection_share_copies_from_their_own_folder(tmp_path):
    lib = _share_library(tmp_path, ["0abc-uuid"])
    folder = lib / "scopes" / "collectionshare" / "resources" / "derivatives" / "masters" / "0"
    folder.mkdir(parents=True)
    small, big = folder / "0abc-uuid_1_105_c.jpeg", folder / "0abc-uuid_4_5005_c.jpeg"
    small.write_bytes(b"x" * 10)
    big.write_bytes(b"x" * 100)
    (folder / "0zzz-other_4_5005_c.jpeg").write_bytes(b"x" * 1000)
    db = FakePhotosDB([FakePhoto("0abc-uuid", "IMG_1.HEIC", datetime(2026, 11, 29, 12, 0, tzinfo=CET))])
    db.library_path = str(lib)
    assert query(SRC, db=db)[0].previews == [str(big)]


def test_query_filters_by_local_date_and_keeps_unlocated_videos(fake_db):
    assets = query(SRC, db=fake_db)
    assert {a.filename for a in assets} == {"IMG_1.HEIC", "dji_fly_20261129_163246_0126.mp4"}


def test_query_maps_scores_and_previews(fake_db):
    a = next(a for a in query(SRC, db=fake_db) if a.filename == "IMG_1.HEIC")
    assert a.scores["overall"] == pytest.approx(0.79)
    assert "behavioral" not in a.scores  # los None no se guardan
    assert a.favorite is False and a.previews and a.kind == "photo"


def test_query_maps_video_duration_and_kind(fake_db):
    v = next(a for a in query(SRC, db=fake_db) if a.kind == "video")
    assert v.duration == pytest.approx(103.0) and (v.width, v.height) == (3840, 2880)


def test_export_reports_missing(fake_db, tmp_path):
    def export_one(photo, dest, edited=False):
        if photo.uuid == "uuid-2":
            return []  # osxphotos "missing": no hay archivo aunque el proceso termine bien
        out = dest / photo.original_filename
        out.write_bytes(b"x")
        return [str(out)]

    with pytest.raises(ExportError) as e:
        export_originals(["uuid-1", "uuid-2"], tmp_path, db=fake_db, export_one=export_one)
    assert e.value.missing == ["uuid-2"] and "Fotos" in e.value.hint


def test_export_returns_paths(fake_db, tmp_path):
    def export_one(photo, dest, edited=False):
        out = dest / photo.original_filename
        out.write_bytes(b"x")
        return [str(out)]

    got = export_originals(["uuid-1"], tmp_path, db=fake_db, export_one=export_one)
    assert got == {"uuid-1": tmp_path / "uuid-1"[:8] / "IMG_1.HEIC"}


def test_contact_sheet_grid(tmp_path):
    imgs = []
    for i in range(7):
        p = tmp_path / f"{i}.jpg"
        cv2.imwrite(str(p), np.full((300, 400, 3), i * 30, np.uint8))
        imgs.append(p)
    out = contact_sheet(imgs, tmp_path / "sheet.jpg", cols=3, cell=200, label=lambda p: p.stem)
    sheet = cv2.imread(str(out))
    assert sheet.shape[1] == 3 * 200 and sheet.shape[0] >= 3 * 150


def test_video_duration_falls_back_to_library_db(tmp_path):
    import sqlite3

    lib = tmp_path / "Lib.photoslibrary"
    (lib / "database").mkdir(parents=True)
    con = sqlite3.connect(lib / "database" / "Photos.sqlite")
    con.execute("create table ZASSET (ZUUID text, ZDURATION float)")
    con.execute("insert into ZASSET values ('uuid-2', 11.8)")
    con.commit()
    con.close()
    db = FakePhotosDB([FakePhoto("uuid-2", "dji_fly_x.mp4", datetime(2026, 11, 29, 16, 0, tzinfo=CET), ismovie=True)])
    db.library_path = str(lib)
    v = query(SRC, db=db)[0]
    assert v.duration == pytest.approx(11.8)


def test_export_keeps_files_whose_names_differ_only_in_case(fake_db, tmp_path):
    def export_one(photo, dest, edited=False):
        out = dest / "IMG_9725.mov"  # el disco del Mac no distingue IMG_9725.mov de IMG_9725.MOV
        out.write_bytes(photo.uuid.encode())
        return [str(out)]

    got = export_originals(["uuid-1", "uuid-2"], tmp_path, db=fake_db, export_one=export_one)
    assert got["uuid-1"] != got["uuid-2"]
    assert got["uuid-1"].read_bytes() == b"uuid-1" and got["uuid-2"].read_bytes() == b"uuid-2"


def _library(tmp_path, rows):
    import sqlite3

    lib = tmp_path / "Lib.photoslibrary"
    (lib / "database").mkdir(parents=True)
    con = sqlite3.connect(lib / "database" / "Photos.sqlite")
    con.execute("create table ZASSET (ZUUID text, ZADJUSTMENTSSTATE int, ZADJUSTMENTTIMESTAMP float)")
    con.executemany("insert into ZASSET values (?, ?, ?)", rows)
    con.commit()
    con.close()
    return lib


def test_edit_stamps_are_the_photos_edited_in_photos(tmp_path):
    lib = _library(tmp_path, [("uuid-1", 2, 812304303.0158), ("uuid-3", 0, None)])
    assert edit_stamps(["uuid-1", "uuid-3", "uuid-9"], lib) == {"uuid-1": 812304303}
    assert edit_stamps(["uuid-1"], tmp_path / "nada") == {}


def test_edit_stamps_unreadable_db(tmp_path):
    lib = tmp_path / "Lib.photoslibrary"
    (lib / "database").mkdir(parents=True)
    (lib / "database" / "Photos.sqlite").write_bytes(b"esto no es una base de datos" * 100)
    assert edit_stamps(["uuid-1"], lib) == {}  # el render no se cae: sigue con los originales


def _timed_library(tmp_path, rows):
    """La fototeca con lo que dice si una edición de un vídeo cambia sus tiempos: `ZASSET.ZDURATION`, lo que dura
    editado (una cámara lenta, más; un recorte, menos), y `ZEXTENDEDATTRIBUTES.ZDURATION`, lo que dura el original.
    `rows`: (uuid, estado de la edición, marca, tipo 0 foto/1 vídeo, subtipo 101 cámara lenta, editado, original)."""
    import sqlite3

    lib = tmp_path / "Lib.photoslibrary"
    (lib / "database").mkdir(parents=True)
    con = sqlite3.connect(lib / "database" / "Photos.sqlite")
    con.execute("create table ZASSET (Z_PK integer primary key, ZUUID text, ZADJUSTMENTSSTATE int, "
                "ZADJUSTMENTTIMESTAMP float, ZKIND int, ZKINDSUBTYPE int, ZDURATION float)")
    con.execute("create table ZEXTENDEDATTRIBUTES (ZASSET int, ZDURATION float)")
    for k, (u, state, stamp, kind, sub, shown, orig) in enumerate(rows, 1):
        con.execute("insert into ZASSET values (?, ?, ?, ?, ?, ?, ?)", (k, u, state, stamp, kind, sub, shown))
        con.execute("insert into ZEXTENDEDATTRIBUTES values (?, ?)", (k, orig))
    con.commit()
    con.close()
    return lib


def test_a_video_edit_that_keeps_its_timing_is_the_only_one_drawn_edited(tmp_path):
    """Un vídeo girado o con color en Fotos dura lo mismo: se dibuja editado (Albert, México: uno girado salía
    tumbado). Una cámara lenta o un recorte cambian los tiempos, sobre los que se miden sus tramos: el original."""
    lib = _timed_library(tmp_path, [("rot", 2, 7.0, 1, 0, 61.138, 61.138), ("slow", 2, 8.0, 1, 101, 30.9, 10.3),
                                    ("trim", 2, 9.0, 1, 0, 8.0, 20.0), ("plain", 0, None, 1, 0, 5.0, 5.0),
                                    ("photo", 2, 6.0, 0, 0, 0.0, None)])
    assert same_timing(["rot", "slow", "trim", "plain", "photo"], lib) == {"rot"}
    assert same_timing(["rot"], tmp_path / "nada") == set()
    old = _library(tmp_path / "vieja", [("rot", 2, 7.0)])  # una fototeca sin esos campos: el original, como siempre
    assert same_timing(["rot"], old) == set()


def test_a_video_edited_in_photos_without_new_timing_is_exported_edited(tmp_path):
    t = datetime(2026, 11, 29, 12, tzinfo=CET)
    db = FakePhotosDB([FakePhoto("rot", "IMG_1.MOV", t, ismovie=True, hasadjustments=True),
                       FakePhoto("slow", "IMG_2.MOV", t, ismovie=True, hasadjustments=True)])
    db.library_path = str(_timed_library(tmp_path, [("rot", 2, 7.0, 1, 0, 61.1, 61.1), ("slow", 2, 8.0, 1, 101, 30.9, 10.3)]))
    asked = {}

    def export_one(photo, dest, edited=False):
        asked[photo.uuid] = edited
        out = dest / Path(photo.original_filename).name
        out.write_bytes(b"x")
        return [str(out)]

    got = export_originals(["rot", "slow"], tmp_path / "out", db=db, export_one=export_one)
    assert asked == {"rot": True, "slow": False}
    assert got["rot"] == tmp_path / "out" / "rot" / "edited-7" / "IMG_1.MOV"
    assert got["slow"] == tmp_path / "out" / "slow" / "IMG_2.MOV"


def test_a_photo_edited_in_photos_is_exported_as_edited_in_its_own_folder(tmp_path):
    edited = FakePhoto("uuid-1", "IMG_1.HEIC", datetime(2026, 11, 29, 12, tzinfo=CET), hasadjustments=True)
    plain = FakePhoto("uuid-3", "IMG_0.HEIC", datetime(2026, 11, 29, 12, tzinfo=CET))
    video = FakePhoto("uuid-2", "IMG_2.MOV", datetime(2026, 11, 29, 12, tzinfo=CET), ismovie=True, hasadjustments=True)
    db = FakePhotosDB([edited, plain, video])
    db.library_path = str(_library(tmp_path, [("uuid-1", 2, 812304303.0), ("uuid-2", 2, 812300000.0)]))
    asked = {}

    def export_one(photo, dest, edited=False):
        asked[photo.uuid] = edited
        name = Path(photo.original_filename)
        out = dest / (name.stem + "_edited.heic" if edited else name.name)
        out.write_bytes(b"x")
        return [str(out)]

    got = export_originals(["uuid-1", "uuid-3", "uuid-2"], tmp_path / "out", db=db, export_one=export_one)
    assert asked == {"uuid-1": True, "uuid-3": False, "uuid-2": False}  # sin saber si sus tiempos cambian: el original
    assert got["uuid-1"] == tmp_path / "out" / "uuid-1" / "edited-812304303" / "IMG_1_edited.heic"
    assert got["uuid-3"] == tmp_path / "out" / "uuid-3" / "IMG_0.HEIC"


def test_the_library_opened_is_the_one_found_even_if_the_last_opened_one_cannot_be_read(monkeypatch, tmp_path):
    # macOS 27 no deja leer la preferencia de «última fototeca abierta», y PhotosDB() sin ruta solo mira esa;
    # library_path() cae a la fototeca del sistema
    # osxphotos de mentira: el de verdad, al importarse, cambia el idioma de todo el proceso de tests
    import sys
    import types

    import tm.photos_source as ps

    lib = tmp_path / "Photos Library.photoslibrary"
    monkeypatch.setattr(ps, "library_path", lambda: lib)
    opened = []
    fake = types.SimpleNamespace(PhotosDB=lambda dbfile=None: opened.append(dbfile) or "db")
    monkeypatch.setitem(sys.modules, "osxphotos", fake)
    assert ps._db() == "db"
    assert opened == [str(lib)]


class RangedPhotosDB(FakePhotosDB):
    """Como Fotos: solo trae lo de entre `from_date` y `to_date`, y apunta cada consulta."""

    def __init__(self, photos):
        super().__init__(photos)
        self.asked = []

    def photos(self, uuid=None, from_date=None, to_date=None):
        self.asked.append((from_date, to_date))
        return [p for p in super().photos(uuid) if from_date <= p.date.replace(tzinfo=None) < to_date]


def test_query_with_loose_days_brings_only_those_days_and_asks_photos_for_each():
    """Albert: los cumples de Alex, un día por año; lo de entre medias (y lo sin GPS de esos años) no entra."""
    at = lambda y, m, d, h=18: datetime(y, m, d, h, tzinfo=CET)  # noqa: E731
    db = RangedPhotosDB([
        FakePhoto("c16a", "A.HEIC", at(2016, 4, 2)), FakePhoto("c16b", "B.HEIC", at(2016, 4, 3, 1)),
        FakePhoto("c18", "C.HEIC", at(2018, 4, 28), location=(40.4, -3.7)),  # la fiesta en otro sitio
        FakePhoto("otro", "D.HEIC", at(2017, 4, 2)), FakePhoto("medio", "E.HEIC", at(2020, 7, 1)),
    ])
    src = Source(kind="photos", ranges=[(date(2016, 4, 2), date(2016, 4, 3)), (date(2018, 4, 28), date(2018, 4, 28))])
    assert (src.date_from, src.date_to) == (date(2016, 4, 2), date(2018, 4, 28))
    assert [a.uuid for a in query(src, db=db)] == ["c16a", "c16b", "c18"]
    assert len(db.asked) == 2 and all((hi - lo).days <= 4 for lo, hi in db.asked)  # no lee los años de en medio


def test_days_are_parsed_sorted_and_joined_into_ranges():
    from tm.project import parse_days

    assert parse_days("2017-04-01, 2016-04-03,2016-04-02,2018-04-28..2018-04-29,2016-04-02") == [
        (date(2016, 4, 2), date(2016, 4, 3)), (date(2017, 4, 1), date(2017, 4, 1)),
        (date(2018, 4, 28), date(2018, 4, 29))]
    for bad in ("", "ayer", "2018-04-29..2018-04-28"):
        with pytest.raises(ValueError):
            parse_days(bad)
