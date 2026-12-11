import json
from datetime import datetime

from conftest import make_project
from tm.cli import main
from tm.project import Asset, EditItem, EditSpec, MusicCandidate, Timeline
from tm.summary import summary


def asset(uuid, kind, preview=None):
    return Asset(uuid=uuid, kind=kind, filename=f"{uuid}.jpg", created=datetime(2026, 11, 29, 10), width=100, height=100,
                 previews=[preview] if preview else [])


def chosen_song():
    return MusicCandidate(id="m1", title="Canción", url="u", reason="r", status="chosen")


def edit_with(uuids):
    return EditSpec(style="epic-trailer", opening="title", items=[EditItem(uuid=u) for u in uuids])


def timeline_of(duration):
    return Timeline(fps=30, duration=duration, music_id="m1", music_offset=0, items=[])


def test_step_follows_project_state(tmp_tm_home):
    p = make_project("demo")
    assert summary(p)["step"] == "nuevo"               # sin material
    p.assets = [asset("a1", "photo")]
    assert summary(p)["step"] == "material"            # con material, sin despensa aprobada
    p.pantry_ok = True
    assert summary(p)["step"] == "listen"             # sin imprescindibles: directo a escuchar
    p.listen_ok = True
    assert summary(p)["step"] == "music"              # sin canción elegida
    p.music = [chosen_song()]
    assert summary(p)["step"] == "guion"               # sin montaje
    p.edit = edit_with(["a1"])
    assert summary(p)["step"] == "board"               # sin línea de tiempo
    p.timeline = timeline_of(12.0)
    assert summary(p)["step"] == "draft"               # sin borrador
    p.renders = [{"quality": "draft", "path": "/x.mp4", "seconds": 12.0, "at": "2026-12-07T10:00:00"}]
    assert summary(p)["step"] == "final"
    p.renders.append({"quality": "final", "path": "/y.mp4", "seconds": 12.0, "at": "2026-12-07T11:00:00"})
    assert summary(p)["step"] == "done"


def test_summary_has_flow_and_approved(tmp_tm_home):
    p = make_project("demo")
    assert (summary(p)["flow"], summary(p)["approved"]) == (0, {})
    p.flow, p.approved = 2, {"guion": "2026-12-08T10:00:00"}
    assert (summary(p)["flow"], summary(p)["approved"]) == (2, {"guion": "2026-12-08T10:00:00"})


def test_cover_prefers_first_shot_then_first_asset(tmp_tm_home):
    p = make_project("demo")
    p.assets = [asset("a1", "photo", preview="/p1.jpg"), asset("a2", "photo", preview="/p2.jpg")]
    assert summary(p)["cover"] == "/p1.jpg"
    p.edit = edit_with(["a2"])
    assert summary(p)["cover"] == "/p2.jpg"


def test_cli_list_json_survives_a_broken_project(tmp_tm_home, capsys):
    main(["new", "bueno", "--from", "2026-11-29", "--to", "2026-11-29"])
    broken = tmp_tm_home / "proyectos" / "roto"
    broken.mkdir(parents=True)
    (broken / "project.json").write_text("{")
    capsys.readouterr()
    assert main(["list", "--json"]) == 0
    rows = {r["slug"]: r for r in json.loads(capsys.readouterr().out)}
    assert rows["bueno"]["step"] == "nuevo" and "error" in rows["roto"]


def test_cli_status_json(tmp_tm_home, capsys):
    main(["new", "demo", "--kind", "summary", "--seconds", "180", "--from", "2026-11-29", "--to", "2026-11-29"])
    capsys.readouterr()
    assert main(["status", "demo", "--json"]) == 0
    d = json.loads(capsys.readouterr().out)
    assert d["kind"] == "summary" and d["target_seconds"] == 180 and d["step"] == "nuevo"


def test_cli_status_json_missing_project(tmp_tm_home, capsys):
    assert main(["status", "nada", "--json"]) == 1
    assert "no existe" in capsys.readouterr().err


def test_step_nuevo_material_and_old_project(tmp_tm_home):
    p = make_project("demo")
    assert summary(p)["step"] == "nuevo"
    p.assets = [asset("a1", "photo")]
    assert summary(p)["step"] == "material"
    p.pantry_ok = True
    assert summary(p)["step"] == "listen"
    old = make_project("viejo")  # Marruecos, Sant Pau: material y montaje, sin pantry_ok
    old.assets = [asset("a1", "photo")]
    old.edit = edit_with(["a1"])
    assert summary(old)["step"] == "music"
    old.music = [chosen_song()]
    assert summary(old)["step"] == "board"


def test_summary_material_counts(tmp_tm_home):
    p = make_project("demo")
    v1, v2 = asset("v1", "video"), asset("v2", "video")
    v1.original, v1.story = "/o.mov", [{"start": 0, "end": 1, "text": "x"}]
    ph = [asset(f"p{i}", "photo") for i in range(4)]
    ph[0].group, ph[1].status, ph[2].description = "g1", "suggested", "algo"
    ph[0].place, ph[1].place, ph[2].place, ph[3].place, v1.place = "Sant Pau", "Sant Pau", "Gràcia", "Born", "Sant Pau"
    ph[0].pantry = ph[1].pantry = True
    ph[0].sure = True
    p.assets = [v1, v2, *ph]
    p.must_haves = [{"text": "a", "uuid": "p0"}, {"text": "b"}]
    m = summary(p)["material"]
    assert m["places"][0] == "Sant Pau" and len(m["places"]) == 3
    del m["places"]
    assert m == {"videos": 2, "downloaded": 1, "described_videos": 1, "photos": 4, "grouped": 2, "described_photos": 1,
                 "musts": 2, "musts_found": 1, "pantry": 2, "sure": 1, "ok": False,
                 "date_from": "2026-11-29", "date_to": "2026-11-29", "days": []}
    assert summary(make_project("vacio"))["material"]["places"] == []


def test_assets_and_song_without_pantry_or_edit_is_material(tmp_tm_home):
    p = make_project("demo")
    p.assets = [asset("a1", "photo")]
    p.music = [chosen_song()]
    assert summary(p)["step"] == "material"  # Claude propone la despensa antes del guion


def test_step_must_listen_music_in_order(tmp_tm_home):
    p = make_project("demo")
    p.assets = [asset("a1", "photo")]
    p.pantry_ok = True
    p.must_haves = [{"text": "el quad"}]
    assert summary(p)["step"] == "must"
    p.musts_ok = True
    assert summary(p)["step"] == "listen" and summary(p)["musts_ok"] is True
    p.listen_ok = True
    assert summary(p)["step"] == "music" and summary(p)["listen_ok"] is True
    p.music = [chosen_song()]
    assert summary(p)["step"] == "guion"


def test_step_without_musts_goes_straight_to_listen(tmp_tm_home):
    p = make_project("demo")
    p.assets = [asset("a1", "photo")]
    p.pantry_ok = True
    assert summary(p)["step"] == "listen"


def test_old_projects_skip_must_and_listen(tmp_tm_home):
    p = make_project("viejo")
    p.assets = [asset("a1", "photo")]
    p.must_haves = [{"text": "x"}]
    p.edit = edit_with(["a1"])
    assert summary(p)["step"] == "music"  # con montaje, sin canción
    p.pantry_ok = True
    assert summary(p)["step"] == "music"
    p.edit, p.music = None, [chosen_song()]
    assert summary(p)["step"] == "guion"  # canción sin montaje, con despensa aprobada


def test_covers_offer_other_pictures_after_the_cover(tmp_tm_home):
    # the home page gives each montaje of the same trip a different picture: the cover first, then the hero shots,
    # the other shots and the rest of the material, each once
    p = make_project("demo")
    p.assets = [asset(u, "photo", preview=f"/{u}.jpg") for u in ("a1", "a2", "a3", "a4")] + [asset("a5", "photo")]
    p.edit = edit_with(["a2", "a3", "a2"])
    p.edit.items[1].emphasis = "hero"
    s = summary(p)
    assert s["cover"] == "/a2.jpg"
    assert s["covers"] == ["/a2.jpg", "/a3.jpg", "/a1.jpg", "/a4.jpg"]
    assert summary(make_project("empty"))["covers"] == []
