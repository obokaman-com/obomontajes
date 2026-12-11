import json

from tm.cli import main


def test_cli_new_and_status(tmp_tm_home, capsys):
    assert main(["new", "demo", "--kind", "trailer", "--seconds", "30", "--from", "2026-11-29", "--to", "2026-11-29"]) == 0
    assert main(["status", "demo"]) == 0
    assert "tráiler" in capsys.readouterr().out.lower()


def test_cli_error_is_spanish_and_nonzero(tmp_tm_home, capsys):
    assert main(["status", "no-existe"]) != 0
    assert "no existe" in capsys.readouterr().err


def test_cli_edit_rejects_unknown_material(tmp_tm_home, tmp_path, capsys):
    main(["new", "demo", "--kind", "trailer", "--seconds", "30", "--from", "2026-11-29", "--to", "2026-11-29"])
    spec = tmp_path / "edit.json"
    spec.write_text(json.dumps({"style": "epic-trailer", "opening": "title", "items": [{"uuid": "nada"}]}))
    assert main(["edit", "demo", str(spec)]) != 0
    assert "no está en el proyecto" in capsys.readouterr().err


def test_cli_story_saves_notes(tmp_tm_home, tmp_path):
    from datetime import datetime

    from tm.project import Asset, load, save

    main(["new", "demo", "--kind", "trailer", "--seconds", "30", "--from", "2026-11-29", "--to", "2026-11-29"])
    p = load("demo")
    p.assets.append(Asset(uuid="ABCD1234-X", kind="video", filename="v.mp4", created=datetime(2026, 11, 29, 12),
                          width=1, height=1, duration=10))
    save(p)
    notes = tmp_path / "story.json"
    notes.write_text(json.dumps({"ABCD1234": [{"start": 0, "end": 5, "text": "despega", "star": False}]}))
    assert main(["story", "demo", str(notes)]) == 0
    assert load("demo").assets[0].story[0]["text"] == "despega"


def test_cli_edit_marks_used_material_as_chosen(tmp_tm_home, tmp_path, capsys):
    from datetime import datetime

    from tm.project import Asset, load, save

    main(["new", "demo", "--kind", "trailer", "--seconds", "30", "--from", "2026-11-29", "--to", "2026-11-29"])
    p = load("demo")
    p.assets.append(Asset(uuid="p1", kind="photo", filename="p.jpg", created=datetime(2026, 11, 29, 12), width=1,
                          height=1, status="rejected", reason="casi igual a otra"))
    save(p)
    spec = tmp_path / "edit.json"
    spec.write_text(json.dumps({"style": "epic-trailer", "opening": "title", "items": [{"uuid": "p1"}]}))
    assert main(["edit", "demo", str(spec)]) == 0
    assert load("demo").assets[0].status == "chosen" and "la había descartado el análisis automático" in capsys.readouterr().out


def _demo_with_photo(tmp_path):
    from datetime import datetime

    import cv2
    import numpy as np

    from tm.project import Asset, load, save

    main(["new", "demo", "--kind", "trailer", "--seconds", "30", "--from", "2026-11-29", "--to", "2026-11-29"])
    f = tmp_path / "p.jpg"
    cv2.imwrite(str(f), np.full((300, 400, 3), 90, np.uint8))
    p = load("demo")
    p.assets.append(Asset(uuid="ABCD1234-FULL", kind="photo", filename="p.jpg", created=datetime(2026, 11, 29, 12),
                          width=400, height=300, previews=[str(f)]))
    save(p)


def test_cli_edit_accepts_short_uuids(tmp_tm_home, tmp_path):
    from tm.project import load

    _demo_with_photo(tmp_path)
    spec = tmp_path / "edit.json"
    spec.write_text(json.dumps({"style": "epic-trailer", "opening": "title", "items": [{"uuid": "ABCD1234"}]}))
    assert main(["edit", "demo", str(spec)]) == 0
    assert load("demo").edit.items[0].uuid == "ABCD1234-FULL"


def test_cli_look_shows_a_photo_big(tmp_tm_home, tmp_path, capsys):
    from pathlib import Path

    _demo_with_photo(tmp_path)
    assert main(["look", "demo", "ABCD1234"]) == 0
    out = Path(capsys.readouterr().out.strip().splitlines()[-1])
    assert out.exists() and out.suffix == ".jpg"


def test_cli_must_saves_must_haves_with_short_uuids(tmp_tm_home, tmp_path):
    from tm.project import load

    _demo_with_photo(tmp_path)
    f = tmp_path / "must.json"
    f.write_text(json.dumps([{"text": "la foto de grupo", "uuid": "ABCD1234"}, {"text": "el vuelo"}]))
    assert main(["must", "demo", str(f)]) == 0
    assert load("demo").must_haves[0]["uuid"] == "ABCD1234-FULL"


def test_cli_look_reaches_the_last_second_of_a_video(tmp_tm_home, tmp_path, capsys):
    import subprocess
    from datetime import datetime, timezone
    from pathlib import Path

    from conftest import make_project
    from tm.project import Asset, save

    clip = tmp_path / "v.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=2",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", str(clip)], check=True)
    v = Asset(uuid="VIDEO123-FULL", kind="video", filename="v.mp4", created=datetime(2026, 9, 24, tzinfo=timezone.utc),
              width=320, height=180, duration=2.0, original=str(clip))
    save(make_project("demo").model_copy(update={"assets": [v]}))
    assert main(["look", "demo", "VIDEO123", "--from", "1", "--to", "2"]) == 0
    assert Path(capsys.readouterr().out.strip().splitlines()[-1]).exists()


def test_cli_new_summary(tmp_tm_home, capsys):
    assert main(["new", "viaje", "--kind", "summary", "--seconds", "180", "--from", "2026-09-23", "--to", "2026-09-29"]) == 0
    assert main(["status", "viaje"]) == 0
    assert "resumen de 180" in capsys.readouterr().out


def test_cli_edit_drops_the_old_timeline(tmp_tm_home, tmp_path):
    # si el nuevo montaje no encaja en la música, render no debe usar a escondidas la línea de tiempo del anterior
    from tm.project import Timeline, load, save

    _demo_with_photo(tmp_path)
    p = load("demo")
    p.timeline = Timeline(fps=30, duration=30, music_id="m", music_offset=0, items=[])
    save(p)
    spec = tmp_path / "edit.json"
    spec.write_text(json.dumps({"style": "epic-trailer", "opening": "title", "items": [{"uuid": "ABCD1234"}]}))
    assert main(["edit", "demo", str(spec)]) == 0
    assert load("demo").timeline is None


def test_cli_sheet_comes_in_pages_that_can_be_read(tmp_tm_home, tmp_path, capsys):
    from datetime import datetime

    import cv2
    import numpy as np

    from tm.project import Asset, load, save

    main(["new", "demo", "--kind", "trailer", "--seconds", "30", "--from", "2026-11-29", "--to", "2026-11-29"])
    p = load("demo")
    for i in range(65):
        f = tmp_path / f"{i}.jpeg"
        cv2.imwrite(str(f), np.zeros((30, 40, 3), np.uint8))
        p.assets.append(Asset(uuid=f"U{i:07d}-X", kind="photo", filename=f"{i}.HEIC", created=datetime(2026, 11, 29, 12),
                              width=400, height=300, previews=[str(f)]))
    save(p)
    capsys.readouterr()
    assert main(["sheet", "demo", "--kind", "photo"]) == 0
    pages = capsys.readouterr().out.split()
    assert [p.rsplit("/", 1)[1] for p in pages] == ["photo-1.jpg", "photo-2.jpg", "photo-3.jpg"]  # 30 + 30 + 5
    h, w = cv2.imread(pages[0]).shape[:2]
    assert (w, h) == (6 * 320, 5 * 320)
    assert cv2.imread(pages[2]).shape[0] == 320
