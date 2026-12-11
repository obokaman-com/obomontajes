"""La despensa y «sí o sí»: tm pantry."""
import json
from datetime import datetime, timedelta

from tm import config
from tm.cli import main
from tm.project import Asset, load, save


def make(seconds=60, n=50):
    main(["new", "demo", "--kind", "trailer", "--seconds", str(seconds), "--from", "2026-11-29", "--to", "2026-11-30"])
    p = load("demo")
    t0 = datetime(2026, 11, 29, 9)
    p.assets = [Asset(uuid=f"u{i:03d}-aaaa", kind="photo", filename=f"{i}.jpg", created=t0 + timedelta(hours=i),
                      width=1, height=1, previews=[f"/p/{i}.jpg"]) for i in range(n)]
    save(p)
    return p


def put_in(n):
    p = load("demo")
    for i, a in enumerate(p.assets):
        a.pantry = i < n
    save(p)


def view(*extra):
    from tm import pantry

    return pantry.view(load("demo"), *extra)


def test_view_counts_and_verdict(tmp_tm_home):
    make(60)
    put_in(20)
    v = view()
    assert v["fit"] == 15 and v["count"] == 20 and v["verdict"] == "short" and v["total"] == 50
    put_in(30)
    assert view()["verdict"] == "just"
    put_in(45)
    assert view()["verdict"] == "plenty"
    assert view()["photos"] == 50 and view()["videos"] == 0 and view()["ok"] is False


def test_old_project_counts_edit_items(tmp_tm_home):
    make(60)
    p = load("demo")
    assert all(a.pantry is None and a.sure is False for a in p.assets)
    from tm import pantry
    from tm.project import EditSpec

    p.edit = EditSpec(style="x", opening="title", items=[{"uuid": "u001-aaaa"}, {"uuid": "u002-aaaa"}])
    assert pantry.view(p)["count"] == 2


def test_sure_implies_pantry_and_remove_clears_sure(tmp_tm_home):
    make()
    assert main(["pantry", "demo", "--sure", "u003"]) == 0
    a = load("demo").assets[3]
    assert a.sure and a.pantry is True
    assert main(["pantry", "demo", "--remove", "u003"]) == 0
    a = load("demo").assets[3]
    assert not a.sure and a.pantry is False
    assert main(["pantry", "demo", "--add", "u004", "u005"]) == 0
    assert main(["pantry", "demo", "--unsure", "u004"]) == 0
    assert load("demo").assets[5].pantry is True


def test_unknown_uuid_refused(tmp_tm_home, capsys):
    make()
    path = config.project_dir("demo") / "project.json"
    before = path.read_bytes()
    assert main(["pantry", "demo", "--add", "u001", "nada"]) == 2
    assert "No encuentro nada en este montaje." in capsys.readouterr().err
    assert path.read_bytes() == before


def test_propose_keeps_sure_and_resets_ok(tmp_tm_home, tmp_path, capsys):
    make()
    main(["pantry", "demo", "--sure", "u000"])
    main(["pantry", "demo", "--ok"])
    assert load("demo").pantry_ok
    f = tmp_path / "prop.json"
    f.write_text(json.dumps({"in": ["u001", "u002"], "sure": ["u002"]}))
    assert main(["pantry", "demo", "--propose", str(f)]) == 0
    p = load("demo")
    by = {a.uuid[:4]: a for a in p.assets}
    assert not p.pantry_ok
    assert by["u000"].sure and by["u000"].pantry is True
    assert by["u001"].pantry is True and not by["u001"].sure
    assert by["u002"].sure and by["u002"].pantry is True
    assert by["u003"].pantry is False
    capsys.readouterr()
    assert main(["pantry", "demo", "--json"]) == 0
    assert json.loads(capsys.readouterr().out)["count"] == 3


def test_view_limit_is_time_order(tmp_tm_home):
    # one criterion: a day's first N are its first N by time, wherever they are
    make(n=10)
    p = load("demo")
    for i in (7, 8):
        p.assets[i].pantry = True
    save(p)
    day = view(None, 3)["days"][0]
    assert day["day"] == "2026-11-29" and [i["uuid"][:4] for i in day["items"]] == ["u000", "u001", "u002"]
    assert day["items"][0]["thumb"] and day["total"] == 10 and day["count"] == 2 and day["matching"] == 10
    assert view("2026-11-30")["days"] == []


def one_day_of_25():
    """25 photos on one day, 3 of them in (the 5th, the 12th and the 21st), and a second day with none in."""
    make(n=30)
    p = load("demo")
    t0 = datetime(2026, 11, 29, 8)
    for i, a in enumerate(p.assets):
        a.created = t0 + timedelta(minutes=20 * i) if i < 25 else datetime(2026, 11, 30, 9) + timedelta(hours=i - 25)
        a.pantry = i in (4, 11, 20)
    save(p)


def test_view_only_filters_the_whole_day(tmp_tm_home):
    one_day_of_25()
    ids = lambda d: [i["uuid"][:4] for i in d["items"]]  # noqa: E731
    every = view(None, 10)
    first = every["days"][0]
    assert ids(first) == [f"u{i:03d}" for i in range(10)] and first["matching"] == 25
    assert (first["total"], first["count"]) == (25, 3) and (every["total"], every["count"]) == (30, 3)

    inside = view(None, 10, "in")
    assert [d["day"] for d in inside["days"]] == ["2026-11-29"]  # the day with none in is not shown
    d = inside["days"][0]
    assert ids(d) == ["u004", "u011", "u020"] and (d["total"], d["count"], d["matching"]) == (25, 3, 3)
    assert (inside["total"], inside["count"]) == (30, 3)

    out = view(None, 10, "out")
    d = out["days"][0]
    assert ids(d) == ["u000", "u001", "u002", "u003", "u005", "u006", "u007", "u008", "u009", "u010"]
    assert (d["total"], d["count"], d["matching"]) == (25, 3, 22)
    assert out["days"][1]["matching"] == 5

    # a whole day, filtered: all of it that passes
    assert len(view("2026-11-29", None, "out")["days"][0]["items"]) == 22


def test_view_only_refuses_anything_else(tmp_tm_home):
    from tm import pantry
    from tm.errors import Refused

    make(n=3)
    try:
        pantry.view(load("demo"), None, None, "todo")
    except Refused:
        pass
    else:
        raise AssertionError


def test_cli_only(tmp_tm_home, capsys):
    one_day_of_25()
    capsys.readouterr()
    main(["pantry", "demo", "--only", "in", "--limit", "2", "--json"])
    v = json.loads(capsys.readouterr().out)
    assert [len(d["items"]) for d in v["days"]] == [2] and v["days"][0]["matching"] == 3


def test_view_items_say_when_where_and_the_downloaded_video(tmp_tm_home):
    # para verlo en grande: fecha y sitio, y el vídeo bajado (nunca el HEIC de una foto)
    make(n=2)
    p = load("demo")
    p.assets[0].place, p.assets[0].original = "Marrakech", "/x/IMG_1.HEIC"
    p.assets.append(Asset(uuid="v001-aaaa", kind="video", filename="v.mov", created=datetime(2026, 11, 29, 20), width=1,
                          height=1, duration=8, previews=["/p/v.jpg"], original="/m/v.mov"))
    p.assets.append(Asset(uuid="v002-aaaa", kind="video", filename="w.mov", created=datetime(2026, 11, 29, 21), width=1,
                          height=1, duration=5))
    save(p)
    items = {i["uuid"][:4]: i for i in view()["days"][0]["items"]}
    assert items["u000"]["created"] == "2026-11-29T09:00:00" and items["u000"]["place"] == "Marrakech"
    assert items["u000"]["original"] is None and items["u001"]["place"] is None
    assert items["v001"]["original"] == "/m/v.mov" and items["v002"]["original"] is None


def test_edit_marks_pantry(tmp_tm_home, tmp_path):
    make(n=5)
    spec = tmp_path / "e.json"
    spec.write_text(json.dumps({"style": "epic-trailer", "opening": "title", "items": [{"uuid": "u002"}]}))
    assert main(["edit", "demo", str(spec)]) == 0
    p = load("demo")
    assert [a.pantry for a in p.assets] == [None, None, True, None, None]


def test_legacy_project_keeps_edit_items_after_first_change(tmp_tm_home):
    from tm import pantry
    from tm.project import EditSpec

    make(60)
    p = load("demo")
    p.edit = EditSpec(style="x", opening="title", items=[{"uuid": f"u{i:03d}-aaaa"} for i in range(20)])
    save(p)
    v = pantry.view(load("demo"))
    assert v["count"] == 20
    assert [i["pantry"] for i in v["days"][0]["items"]][:2] == [True, True]
    assert main(["pantry", "demo", "--add", "u030"]) == 0
    assert pantry.view(load("demo"))["count"] == 21
    assert main(["pantry", "demo", "--remove", "u000"]) == 0
    assert pantry.view(load("demo"))["count"] == 20


def test_verdict_boundaries(tmp_tm_home):
    make(60)
    for n, want in ((29, "short"), (30, "just"), (44, "just"), (45, "plenty")):
        put_in(n)
        assert view()["verdict"] == want, n


def test_bad_proposal_refused(tmp_tm_home, tmp_path):
    from tm import pantry
    from tm.errors import Refused

    f = tmp_path / "bad.json"
    for content in (None, "{nope", "[]", '{"in": "u1"}', '{"sure": [1]}'):
        f.unlink(missing_ok=True)
        if content is not None:
            f.write_text(content)
        try:
            pantry.load_proposal(str(f))
        except Refused as e:
            assert str(e).startswith("La propuesta no se puede leer: ") and str(e).endswith(".")
        else:
            raise AssertionError(content)


def test_negative_limit_refused(tmp_tm_home):
    from tm import pantry
    from tm.errors import Refused

    make(n=3)
    try:
        pantry.view(load("demo"), None, -1)
    except Refused:
        pass
    else:
        raise AssertionError
