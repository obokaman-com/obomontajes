"""Duración fija por compases: cada plano dura 1, 2 o 3 compases y el tramo de canción crece con el vídeo."""
import json
import shutil
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pytest

from conftest import make_project
from tm import config, timeline
from tm.project import Asset, EditItem, EditSpec, MusicAnalysis, MusicCandidate, Section
from tm.storyboard import lint

EPIC = json.loads((config.REPO / "render" / "styles" / "epic-trailer.json").read_text())
T0 = datetime(2026, 11, 29, 12, 0, tzinfo=timezone(timedelta(hours=1)))
OLD_LAYOUT = config.REPO / "tests" / "fixtures" / "timeline_null_bars.json"


def _analysis(bpm=120, bpb=4):
    """Por defecto 120 bpm en 4/4 (un tiempo cada 0,5 s), 60 s; tranquila hasta el 20 y después intensa."""
    beats = np.arange(0, 60, 60 / bpm)
    energy = np.where(np.arange(0, 60, 0.1) < 20, 0.3, 0.9)
    return MusicAnalysis(bpm=bpm, beats=beats.tolist(), downbeats=beats[::bpb].tolist(),
                         sections=[Section(start=0, end=20, label="verse"), Section(start=20, end=50, label="chorus"),
                                   Section(start=50, end=60, label="outro")],
                         energy=energy.tolist(), energy_hz=10, duration=60)


def _photo(uuid, minutes=0):
    return Asset(uuid=uuid, kind="photo", filename=f"{uuid}.jpg", created=T0 + timedelta(minutes=minutes),
                 width=4000, height=3000)


def _video(uuid, duration, minutes=0):
    return Asset(uuid=uuid, kind="video", filename=f"{uuid}.mp4", created=T0 + timedelta(minutes=minutes),
                 width=3840, height=2160, duration=duration)


def _project(items, assets, analysis=None, window=(10.0, 40.0), **spec):
    """Con todos los planos en 1, 2 o 3 es un montaje nuevo, marcado como de pasos (salvo que se diga otra cosa)."""
    music = MusicCandidate(id="m", title="t", url="u", reason="r", analysis=analysis or _analysis(), window=window,
                           status="chosen")
    spec.setdefault("lengths", "steps" if all(i.bars in (1, 2, 3) for i in items) else None)
    edit = EditSpec(style="epic-trailer", opening=spec.pop("opening", "best_shot"), items=items, **spec)
    return make_project("t").model_copy(update={"assets": assets, "music": [music], "edit": edit})


def _photos_with_bars(bars, hero=None, **music):
    assets = [_photo(f"p{i}", i) for i in range(len(bars))]
    items = [EditItem(uuid=a.uuid, bars=b, emphasis="hero" if i == hero else "normal")
             for i, (a, b) in enumerate(zip(assets, bars))]
    return _project(items, assets, **music)


def old_layout_project():
    """Montaje sin compases fijos (salvo uno de 4, que el reparto de hoy respeta), con estrella, vídeo y título."""
    assets = [_photo(f"p{i}", i) for i in range(9)] + [_photo("hero", 50), _video("v", 14.0, 60)]
    order = ["p0", "p1", "p2", "p3", "hero", "v", "p4", "p5", "p6", "p7", "p8"]
    items = [EditItem(uuid=u, emphasis="hero" if u == "hero" else "normal",
                      **({"window": (2.0, 12.0), "bars": 4, "natural_audio": 0.3} if u == "v" else {}))
             for u in order]
    return _project(items, assets, opening="title", title="Sant Pau", subtitle="29.11.2026")


def test_fixed_durations_follow_bars():
    p = _photos_with_bars([1, 2, 3])
    assert timeline.fixed(p)
    tl = timeline.build(p, EPIC)
    assert [it.t_out - it.t_in for it in tl.items] == pytest.approx([2.0, 4.0, 6.0])
    assert tl.duration == pytest.approx(12.0)
    assert tl.music_offset == pytest.approx(10.0)


def test_longer_shot_grows_the_song_section():
    p = _photos_with_bars([1, 2, 3])
    p.edit.items[0].bars = 3
    tl = timeline.build(p, EPIC)
    assert tl.duration == pytest.approx(16.0)
    assert tl.items[2].t_in == pytest.approx(10.0)
    assert p.music[0].window == (10.0, 40.0)  # la ventana elegida no se toca: el tramo lo define el montaje


def test_fixed_section_can_go_past_the_chosen_window():
    tl = timeline.build(_photos_with_bars([3] * 6), EPIC)  # 36 s desde el 10: más allá del 40 de la ventana
    assert tl.duration == pytest.approx(36.0) and tl.items[-1].t_out == pytest.approx(36.0)


def test_song_runs_out():
    p = _photos_with_bars([3] * 9)  # 54 s desde el segundo 10 de una canción de 60
    with pytest.raises(ValueError, match="la canción se acaba") as e:
        timeline.build(p, EPIC)
    assert "sobran 8 tiempos" in str(e.value) and "acorta algún plano" in str(e.value)


def test_normalize_rounds_free_shots():
    p = _photos_with_bars([4] + [None] * 9)  # uno con 4 compases (fuera de Corto/Normal/Largo) y nueve libres
    assert not timeline.fixed(p)
    changes = timeline.normalize(p, EPIC)
    assert all(i.bars in (1, 2, 3) for i in p.edit.items)
    assert timeline.fixed(p)
    assert changes[0] == (0, 4, 3)
    assert [c[0] for c in changes] == list(range(10))
    assert all(before is None and after == p.edit.items[k].bars for k, before, after in changes[1:])
    assert timeline.normalize(p, EPIC) == []  # ya está todo fijado: nada que cambiar


def test_null_bars_keep_old_layout():
    tl = timeline.build(old_layout_project(), EPIC)
    expected = json.loads(OLD_LAYOUT.read_text())
    assert any(it["transition_in"] != "cut" for it in expected["items"])  # el fixture no es trivial
    assert any(it["accent"] != "none" for it in expected["items"]) and expected["titles"]
    got = tl.model_dump(mode="json")
    assert all(it.pop("src_limit") is None for it in got["items"])  # el campo es de los montajes de duración fija
    assert got == expected


def test_lint_hero_off_drop():
    p = _photos_with_bars([2, 2, 2, 2], hero=2)  # el golpe cae a los 10 s; la estrella empieza a los 8
    p.timeline = timeline.build(p, EPIC)
    assert "El plano estrella (nº 3) empieza 2 s antes del golpe" in lint(p, EPIC)

    p = _photos_with_bars([2, 2, 1, 2], hero=3)  # empieza justo en el golpe: nada que avisar
    p.timeline = timeline.build(p, EPIC)
    assert not any("plano estrella" in x for x in lint(p, EPIC))


def test_lint_short_footage():
    assets = [_photo(f"p{i}", i) for i in range(3)] + [_video("v", 3.2, 10)]
    p = _project([EditItem(uuid=a.uuid, bars=1) for a in assets[:3]] + [EditItem(uuid="v", bars=3)], assets)
    p.timeline = timeline.build(p, EPIC)
    assert "El plano 4 dura 6 s y el vídeo da para 3,2 s" in lint(p, EPIC)


WALLED = [{"start": 0.0, "end": 100.0, "text": "no", "avoid": True}]  # nada limpio donde ampliar el window


def test_footage_counts_window_and_speed():
    assets = [_photo("p"), _video("v", 20.0).model_copy(update={"story": WALLED})]
    p = _project([EditItem(uuid="p", bars=1), EditItem(uuid="v", bars=1)], assets)
    assert timeline.footage_s(p, EditItem(uuid="p")) is None
    assert timeline.footage_s(p, EditItem(uuid="v")) == pytest.approx(20.0)
    assert timeline.footage_s(p, EditItem(uuid="v", window=(2.0, 4.0), speed=0.25)) == pytest.approx(8.0)


def test_budget_in_fixed_mode_tells_total_and_target():
    lines = timeline.budget(_photos_with_bars([1, 2, 3]), EPIC)  # objetivo del proyecto: 30 s
    assert any("12 s" in x and "te faltan 18 s para los 30" in x for x in lines)


# La unidad de Corto/Normal/Largo: un compás, o dos si el compás dura menos de 2 s.

def test_fast_song_counts_two_bars_per_step():
    p = _photos_with_bars([1, 2, 3], analysis=_analysis(bpm=150))  # compás de 1,6 s
    assert timeline.unit(p) == 2
    tl = timeline.build(p, EPIC)
    assert [it.t_out - it.t_in for it in tl.items] == pytest.approx([3.2, 6.4, 9.6])


def test_unit_is_one_bar_at_exactly_two_seconds():
    p = _photos_with_bars([1, 2, 3])  # 120 bpm en 4/4: compás de 2,0 s
    assert timeline.unit(p) == 1
    assert [it.t_out - it.t_in for it in timeline.build(p, EPIC).items] == pytest.approx([2.0, 4.0, 6.0])


def test_three_four_at_150_bpm_counts_two_bars_per_step():
    assert timeline.unit(_photos_with_bars([1], analysis=_analysis(bpm=150, bpb=3))) == 2  # compás de 1,2 s


def test_normalize_turns_real_bars_into_steps():
    assets = [_photo(f"p{i}", i) for i in range(10)]
    items = ([EditItem(uuid="p0", bars=6), EditItem(uuid="p1", bars=4), EditItem(uuid="p2", bars=2)]
             + [EditItem(uuid=a.uuid) for a in assets[3:]])
    p = _project(items, assets, analysis=_analysis(bpm=150))  # compás de 1,6 s: cada paso son 2 compases reales
    changes = timeline.normalize(p, EPIC)
    # en un montaje de antes `bars` eran compases reales: también el 2, que pasa a 1 paso (los mismos 3,2 s)
    assert changes[:3] == [(0, 6, 3), (1, 4, 2), (2, 2, 1)] and timeline.fixed(p)


def test_normalize_is_all_or_nothing():
    p = _photos_with_bars([None] * 30)  # a 1 s por plano no caben 30 planos de al menos 2 s en los 50 que quedan
    with pytest.raises(ValueError, match="la canción se acaba"):
        timeline.normalize(p, EPIC)
    assert all(i.bars is None for i in p.edit.items)


@pytest.mark.parametrize("start, snapped", [(10.1, 10.8), (9.7, 9.6)])
def test_fixed_start_snaps_to_a_bar(start, snapped):
    """3/4 a 150 bpm (compás de 1,2 s, tiempo de 0,4): al compás más cercano si está a medio tiempo o menos (9,7 →
    9,6); si no, al siguiente (10,1 → 10,8, aunque 9,6 esté más cerca)."""
    p = _photos_with_bars([1, 1, 1], analysis=_analysis(bpm=150, bpb=3), window=(start, 40.0))
    tl = timeline.build(p, EPIC)
    assert tl.music_offset == pytest.approx(snapped)
    for it in tl.items:  # cada corte cae en compás: 2 compases de 1,2 s por paso
        assert it.t_out - it.t_in == pytest.approx(2.4)
        assert ((tl.music_offset + it.t_in) / 1.2) == pytest.approx(round((tl.music_offset + it.t_in) / 1.2))


# Un plano más largo que su vídeo: nunca se lee más allá del clip.

def _clip_project(duration, bars=3, speed=1.0):
    assets = [_photo("p0"), _video("v", duration, 10)]
    return _project([EditItem(uuid="p0", bars=1), EditItem(uuid="v", bars=bars, speed=speed)], assets)


def test_short_clip_never_reads_past_its_end():
    it = timeline.build(_clip_project(3.0), EPIC).items[1]  # Largo: 6 s de plano, 3 s de clip
    assert it.t_out - it.t_in == pytest.approx(6.0)
    assert it.src_out <= 3.0 + 1e-9
    assert it.speed == pytest.approx(0.8)  # frena, pero nunca por debajo de 0,8 × su velocidad


def test_slightly_short_clip_slows_down_to_fill_its_shot():
    it = timeline.build(_clip_project(5.4), EPIC).items[1]  # 5,4 s de clip para 6 s: a ×0,9 lo llena
    assert it.src_out == pytest.approx(5.4) and it.speed == pytest.approx(0.9)
    it = timeline.build(_clip_project(2.0, speed=0.5), EPIC).items[1]  # cámara lenta: 4 s de 6; el mínimo es ×0,4
    assert it.src_out == pytest.approx(2.0) and it.speed == pytest.approx(0.4)


def test_high_frame_rate_clips_can_slow_down_further():
    p = _clip_project(2.0)  # 2 s de clip para un Largo de 6 s
    p.assets[1] = p.assets[1].model_copy(update={"fps": 60.0})
    assert timeline.build(p, EPIC).items[1].speed == pytest.approx(0.5)  # 60 fps en 30: fotograma a fotograma
    p.assets[1] = p.assets[1].model_copy(update={"fps": 30.0})
    assert timeline.build(p, EPIC).items[1].speed == pytest.approx(0.8)  # 30 fps: se queda en 0,8


def test_render_holds_the_last_frame_when_the_clip_is_still_short():
    from tm.render import _hold

    it = timeline.build(_clip_project(3.0), EPIC).items[1]  # 3 s a ×0,8 = 3,75 s de los 6 del plano
    assert _hold(it, it.src_out, it.t_out - it.t_in, 30) == pytest.approx(2.25 + 1 / 30, abs=1e-3)
    full = timeline.build(_clip_project(5.4), EPIC).items[1]
    assert _hold(full, full.src_out, full.t_out - full.t_in, 30) == 0.0


def test_prep_asks_ffmpeg_for_the_hold(monkeypatch, tmp_path):
    import tm.prep as prep

    calls = []
    monkeypatch.setattr(prep, "_run", calls.append)
    monkeypatch.setattr(prep, "_sdr_source", lambda src, start, dur, tmp: (src, start))
    prep.intermediate(tmp_path / "v.mov", "video", 0.0, 3.0, (960, 540), tmp_path / "out.mp4", speed=0.8, hold=2.283)
    prep.intermediate(tmp_path / "v.mov", "video", 0.0, 3.0, (960, 540), tmp_path / "out2.mp4", speed=0.8)
    vf = [str(c[c.index("-vf") + 1]) for c in calls]
    assert vf[0].endswith(",tpad=stop_mode=clone:stop_duration=2.283")
    assert "tpad" not in vf[1]


# Montajes de antes: sin la marca de pasos, `bars` son compases reales aunque valgan 1, 2 o 3.

def test_old_montage_with_small_bars_is_converted_not_reread():
    bars = [1, 2, 3, 2, 1, 3]  # 12 compases de 1,6 s: llenan justo la ventana de antes
    p = _photos_with_bars(bars, analysis=_analysis(bpm=150), window=(9.6, 28.8), lengths=None)
    assert not timeline.fixed(p)
    old = [it.t_out - it.t_in for it in timeline.build(p, EPIC).items]
    assert old == pytest.approx([1.6 * b for b in bars])  # el reparto de antes: compases reales
    timeline.normalize(p, EPIC)
    assert timeline.fixed(p) and p.edit.lengths == "steps"
    new = [it.t_out - it.t_in for it in timeline.build(p, EPIC).items]
    assert all(abs(n - o) <= 1.6 + 1e-6 for n, o in zip(new, old))  # como mucho, medio paso de redondeo


def test_tm_edit_keeps_the_lengths_marker_the_file_declares(tmp_tm_home, tmp_path):
    from tm.cli import main
    from tm.project import load, save

    main(["new", "demo", "--kind", "trailer", "--seconds", "30", "--from", "2026-11-29", "--to", "2026-11-29"])
    p = load("demo")
    p.assets += [_photo("p1"), _photo("p2"), _photo("p3")]
    save(p)
    items = [{"uuid": "p1", "bars": 1}, {"uuid": "p2", "bars": 2}, {"uuid": "p3", "bars": 3}]
    spec = tmp_path / "edit.json"
    spec.write_text(json.dumps({"style": "epic-trailer", "opening": "title", "items": items}))
    assert main(["edit", "demo", str(spec)]) == 0
    assert load("demo").edit.lengths is None  # sin la marca, 1/2/3 siguen siendo compases reales
    spec.write_text(json.dumps({"style": "epic-trailer", "opening": "title", "items": items, "lengths": "steps", "rev": 1}))
    assert main(["edit", "demo", str(spec)]) == 0
    assert load("demo").edit.lengths == "steps"


def test_normalize_fills_a_marked_montage_with_normal_shots():
    p = _photos_with_bars([3] * 6 + [None], lengths="steps")  # 120 bpm: seis Largo y uno sin decidir
    assert timeline.normalize(p, EPIC) == [(6, None, 2)]
    tl = timeline.build(p, EPIC)
    assert [it.t_out - it.t_in for it in tl.items] == pytest.approx([6.0] * 6 + [4.0])


def test_analyze_videos_stores_the_clip_fps(tmp_tm_home, monkeypatch):
    from argparse import Namespace

    import tm.prep
    import tm.video_analysis as va
    from tm import cli
    from tm.project import load, save

    p = make_project("x")
    p.assets = [_video("v1", 5.0).model_copy(update={"original": "/nada/v.mov"})]
    save(p)
    proxy = config.project_dir("x") / "cache" / "proxy"
    proxy.mkdir(parents=True)
    (proxy / "v1.mp4").write_text("")
    monkeypatch.setattr(va, "signals", lambda path: {})
    monkeypatch.setattr(va, "windows", lambda sig, d: [])
    monkeypatch.setattr(tm.prep, "probe", lambda src: {"rates": ("60/1", "60000/1001")})
    cli.cmd_analyze_videos(Namespace(slug="x"))
    assert load("x").assets[0].fps == pytest.approx(60000 / 1001)  # el menor de r_frame_rate y avg_frame_rate


@pytest.mark.parametrize("rates, fps", [(("120/1", "30000/1001"), 29.97), (("60/1", "0/0"), 60.0),
                                        (("0/0", "N/A"), None), (("30/0", None), None)])
def test_clip_fps_takes_the_lower_rate_and_ignores_unknowns(monkeypatch, rates, fps):
    import tm.prep

    monkeypatch.setattr(tm.prep, "probe", lambda src: {"rates": rates})
    assert tm.prep.clip_fps(Path("v.mov")) == (pytest.approx(fps, abs=0.01) if fps else None)


def test_unknown_fps_keeps_the_usual_floor():
    p = _clip_project(2.0)  # sin fps guardados: se frena hasta 0,8
    assert p.assets[1].fps is None and timeline.build(p, EPIC).items[1].speed == pytest.approx(0.8)


def test_natural_audio_holds_instead_of_slowing_down():
    from tm.render import _hold

    assets = [_photo("p0"), _video("v", 5.4, 10)]
    p = _project([EditItem(uuid="p0", bars=1), EditItem(uuid="v", bars=3, natural_audio=0.6)], assets)
    it = timeline.build(p, EPIC).items[1]  # 5,4 s de clip en 6 s: sin sonido iría a ×0,9; con sonido, a ×1
    assert it.speed == 1.0 and it.src_out == pytest.approx(5.4)
    assert _hold(it, it.src_out, it.t_out - it.t_in, 30) == pytest.approx(0.6 + 1 / 30, abs=1e-3)


@pytest.mark.skipif(shutil.which("ffmpeg") is None or shutil.which("ffprobe") is None, reason="sin ffmpeg")
def test_real_prep_holds_the_last_frame(tmp_path):
    import cv2

    from tm.prep import intermediate, probe

    src = tmp_path / "clip.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=1",
                    "-f", "lavfi", "-i", "sine=f=440:d=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
                    str(src)], check=True)
    out = intermediate(src, "video", 0.0, 1.0, (320, 180), tmp_path / "out.mp4", quality="draft", hold=1.0)
    cap = cv2.VideoCapture(str(out))
    frames = []
    while True:
        ok, f = cap.read()
        if not ok:
            break
        frames.append(f.astype(np.int16))
    assert abs(len(frames) / 30 - 2.0) <= 1 / 30 + 1e-6  # 1 s de clip + 1 s quieto: lo que dura el plano
    assert abs(probe(out)["duration"] - 2.0) <= 2 / 30  # el contenedor (con el audio de 1 s) también
    assert np.abs(frames[5] - frames[20]).mean() > 1  # el clip se mueve...
    # ...y el segundo añadido es el último fotograma quieto (el codificador lo afina en los primeros, invisible)
    assert all(np.abs(f - frames[-1]).mean() < 0.5 for f in frames[30:])
    assert all(np.array_equal(f, frames[-1]) for f in frames[-10:])


def test_held_clip_keeps_its_crossfade_without_reading_past_its_footage(tmp_tm_home, tmp_path, monkeypatch):
    import tm.render as render
    from tm.project import Timeline, TimelineItem

    for f in ("v.mov", "w.mov", "song.wav"):
        (tmp_path / f).write_text("")
    assets = [_video("v", 4.0).model_copy(update={"original": str(tmp_path / "v.mov")}),
              _video("w", 4.0).model_copy(update={"original": str(tmp_path / "w.mov")})]
    music = MusicCandidate(id="m", title="t", url="u", reason="r", path=str(tmp_path / "song.wav"), status="chosen")
    tl = Timeline(fps=30, duration=4.0, music_id="m", music_offset=0.0, items=[  # v: 1 s de su tramo para 2 s de plano
        TimelineItem(uuid="v", kind="video", t_in=0, t_out=2.0, src_in=2.0, src_out=3.0),
        TimelineItem(uuid="w", kind="video", t_in=2.0, t_out=4.0, src_in=0.0, src_out=2.0, transition_in="crossfade")])
    p = make_project("demo").model_copy(update={"assets": assets, "music": [music], "timeline": tl})
    calls = []
    monkeypatch.setattr(render, "intermediate", lambda src, kind, a, b, *rest, **kw: calls.append((a, b, kw["hold"])))
    monkeypatch.setattr(render.subprocess, "run", lambda *a, **k: None)
    props = json.loads(render.prepare(p, "draft").read_text())
    assert props["items"][0]["extend"] == 10 and props["items"][1]["transition_in"] == "crossfade"
    src_in, src_out, hold = calls[0]
    assert (src_in, src_out) == (2.0, 3.0)  # no lee del clip más allá de su tramo aunque el clip siga hasta el 4
    assert hold == pytest.approx(1.0 + 10 / 30 + 1 / 30, abs=1e-3)  # el fotograma quieto cubre también el fundido


def test_clip_ending_at_its_clean_limit_keeps_its_crossfade_with_a_held_frame(tmp_tm_home, tmp_path, monkeypatch):
    """El material limpio acaba en el 3 (el 3–4 es avoid): el plano no lee de más allá, pero tampoco pierde el fundido:
    su último fotograma quieto lo cubre, en el render y en la vista previa."""
    import tm.render as render
    from tm.project import Timeline, TimelineItem

    for f in ("v.mov", "w.mov", "song.wav"):
        (tmp_path / f).write_text("")
    assets = [_video("v", 4.0).model_copy(update={"original": str(tmp_path / "v.mov")}),
              _video("w", 4.0).model_copy(update={"original": str(tmp_path / "w.mov")})]
    music = MusicCandidate(id="m", title="t", url="u", reason="r", path=str(tmp_path / "song.wav"), status="chosen")
    tl = Timeline(fps=30, duration=4.0, music_id="m", music_offset=0.0, items=[
        TimelineItem(uuid="v", kind="video", t_in=0, t_out=1.0, src_in=2.0, src_out=3.0, src_limit=3.0),
        TimelineItem(uuid="w", kind="video", t_in=1.0, t_out=3.0, src_in=0.0, src_out=2.0, transition_in="crossfade")])
    p = make_project("demo").model_copy(update={"assets": assets, "music": [music], "timeline": tl})
    calls = []
    monkeypatch.setattr(render, "intermediate", lambda src, kind, a, b, *rest, **kw: calls.append((a, b, kw["hold"])))
    monkeypatch.setattr(render.subprocess, "run", lambda *a, **k: None)
    props = json.loads(render.prepare(p, "draft").read_text())
    assert props["items"][0]["extend"] == 10 and props["items"][1]["transition_in"] == "crossfade"
    assert calls[0][:2] == (2.0, 3.0)  # sin pasar de su material limpio
    assert calls[0][2] == pytest.approx(10 / 30 + 1 / 30, abs=1e-3)
    prev = render.preview_props(p)["items"]
    assert prev[0]["extend"] == 10 and prev[1]["transition_in"] == "crossfade"
    assert (prev[0]["trimBefore"], prev[0]["hold"]) == (60, 11)


# Cada plano dura como mucho lo que da su vídeo (a ×0,8 como mucho; con sonido real, a ×1).
# 120 bpm desde el segundo 10: Corto/Normal/Largo = 2/4/6 s.

def _clip_at(footage, bars=3, **item):
    p = _clip_project(footage, bars)
    p.edit.items[1] = p.edit.items[1].model_copy(update=item)
    return p, p.edit.items[1]


def test_max_bars_video_that_fills_largo_at_normal_speed():
    p, v = _clip_at(6.0)
    assert timeline.max_bars(p, v, 1) == 3


def test_max_bars_video_that_only_fills_normal_at_085():
    p, v = _clip_at(3.4)  # Normal de 4 s a ×0,85: cuenta; Largo de 6 s pediría ×0,57
    assert timeline.max_bars(p, v, 1) == 2
    p, v = _clip_at(4.8)  # Largo justo a ×0,8
    assert timeline.max_bars(p, v, 1) == 3


def test_max_bars_natural_audio_needs_normal_speed():
    p, v = _clip_at(5.4)
    assert timeline.max_bars(p, v, 1) == 3  # a ×0,9 llena el Largo
    p, v = _clip_at(5.4, natural_audio=0.5)
    assert timeline.max_bars(p, v, 1) == 2  # con su sonido no se frena: solo Normal


def test_max_bars_photo_and_video_without_footage_give_largo():
    p, _ = _clip_at(1.0)
    assert timeline.max_bars(p, p.edit.items[0], 0) == 3
    p.assets[1] = p.assets[1].model_copy(update={"duration": None})
    assert timeline.max_bars(p, p.edit.items[1], 1) == 3


def test_max_bars_corto_is_always_allowed():
    p, v = _clip_at(0.5)  # ni el Corto llena: se queda en Corto y el render hace lo de siempre
    assert timeline.max_bars(p, v, 1) == 1


def test_max_bars_counts_window_speed_and_fps():
    p, v = _clip_at(20.0, window=(2.0, 4.0), speed=0.5)  # 2 s de tramo a cámara lenta: 4 s en pantalla
    p.assets[1] = p.assets[1].model_copy(update={"story": WALLED})
    assert timeline.max_bars(p, v, 1) == 2
    p, v = _clip_at(3.0)
    p.assets[1] = p.assets[1].model_copy(update={"fps": 60.0})  # 60 fps se frena hasta ×0,5: 3 s llenan 6
    assert timeline.max_bars(p, v, 1) == 3


def _uneven():
    """120 bpm hasta el segundo 20 y 100 bpm después: el mismo Largo dura 6 s al principio y 7,2 s más tarde."""
    beats = np.concatenate([np.arange(0, 20, 0.5), np.arange(20, 60, 0.6)])
    a = _analysis()
    return a.model_copy(update={"beats": beats.tolist(), "downbeats": beats[::4].tolist()})


def test_max_bars_depends_on_where_the_shot_falls():
    assets = [_photo("p0"), _photo("p1", 1), _video("v", 5.0, 10)]
    items = [EditItem(uuid="p0", bars=2), EditItem(uuid="p1", bars=3), EditItem(uuid="v", bars=3)]
    p = _project(items, assets, analysis=_uneven())
    assert timeline.max_bars(p, items[2], 0) == 3  # a los 10 s: 6 s de Largo, 5 s a ×0,83
    assert timeline.max_bars(p, items[2], 2) == 2  # a los 20 s: 7,2 s de Largo pedirían ×0,69


@pytest.mark.parametrize("footage", [0.5, 1.7, 3.0, 3.4, 4.8, 5.0, 6.0])
@pytest.mark.parametrize("audio, fps", [(0.0, None), (0.5, None), (0.0, 60.0)])
def test_max_bars_agrees_with_the_render(footage, audio, fps):
    """Hasta max_bars el render llena el plano sin imagen quieta; un paso más, la necesitaría."""
    from tm.render import _hold

    for bars in (1, 2, 3):
        p, v = _clip_at(footage, bars, natural_audio=audio)
        p.assets[1] = p.assets[1].model_copy(update={"fps": fps})
        it = timeline.build(p, EPIC).items[1]
        held = _hold(it, it.src_out, it.t_out - it.t_in, 30) > 0
        top = timeline.max_bars(p, v, 1)
        assert held == (bars > top) or (bars == 1 and top == 1)


def test_normalize_caps_at_footage():
    assets = [_photo("p0"), _video("v", 2.0, 10), _video("w", 3.4, 20)]
    items = [EditItem(uuid="p0"), EditItem(uuid="v"), EditItem(uuid="w", bars=3)]
    p = _project(items, assets, lengths="steps")  # sin decidir: Normal; pero 2 s de vídeo no llenan un Normal
    assert timeline.normalize(p, EPIC) == [(0, None, 2), (1, None, 1), (2, 3, 2)]
    assert [i.bars for i in p.edit.items] == [2, 1, 2]


def test_fit_footage_lowers_only_what_no_longer_fits():
    assets = [_photo("p0"), _photo("p1", 1), _video("v", 5.0, 10)]
    items = [EditItem(uuid="v", bars=3), EditItem(uuid="p0", bars=2), EditItem(uuid="p1", bars=3)]
    p = _project(items, assets, analysis=_uneven())
    assert timeline.fit_footage(p) == []
    p.edit.items = [items[1], items[2], items[0]]  # el vídeo pasa a caer a los 20 s
    assert timeline.fit_footage(p) == [(2, 3, 2)]
    assert p.edit.items[2].bars == 2


# --- `window` es el núcleo: un plano más largo amplía el material limpio antes de frenar -------------------------------

def _core(story=None, duration=17.6, window=(9.0, 13.0), bars=3, **item):
    """Un vídeo de `duration` s con su `window` en el plano 2, que dura `bars` pasos (Largo = 6 s)."""
    p, v = _clip_at(duration, bars=bars, window=window, **item)
    p.assets[1] = p.assets[1].model_copy(update={"story": story or []})
    return p, v


def _build(p):
    return timeline.build(p, EPIC).items[1]


def test_a_longer_shot_widens_the_window_forward_before_slowing():
    p, v = _core()  # 4 s de núcleo, Largo de 6 s, sin guion: todo el clip cuenta
    assert timeline.max_bars(p, v, 1) == 3
    it = _build(p)
    assert (it.speed, it.src_in) == (1.0, 9.0)
    assert it.src_out == pytest.approx(15.0)  # lo justo: 9 + 6 s, no hasta el final del clip
    assert timeline.footage_s(p, v) == pytest.approx(17.6)  # todo lo que da el clip desde el inicio del window


def test_the_window_widens_only_when_the_shot_needs_it():
    p, v = _core(bars=1)  # Corto de 2 s: el núcleo de 4 s sobra
    it = _build(p)
    assert (it.src_in, it.src_out) == (9.0, pytest.approx(11.0))


def test_widening_never_enters_an_avoid_stretch_and_goes_back_instead():
    story = [{"start": 0.0, "end": 13.0, "text": "bien"}, {"start": 13.0, "end": 17.6, "text": "piloto", "avoid": True}]
    p, v = _core(story)  # delante, avoid desde el 13: de ahí no pasa; atrás hay material limpio
    assert timeline.max_bars(p, v, 1) == 3
    it = _build(p)
    assert (it.src_in, it.src_out, it.speed) == (pytest.approx(7.0), pytest.approx(13.0), 1.0)


def test_widening_stops_where_the_clean_stretches_stop():
    story = [{"start": 8.0, "end": 13.0, "text": "bien"}, {"start": 13.0, "end": 17.6, "text": "no", "avoid": True}]
    p, v = _core(story)  # solo 1 s limpio atrás: 5 s en total, y de ahí a ×0,83
    it = _build(p)
    assert (it.src_in, it.src_out) == (8.0, 13.0) and it.speed == pytest.approx(5 / 6, abs=1e-3)


def test_with_avoid_on_both_sides_it_slows_down_and_freezes_as_before():
    story = [{"start": 0.0, "end": 9.0, "text": "no", "avoid": True}, {"start": 9.0, "end": 13.0, "text": "bien"},
             {"start": 13.0, "end": 17.6, "text": "no", "avoid": True}]
    p, v = _core(story)
    assert timeline.max_bars(p, v, 1) == 2  # 4 s a ×0,8 = 5 s: no llena 6
    it = _build(p)
    assert (it.src_in, it.src_out) == (9.0, 13.0) and it.speed == pytest.approx(0.8, abs=1e-3)
    assert timeline.footage_s(p, v) == pytest.approx(4.0)


def test_widening_gets_the_extra_before_a_ramp_is_applied():
    from tm.speed import screen_seconds

    p, v = _core(duration=30.0, window=(2.0, 4.0), ramp={"until": 3.0, "speed": 2.0})
    it = _build(p)
    assert it.src_in == 2.0 and it.src_out > 4.0 and it.speed == 1.0  # hacia delante, sin frenar
    assert screen_seconds(it.src_in, it.src_out, it.speed, it.ramp) == pytest.approx(it.t_out - it.t_in, abs=1e-3)


def test_widening_backward_with_a_ramp_fills_the_slot():
    from tm.speed import screen_seconds

    story = [{"start": 0.0, "end": 12.0, "text": "bien"}, {"start": 12.0, "end": 30.0, "text": "no", "avoid": True}]
    p, v = _core(story, duration=30.0, window=(10.0, 12.0), ramp={"until": 11.0, "speed": 2.0})
    it = _build(p)
    assert it.src_in < 10.0 and it.src_out == pytest.approx(12.0) and it.speed == 1.0
    assert screen_seconds(it.src_in, it.src_out, it.speed, it.ramp) == pytest.approx(it.t_out - it.t_in, abs=1e-3)


def test_a_short_avoid_between_clean_stretches_is_not_bridged():
    story = [{"start": 0.0, "end": 13.0, "text": "bien"}, {"start": 13.0, "end": 13.4, "text": "no", "avoid": True},
             {"start": 13.4, "end": 17.6, "text": "bien"}]
    p, v = _core(story)
    it = _build(p)
    assert it.src_out == pytest.approx(13.0) and it.src_in == pytest.approx(7.0)


def test_an_avoid_nested_in_a_clean_stretch_stops_the_widening():
    story = [{"start": 0.0, "end": 17.6, "text": "bien"}, {"start": 14.0, "end": 15.0, "text": "no", "avoid": True}]
    p, v = _core(story)
    it = _build(p)
    assert it.src_out <= 14.0 + 1e-6 and it.src_in == pytest.approx(it.src_out - 6.0)


def test_an_avoid_overlapping_a_clean_stretch_is_cut_out_of_it():
    story = [{"start": 0.0, "end": 14.0, "text": "bien"}, {"start": 13.0, "end": 17.6, "text": "no", "avoid": True}]
    p, v = _core(story)
    it = _build(p)
    assert it.src_out == pytest.approx(13.0) and it.src_in == pytest.approx(7.0)


# Tiempos con huecos: Beat This! (sin DBN) deja huecos donde no oye golpe, y contar tiempos a ciegas desde un compás
# suelto desplaza todos los cortes.
GAPPY = json.loads((config.REPO / "tests" / "fixtures" / "gappy_intro_beats.json").read_text())


def _gappy_synthetic():
    """120 bpm en 4/4, compás cada 2 s desde el 10: un golpe (y compás) suelto a 0,1 s, intro sin golpes hasta el 10,
    un tiempo que falta a 30,5 y tres (con el compás de 46) de 45,5 a 46,5."""
    true = np.round(np.arange(10.0, 70.0, 0.5), 3)
    missing = {30.5, 45.5, 46.0, 46.5}
    beats = [0.1] + [b for b in true.tolist() if b not in missing]
    downs = [0.1] + [b for b in true[::4].tolist() if b not in missing]
    return _analysis().model_copy(update={"beats": beats, "downbeats": downs, "duration": 70.0})


def _all_cuts(a, s0, steps=None):
    """Cortes en segundos de la canción de un montaje fijo desde s0 (por defecto, todo Cortos hasta el final)."""
    _, grid, bpb, u = timeline._fixed_grid(a, s0)
    start, _, cuts = timeline._fixed_bounds(steps or [1] * ((len(grid) - 1) // (u * bpb)), a, s0)
    return [start + c for c in cuts]


def test_fixed_cuts_land_on_bars_across_a_beatless_intro_and_gaps():
    cuts = _all_cuts(_gappy_synthetic(), 0.1, [1, 2, 3, 1, 1, 2, 3, 1, 2, 1, 3, 1, 1, 2, 3, 2, 1])
    assert cuts[-1] > 50  # pasa por los dos huecos
    for t in cuts:  # en compás real (múltiplo de 2 s), también en la intro, que no tiene golpes
        assert abs(t - 2 * round(t / 2)) <= 0.03, (t, cuts)


def test_opening_title_ends_on_a_bar_of_a_beatless_intro():
    """El título de apertura se va en el primer compás pasados ~3 s, también en una intro sin golpes (y no en el 10,
    el primer compás que oye el análisis, cuatro planos después)."""
    p = _photos_with_bars([1, 1, 1, 1, 1, 1], analysis=_gappy_synthetic(), window=(0.1, 60.0), opening="title",
                          title="Sant Pau")
    tl = timeline.build(p, EPIC)
    assert tl.music_offset == pytest.approx(0.0)
    assert tl.titles[0]["t_out"] == pytest.approx(4.0)


def test_fixed_cuts_land_on_bars_despite_extra_beats():
    """Un golpe marcado dos veces (20 y 20,08) y una ráfaga a doble tempo (los medios tiempos de 30,25 a 31,25) no
    cuentan como tiempos."""
    beats = sorted(np.round(np.arange(10.0, 70.0, 0.5), 3).tolist() + [20.08, 30.25, 30.75, 31.25])
    a = _analysis().model_copy(update={"beats": beats, "downbeats": np.arange(10.0, 70.0, 2.0).tolist(),
                                       "duration": 70.0})
    cuts = _all_cuts(a, 10.0, [1, 2, 3, 1, 1, 2, 3, 1, 2, 1, 3])
    assert cuts[-1] > 32
    for t in cuts:
        assert abs(t - 2 * round(t / 2)) <= 0.03, (t, cuts)


def test_fixed_start_follows_the_bar_most_downbeats_agree_on():
    """Un compás suelto a destiempo justo después del inicio (una anacrusa, como el 13,6 de la canción real) no manda:
    manda la fase de la mayoría de los compases que siguen (y falta un tiempo a 50,5, que obliga a rellenar)."""
    beats = [b for b in np.round(np.arange(0.0, 70.0, 0.5), 3).tolist() if b != 50.5]
    downs = [10.5] + [b for b in np.arange(12.0, 70.0, 2.0).tolist()]  # sin el 10: en su lugar, el 10,5
    a = _analysis().model_copy(update={"beats": beats, "downbeats": downs, "duration": 70.0})
    cuts = _all_cuts(a, 10.4, [1, 2, 1, 3, 1, 2])
    assert cuts[0] == pytest.approx(12.0)
    for t in cuts:
        assert abs(t - 2 * round(t / 2)) <= 0.03, (t, cuts)


def _shifting():
    """120 bpm, tiempos sin huecos; compás cada 2 s desde el 0 hasta el 29, y desde el 31 cada 2 s: la canción mete un
    compás de 2/4 y la fase cambia dos tiempos."""
    beats = np.arange(0.0, 80.0, 0.5)
    downs = np.concatenate([np.arange(0.0, 30.0, 2.0), np.arange(31.0, 80.0, 2.0)])
    return _analysis().model_copy(update={"beats": beats.tolist(), "downbeats": downs.tolist(), "duration": 80.0})


def test_lint_warns_when_the_song_shifts_its_bar():
    p = _photos_with_bars([1] * 26, analysis=_shifting(), window=(0.0, 60.0))
    p.timeline = timeline.build(p, EPIC)
    shift = [w for w in lint(p, EPIC) if "cambia de compás" in w]
    assert shift == ["a partir de 0:31 la canción cambia de compás: los cortes caen en el tiempo 3"]


def test_lint_says_nothing_about_the_bar_of_a_steady_song():
    p = _photos_with_bars([1] * 20, window=(0.0, 60.0))
    p.timeline = timeline.build(p, EPIC)
    assert not [w for w in lint(p, EPIC) if "cambia de compás" in w]


def test_fixed_grid_of_a_gapless_song_is_unchanged():
    """Sin huecos (con el temblor de ±20 ms de Beat This!), la rejilla son los tiempos detectados desde el compás al que
    se ajusta el inicio, como siempre."""
    rng = np.random.default_rng(7)
    base = np.arange(0.3, 90, 60 / 128)
    beats = np.round(base + rng.uniform(-0.02, 0.02, len(base)), 2).tolist()
    a = _analysis().model_copy(update={"beats": beats, "downbeats": beats[2::4], "duration": 95.0})
    half = float(np.median(np.diff(beats))) / 2
    for s0 in (0.0, 0.5, 7.3, 20.0, 41.9):
        near = min(a.downbeats, key=lambda d: abs(d - s0))
        start = near if abs(near - s0) <= half + 1e-6 else next(d for d in a.downbeats if d >= s0)
        got, grid, bpb, u = timeline._fixed_grid(a, s0)
        assert got == start
        assert grid == [0.0] + [b - start for b in beats if b > start + 1e-6]
        assert (bpb, u) == (4, 2)


def test_fixed_cuts_of_a_real_gappy_song_land_on_its_downbeats():
    """La canción real (130 bpm, intro sin golpes hasta 13,6 s y huecos de 1,42 y 0,94 s): cada corte, desde el primer
    compás regular (16,9 s) hasta el final, a 30 ms o menos de un compás detectado; en la intro, donde no hay compases
    que comparar, a un número entero de compases (de 1,85 s) del de 16,9. Contando a ciegas caían un tiempo antes, en
    el 4 (la caja)."""
    a = MusicAnalysis(bpm=GAPPY["bpm"], beats=GAPPY["beats"], downbeats=GAPPY["downbeats"], sections=[],
                      energy=[0.5], energy_hz=1, duration=GAPPY["duration"])
    downs, bar = np.array(a.downbeats), 4 * (a.beats[-1] - 15.96) / (len(a.beats) - 4)  # 4 × su tiempo medio
    for s0 in (0.4, 0.0, 14.0):
        cuts = _all_cuts(a, s0)
        song = [t for t in cuts if t >= 16.9 - 1e-6]
        assert len(song) >= 50
        off = [round(float(np.min(np.abs(downs - t))), 3) for t in song]
        assert max(off) <= 0.03, (s0, off)
        for t in cuts[:len(cuts) - len(song)]:
            k = (16.9 - t) / bar
            assert abs(k - round(k)) * bar <= 0.06, (s0, t)
