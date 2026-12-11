import json
from datetime import datetime, timedelta, timezone

import numpy as np
import pytest

from conftest import make_project
from tm import config
from tm.project import Asset, EditItem, EditSpec, MusicAnalysis, MusicCandidate, Section
from tm.timeline import build

EPIC = json.loads((config.REPO / "render" / "styles" / "epic-trailer.json").read_text())
T0 = datetime(2026, 11, 29, 12, 0, tzinfo=timezone(timedelta(hours=1)))
SHORT_CLIP_DURATION = 1.2


@pytest.fixture
def analysis_120():
    beats = np.arange(0, 40, 0.5)
    energy = np.where(np.arange(0, 40, 0.1) < 16, 0.3, 0.9)
    return MusicAnalysis(bpm=120, beats=beats.tolist(), downbeats=beats[::4].tolist(),
                         sections=[Section(start=0, end=16, label="verse"), Section(start=16, end=32, label="chorus"),
                                   Section(start=32, end=40, label="outro")],
                         energy=energy.tolist(), energy_hz=10, duration=40)


def _photo(uuid, minutes):
    return Asset(uuid=uuid, kind="photo", filename=f"{uuid}.jpg", created=T0 + timedelta(minutes=minutes),
                 width=4000, height=3000)


def _video(uuid, minutes, duration):
    return Asset(uuid=uuid, kind="video", filename=f"{uuid}.mp4", created=T0 + timedelta(minutes=minutes),
                 width=3840, height=2160, duration=duration)


def project_with(spec_and_assets, analysis):
    spec, assets = spec_and_assets
    music = MusicCandidate(id="m", title="t", url="u", reason="r", analysis=analysis, window=(0.0, 30.0), status="chosen")
    return make_project("t").model_copy(update={"assets": assets, "music": [music], "edit": spec})


def _spec(items, assets):
    return EditSpec(style="epic-trailer", opening="best_shot", items=items), assets


@pytest.fixture
def spec_10_items():
    assets = [_photo(f"p{i}", i) for i in range(10)]
    return _spec([EditItem(uuid=a.uuid) for a in assets], assets)


@pytest.fixture
def spec_30_items():
    assets = [_photo(f"p{i}", i) for i in range(30)]
    return _spec([EditItem(uuid=a.uuid) for a in assets], assets)


@pytest.fixture
def spec_reversed_dates():
    assets = [_photo(f"p{i}", 100 - i) for i in range(8)]
    return _spec([EditItem(uuid=a.uuid) for a in assets], assets)


@pytest.fixture
def spec_with_hero():
    assets = [_photo(f"p{i}", i) for i in range(9)] + [_photo("hero", 50)]
    order = [f"p{i}" for i in range(6)] + ["hero"] + [f"p{i}" for i in range(6, 9)]
    return _spec([EditItem(uuid=u, emphasis="hero" if u == "hero" else "normal") for u in order], assets)


@pytest.fixture
def spec_short_clip():
    assets = [_video("clip", 0, SHORT_CLIP_DURATION)] + [_photo(f"p{i}", i + 1) for i in range(9)]
    return _spec([EditItem(uuid=a.uuid) for a in assets], assets)


def test_cuts_land_on_beats(spec_10_items, analysis_120):
    tl = build(project_with(spec_10_items, analysis_120), EPIC)
    for it in tl.items[1:]:
        assert min(abs(it.t_in - b) for b in analysis_120.beats) < 1 / 30


def test_items_are_contiguous(spec_10_items, analysis_120):
    tl = build(project_with(spec_10_items, analysis_120), EPIC)
    assert tl.items[0].t_in == 0
    for a, b in zip(tl.items, tl.items[1:]):
        assert a.t_out == pytest.approx(b.t_in) and a.t_out > a.t_in


def test_ends_with_music(spec_10_items, analysis_120):
    tl = build(project_with(spec_10_items, analysis_120), EPIC)
    assert tl.items[-1].t_out == pytest.approx(tl.duration) and tl.duration == pytest.approx(30, abs=0.05)
    assert tl.music_offset == 0 and tl.music_id == "m" and tl.fps == 30


def test_order_follows_edit_spec_not_dates(spec_reversed_dates, analysis_120):
    tl = build(project_with((spec_reversed_dates[0], spec_reversed_dates[1]), analysis_120), EPIC)
    assert [i.uuid for i in tl.items] == [i.uuid for i in spec_reversed_dates[0].items]


def test_dense_spec_still_fits(spec_30_items, analysis_120):
    tl = build(project_with(spec_30_items, analysis_120), EPIC)
    assert len(tl.items) == 30
    assert all(i.t_out - i.t_in >= EPIC["photo_min_s"] - 1e-6 for i in tl.items)


def test_soft_transitions_and_accents_are_capped(spec_30_items, analysis_120):
    tl = build(project_with(spec_30_items, analysis_120), EPIC)
    assert sum(i.transition_in != "cut" for i in tl.items) <= EPIC["max_soft_transitions"]
    assert sum(i.accent != "none" for i in tl.items) <= EPIC["max_accents"]
    assert all(i.accent == "none" or i.t_in >= 16 for i in tl.items)  # solo en la parte alta


def test_hero_lands_on_energy_peak(spec_with_hero, analysis_120):
    hero = next(i for i in build(project_with(spec_with_hero, analysis_120), EPIC).items if i.uuid == "hero")
    assert hero.t_in >= 16


def test_video_never_exceeds_source(spec_short_clip, analysis_120):
    it = build(project_with(spec_short_clip, analysis_120), EPIC).items[0]
    assert it.src_out <= SHORT_CLIP_DURATION and it.src_out - it.src_in == pytest.approx(it.t_out - it.t_in)


def test_photos_get_motion(spec_10_items, analysis_120):
    tl = build(project_with(spec_10_items, analysis_120), EPIC)
    assert all(i.motion.get("type") == "kenburns" for i in tl.items)
    assert len({json.dumps(i.motion, sort_keys=True) for i in tl.items}) > 1  # no todas iguales


def test_requires_chosen_music(spec_10_items, analysis_120):
    p = project_with(spec_10_items, analysis_120)
    p.music[0].status = "proposed"
    with pytest.raises(ValueError, match="canción"):
        build(p, EPIC)


@pytest.mark.parametrize("spec_name", ["spec_10_items", "spec_with_hero", "spec_short_clip"])
def test_all_cuts_on_beats_and_calm_cuts_on_downbeats(spec_name, analysis_120, request):
    tl = build(project_with(request.getfixturevalue(spec_name), analysis_120), EPIC)
    for prev, it in zip(tl.items, tl.items[1:]):
        assert min(abs(it.t_in - b) for b in analysis_120.beats) < 1 / 30
        short_source = prev.kind == "video" and prev.src_out is not None and prev.src_out >= SHORT_CLIP_DURATION - 0.5
        if it.t_in < 16 and not short_source:  # parte tranquila: en compás (salvo que un clip corto no llegue)
            assert min(abs(it.t_in - d) for d in analysis_120.downbeats) < 1 / 30


def _beats_of(it, beat=0.5):
    return round((it.t_out - it.t_in) / beat, 3)


@pytest.mark.parametrize("spec_name", ["spec_10_items", "spec_30_items", "spec_with_hero"])
def test_shot_lengths_are_whole_musical_units(spec_name, analysis_120, request):
    """Cada plano dura 1, 2, 4 u 8 tiempos: el corte no deriva dentro del compás."""
    tl = build(project_with(request.getfixturevalue(spec_name), analysis_120), EPIC)
    for it in tl.items:
        assert _beats_of(it) in (1, 2, 4, 8, 12, 16), (it.t_in, it.t_out)


def test_explicit_length_in_bars_is_respected(analysis_120):
    assets = [_video("flight", 0, 40.0)] + [_photo(f"p{i}", i + 1) for i in range(6)]
    items = [EditItem(uuid="flight", window=(10.0, 30.0), bars=4)] + [EditItem(uuid=a.uuid) for a in assets[1:]]
    tl = build(project_with(_spec(items, assets), analysis_120), EPIC)
    assert tl.items[0].t_out - tl.items[0].t_in == pytest.approx(8.0)  # 4 compases de 2 s


def test_drop_cut_is_accented(spec_with_hero, analysis_120):
    tl = build(project_with(spec_with_hero, analysis_120), EPIC)
    hero = next(it for it in tl.items if it.uuid == "hero")
    assert hero.t_in == pytest.approx(16.0) and hero.accent != "none"


def test_style_transition_vocabulary_is_used(spec_30_items, analysis_120):
    style = {**EPIC, "transitions": {"calm": "crossfade", "high": "whip", "high_every": 2, "drop": "cut"},
             "max_soft_transitions": 6}
    tl = build(project_with(spec_30_items, analysis_120), style)
    calm = [it.transition_in for it in tl.items[1:] if it.t_in < 16]
    high = [it.transition_in for it in tl.items if it.t_in >= 16]
    assert "crossfade" in calm and "whip" in high
    assert sum(t != "cut" for t in [it.transition_in for it in tl.items[1:]]) <= 6


def test_timeline_fades_out_with_the_music(spec_10_items, analysis_120):
    tl = build(project_with(spec_10_items, analysis_120), {**EPIC, "fade_out_s": 1.5})
    assert tl.fade_out == pytest.approx(1.5)


def test_opening_title_spans_whole_bars(spec_10_items, analysis_120):
    spec, assets = spec_10_items
    spec = spec.model_copy(update={"opening": "title", "title": "Sant Pau", "subtitle": "29.11.2026"})
    tl = build(project_with((spec, assets), analysis_120), EPIC)
    t = tl.titles[0]
    assert t["t_in"] >= 0 and t["t_out"] % 2.0 == pytest.approx(0, abs=1e-6) and 2.5 <= t["t_out"] - t["t_in"] <= 4.5


def test_fast_style_keeps_video_shots_watchable(analysis_120):
    """Un estilo rápido puede encadenar fotos a golpe, pero un vídeo necesita al menos un compás para leerse."""
    assets = [_video(f"v{i}", i, 10.0) for i in range(6)] + [_photo(f"p{i}", 10 + i) for i in range(30)]
    items = [EditItem(uuid=a.uuid) for a in assets]
    style = {**EPIC, "cut_beats": {"calm": [2, 4], "high": [1, 2]}, "video_min_beats": 4}
    tl = build(project_with(_spec(items, assets), analysis_120), style)
    for it in tl.items:
        if it.kind == "video":
            assert _beats_of(it) >= 4, (it.uuid, it.t_in, it.t_out)


def test_no_photo_flashes_by_when_videos_take_the_space(analysis_120):
    """Si los vídeos ocupan casi todo, una foto no puede quedar en un fogonazo: respeta su mínimo."""
    assets = [_video(f"v{i}", i, 10.0) for i in range(6)] + [_photo("p", 10)]
    items = [EditItem(uuid=a.uuid) for a in assets[:3]] + [EditItem(uuid="p")] + [EditItem(uuid=a.uuid) for a in assets[3:6]]
    style = {**EPIC, "cut_beats": {"calm": [8, 16], "high": [4, 8]}, "video_min_beats": 4, "photo_min_s": 1.5}
    tl = build(project_with(_spec(items, assets), analysis_120), style)
    photo = next(it for it in tl.items if it.uuid == "p")
    assert photo.t_out - photo.t_in >= 1.5 - 1e-6


# Forma del montaje largo de Sant Pau (61 s de Florence): (tipo, segundos disponibles, compases fijos, hero)
SANT_PAU_LONG = [("video", 11.2, 6, False), ("video", 8.0, 2, False), ("video", 8.0, 2, False), ("video", 6.0, None, True),
                 ("video", 5.0, None, False), ("photo", None, None, False), ("video", 5.0, None, False),
                 ("photo", None, None, False), ("video", 5.0, None, False), ("video", 2.6, None, False),
                 ("video", 4.8, None, False), ("video", 5.0, 3, False), ("video", 4.0, None, False),
                 ("video", 7.0, None, False), ("video", 5.0, None, False), ("video", 8.0, 2, False),
                 ("photo", None, 2, False)]


def test_no_photo_flashes_by_on_real_music():
    """Regresión: en el montaje largo de Sant Pau, una foto de Silvia quedó en 0,4 s (un tiempo) entre vídeos."""
    from tm.project import MusicAnalysis

    data = json.loads((config.REPO / "tests" / "fixtures" / "florence_analysis.json").read_text())
    analysis = MusicAnalysis(**data["analysis"])
    assets, items = [], []
    for k, (kind, avail, bars, hero) in enumerate(SANT_PAU_LONG):
        assets.append(_video(f"a{k}", k, 60.0) if kind == "video" else _photo(f"a{k}", k))
        items.append(EditItem(uuid=f"a{k}", window=(0.0, avail) if avail else None, bars=bars,
                              emphasis="hero" if hero else "normal"))
    music = MusicCandidate(id="m", title="t", url="u", reason="r", analysis=analysis, window=tuple(data["window"]),
                           status="chosen")
    spec, assets = _spec(items, assets)
    p = make_project("t").model_copy(update={"assets": assets, "music": [music], "edit": spec})
    tl = build(p, EPIC)
    for it in tl.items:
        mn = EPIC["photo_min_s"] if it.kind == "photo" else min(EPIC["video_min_s"], 2.6)
        assert it.t_out - it.t_in >= mn - 1e-6, (it.uuid, it.t_in, it.t_out)


def test_accents_respect_the_style_gap(spec_30_items, analysis_120):
    style = {**EPIC, "max_accents": 6, "accent_gap_bars": 4}
    tl = build(project_with(spec_30_items, analysis_120), style)
    times = sorted(it.t_in for it in tl.items if it.accent != "none")
    assert len(times) >= 2 and all(b - a >= 4 * 2.0 - 1e-6 for a, b in zip(times, times[1:]))  # compás de 2 s


def test_a_shot_can_refuse_the_accent(spec_with_hero, analysis_120):
    spec, assets = spec_with_hero
    spec.items[6].accent = "none"  # el hero, que caería en el golpe
    tl = build(project_with((spec, assets), analysis_120), EPIC)
    assert tl.items[6].accent == "none"


def test_budget_reports_beats_per_part_of_the_music(spec_with_hero, analysis_120):
    from tm.timeline import budget

    lines = budget(project_with(spec_with_hero, analysis_120), EPIC)
    assert len(lines) == 2
    assert "tranquila" in lines[0] and "32 tiempos" in lines[0] and "6 planos" in lines[0]  # 0–16 s a 0,5 s el tiempo
    assert "intensa" in lines[1] and "4 planos" in lines[1]


def test_budget_says_when_the_hero_cannot_land_on_the_drop(analysis_120):
    from tm.timeline import budget

    assets = [_photo(f"p{i}", i) for i in range(40)]
    items = [EditItem(uuid=a.uuid, emphasis="hero" if i == 35 else "normal") for i, a in enumerate(assets)]
    lines = budget(project_with(_spec(items, assets), analysis_120), EPIC)
    assert any("no puede caer en el golpe" in x for x in lines)


def test_budget_recommends_fewer_longer_shots_for_tv(spec_30_items, analysis_120):
    from tm.timeline import budget

    lines = budget(project_with(spec_30_items, analysis_120), EPIC)  # 30 fotos en 30 s: 1 s cada una
    assert any("se leen mal" in x for x in lines)
    assert any("caben bien unos 7 planos" in x for x in lines)  # 30 s / 4,5 s, lo que gustó en Sant Pau


def test_photos_zoom_straight_in_without_sideways_pan(spec_10_items, analysis_120):
    tl = build(project_with(spec_10_items, analysis_120), EPIC)
    assert all(i.motion.get("pan") == "center" for i in tl.items if i.kind == "photo")


def _with_video(item, duration):
    assets = [_video("v", 0, duration)] + [_photo(f"p{i}", i + 1) for i in range(8)]
    return _spec([item] + [EditItem(uuid=a.uuid) for a in assets[1:]], assets)


def test_slow_motion_stretches_little_material(analysis_120):
    # 2 s de material a cámara lenta (×0,25) llenan un plano de 4 s
    tl = build(project_with(_with_video(EditItem(uuid="v", window=(0.0, 2.0), bars=2, speed=0.25), 2.0),
                            analysis_120), EPIC)
    it = tl.items[0]
    assert it.t_out - it.t_in == pytest.approx(4.0)
    assert it.src_out - it.src_in == pytest.approx(1.0)
    assert it.speed == 0.25


def test_speed_ramp_runs_fast_then_normal(analysis_120):
    # el frenado de ×4 a ×1 dura 2,5 s y va de media a ×2,24 (5,6 s de clip): de 0 a 10,4 s del clip a ×4 (2,6 s),
    # frena hasta el 16 (2,5 s) y sigue a velocidad normal (0,9 s)
    item = EditItem(uuid="v", window=(0.0, 20.0), bars=3, ramp={"until": 16.0, "speed": 4.0})
    tl = build(project_with(_with_video(item, 20.0), analysis_120), EPIC)
    it = tl.items[0]
    assert it.t_out - it.t_in == pytest.approx(6.0)
    assert it.src_in == 0.0 and it.src_out == pytest.approx(16.9, abs=1e-3)
    assert it.ramp == {"until": 16.0, "speed": 4.0}


def test_video_framing_reaches_the_timeline(analysis_120):
    tl = build(project_with(_with_video(EditItem(uuid="v", window=(0.0, 8.0), frame=[0.5, 0.7]), 8.0), analysis_120), EPIC)
    assert tl.items[0].frame == [0.5, 0.7]
