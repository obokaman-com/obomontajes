"""Imprescindibles: tm must (guardar, --json, --ok, --add, --searched)."""
import json
from datetime import datetime

from conftest import make_project, project_file
from tm.cli import main
from tm.project import Asset, load, save


def setup(tmp_tm_home):
    p = make_project("demo")
    p.assets = [
        Asset(uuid="AAAA1111-x", kind="video", filename="a.mov", created=datetime(2026, 11, 29, 10), width=1, height=1,
              duration=12.5, previews=["/p/a.jpg"]),
        Asset(uuid="BBBB2222-x", kind="photo", filename="b.jpg", created=datetime(2026, 11, 29, 11), width=1, height=1),
    ]
    save(p)


def musts(capsys):
    capsys.readouterr()
    assert main(["must", "demo", "--json"]) == 0
    return json.loads(capsys.readouterr().out)


def test_view_has_found_missing_and_note(tmp_tm_home, tmp_path, capsys):
    setup(tmp_tm_home)
    f = tmp_path / "m.json"
    f.write_text(json.dumps([{"text": "el quad", "uuid": "AAAA1111", "note": "pasa rozando en el 0:15", "window": [14, 16]},
                             {"text": "el atardecer"}, {"text": "fantasma", "uuid": "AAAA1111-x"}]))
    assert main(["must", "demo", str(f), "--searched"]) == 0
    v = musts(capsys)
    assert v["searched"] is True and v["ok"] is False
    first, second, _ = v["items"]
    assert first == {"text": "el quad", "note": "pasa rozando en el 0:15", "uuid": "AAAA1111-x", "kind": "video",
                     "thumb": "/p/a.jpg", "duration": 12.5, "window": [14, 16], "found": True,
                     "rejected": [], "created": "2026-11-29T10:00:00", "place": None, "original": None}
    assert second["found"] is False and second["uuid"] is None and second["thumb"] is None and second["note"] is None
    assert second["created"] is None and second["original"] is None


def test_dangling_uuid_is_not_found(tmp_tm_home, capsys):
    setup(tmp_tm_home)
    p = load("demo")
    p.must_haves = [{"text": "x", "uuid": "ZZZZ"}]
    save(p)
    assert musts(capsys)["items"][0]["found"] is False


def test_save_without_searched_keeps_it_and_clears_ok(tmp_tm_home, tmp_path):
    setup(tmp_tm_home)
    p = load("demo")
    p.musts_searched, p.musts_ok = True, True
    save(p)
    f = tmp_path / "m.json"
    f.write_text(json.dumps([{"text": "a"}]))
    assert main(["must", "demo", str(f)]) == 0
    p = load("demo")
    assert p.musts_searched is True and p.musts_ok is False


def test_ok_even_with_an_empty_list(tmp_tm_home):
    setup(tmp_tm_home)
    assert main(["must", "demo", "--ok"]) == 0
    assert load("demo").musts_ok is True


def test_add_normalises_and_resets_flags(tmp_tm_home):
    setup(tmp_tm_home)
    p = load("demo")
    p.musts_searched = p.musts_ok = True
    save(p)
    assert main(["must", "demo", "--add", "  el   mercado \n de noche  "]) == 0
    p = load("demo")
    assert p.must_haves == [{"text": "el mercado de noche"}] and not p.musts_ok and not p.musts_searched
    assert main(["must", "demo", "--add", "x" * 300]) == 0
    assert len(load("demo").must_haves[1]["text"]) == 200


def test_add_refused_at_twelve(tmp_tm_home, capsys):
    setup(tmp_tm_home)
    p = load("demo")
    p.must_haves = [{"text": f"m{i}"} for i in range(12)]
    p.musts_ok = True
    save(p)
    before = project_file("demo").read_bytes()
    assert main(["must", "demo", "--add", "uno más"]) == 2
    assert "12" in capsys.readouterr().err
    assert project_file("demo").read_bytes() == before


def test_file_does_not_combine_with_flags(tmp_tm_home, tmp_path):
    setup(tmp_tm_home)
    f = tmp_path / "m.json"
    f.write_text("[]")
    assert main(["must", "demo", str(f), "--ok"]) == 2
    assert main(["must", "demo", "--json", "--add", "x"]) == 2


def test_unknown_uuid_in_file_is_refused_and_leaves_project(tmp_tm_home, tmp_path):
    setup(tmp_tm_home)
    before = project_file("demo").read_bytes()
    f = tmp_path / "m.json"
    f.write_text(json.dumps([{"text": "x", "uuid": "NOPE"}]))
    assert main(["must", "demo", str(f)]) == 2
    assert project_file("demo").read_bytes() == before


def test_saving_the_same_list_again_keeps_alberts_ok(tmp_tm_home, tmp_path):
    setup(tmp_tm_home)
    f = tmp_path / "m.json"
    f.write_text(json.dumps([{"text": "el quad", "uuid": "AAAA1111"}, {"text": "el atardecer"}]))
    assert main(["must", "demo", str(f), "--searched"]) == 0
    assert main(["must", "demo", "--ok"]) == 0
    # mismos textos y uuids (el abreviado también): lo ya confirmado sigue valiendo
    f.write_text(json.dumps([{"text": "el quad", "uuid": "AAAA1111", "note": "otra nota"}, {"text": "el atardecer"}]))
    assert main(["must", "demo", str(f), "--searched"]) == 0
    p = load("demo")
    assert p.musts_ok is True and p.must_haves[0]["note"] == "otra nota"
    f.write_text(json.dumps([{"text": "el quad", "uuid": "BBBB2222"}, {"text": "el atardecer"}]))
    assert main(["must", "demo", str(f), "--searched"]) == 0
    assert load("demo").musts_ok is False


def test_json_is_a_read_and_takes_no_lock(tmp_tm_home, capsys, monkeypatch):
    import tm.cli

    setup(tmp_tm_home)

    def no_lock(slug):
        raise AssertionError("tm must --json tomó el cerrojo")

    monkeypatch.setattr(tm.cli, "locked", no_lock)
    assert musts(capsys)["ok"] is False


def two_found(tmp_path):
    """El quad encontrado (con ventana y nota de Claude), la cena en una foto, y un tercero sin encontrar."""
    f = tmp_path / "m.json"
    f.write_text(json.dumps([{"text": "el quad", "uuid": "AAAA1111", "window": [14, 16], "note": "pasa rozando"},
                             {"text": "la cena", "uuid": "BBBB2222"}, {"text": "el atardecer"}]))
    assert main(["must", "demo", str(f), "--searched"]) == 0
    assert main(["must", "demo", "--ok"]) == 0


def test_remove_takes_that_one_out_and_resets_ok_only(tmp_tm_home, tmp_path, capsys):
    setup(tmp_tm_home)
    two_found(tmp_path)
    p = load("demo")
    p.assets[1].pantry, p.assets[1].sure = True, True  # Claude la marcó «sí o sí» por ese imprescindible
    save(p)
    capsys.readouterr()
    assert main(["must", "demo", "--remove", "1"]) == 0
    assert capsys.readouterr().out.strip() == "quitado «la cena»: quedan 2"  # la app lee «quedan N»
    p = load("demo")
    assert [m["text"] for m in p.must_haves] == ["el quad", "el atardecer"]
    assert p.musts_ok is False and p.musts_searched is True  # nada nuevo que buscar
    assert p.assets[1].pantry is True and p.assets[1].sure is True  # la despensa no se toca


def test_remove_and_reject_refuse_out_of_range(tmp_tm_home, tmp_path, capsys):
    setup(tmp_tm_home)
    two_found(tmp_path)
    before = project_file("demo").read_bytes()
    for args in (["--remove", "3"], ["--remove", "-1"], ["--reject", "3"], ["--reject", "-1"]):
        capsys.readouterr()
        assert main(["must", "demo", *args]) == 2
        assert "no hay" in capsys.readouterr().err.lower()
    assert project_file("demo").read_bytes() == before


def test_reject_clears_the_find_keeps_the_text_and_remembers_it(tmp_tm_home, tmp_path, capsys):
    setup(tmp_tm_home)
    two_found(tmp_path)
    assert main(["must", "demo", "--reject", "0", "--hint", "  es  el rojo,\n al final  "]) == 0
    p = load("demo")
    assert p.must_haves[0] == {"text": "el quad", "rejected": ["AAAA1111-x"], "note": "es el rojo, al final"}
    assert p.must_haves[1]["uuid"] == "BBBB2222-x"
    assert p.musts_ok is False and p.musts_searched is False
    v = musts(capsys)["items"][0]
    assert v["found"] is False and v["uuid"] is None and v["window"] is None and v["rejected"] == ["AAAA1111-x"]


def test_reject_without_hint_drops_claudes_note(tmp_tm_home, tmp_path):
    setup(tmp_tm_home)
    two_found(tmp_path)
    assert main(["must", "demo", "--reject", "0"]) == 0
    assert load("demo").must_haves[0] == {"text": "el quad", "rejected": ["AAAA1111-x"]}


def test_reject_refuses_one_not_found(tmp_tm_home, tmp_path, capsys):
    setup(tmp_tm_home)
    two_found(tmp_path)
    assert main(["must", "demo", "--reject", "2"]) == 2
    assert "no tiene nada encontrado" in capsys.readouterr().err


def test_hint_goes_only_with_reject(tmp_tm_home, tmp_path):
    setup(tmp_tm_home)
    two_found(tmp_path)
    assert main(["must", "demo", "--remove", "0", "--hint", "x"]) == 2
    assert main(["must", "demo", "--remove", "0", "--reject", "1"]) == 2


def test_rejected_survive_claudes_save_and_a_rejected_pick_is_refused(tmp_tm_home, tmp_path, capsys):
    setup(tmp_tm_home)
    two_found(tmp_path)
    assert main(["must", "demo", "--reject", "0", "--hint", "el rojo"]) == 0
    before = project_file("demo").read_bytes()
    f = tmp_path / "again.json"
    # Claude vuelve a guardar la lista entera sin `rejected` y elige otra vez el mismo
    f.write_text(json.dumps([{"text": "el quad", "uuid": "AAAA1111"}, {"text": "la cena", "uuid": "BBBB2222"},
                             {"text": "el atardecer"}]))
    capsys.readouterr()
    assert main(["must", "demo", str(f), "--searched"]) == 2
    err = capsys.readouterr().err
    assert "Albert ya dijo" in err and "AAAA1111" in err and "«el quad»" in err
    assert project_file("demo").read_bytes() == before
    # sin encontrar, o con otro: se guarda y el rechazo sigue ahí
    f.write_text(json.dumps([{"text": "la cena", "uuid": "BBBB2222"}, {"text": "el quad", "note": "no hay otro"},
                             {"text": "el atardecer"}]))
    assert main(["must", "demo", str(f), "--searched"]) == 0
    assert load("demo").must_haves[1] == {"text": "el quad", "note": "no hay otro", "rejected": ["AAAA1111-x"]}
    f.write_text(json.dumps([{"text": "la cena", "uuid": "BBBB2222"}, {"text": "el quad", "uuid": "BBBB2222"},
                             {"text": "el atardecer"}]))
    assert main(["must", "demo", str(f), "--searched"]) == 0
    assert load("demo").must_haves[1]["rejected"] == ["AAAA1111-x"]


def test_expect_refuses_when_the_row_holds_another_must(tmp_tm_home, tmp_path, capsys):
    setup(tmp_tm_home)
    two_found(tmp_path)
    before = project_file("demo").read_bytes()
    for args in (["--remove", "1", "--expect", "el quad"], ["--reject", "0", "--expect", "la cena"],
                 ["--remove", "5", "--expect", "la cena"]):
        capsys.readouterr()
        assert main(["must", "demo", *args]) == 2
        assert "La lista ha cambiado: vuelve a mirarla." in capsys.readouterr().err
    assert project_file("demo").read_bytes() == before
    assert main(["must", "demo", "--remove", "1", "--expect", "la cena"]) == 0
    assert main(["must", "demo", "--reject", "0", "--expect", "el quad"]) == 0
    assert [m["text"] for m in load("demo").must_haves] == ["el quad", "el atardecer"]


def test_a_save_that_brings_back_a_removed_must_is_refused(tmp_tm_home, tmp_path, capsys):
    setup(tmp_tm_home)
    two_found(tmp_path)
    assert main(["must", "demo", "--remove", "1"]) == 0
    assert load("demo").musts_removed == ["la cena"]
    before = project_file("demo").read_bytes()
    f = tmp_path / "stale.json"  # Claude guarda la lista que leyó antes del «Quitar»
    f.write_text(json.dumps([{"text": "el quad", "uuid": "AAAA1111"}, {"text": "la cena", "uuid": "BBBB2222"},
                             {"text": "el atardecer"}]))
    capsys.readouterr()
    assert main(["must", "demo", str(f), "--searched"]) == 2
    err = capsys.readouterr().err
    assert "Albert quitó «la cena»" in err and "tm must demo --json" in err
    assert project_file("demo").read_bytes() == before
    # si la persona lo vuelve a añadir, ya no está quitado
    assert main(["must", "demo", "--add", "la cena"]) == 0
    assert load("demo").musts_removed == []
    assert main(["must", "demo", str(f), "--searched"]) == 0
