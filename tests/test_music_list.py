"""Música: tm music list --json y tm music choose."""
import json
from datetime import datetime

from conftest import make_project, project_file
from tm.cli import main
from tm.project import Asset, MusicAnalysis, MusicCandidate, Timeline, load, save


def analysis(n=1200, hz=10.0):
    return MusicAnalysis(bpm=120, beats=[], downbeats=[], sections=[], energy=[(i % 50) / 10 + 0.2 for i in range(n)],
                         energy_hz=hz, duration=n / hz)


def song(id, window=(10.0, 40.0), path="/m/x.m4a", an=True, status="proposed"):
    return MusicCandidate(id=id, title=f"Canción {id}", url="u", path=path, reason="porque sí", status=status,
                          analysis=analysis() if an else None, window=window)


def photo(uuid, hour, preview, **kw):
    return Asset(uuid=uuid, kind="photo", filename=f"{uuid}.jpg", created=datetime(2026, 11, 29, hour), width=1, height=1,
                 previews=[preview] if preview else [], **kw)


def listing(capsys):
    capsys.readouterr()
    assert main(["music", "list", "demo", "--json"]) == 0
    return json.loads(capsys.readouterr().out)


def test_env_is_300_values_between_0_and_1(tmp_tm_home, capsys):
    p = make_project("demo")
    p.music = [song("a")]
    save(p)
    v = listing(capsys)
    item = v["items"][0]
    assert len(item["env"]) == 300 and min(item["env"]) >= 0 and max(item["env"]) == 1
    assert item["window"] == [10.0, 40.0] and item["window_s"] == 30.0 and item["bpm"] == 120
    assert item["file"] == "/m/x.m4a" and item["duration"] == 120.0 and item["reason"] == "porque sí"


def test_env_of_a_short_window_and_without_energy(tmp_tm_home, capsys):
    p = make_project("demo")
    p.music = [song("a", window=(0.0, 1.0)), song("b", an=False, path=None)]
    save(p)
    a, b = listing(capsys)["items"]
    assert len(a["env"]) == 300 and 0 <= min(a["env"]) and max(a["env"]) <= 1
    assert b["env"] == [] and b["file"] is None and b["bpm"] is None and b["duration"] is None


def test_items_are_songs_with_a_window_whatever_their_status(tmp_tm_home, capsys):
    p = make_project("demo")
    p.music = [song("a", status="rejected"), song("b", window=None, status="rejected"), song("c", status="chosen")]
    save(p)
    v = listing(capsys)
    assert [i["id"] for i in v["items"]] == ["a", "c"] and v["chosen"] == "c" and v["favorite"] == "a"
    assert [i["status"] for i in v["items"]] == ["rejected", "chosen"]


def test_favorite_does_not_change_with_the_choice(tmp_tm_home, capsys):
    p = make_project("demo")
    p.music = [song("a"), song("b")]
    save(p)
    assert listing(capsys)["favorite"] == "a"
    assert main(["music", "choose", "demo", "b"]) == 0
    v = listing(capsys)
    assert v["favorite"] == "a" and v["chosen"] == "b"
    assert listing(capsys)["favorite"] == "a"


def test_empty_list(tmp_tm_home, capsys):
    save(make_project("demo"))
    assert listing(capsys) == {"chosen": None, "favorite": None, "items": []}


def test_images_sure_first_then_pantry_distinct_per_song(tmp_tm_home, capsys):
    p = make_project("demo")
    p.assets = [photo("a", 9, "/p/a.jpg"), photo("b", 10, "/p/b.jpg", pantry=True), photo("c", 11, "/p/c.jpg", pantry=True, sure=True),
                photo("d", 12, None, pantry=True), photo("e", 13, "/p/e.jpg", pantry=True, sure=True),
                photo("f", 14, "/p/f.jpg", pantry=False)]
    p.music = [song("1"), song("2"), song("3"), song("4"), song("5")]
    save(p)
    images = [i["image"] for i in listing(capsys)["items"]]
    assert images[:3] == ["/p/c.jpg", "/p/e.jpg", "/p/b.jpg"]  # sí o sí, luego la despensa
    assert images[3] == "/p/a.jpg" and images[4] is None  # luego lo sin decidir; sin más, null (nunca lo excluido)
    assert "/p/f.jpg" not in images and len({i for i in images if i}) == 4


def test_images_without_pantry_and_without_assets(tmp_tm_home, capsys):
    p = make_project("demo")
    p.assets = [photo("a", 9, "/p/a.jpg"), photo("b", 10, "/p/b.jpg")]
    p.music = [song("1"), song("2")]
    save(p)
    assert [i["image"] for i in listing(capsys)["items"]] == ["/p/a.jpg", "/p/b.jpg"]
    p.assets = []
    save(p)
    assert [i["image"] for i in listing(capsys)["items"]] == [None, None]


def test_choose_twice_keeps_the_timeline(tmp_tm_home):
    p = make_project("demo")
    p.music = [song("a"), song("b")]
    save(p)
    assert main(["music", "choose", "demo", "a"]) == 0
    p = load("demo")
    p.timeline = Timeline(fps=30, duration=12, music_id="a", music_offset=0, items=[])
    save(p)
    assert main(["music", "choose", "demo", "a"]) == 0
    assert load("demo").timeline is not None
    assert main(["music", "choose", "demo", "b"]) == 0  # otra canción sí la borra
    assert load("demo").timeline is None


def test_choose_same_song_with_window_applies_it_and_drops_the_timeline(tmp_tm_home):
    p = make_project("demo")
    p.music = [song("a")]
    save(p)
    assert main(["music", "choose", "demo", "a"]) == 0
    p = load("demo")
    p.timeline = Timeline(fps=30, duration=12, music_id="a", music_offset=0, items=[])
    save(p)
    assert main(["music", "choose", "demo", "a", "--window", "20,50"]) == 0
    p = load("demo")
    assert p.music[0].window == (20.0, 50.0) and p.timeline is None


def test_choose_unknown_id_is_refused(tmp_tm_home, capsys):
    p = make_project("demo")
    p.music = [song("a")]
    save(p)
    before = project_file("demo").read_bytes()
    assert main(["music", "choose", "demo", "zzz"]) == 2
    assert "zzz" in capsys.readouterr().err
    assert project_file("demo").read_bytes() == before


def test_adding_a_song_again_replaces_it_in_place_with_its_status(tmp_tm_home, monkeypatch):
    from tm import music

    p = make_project("demo")
    p.music = [song("a", status="chosen"), song("b")]
    save(p)
    monkeypatch.setattr(music, "fetch", lambda url: tmp_tm_home / "a.m4a")
    monkeypatch.setattr(music, "analyze", lambda path: analysis())
    monkeypatch.setattr(music, "best_window", lambda an, s: (5.0, 35.0))
    assert main(["music", "add", "demo", "u2", "--title", "Nueva", "--reason", "otra vez"]) == 0
    p = load("demo")
    assert [(m.id, m.status) for m in p.music] == [("a", "chosen"), ("b", "proposed")]
    assert p.music[0].title == "Nueva" and p.music[0].window == (5.0, 35.0)
    monkeypatch.setattr(music, "fetch", lambda url: tmp_tm_home / "c.m4a")
    assert main(["music", "add", "demo", "u3"]) == 0
    assert [(m.id, m.status) for m in load("demo").music] == [("a", "chosen"), ("b", "proposed"), ("c", "proposed")]
