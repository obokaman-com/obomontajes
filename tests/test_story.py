from datetime import datetime, timedelta, timezone

from conftest import make_project
from tm.project import Asset
from tm.story import clean_transcript, set_story

T0 = datetime(2026, 11, 29, 12, 0, tzinfo=timezone(timedelta(hours=1)))


def test_whisper_hallucinations_on_noise_are_dropped():
    segs = [
        {"start": 0.0, "end": 30.0, "text": "Thank you.", "no_speech": 0.0},  # hélices del dron
        {"start": 30.0, "end": 60.0, "text": "Gracias.", "no_speech": 0.1},
        {"start": 0.0, "end": 10.2, "text": "¡Olora! ¡Olora! ¡Chupa!", "no_speech": 0.0},
        {"start": 12.7, "end": 14.9, "text": "Os acabaréis el sabor al final, eh?", "no_speech": 0.0},
        {"start": 15.0, "end": 16.0, "text": "eh", "no_speech": 0.9},
    ]
    kept = [s["text"] for s in clean_transcript(segs)]
    assert kept == ["¡Olora! ¡Olora! ¡Chupa!", "Os acabaréis el sabor al final, eh?"]


def test_story_notes_are_saved_per_video_by_uuid_prefix():
    v = Asset(uuid="6131A55D-AAAA", kind="video", filename="v.mp4", created=T0, width=1, height=1, duration=103)
    p = make_project("demo").model_copy(update={"assets": [v]})
    set_story(p, {"6131A55D": [{"start": 46.2, "end": 57.4, "text": "entre cipreses → viñas", "star": True},
                               {"start": 58.0, "end": 62.0, "text": "piloto en cuadro", "avoid": True}]})
    assert p.assets[0].story[0]["star"] and p.assets[0].story[1]["avoid"]


def test_photo_descriptions_go_in_the_same_notes_file():
    ph = Asset(uuid="C4AA830A-BBBB", kind="photo", filename="p.heic", created=T0, width=1, height=1)
    p = make_project("demo").model_copy(update={"assets": [ph]})
    set_story(p, {"C4AA830A": "Silvia sonriendo con gafas; viñas desenfocadas detrás"})
    assert p.assets[0].description.startswith("Silvia sonriendo")


def _clip(path, seconds):
    import subprocess

    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"testsrc2=size=320x180:rate=30:duration={seconds}",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", str(path)], check=True)
    return path


def test_a_half_second_clip_still_gets_a_sheet(tmp_path):
    from datetime import datetime, timezone

    from tm.project import Asset
    from tm.story import story_sheets

    a = Asset(uuid="SHORT123", kind="video", filename="s.mp4", created=datetime(2026, 9, 24, tzinfo=timezone.utc),
              width=320, height=180, duration=0.45, original=str(_clip(tmp_path / "s.mp4", 0.45)))
    assert len(story_sheets(a, tmp_path / "story")) == 1


def test_story_listens_only_to_the_videos_asked(tmp_tm_home, tmp_path, monkeypatch):
    from datetime import datetime, timezone

    import tm.story
    from conftest import make_project
    from tm.cli import main
    from tm.project import Asset, load, save

    heard = []
    monkeypatch.setattr(tm.story, "transcribe", lambda path: heard.append(path) or [{"start": 0, "end": 1, "text": "hola"}])
    assets = [Asset(uuid=f"V{k}AAAAAAA", kind="video", filename=f"v{k}.mp4", created=datetime(2026, 9, 24, tzinfo=timezone.utc),
                    width=320, height=180, duration=2, original=str(_clip(tmp_path / f"v{k}.mp4", 2))) for k in (1, 2)]
    save(make_project("demo").model_copy(update={"assets": assets}))
    assert main(["story", "demo"]) == 0
    assert heard == []  # solo hojas
    assert main(["story", "demo", "--listen", "V2AAAAAA"]) == 0
    assert len(heard) == 1 and load("demo").assets[1].transcript[0]["text"] == "hola"
