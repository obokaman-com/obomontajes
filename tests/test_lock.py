import multiprocessing
import os
import sys
import threading

from conftest import make_project, project_file
from tm import config
from tm import project as pj


def _worker(home, slug, tag):
    os.environ["TM_HOME"] = home
    for i in range(50):
        pj.update(slug, lambda p: p.must_haves.append({"text": f"{tag}{i}"}))


def test_concurrent_updates_are_not_lost(tmp_tm_home):
    pj.save(make_project("x"))
    ctx = multiprocessing.get_context("spawn")
    procs = [ctx.Process(target=_worker, args=(str(tmp_tm_home), "x", t)) for t in "ab"]
    for p in procs:
        p.start()
    for p in procs:
        p.join(60)
        assert p.exitcode == 0
    assert len(pj.load("x").must_haves) == 100


def test_locked_is_reentrant_and_update_returns(tmp_tm_home):
    pj.save(make_project("x"))
    with pj.locked("x"):
        with pj.locked("x"):
            assert pj.update("x", lambda p: p.slug) == "x"


def test_lock_excludes_other_threads(tmp_tm_home):
    pj.save(make_project("x"))
    got = []
    with pj.locked("x"):
        t = threading.Thread(target=lambda: (pj.update("x", lambda p: None), got.append(1)))
        t.start()
        t.join(0.3)
        assert not got
    t.join(5)
    assert got


def test_render_append_keeps_concurrent_edit(tmp_tm_home, monkeypatch, no_remotion):
    from tm import render
    from tm.project import EditSpec

    p = make_project("x")
    p.edit = EditSpec(style="s", opening="best_shot", items=[], title="viejo")
    pj.save(p)
    stale = pj.load("x")  # el render carga al empezar...
    pj.update("x", lambda q: setattr(q.edit, "title", "nuevo"))  # ...y mientras tanto se edita

    class R:
        returncode = 0

    monkeypatch.setattr(render, "prepare", lambda project, quality: project_file("x"))
    monkeypatch.setattr(render.subprocess, "run", lambda *a, **k: R())
    render.run(stale, "draft")
    fresh = pj.load("x")
    assert fresh.edit.title == "nuevo"
    assert len(fresh.renders) == 1


# --- órdenes lentas: no bloquean la app y no pisan sus ediciones ---------------------------------

import shutil
import time
from argparse import Namespace
from datetime import datetime, timezone

from tm import cli
from tm.project import Asset


def _video_project(original="/nada/v.mp4"):
    p = make_project("x")
    p.assets = [Asset(uuid="v1", kind="video", filename="v.mp4", created=datetime(2026, 11, 29, tzinfo=timezone.utc),
                      width=10, height=10, duration=5, original=original)]
    pj.save(p)


def _edit_while_slow_step_runs(command, inside, release):
    """Lanza la orden en un hilo y, con su paso lento en curso, edita con update: debe tardar menos de 1 s."""
    t = threading.Thread(target=command)
    t.start()
    assert inside.wait(5)
    t0 = time.time()
    pj.update("x", lambda p: p.must_haves.append({"text": "mientras"}))
    assert time.time() - t0 < 1
    release.set()
    t.join(10)
    assert not t.is_alive()


def test_analyze_videos_does_not_block_or_clobber(tmp_tm_home, monkeypatch):
    import tm.prep
    import tm.video_analysis as va

    _video_project()
    proxy = config.project_dir("x") / "cache" / "proxy"
    proxy.mkdir(parents=True)
    (proxy / "v1.mp4").write_text("")
    inside, release = threading.Event(), threading.Event()

    def slow(path):
        inside.set()
        assert release.wait(10)
        return {}

    monkeypatch.setattr(tm.prep, "to_sdr_proxy", lambda *a: None)
    monkeypatch.setattr(va, "signals", slow)
    monkeypatch.setattr(va, "windows", lambda sig, d: [va.Window(start=0, end=2, score=1)])
    _edit_while_slow_step_runs(lambda: cli.cmd_analyze_videos(Namespace(slug="x")), inside, release)
    p = pj.load("x")
    assert p.must_haves == [{"text": "mientras"}]
    assert [(w.start, w.end) for w in p.assets[0].windows] == [(0, 2)]


def test_story_listen_does_not_block_or_clobber(tmp_tm_home, monkeypatch):
    import tm.story as st

    clip = tmp_tm_home.parent / "v.mp4"
    clip.write_bytes(b"x")
    _video_project(str(clip))
    inside, release = threading.Event(), threading.Event()

    def slow(path):
        inside.set()
        assert release.wait(10)
        return [{"start": 0, "end": 1, "text": "hola"}]

    monkeypatch.setattr(st, "story_sheets", lambda x, out: [])
    monkeypatch.setattr(st, "transcribe", slow)
    _edit_while_slow_step_runs(
        lambda: cli.cmd_story(Namespace(slug="x", notes=None, listen=["v1"])), inside, release)
    p = pj.load("x")
    assert p.must_haves == [{"text": "mientras"}] and p.assets[0].transcript[0]["text"] == "hola"


def test_music_add_does_not_block_or_clobber(tmp_tm_home, monkeypatch):
    from tm import music

    pj.save(make_project("x"))
    inside, release = threading.Event(), threading.Event()

    def slow(url):
        inside.set()
        assert release.wait(10)
        return tmp_tm_home / "song1.m4a"

    monkeypatch.setattr(music, "fetch", slow)
    monkeypatch.setattr(music, "analyze", lambda path: None)
    monkeypatch.setattr(music, "best_window", lambda an, s: None)
    args = Namespace(action="add", args=["x", "u"], title=None, reason=None, window=None)
    _edit_while_slow_step_runs(lambda: cli.cmd_music(args), inside, release)
    p = pj.load("x")
    assert p.must_haves == [{"text": "mientras"}] and [m.id for m in p.music] == ["song1"]


def test_fetch_videos_does_not_block_or_clobber(tmp_tm_home, monkeypatch):
    import tm.photos_source as ps

    _video_project()
    inside, release = threading.Event(), threading.Event()

    def slow(uuids, dest):
        inside.set()
        assert release.wait(10)
        return {"v1": tmp_tm_home / "v1.mov"}

    monkeypatch.setattr(ps, "export_originals", slow)
    _edit_while_slow_step_runs(
        lambda: cli.cmd_fetch_videos(Namespace(slug="x", all=True, uuids=[])), inside, release)
    p = pj.load("x")
    assert p.must_haves == [{"text": "mientras"}] and p.assets[0].original.endswith("v1.mov")


def test_analyze_photos_does_not_block_or_clobber(tmp_tm_home, monkeypatch):
    import tm.photo_analysis as pa

    p = make_project("x")
    p.assets = [Asset(uuid="p1", kind="photo", filename="p.jpg", created=datetime(2026, 11, 29, tzinfo=timezone.utc),
                      width=10, height=10, previews=["/nada.jpg"])]
    pj.save(p)
    inside, release = threading.Event(), threading.Event()

    def slow(project):
        inside.set()
        assert release.wait(10)
        project.assets[0].group, project.assets[0].status = "g001", "suggested"
        return project

    monkeypatch.setattr(pa, "analyze_photos", slow)
    _edit_while_slow_step_runs(lambda: cli.cmd_analyze_photos(Namespace(slug="x")), inside, release)
    p = pj.load("x")
    assert p.must_haves == [{"text": "mientras"}] and p.assets[0].group == "g001"


def _fake_remotion(tmp_path, monkeypatch, remove=None):
    """Remotion falso: escribe el vídeo (y, si se pide, borra antes esa carpeta, como quien borra el proyecto)."""
    exe = tmp_path / "fake-remotion"
    script = "import shutil, sys\n"
    if remove:
        script += f"shutil.rmtree({str(remove)!r})\n"
    script += "open(sys.argv[3], 'w').write('video')\n"
    exe.write_text(f"#!{sys.executable}\n{script}")
    exe.chmod(0o755)
    monkeypatch.setenv("TM_REMOTION", str(exe))


def test_render_survives_project_deleted_meanwhile(tmp_tm_home, tmp_path, monkeypatch, capsys):
    from tm import render

    pj.save(make_project("x"))
    stale = pj.load("x")
    props = tmp_path / "props.json"
    props.write_text("{}")
    _fake_remotion(tmp_path, monkeypatch, remove=project_file("x").parent)
    monkeypatch.setattr(render, "prepare", lambda project, quality: props)
    folder = project_file("x").parent
    # el render va dentro de la carpeta del montaje: borrada la carpeta, el render falla y no la vuelve a crear
    import pytest

    with pytest.raises(RuntimeError):
        render.run(stale, "draft")
    assert not folder.exists()


def test_render_saves_the_photo_exports(tmp_tm_home, tmp_path, monkeypatch):
    from tm import render

    pj.save(make_project("x"))
    pj.update("x", lambda q: q.assets.append(Asset(uuid="u1", filename="a.jpg", kind="photo", created="2026-01-01T00:00:00", width=10, height=10)))
    calls = []

    def fake_prepare(project, quality):
        if not project.assets[0].original:  # como ensure_originals: solo exporta lo que falta
            calls.append(1)
            project.assets[0].original = "/tmp/exp/u1.jpg"
        return project_file("x")

    _fake_remotion(tmp_path, monkeypatch)
    monkeypatch.setattr(render, "prepare", fake_prepare)
    render.run(pj.load("x"), "draft")
    assert pj.load("x").assets[0].original == "/tmp/exp/u1.jpg"
    render.run(pj.load("x"), "draft")
    assert len(calls) == 1
