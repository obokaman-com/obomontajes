"""Qué escuchar: tm story --listen y tm listen."""
import json
from datetime import datetime

import pytest

import tm.story
from conftest import make_project, project_file
from tm.cli import main
from tm.project import Asset, load, save


def video(uuid, original=None, **kw):
    return Asset(uuid=uuid, kind="video", filename=f"{uuid}.mov", created=datetime(2026, 11, 29, 10), width=1, height=1,
                 duration=8, previews=[f"/p/{uuid}.jpg"], original=original, **kw)


@pytest.fixture
def demo(tmp_tm_home, tmp_path):
    files = {}
    for k in ("V1", "V2", "V3"):
        f = tmp_path / f"{k}.mov"
        f.write_bytes(b"x")
        files[k] = str(f)
    p = make_project("demo")
    p.assets = [video("V1AAAAAA", files["V1"]), video("V2AAAAAA", files["V2"]), video("V3AAAAAA", files["V3"]),
                video("V4AAAAAA"),
                Asset(uuid="PHOTO111", kind="photo", filename="p.jpg", created=datetime(2026, 11, 29, 9), width=1, height=1)]
    save(p)
    return p


def write(tmp_path, data, name="f.json"):
    f = tmp_path / name
    f.write_text(json.dumps(data))
    return str(f)


def test_listen_skips_heard_unless_again(demo, monkeypatch, capsys):
    calls = []
    monkeypatch.setattr(tm.story, "transcribe", lambda path: calls.append(path) or [{"start": 0, "end": 1, "text": "hola"}])
    assert main(["story", "demo", "--listen", "V1AAAAAA"]) == 0
    assert "V1AAAAAA escuchado: 0s hola" in capsys.readouterr().out
    a = load("demo").assets[0]
    assert a.heard and a.transcript[0]["text"] == "hola"
    assert main(["story", "demo", "--listen", "V1AAAAAA"]) == 0
    assert "V1AAAAAA ya escuchado" in capsys.readouterr().out and len(calls) == 1
    assert main(["story", "demo", "--listen", "V1AAAAAA", "--again"]) == 0
    assert len(calls) == 2


def test_again_with_a_missing_file_keeps_the_old_transcript(demo, monkeypatch, capsys):
    monkeypatch.setattr(tm.story, "transcribe", lambda path: [])  # lo que devolvería con un fichero que no existe
    p = load("demo")
    p.assets[0].original = "/nada/V1.mov"
    p.assets[0].heard, p.assets[0].transcript = True, [{"start": 0, "end": 1, "text": "antes"}]
    save(p)
    assert main(["story", "demo", "--listen", "V1AAAAAA", "--again"]) == 2
    assert "V1AAAAAA no se pudo escuchar: falta el original" in capsys.readouterr().out
    a = load("demo").assets[0]
    assert a.heard and a.transcript[0]["text"] == "antes"


def test_listen_flags_do_not_combine(demo, capsys):
    assert main(["listen", "demo", "--ok", "--sound", "V1"]) == 2
    assert "no se combinan" in capsys.readouterr().err


def test_video_with_audio_but_no_voice_counts_as_heard(demo, monkeypatch, capsys):
    monkeypatch.setattr(tm.story, "has_audio", lambda path: True)
    monkeypatch.setitem(__import__("sys").modules, "mlx_whisper", type("W", (), {"transcribe": staticmethod(lambda *a, **k: {"segments": []})}))
    assert main(["story", "demo", "--listen", "V1"]) == 0
    assert "escuchado: sin voz" in capsys.readouterr().out
    a = load("demo").assets[0]
    assert a.heard is True and a.transcript == []


def test_video_without_audio_is_a_failure_not_heard(demo, monkeypatch, capsys):
    monkeypatch.setattr(tm.story, "has_audio", lambda path: False)
    assert main(["story", "demo", "--listen", "V1AAAAAA"]) == 2
    assert "V1AAAAAA no se pudo escuchar: no tiene audio" in capsys.readouterr().out
    assert load("demo").assets[0].heard is False


def test_unreadable_video_is_a_failure_not_heard(demo, monkeypatch, capsys):
    import subprocess

    monkeypatch.setattr(tm.story.subprocess, "run", lambda *a, **k: subprocess.CompletedProcess(a, 1, "", "moov atom not found\n"))
    assert main(["story", "demo", "--listen", "V1AAAAAA"]) == 2
    assert "V1AAAAAA no se pudo escuchar: no se pudo leer el vídeo (moov atom not found)" in capsys.readouterr().out
    assert load("demo").assets[0].heard is False


def test_a_failure_does_not_stop_the_rest_and_exits_2(demo, monkeypatch, capsys):
    def fake(path):
        if "V2" in str(path):
            raise RuntimeError("whisper se cayó")
        return [{"start": 0, "end": 1, "text": "hola"}]

    monkeypatch.setattr(tm.story, "transcribe", fake)
    rc = main(["story", "demo", "--listen", "V1AAAAAA", "V2AAAAAA", "NOEXISTE", "V4AAAAAA", "PHOTO111", "V3AAAAAA"])
    captured = capsys.readouterr()
    assert rc == 2
    assert "V2AAAAAA no se pudo escuchar: RuntimeError: whisper se cayó" in captured.out
    assert "NOEXISTE no se pudo escuchar" in captured.out
    assert "V4AAAAAA no se pudo escuchar: falta el original" in captured.out
    assert "PHOTO111 no se pudo escuchar" in captured.out
    assert captured.err.strip()
    p = load("demo")
    assert [a.heard for a in p.assets] == [True, False, True, False, False]  # lo escuchado antes y después queda guardado


def test_old_project_heard_defaults_to_transcript(tmp_tm_home):
    p = make_project("demo")
    p.assets = [video("V1AAAAAA", transcript=[{"start": 0, "end": 1, "text": "x"}]), video("V2AAAAAA")]
    save(p)
    raw = json.loads(project_file("demo").read_text())
    for a in raw["assets"]:
        del a["heard"]
    project_file("demo").write_text(json.dumps(raw))
    assert [a.heard for a in load("demo").assets] == [True, False]


def view(capsys):
    capsys.readouterr()
    assert main(["listen", "demo", "--json"]) == 0
    return json.loads(capsys.readouterr().out)


def test_unproposed_empty_and_proposed(demo, tmp_path, capsys):
    assert view(capsys) == {"proposed": False, "ok": False, "items": []}
    assert main(["listen", "demo", "--propose", write(tmp_path, [])]) == 0
    assert view(capsys) == {"proposed": True, "ok": False, "items": []}
    assert main(["listen", "demo", "--propose", write(tmp_path, [{"uuid": "V1", "why": "alguien habla"}])]) == 0
    v = view(capsys)
    assert v["items"] == [{"uuid": "V1AAAAAA", "why": "alguien habla", "thumb": "/p/V1AAAAAA.jpg", "duration": 8,
                           "heard": False, "said": [], "use": False, "use_sound": None, "hint": None,
                           "created": "2026-11-29T10:00:00", "place": None, "original": demo.assets[0].original}]


def test_propose_refusals_leave_the_project_identical(demo, tmp_path):
    before = project_file("demo").read_bytes()
    bad = [[{"uuid": "NOPE", "why": "x"}], [{"uuid": "PHOTO111", "why": "x"}], [{"uuid": "V1", "why": ""}],
           [{"uuid": "V1"}], [{"uuid": "V1", "why": "ok"}, {"uuid": "NOPE", "why": "x"}], {"uuid": "V1"}]
    for data in bad:
        assert main(["listen", "demo", "--propose", write(tmp_path, data)]) == 2
        assert project_file("demo").read_bytes() == before
    assert main(["listen", "demo", "--propose", str(tmp_path / "no-existe.json")]) == 2
    assert project_file("demo").read_bytes() == before


def test_propose_resets_ok_and_keeps_alberts_choice(demo, tmp_path):
    p = load("demo")
    p.listen_ok = True
    p.assets[0].use_sound = True
    save(p)
    assert main(["listen", "demo", "--propose", write(tmp_path, [{"uuid": "V1", "why": "x"}])]) == 0
    p = load("demo")
    assert p.listen_ok is False and p.assets[0].use_sound is True


def test_hint_only_writes_the_hint_and_use_falls_back_to_it(demo, tmp_path, capsys):
    main(["listen", "demo", "--propose", write(tmp_path, [{"uuid": "V1", "why": "a"}, {"uuid": "V2", "why": "b"}])])
    p = load("demo")
    p.assets[1].heard = True
    save(p)
    assert main(["listen", "demo", "--sound", "V2"]) == 0
    assert main(["listen", "demo", "--hint", write(tmp_path, [{"uuid": "V1", "use": True}, {"uuid": "V2", "use": False}], "h.json")]) == 0
    p = load("demo")
    assert p.assets[0].sound_hint is True and p.assets[0].use_sound is None
    assert p.assets[1].sound_hint is False and p.assets[1].use_sound is True
    items = view(capsys)["items"]
    assert [(i["use"], i["use_sound"], i["hint"]) for i in items] == [(True, None, True), (True, True, False)]
    assert main(["listen", "demo", "--mute", "V2"]) == 0
    assert load("demo").assets[1].use_sound is False


def test_hint_and_sound_refusals(demo, tmp_path):
    before = project_file("demo").read_bytes()
    assert main(["listen", "demo", "--hint", write(tmp_path, [{"uuid": "V1", "use": "si"}])]) == 2
    assert main(["listen", "demo", "--hint", write(tmp_path, [{"uuid": "V1", "use": True}, {"uuid": "NOPE", "use": True}])]) == 2
    assert main(["listen", "demo", "--sound", "V1", "NOPE"]) == 2
    assert main(["listen", "demo", "--sound", "V1"]) == 2  # sin escuchar
    assert project_file("demo").read_bytes() == before


def test_ok_saves_what_albert_saw(demo, tmp_path, capsys):
    main(["listen", "demo", "--propose", write(tmp_path, [{"uuid": "V1", "why": "a"}, {"uuid": "V2", "why": "b"}, {"uuid": "V3", "why": "c"}])])
    p = load("demo")
    for a in p.assets[:3]:
        a.heard = True  # la persona solo ve el interruptor de los que se escucharon
    save(p)
    main(["listen", "demo", "--hint", write(tmp_path, [{"uuid": "V1", "use": True}, {"uuid": "V2", "use": True}])])
    main(["listen", "demo", "--mute", "V2"])
    assert main(["listen", "demo", "--ok"]) == 0
    p = load("demo")
    assert p.listen_ok is True
    assert [a.use_sound for a in p.assets[:4]] == [True, False, False, None]  # V4 no estaba propuesto
    assert [i["use"] for i in view(capsys)["items"]] == [True, False, False]


def test_ok_with_empty_list(demo, tmp_path):
    main(["listen", "demo", "--propose", write(tmp_path, [])])
    assert main(["listen", "demo", "--ok"]) == 0
    assert load("demo").listen_ok is True


def test_ok_leaves_an_unheard_or_failed_video_without_sound_whatever_the_hint(demo, tmp_path):
    main(["listen", "demo", "--propose", write(tmp_path, [{"uuid": "V1", "why": "a"}, {"uuid": "V2", "why": "b"}])])
    p = load("demo")
    p.assets[0].heard = True
    p.assets[1].use_sound = True  # ni lo que hubiera decidido antes: sin frase no hay sonido que oír
    save(p)
    hints = write(tmp_path, [{"uuid": "V1", "use": True}, {"uuid": "V2", "use": True}], "h.json")
    assert main(["listen", "demo", "--hint", hints]) == 0
    assert main(["listen", "demo", "--ok"]) == 0
    assert [a.use_sound for a in load("demo").assets[:2]] == [True, False]


def test_proposing_videos_already_heard_asks_for_the_hint_at_once(demo, tmp_path, capsys):
    # a montaje made in a collection inherits its sibling's transcripts: no listening comes for those, and so no
    # «Albert ha escuchado» either; the proposal itself tells Claude to read them and hint
    p = load("demo")
    p.assets[0].heard, p.assets[0].transcript = True, [{"start": 0.0, "end": 2.0, "text": "¡Feliz cumpleaños!"}]
    p.assets[1].heard = True  # heard, nothing said
    save(p)
    capsys.readouterr()
    assert main(["listen", "demo", "--propose", write(tmp_path, [{"uuid": "V1", "why": "a"}, {"uuid": "V3", "why": "b"}])]) == 0
    out = capsys.readouterr().out
    assert "1 de los 2 ya está escuchado" in out
    assert "lee lo que se dice con `tm listen demo --json` y sugiere ya con `tm listen demo --hint archivo`" in out

    assert main(["listen", "demo", "--propose", write(tmp_path, [{"uuid": "V1", "why": "a"}, {"uuid": "V2", "why": "b"}])]) == 0
    assert "Los 2 ya están escuchados" in capsys.readouterr().out

    assert main(["listen", "demo", "--propose", write(tmp_path, [{"uuid": "V3", "why": "b"}])]) == 0
    assert "escuchad" not in capsys.readouterr().out
