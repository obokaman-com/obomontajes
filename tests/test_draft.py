"""Versiones del borrador, comentarios, `tm draft --json`, `tm final --json` y el paso con borrador y final
aprobados. Remotion y `prepare` son falsos (test_render_status)."""
import json
import subprocess
from pathlib import Path

import pytest

from conftest import make_project, project_file
from test_board import _cli, board_project  # noqa: F401  (fixtures)
from test_render_status import _ago, _sleeper, drafting, fake_remotion  # noqa: F401  (fixtures)
from tm import config
from tm.project import _step, load, save


def _render(slug="t", quality="draft"):
    from tm.render import run

    return run(load(slug), quality)


def _json(capsys, *args):
    capsys.readouterr()
    assert _cli(*args) == 0
    return json.loads(capsys.readouterr().out)


def _err(capsys, *args):
    capsys.readouterr()
    code = _cli(*args)
    return code, capsys.readouterr().err.strip()


def test_each_draft_is_a_new_version_with_its_own_file(drafting, fake_remotion):
    from tm.render import output_path, target_path

    home = config.project_dir("t")
    assert output_path(drafting, "draft") == home / "t-borrador-v1.mp4"  # aún sin ninguna: la que vendrá
    assert _render() == home / "t-borrador-v1.mp4"
    p = load("t")
    p.edit_rev += 1  # Claude cambia el montaje
    save(p)
    assert _render() == home / "t-borrador-v2.mp4"
    p = load("t")
    drafts = [r for r in p.renders if r["quality"] == "draft"]
    assert [(r["version"], r["rev"]) for r in drafts] == [(1, p.edit_rev - 1), (2, p.edit_rev)]
    assert (home / "t-borrador-v1.mp4").exists() and (home / "t-borrador-v2.mp4").exists()
    assert output_path(p, "draft") == home / "t-borrador-v2.mp4"  # tm review mira la última
    assert target_path(p, "draft") == home / "t-borrador-v3.mp4"
    assert _render(quality="final") == home / "t.mp4"  # el final, en su sitio de siempre
    final = load("t").renders[-1]
    assert "version" not in final and "lanes" not in final and final["rev"] == p.edit_rev


def test_old_projects_keep_one_draft_file(board_project, fake_remotion):
    from tm.render import output_path

    from tm.board import timeline_for
    from tm.render import style_for

    p = load("t")
    assert p.flow == 0
    p.timeline = timeline_for(p, style_for(p))
    save(p)
    assert output_path(p, "draft").name == "t-borrador.mp4"
    _render()
    _render()
    drafts = load("t").renders
    assert [r["path"] for r in drafts] == [str(config.project_dir("t") / "t-borrador.mp4")] * 2
    assert all(set(r) == {"quality", "path", "seconds", "at"} for r in drafts)  # como hoy


def test_lanes_come_from_the_saved_timeline_with_copied_thumbs(drafting, fake_remotion, capsys):
    from tm.board import _song

    tl = drafting.timeline
    _render()
    lanes = load("t").renders[-1]["lanes"]
    assert set(lanes) == {"duration", "shots", "song"} and lanes["duration"] == tl.duration
    assert [(s["n"], s["t_in"], s["t_out"]) for s in lanes["shots"]] == \
        [(k, it.t_in, it.t_out) for k, it in enumerate(tl.items, 1)]
    folder = config.project_dir("t") / "cache" / "drafts" / "v1"
    thumbs = [Path(s["thumb"]) for s in lanes["shots"]]
    assert all(t.parent == folder and t.is_file() for t in thumbs)
    assert lanes["song"] == json.loads(json.dumps(_song(drafting, tl, 4)))  # tal cual la da el storyboard
    assert {"sections", "drop"} <= set(lanes["song"]) and lanes["song"]["sections"][0]["kind"] in ("calm", "high")

    # el storyboard cambia y poda sus miniaturas: las de la v1 siguen siendo las de entonces
    assert _cli("shot", "t", "2", "--to", "4") == 0
    for f in (config.project_dir("t") / "cache" / "board").glob("*.jpg"):
        f.unlink()
    assert all(t.is_file() for t in thumbs)
    p = load("t")
    assert p.timeline is not None
    from tm.board import timeline_for
    from tm.render import style_for

    p.timeline = timeline_for(p, style_for(p))
    save(p)
    _render()
    v = _json(capsys, "draft", "t", "--json")["versions"]
    assert v[0]["lanes"] == lanes  # la v1, como era
    assert v[1]["lanes"]["shots"][1]["thumb"].endswith("/drafts/v2/002.jpg")
    assert [s["t_out"] for s in v[1]["lanes"]["shots"]] != [s["t_out"] for s in lanes["shots"]]


def test_comments(drafting, fake_remotion, capsys):
    _render()
    capsys.readouterr()
    assert _cli("comment", "t", "add", "--version", "1", "--t", "11.04", "--", "aquí", "corta", "antes") == 0
    assert capsys.readouterr().out.strip() == "1"
    assert _cli("comment", "t", "add", "--version", "1", "--", "la", "música", "va", "alta") == 0
    assert capsys.readouterr().out.strip() == "2"
    c1, c2 = load("t").comments
    assert c1["t"] == 11.0 and c1["text"] == "aquí corta antes" and c1["by"] == "albert" and c1["sent"] is False
    assert c2["t"] is None and c2["version"] == 1 and c2["at"].endswith("Z")
    assert set(c1) == {"id", "version", "t", "text", "by", "at", "sent", "reply", "resolved_in"}

    assert _err(capsys, "comment", "t", "add", "--version", "2", "--", "x") == (2, "No hay versión 2 del borrador.")
    assert _err(capsys, "comment", "t", "add", "--version", "1", "--", " ")[0] == 2
    assert _cli("comment", "t", "sent", "1", "2") == 0
    assert [c["sent"] for c in load("t").comments] == [True, True]
    assert _err(capsys, "comment", "t", "sent", "9") == (2, "No hay ningún comentario 9.")

    assert _cli("comment", "t", "reply", "1", "--resolved-in", "2", "--", "corto", "en", "el", "golpe") == 0
    c1 = load("t").comments[0]
    assert c1["reply"] == "corto en el golpe" and c1["resolved_in"] == 2  # la v2 aún no existe: vale
    code, err = _err(capsys, "comment", "t", "reply", "2", "--resolved-in", "3", "--", "x")
    assert code == 2 and "como mucho la 2" in err
    assert _cli("comment", "t", "reply", "2", "--", "la", "dejo", "así") == 0
    assert load("t").comments[1]["resolved_in"] is None

    capsys.readouterr()
    assert _cli("comment", "t", "note", "--version", "1", "--t", "3.25", "--resolved-in", "2", "--",
                "el", "plano", "3", "temblaba") == 0
    n = load("t").comments[-1]
    assert capsys.readouterr().out.strip() == "3"
    assert (n["by"], n["t"], n["resolved_in"], n["sent"]) == ("claude", 3.2, 2, True)


def _comment(**kw):
    return {"id": kw.pop("id", 1), "version": 1, "t": None, "text": "x", "by": "albert", "at": "x", "sent": True,
            "reply": None, "resolved_in": None, **kw}


def test_waiting_rule():
    from tm.draft import waiting

    p = make_project("t")
    assert not waiting(p)
    p.renders = [{"quality": "draft", "path": "/v1.mp4", "at": "x", "version": 1}]
    assert not waiting(p)
    p.comments = [_comment(sent=False)]
    assert not waiting(p)  # sin enviar: Claude no lo sabe
    p.comments = [_comment()]
    assert waiting(p)
    p.comments = [_comment(reply="lo hago", resolved_in=2)]
    assert waiting(p)  # contestado, pero falta la versión que lo resuelve
    p.comments = [_comment(reply="lo dejo así")]
    assert not waiting(p)  # todos contestados sin --resolved-in: no va a haber otra versión
    p.comments = [_comment(reply="lo dejo así"), _comment(id=2)]
    assert waiting(p)
    p.comments = [_comment(by="claude")]
    assert not waiting(p)  # una nota de Claude no es un cambio pedido
    p.comments = [_comment(reply="lo hago", resolved_in=2)]
    p.renders.append({"quality": "draft", "path": "/v2.mp4", "at": "y", "version": 2})
    assert not waiting(p)  # llegó la versión siguiente
    p.comments = [_comment(sent_in=2)]
    assert waiting(p)  # de la v1, pero pedido con la v2


def test_draft_json_on_a_new_project(drafting, fake_remotion, capsys):
    v = _json(capsys, "draft", "t", "--json")
    assert v == {"versions": [], "comments": [], "current": None, "approved": None, "status": None, "waiting": False}
    _render()
    assert _cli("comment", "t", "add", "--version", "1", "--t", "2", "--", "hola") == 0
    assert _cli("comment", "t", "sent", "1") == 0
    v = _json(capsys, "draft", "t", "--json")
    assert set(v) == {"versions", "comments", "current", "approved", "status", "waiting"}
    (ver,) = v["versions"]
    assert set(ver) == {"version", "path", "at", "rev", "lanes", "exists"}
    assert ver["version"] == 1 and ver["exists"] and ver["path"].endswith("t-borrador-v1.mp4") and ver["lanes"]
    assert v["current"] == 1 and v["waiting"] is True and v["status"]["state"] == "done"
    assert v["status"]["at"] == ver["at"] and v["comments"][0]["text"] == "hola"


def test_draft_json_on_an_old_project_with_one_shared_file(board_project, capsys):
    p = load("t")
    shared = str(config.project_dir("t") / "t-borrador.mp4")
    p.renders = [{"quality": "draft", "path": shared, "seconds": 1.0, "at": f"2026-12-07T0{h}:00:00"}
                 for h in (1, 2, 3)] + [{"quality": "final", "path": "/x/t.mp4", "seconds": 1.0,
                                         "at": "2026-12-07T05:00:00"}]
    save(p)
    v = _json(capsys, "draft", "t", "--json")
    assert v["versions"] == [{"version": 1, "path": shared, "at": "2026-12-07T03:00:00", "rev": None, "lanes": None,
                              "exists": False}]
    assert v["current"] == 1 and v["approved"] is None and v["status"] is None and v["waiting"] is False


def _mp4(path):
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=1",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", str(path)], check=True)


def test_final_json_and_saved_twice(board_project, capsys):
    v = _json(capsys, "final", "t", "--json")
    assert v == {"path": None, "exists": False, "bytes": None, "width": None, "height": None, "seconds": None,
                 "at": None, "saved": None, "status": None, "approved_at": None}
    out = config.project_dir("t") / "t.mp4"
    out.parent.mkdir(parents=True, exist_ok=True)
    _mp4(out)
    p = load("t")
    p.renders = [{"quality": "final", "path": str(out), "seconds": 1.0, "at": "2026-12-08T12:00:00.000Z"}]
    save(p)
    v = _json(capsys, "final", "t", "--json")
    assert (v["path"], v["exists"], v["width"], v["height"]) == (str(out), True, 320, 180)
    assert v["bytes"] == out.stat().st_size and v["seconds"] == pytest.approx(1.0, abs=0.1)
    assert v["at"] == "2026-12-08T12:00:00.000Z" and v["saved"] is None

    assert _cli("final", "t", "--saved", "--at", "2026-12-08T12:00:00.000Z") == 0
    before = project_file("t").read_bytes()
    assert _cli("final", "t", "--saved", "--at", "2026-12-08T12:00:00.000Z") == 0
    assert project_file("t").read_bytes() == before  # la segunda vez no hace nada
    (saved,) = load("t").saved_photos
    assert saved["at"] == "2026-12-08T12:00:00.000Z" and saved["path"] == str(out) and saved["saved"].endswith("Z")
    assert _json(capsys, "final", "t", "--json")["saved"] == {"at": "2026-12-08T12:00:00.000Z",
                                                              "saved": saved["saved"]}
    assert _err(capsys, "final", "t", "--saved", "--at", "otra") == (2, "No hay ningún render final de esa hora.")


def _approve(capsys):
    return _err(capsys, "approve", "t", "draft")


def test_approve_draft_refusals_and_the_steps_after(drafting, fake_remotion, capsys):
    import tm.render as render

    assert _step(load("t")) == "draft"
    assert _approve(capsys) == (2, "Todavía no hay ningún borrador que aprobar.")
    _render()

    busy = _sleeper()
    try:
        render.write_status("t", "draft", render.new_status(pid=busy.pid, started=_ago(0)))
        assert _approve(capsys) == (2, "Se está renderizando un borrador: espera a que termine.")
    finally:
        busy.kill()
        busy.wait()

    assert _cli("comment", "t", "add", "--version", "1", "--", "más", "corto") == 0
    assert _cli("comment", "t", "sent", "1") == 0
    assert _approve(capsys) == (2, "Claude aún no ha traído los cambios que pediste.")
    assert _cli("comment", "t", "reply", "1", "--", "lo", "dejo", "así") == 0

    p = load("t")
    p.edit_rev += 1
    save(p)
    assert _approve(capsys) == (2, "El borrador no es el del montaje de ahora: falta renderizarlo.")
    p.edit_rev -= 1
    tl, p.timeline = p.timeline, None
    save(p)
    assert _approve(capsys) == (2, "El borrador no es el del montaje de ahora: falta renderizarlo.")
    p.timeline = tl
    save(p)
    assert _cli("render", "t", "final") == 2  # sin aprobar el borrador

    assert _approve(capsys) == (0, "")
    p = load("t")
    assert p.approved["draft"].endswith("Z") and _step(p) == "final" and p.step == "final"
    p.renders.append({"quality": "final", "path": "/viejo.mp4", "at": "2026-12-01T10:00:00"})  # de antes, en local
    assert _step(p) == "final"  # un final anterior a la aprobación no cuenta
    _render(quality="final")
    assert _step(load("t")) == "done"

    assert _cli("reopen", "t", "draft") == 0
    assert _step(load("t")) == "draft"
    assert _approve(capsys) == (0, "")
    assert _step(load("t")) == "final"  # el final de antes es anterior a la aprobación nueva
    _render(quality="final")
    assert _step(load("t")) == "done"
    assert _cli("reopen", "t", "style") == 0  # reabrir el estilo quita también el borrador
    assert set(load("t").approved) == {"guion", "board"}


def test_render_final_needs_the_approved_draft(drafting, capsys):
    assert _err(capsys, "render", "t", "final") == (2, "Antes hay que aprobar el borrador.")
    assert _err(capsys, "render", "t", "final", "--background") == (2, "Antes hay que aprobar el borrador.")


def test_old_render_times_compare_with_new_ones():
    from datetime import datetime, timezone

    from tm.project import parse_at

    assert parse_at("2026-12-07T17:16:02") == datetime(2026, 12, 7, 17, 16, 2).astimezone()  # de antes: hora local
    assert parse_at("2026-12-07T17:16:02.000Z") == datetime(2026, 12, 7, 17, 16, 2, tzinfo=timezone.utc)
    assert parse_at("basura") is None and parse_at(None) is None


def test_review_reads_the_last_version(drafting, fake_remotion, monkeypatch, capsys):
    import tm.storyboard

    seen = []
    monkeypatch.setattr(tm.storyboard, "cut_sheet", lambda p, video: (seen.append(video), ("hoja.jpg", 0))[1])
    monkeypatch.setattr(tm.storyboard, "motion_issues", lambda p: [])
    assert _cli("review", "t") == 1  # aún no hay borrador
    _render()
    _render()
    assert _cli("review", "t") == 0
    assert seen == [config.project_dir("t") / "t-borrador-v2.mp4"]


def test_an_approved_draft_takes_no_edit_and_no_new_draft(drafting, fake_remotion, tmp_path, capsys):
    from tm.project import export_montaje, montaje_path

    _render()
    export_montaje(load("t"))
    spec = tmp_path / "spec.json"
    spec.write_text(montaje_path("t").read_text())
    assert _approve(capsys) == (0, "")
    said = ("El borrador ya está aprobado: el montaje ya no cambia. Si Albert quiere volver a él, "
            "`tm reopen t draft`.")
    assert _err(capsys, "edit", "t", str(spec)) == (2, said)
    assert _err(capsys, "edit", "t", str(spec), "--force") == (2, said)
    assert _err(capsys, "render", "t", "draft") == (2, said)
    assert _err(capsys, "render", "t", "draft", "--background") == (2, said)
    assert _err(capsys, "render", "t", "draft", "--variant", "otro") == (2, said)
    assert [r.get("version") for r in load("t").renders if r["quality"] == "draft"] == [1]
    assert _cli("reopen", "t", "draft") == 0
    assert _cli("edit", "t", str(spec)) == 0  # reabierto, vuelve a cambiar


def test_a_comment_left_on_an_older_version_goes_with_the_next_request(drafting, fake_remotion, capsys):
    from tm.draft import waiting

    _render()
    assert _cli("comment", "t", "add", "--version", "1", "--t", "4", "--", "de", "la", "v1") == 0
    p = load("t")
    p.edit_rev += 1
    save(p)
    _render()  # la v2 llega con el comentario de la v1 sin enviar
    assert not waiting(load("t"))
    assert _cli("comment", "t", "sent", "1") == 0
    (c,) = load("t").comments
    assert (c["version"], c["sent"], c["sent_in"]) == (1, True, 2)
    assert waiting(load("t"))  # pedido con la v2: la persona espera la v3
    assert _approve(capsys) == (2, "Claude aún no ha traído los cambios que pediste.")
    assert _cli("comment", "t", "reply", "1", "--resolved-in", "3", "--", "hecho") == 0
    assert waiting(load("t"))
    p = load("t")
    p.edit_rev += 1
    save(p)
    _render()
    assert not waiting(load("t"))
