"""Otros audios: un tema que sustituye a la canción («replace», p. ej. un final con otro tema) o una capa encima («over»,
p. ej. un efecto). Canciones sintéticas con los golpes conocidos: se lee dónde cae cada corte."""
import numpy as np
import pytest

from test_timeline_bars import EPIC, _analysis, _photo, _project
from tm import timeline
from tm.project import AudioTrack, EditItem, MusicAnalysis, MusicCandidate, Section


def ap(x):
    """Los tiempos del montaje van a 4 decimales."""
    return pytest.approx(x, abs=1e-3)


def _track_analysis(bpm=90, offset=0.3, duration=40.0):
    """90 bpm en 4/4 (compás de 2,667 s) que empieza a 0,3 s; tranquila hasta el 20 y después intensa."""
    beats = np.arange(offset, duration, 60 / bpm)
    energy = np.where(np.arange(0, duration, 0.1) < 20, 0.3, 0.9)
    return MusicAnalysis(bpm=bpm, beats=beats.tolist(), downbeats=beats[::4].tolist(),
                         sections=[Section(start=0, end=20, label="verse"), Section(start=20, end=duration,
                                                                                    label="outro")],
                         energy=energy.tolist(), energy_hz=10, duration=duration)


def _with_track(bars, track_bars=None, at=5, mode="replace", window=(5.0, 26.0), main=None, track=None,
                transition="cut"):
    """Planos de fotos con `bars`, la canción principal de 120 bpm desde el 10 y, desde el plano `at`, otro audio."""
    p = _project([EditItem(uuid=f"p{i}", bars=b) for i, b in enumerate(bars)],
                 [_photo(f"p{i}", i) for i in range(len(bars))], analysis=main, lengths="steps")
    p.music.append(MusicCandidate(id="x", title="Avengers", url="u", reason="r", path="/x.m4a",
                                  analysis=track or _track_analysis(), window=(0.0, 30.0), status="proposed"))
    p.audio = [AudioTrack(id="x", window=window, at={"shot": at} if isinstance(at, int) else at, mode=mode,
                          transition=transition)]
    return p


def _downbeats_rel(a: MusicAnalysis, s0: float) -> list[float]:
    return [d - s0 for d in a.downbeats]


def test_without_audio_the_timeline_is_byte_identical():
    """Un proyecto sin otros audios: la misma línea de tiempo, byte a byte, que antes de existir `audio`."""
    p = _project([EditItem(uuid=f"p{i}", bars=b) for i, b in enumerate([1, 2, 3, 1])],
                 [_photo(f"p{i}", i) for i in range(4)])
    before = timeline.build(p, EPIC).model_dump_json()
    assert "mix" not in before
    p.audio = []
    assert timeline.build(p, EPIC).model_dump_json() == before


def test_without_audio_project_json_has_no_audio_key(tmp_tm_home):
    """project.json de un montaje sin otros audios no cambia: ni `"audio": []` (el render lo lee como props)."""
    from test_lock import make_project

    from tm import project as pj

    p = make_project("x")
    pj.save(p)
    assert '"audio"' not in pj._path("x").read_text()
    p.audio = [AudioTrack(id="m2", window=(0.0, 10.0), at={"shot": 1})]
    pj.save(p)
    assert pj.load("x").audio[0].id == "m2"


def test_replace_cuts_on_the_track_downbeats_and_the_switch_on_a_main_bar():
    p = _with_track([1, 1, 1, 1, 1, 1, 2])
    tl = timeline.build(p, EPIC)
    main_downs = [10.0 + 2.0 * k for k in range(30)]  # 120 bpm desde el 10: un compás cada 2 s
    t_switch = tl.items[4].t_in
    assert t_switch == ap(8.0)
    assert any(abs(tl.music_offset + t_switch - d) < 1e-6 for d in main_downs)  # en un compás de la principal
    # el tramo del tema arranca en su compás más cercano a 5,0 (0,3 + 2,667 × 2 = 5,633: el siguiente; 2,967 queda
    # a más de medio tiempo)
    s0t = 0.3 + 4 * (60 / 90) * 2
    track_downs = [d - s0t for d in _track_analysis().downbeats]
    for it in tl.items[4:]:
        for t in (it.t_in, it.t_out):
            assert any(abs(t - t_switch - d) < 1e-3 for d in track_downs), t  # (a 4 decimales)
    bar_t = 4 * 60 / 90
    assert [it.t_out - it.t_in for it in tl.items[4:]] == ap([bar_t, bar_t, 2 * bar_t])
    assert tl.duration == ap(8.0 + 4 * bar_t)


def test_the_mix_says_what_plays_where():
    p = _with_track([1, 1, 1, 1, 1, 1, 2])
    tl = timeline.build(p, EPIC)
    pieces = tl.mix["pieces"]
    main, track = pieces
    assert (main["id"], main["kind"]) == ("m", "song") and (track["id"], track["kind"]) == ("x", "replace")
    assert main["span"] == ap([0.0, 8.0]) and track["span"] == ap([8.0, tl.duration])
    assert main["src_in"] == ap(10.0)
    assert track["src_in"] + (8.0 - track["t_in"]) == ap(0.3 + 8 * 60 / 90)
    # corte: un fundido de 10 ms centrado en el compás (para que no chasque)
    assert main["t_out"] == ap(8.005) and track["t_in"] == ap(7.995)
    assert main["fade_out"] == ap(0.01) and track["fade_in"] == ap(0.01)


def test_crossfade_is_half_a_bar_of_the_outgoing_song_centred_on_the_bar():
    p = _with_track([1, 1, 1, 1, 1, 1, 2], transition="crossfade")
    main, track = timeline.build(p, EPIC).mix["pieces"]
    assert main["fade_out"] == ap(1.0) and track["fade_in"] == ap(1.0)  # medio compás de 2 s
    assert main["t_out"] == ap(8.5) and track["t_in"] == ap(7.5)


def test_a_track_with_no_lead_in_gets_a_shorter_crossfade_still_centred():
    """Desde su primer compás (0,3 s) el tema no tiene medio segundo antes: el fundido baja a 0,6 s, centrado."""
    p = _with_track([1, 1, 1, 1, 1, 1, 2], transition="crossfade", window=(0.0, 21.0))
    main, track = timeline.build(p, EPIC).mix["pieces"]
    assert main["fade_out"] == ap(0.6) and track["fade_in"] == ap(0.6)
    assert main["t_out"] == ap(8.3) and track["t_in"] == ap(7.7) and track["src_in"] == ap(0.0)


def _with_fade(fade_bars, **kw):
    p = _with_track([1, 1, 1, 1, 1, 1, 2], transition="crossfade", **kw)
    p.audio[0] = p.audio[0].model_copy(update={"fade_bars": fade_bars})
    return p


def test_a_longer_crossfade_counts_bars_of_the_outgoing_song_centred_on_the_bar():
    """`fade_bars`: 2 compases de la que sale (2 s cada uno) = 4 s, centrados en el 8 (el tema tiene 5,6 s antes)."""
    main, track = timeline.build(_with_fade(2), EPIC).mix["pieces"]
    assert main["fade_out"] == ap(4.0) and track["fade_in"] == ap(4.0)
    assert main["t_out"] == ap(10.0) and track["t_in"] == ap(6.0)


def test_a_longer_crossfade_without_lead_in_keeps_its_length_after_the_bar():
    """Desde su primer compás (0,3 s) el tema no tiene 2 s antes: el fundido no se acorta, empieza 0,3 s antes del
    compás y la canción que sale sigue debajo el resto (como Final Cut cuando no hay material antes del corte)."""
    main, track = timeline.build(_with_fade(2, window=(0.0, 21.0)), EPIC).mix["pieces"]
    assert main["fade_out"] == ap(4.0) and track["fade_in"] == ap(4.0)
    assert track["t_in"] == ap(7.7) and track["src_in"] == ap(0.0) and main["t_out"] == ap(11.7)


def test_without_fade_bars_the_crossfade_is_the_same_as_before():
    before = timeline.build(_with_track([1, 1, 1, 1, 1, 1, 2], transition="crossfade", window=(0.0, 21.0)), EPIC)
    assert timeline.build(_with_fade(None, window=(0.0, 21.0)), EPIC).mix == before.mix


def test_fade_bars_is_refused_where_there_is_no_crossfade_to_lengthen():
    from tm import audio
    from tm.errors import Refused

    p = _with_track([1, 1, 1, 1, 1, 1, 2], transition="cut")
    with pytest.raises(Refused, match="corte"):
        audio.change(p, 0, fade_bars=2.0)
    p = _with_track([1, 1, 1, 1, 1, 1, 2], transition="crossfade")
    with pytest.raises(Refused, match="compases"):
        audio.change(p, 0, fade_bars=0.0)
    audio.change(p, 0, fade_bars=4.0)
    assert p.audio[0].fade_bars == 4.0 and "fundido de 4 compases" in audio.describe(p, 0)


def test_render_and_preview_props_carry_the_tracks(tmp_tm_home, tmp_path):
    import json

    import soundfile as sf

    from tm.render import preview_props

    p = _with_track([1, 1, 1, 1, 1, 1, 2])
    for m in p.music:
        m.path = str(tmp_path / f"{m.id}.wav")
        sf.write(m.path, np.zeros(48000 * 61), 48000)
    p.timeline = timeline.build(p, EPIC)
    pv = preview_props(p)
    assert pv["audio"] is None and [t["kind"] for t in pv["tracks"]] == ["song", "replace"]
    song, track = pv["tracks"]
    assert song["trimBefore"] == 300 and song["from"] == 0  # la canción entera, desde el segundo 10
    assert track["from"] == 239 and track["fadeIn"] > 0  # el corte, en el fotograma 240 (el 8)


def test_a_slow_track_after_a_fast_song_counts_its_own_unit():
    """Principal a 150 bpm (compás de 1,6 s: Corto son dos compases); el tema, a 90 (Corto es uno)."""
    p = _with_track([1, 1, 1, 1, 1, 1], main=_analysis(bpm=150))
    tl = timeline.build(p, EPIC)
    assert [it.t_out - it.t_in for it in tl.items[:4]] == ap([3.2] * 4)
    assert [it.t_out - it.t_in for it in tl.items[4:]] == ap([4 * 60 / 90] * 2)


def test_very_short_over_a_track_with_one_bar_units_stays_on_the_bar():
    p = _with_track([1, 1, 1, 1, 0.5, 1], main=_analysis(bpm=150))
    tl = timeline.build(p, EPIC)
    assert tl.items[4].t_out - tl.items[4].t_in == ap(4 * 60 / 90)  # un compás entero, no medio


def test_over_keeps_the_main_grid_and_starts_on_a_bar():
    p = _with_track([1, 1, 1, 1, 1, 1], at={"shot": 2, "bar": 1}, mode="over", window=(1.0, 4.0))
    plain = _project([EditItem(uuid=f"p{i}", bars=1) for i in range(6)], [_photo(f"p{i}", i) for i in range(6)])
    tl = timeline.build(p, EPIC)
    assert [(it.t_in, it.t_out) for it in tl.items] == [(it.t_in, it.t_out) for it in timeline.build(plain, EPIC).items]
    song, over = tl.mix["pieces"]
    assert song["span"] == ap([0.0, tl.duration])
    assert over["kind"] == "over" and over["span"][0] == ap(4.0)  # plano 2 (en el 2) + un compás
    assert over["src_in"] + over["span"][0] - over["t_in"] == ap(1.0) and over["span"][1] == ap(7.0)
    assert over["fade_out"] > 0.01  # no acaba en el final de su canción: se funde


def test_board_total_includes_the_track():
    from tm.board import board

    p = _with_track([1, 1, 1, 1, 1, 1, 2])
    b = board(p, EPIC)
    assert b["total_s"] == ap(8.0 + 4 * 4 * 60 / 90)
    stretches = [s for s in b["song"]["sections"] if s["kind"] in ("replace", "over")]
    assert stretches == [{"kind": "replace", "id": "x", "title": "Avengers", "label": "Avengers",
                          "start": 8.0, "end": ap(b["total_s"])}]
    spans = [s for s in b["song"]["sections"] if s["kind"] in ("high", "calm")]
    assert spans[-1]["end"] == ap(b["total_s"])  # la franja llega hasta el final, sin solaparse
    assert all(a["end"] <= c["start"] + 1e-3 for a, c in zip(spans, spans[1:]))
    assert [s["beats"] for s in b["shots"]] == [4] * 6 + [8]


def test_the_board_counts_shots_over_a_theme_on_the_theme():
    """Canción rápida (Corto son 2 compases) y tema lento (Corto es uno), como Disney con «The Avengers»: el plano 5,
    7 pasos sobre el tema, son 7 compases del tema (28 tiempos), no 14. El tablero da su unidad, lo que dura un compás
    ahí y por qué no hay XXS: la página no adivina nada."""
    from tm.board import board

    p = _with_track([1, 1, 1, 1, 7], at=5, main=_analysis(bpm=150), window=(5.0, 40.0))
    b = board(p, EPIC)
    assert b["unit"] == 2
    s = b["shots"][4]
    assert (s["beats"], s["unit"], s["bars_exact"], s["theme"]) == (28, 1, 7, "Avengers")
    assert s["bar_s"] == ap(4 * 60 / 90)
    assert "Avengers" in s["xxs_block"]
    assert s["max_exact"] == 13  # los golpes del tema desde el 5 (13 compases), no lo que queda de la canción
    first = b["shots"][0]
    assert (first["unit"], first["theme"], first["xxs_block"]) == (2, None, None)
    assert first["bar_s"] == ap(4 * 60 / 150)


def test_lengths_over_a_theme_are_set_in_its_bars(saved, capsys):
    """«Otro» de 3 compases sobre un tema lento: 3 pasos del tema, no 1,5. Y medio compás del tema, nunca."""
    from tm.cli import main
    from tm.project import load, save

    p = load("t")
    p.music[0].analysis = _analysis(bpm=150)
    p.audio = [AudioTrack(id="x", window=(5.0, 40.0), at={"shot": 5}, mode="replace", transition="cut")]
    save(p)
    assert main(["shot", "t", "6", "--bars-exact", "3"]) == 0
    assert load("t").edit.items[5].bars == 3
    capsys.readouterr()
    assert main(["shot", "t", "6", "--bars", "0.5"]) == 2  # medio compás del tema
    assert "Avengers" in capsys.readouterr().err


def test_a_fast_to_slow_main_song_does_not_block_edits_over_a_fast_theme(tmp_tm_home):
    """Muy corto (un compás) sobre un tema rápido sigue siendo un compás del tema aunque la canción del montaje pase a
    ser lenta: mover un plano de antes del tema no se rechaza."""
    from tm.board import keep_xxs, move
    from tm.project import save

    fast = _analysis(bpm=150)
    p = _with_track([1, 1, 1, 1, 0.5, 0.5, 1], at=5, main=fast, track=_track_analysis(bpm=150))
    p.music[0].analysis = _analysis()  # 120 bpm: Corto es un compás
    keep_xxs(p, 2)
    save(p)
    move(p, 2, 3, EPIC)
    assert [i.uuid for i in p.edit.items][:3] == ["p0", "p2", "p1"]


def test_a_theme_window_past_its_last_beat_is_told_as_it_is():
    """Golpes del tema hasta el 29,6 s, su último acorde hasta el 30,5 (su final natural: después, silencio) y su
    tramo hasta el 40: la nota solo pide lo que cabe, y al pasarse la negativa nombra el tema y dice cómo
    arreglarlo."""
    from tm.board import _too_long, board
    from tm.storyboard import lint

    tail = _track_analysis(duration=40.0)
    tail = tail.model_copy(update={"beats": [b for b in tail.beats if b < 29.7],
                                   "downbeats": [d for d in tail.downbeats if d < 29.7],
                                   "energy": [e if k < 305 else 0.0 for k, e in enumerate(tail.energy)]})
    p = _with_track([1, 1, 1, 1, 2], at=5, window=(13.0, 40.0), track=tail)
    p.timeline = timeline.build(p, EPIC)
    note = next(w for w in lint(p, EPIC) if "Avengers" in w)
    W = timeline._walk(p, [i.bars for i in p.edit.items], overflow=True)
    r = W["runs"][1]
    left = (len(r.grid) - 1 - 8) // r.bpb  # compases de golpes que quedan detrás de los 2 del plano 5
    assert f"({left} compases)" in note or f"({left} compás)" in note
    assert "deja de sonar en el 30,5 s" in note and "como mucho en el 30,5 s" in note  # acabar el tramo en su final
    assert "acorta" not in note  # acortar planos no la quita
    p.edit.items[4].bars = 2 + left + 1
    over = timeline.overrun(p)
    assert over[0] > 0
    said = _too_long(over[1], p)
    assert "Avengers" in said and "La canción" not in said and "antes" in said


def test_an_odd_xxs_run_before_a_theme_says_the_theme_comes_in_mid_bar():
    """Desde el tema los cortes siguen sus propios compases: lo que queda a mitad de compás es la entrada del tema."""
    p = _with_track([1, 1, 1, 0.25, 1, 1, 1], at=5, main=_analysis(bpm=150))
    said = timeline.xxs_issues(p)
    assert said == ["«Avengers» entra a mitad de compás de la canción (plano 5): pon otro XXS al lado o alarga uno "
                    "medio compás."]


def test_an_effect_bars_into_an_xxs_shot_says_half_a_bar(saved, capsys):
    from tm.project import load, save

    p = load("t")
    p.music[0].analysis = _analysis(bpm=150)
    p.edit.items[3].bars = 0.25
    save(p)
    code, _, err = _tm(capsys, "add", "t", "fx", "--at", "4:1", "--mode", "over")
    assert code == 2 and "El plano 4 dura medio compás" in err


def test_the_guion_times_a_part_over_a_theme_on_the_theme():
    """La parte que suena sobre el tema dura sus compases del tema (2,667 s), no los de la canción (2 s)."""
    from tm.guion import guion

    p = _with_track([1, 1, 1, 1, 1, 1, 2], at=5)
    p.edit.items[0].act, p.edit.items[4].act = "Llegada", "Despedida"
    g = guion(p)
    assert [(x["title"], x["start"], x["seconds"]) for x in g["parts"]] == [
        ("Llegada", ap(0.0), ap(8.0)), ("Despedida", ap(8.0), ap(4 * 4 * 60 / 90))]
    assert g["total_s"] == ap(8.0 + 4 * 4 * 60 / 90)


def test_the_most_bars_of_a_short_shot_under_a_theme_count_what_it_plays():
    """Un XXS que acabó bajo el tema suena un compás del tema: «Otro» llega hasta lo que tm acepta, no uno menos."""
    from tm.board import board

    p = _with_track([1, 1, 1, 1, 2, 0.25], at=5, window=(5.0, 40.0))
    W = timeline._walk(p, [i.bars for i in p.edit.items], overflow=True)
    r = W["runs"][1]
    shot = board(p, EPIC)["shots"][5]
    assert shot["bars_exact"] == 1
    assert shot["max_exact"] == (4 + timeline.run_beats_left(W, r)) // r.bpb


def test_shots_over_a_short_track_are_warned():
    """El tema se pone desde el final: los planos de encima tienen que llegar al final de su tramo."""
    from tm.storyboard import lint

    p = _with_track([1, 1, 1, 1, 1, 1])  # el tramo da para 7 compases de 2,667 s; encima solo van 2
    p.timeline = timeline.build(p, EPIC)
    assert any("Avengers" in w and "compases" in w for w in lint(p, EPIC))


def test_a_stale_anchor_never_breaks_the_board():
    from tm.board import board

    p = _with_track([1, 1, 1], at=9)
    b = board(p, EPIC)
    assert b["ready"] and len(b["shots"]) == 3
    assert any("plano 9" in w for w in b["warnings"])


def test_non_fixed_montage_ignores_the_track_with_a_warning():
    from tm.storyboard import lint

    p = _with_track([1, 1, 1, 1, 1, 1])
    p.edit.lengths = None
    for i in p.edit.items:
        i.bars = None
    tl = timeline.build(p, EPIC)
    assert getattr(tl, "mix", None) is None
    p.timeline = tl
    assert any("por pasos" in w for w in lint(p, EPIC))


def test_max_bars_counts_on_the_track():
    from tm.project import Asset
    from test_timeline_bars import T0

    p = _with_track([1, 1, 1, 1, 1, 1])
    v = Asset(uuid="v", kind="video", filename="v.mp4", created=T0, width=1920, height=1080, duration=6.0)
    p.assets.append(v)
    p.edit.items[5] = EditItem(uuid="v", bars=1)
    # 6 s de vídeo: sobre la principal (compás de 2 s) daría Largo; sobre el tema (2,667 s) solo Normal
    assert timeline.max_bars(p, p.edit.items[5], 5) == 2


def test_an_other_length_is_kept_with_a_track_as_without():
    """Un largo de «Otro» (4 compases de una foto) se queda mientras llene, haya otros audios o no."""
    p = _with_track([1, 4, 1, 1, 1, 1, 2])
    assert timeline.fit_footage(p) == []
    assert p.edit.items[1].bars == 4


# ---- tm audio ----------------------------------------------------------------------------------------------------------

@pytest.fixture
def saved(tmp_tm_home):
    from tm.project import save

    p = _with_track([1, 1, 1, 1, 1, 1, 2])
    p.audio = []
    p.music.append(MusicCandidate(id="fx", title="Whoosh", url="u", reason="r", path="/fx.m4a",
                                  analysis=_track_analysis(duration=3.0), window=None, status="proposed"))
    save(p)
    return p


def _tm(capsys, *args):
    from tm.cli import main

    capsys.readouterr()
    code = main(["audio", *args])
    out = capsys.readouterr()
    return code, out.out, out.err


def test_audio_add_ls_set_rm(saved, capsys):
    import json

    from tm.project import load

    rev = load("t").edit_rev
    code, out, _ = _tm(capsys, "add", "t", "x", "--at", "5")
    assert code == 0 and out.splitlines()[0] == "1"
    t = load("t").audio[0]
    assert (t.id, t.at, t.mode, t.transition) == ("x", {"shot": 5}, "replace", "crossfade")  # fundido por defecto
    # sin --window: unos 8 compases que acaban en el final del tema
    assert t.window[1] == ap(40.0) and t.window[1] - t.window[0] == pytest.approx(8 * 4 * 60 / 90, abs=0.4)
    assert load("t").edit_rev == rev + 1
    code, out, _ = _tm(capsys, "add", "t", "fx", "--at", "7:1", "--mode", "over")
    assert code == 0 and out.splitlines()[0] == "2"
    assert load("t").audio[1].window == (0.0, 3.0)  # un efecto corto, entero
    assert load("t").audio[1].transition == "cut"  # un efecto entra con su golpe: corte por defecto
    code, out, _ = _tm(capsys, "ls", "t", "--json")
    v = json.loads(out)
    assert [i["mode"] for i in v["items"]] == ["replace", "over"] and v["items"][0]["span"][0] == ap(8.0)
    assert {s["id"] for s in v["songs"]} == {"x", "fx"} and v["shots"] == 7
    code, out, _ = _tm(capsys, "set", "t", "1", "--transition", "cut")
    assert code == 0 and load("t").audio[0].transition == "cut"
    code, out, _ = _tm(capsys, "rm", "t", "2")
    assert code == 0 and len(load("t").audio) == 1


@pytest.mark.parametrize("args, said", [
    (("add", "t", "nope", "--at", "2"), "«nope» no está entre las canciones del proyecto"),
    (("add", "t", "m", "--at", "2"), "es la canción del montaje"),
    (("add", "t", "x", "--at", "12"), "No hay plano 12: el montaje tiene 7."),
    (("add", "t", "fx", "--at", "7:3", "--mode", "over"), "El plano 7 dura 2 compases"),
])
def test_audio_refusals(saved, capsys, args, said):
    from conftest import project_file

    before = project_file("t").read_bytes()
    code, _, err = _tm(capsys, *args)
    assert code == 2 and said in err
    assert project_file("t").read_bytes() == before


def test_expect_guards_what_the_app_sees(saved, capsys):
    """La app dice qué plano ve en `--at` (como `tm shot --expect`) y qué audio ve en `n` (su id): si Claude ha
    cambiado algo entretanto, no se toca nada."""
    import json

    from conftest import project_file
    from tm.project import load

    keys = json.loads(_tm(capsys, "ls", "t", "--json")[1])["keys"]
    assert keys[4] == load("t").edit.items[4].uuid
    before = project_file("t").read_bytes()
    code, _, err = _tm(capsys, "add", "t", "x", "--at", "5", "--expect", keys[3])
    assert code == 2 and "El storyboard ha cambiado" in err and project_file("t").read_bytes() == before
    assert _tm(capsys, "add", "t", "x", "--at", "5", "--expect", keys[4])[0] == 0
    before = project_file("t").read_bytes()
    code, _, err = _tm(capsys, "set", "t", "1", "--transition", "cut", "--expect", "fx")
    assert code == 2 and "Los otros audios han cambiado" in err and project_file("t").read_bytes() == before
    assert _tm(capsys, "rm", "t", "1", "--expect", "fx")[0] == 2
    assert _tm(capsys, "set", "t", "1", "--transition", "cut", "--expect", "x")[0] == 0
    assert _tm(capsys, "rm", "t", "1", "--expect", "x")[0] == 0


def test_two_replace_tracks_cannot_overlap(saved, capsys):
    from tm.project import load, save

    p = load("t")
    p.music.append(MusicCandidate(id="y", title="Otro", url="u", reason="r", path="/y.m4a",
                                  analysis=_track_analysis(), window=None, status="proposed"))
    save(p)
    assert _tm(capsys, "add", "t", "x", "--at", "5")[0] == 0
    code, _, err = _tm(capsys, "add", "t", "y", "--at", "6")
    assert code == 2 and "se pisan" in err


@pytest.fixture
def parts(saved):
    """El montaje de `saved` en dos partes, «Llegada» (1–4) y «Despedida» (5–7), con el tema desde la cabeza de la
    segunda, como lo pone la app."""
    from tm.project import load, save

    p = load("t")
    p.edit.items[0].act, p.edit.items[4].act = "Llegada", "Despedida"
    p.assets += [_photo("n1", 30), _photo("n2", 31)]
    for a in p.assets:
        a.pantry = True
    p.audio = [AudioTrack(id="x", window=(5.0, 26.0), at={"shot": 5}, mode="replace", transition="cut")]
    save(p)
    return p


def _heads():
    from tm.project import load

    p = load("t")
    return p.audio[0].at["shot"], [(n + 1, i.act) for n, i in enumerate(p.edit.items) if i.act]


def test_a_theme_stays_at_its_place_when_its_shot_moves(parts):
    """Mover la cabeza de «Despedida» al principio no se lleva el tema: sigue donde empieza «Despedida»."""
    from tm.cli import main

    assert main(["shot", "t", "5", "--to", "2"]) == 0
    assert _heads() == (6, [(1, "Llegada"), (6, "Despedida")])


def test_a_theme_stays_when_the_shot_before_it_moves_away(parts):
    from tm.cli import main

    assert main(["shot", "t", "4", "--to", "7"]) == 0
    assert _heads() == (4, [(1, "Llegada"), (4, "Despedida")])


def test_removing_shots_keeps_the_theme_at_its_boundary(parts):
    from tm.cli import main

    assert main(["shot", "t", "2", "--remove"]) == 0
    assert _heads()[0] == 4
    assert main(["shot", "t", "4", "--remove"]) == 0  # el suyo: pasa al que ocupa su sitio
    assert _heads() == (4, [(1, "Llegada"), (4, "Despedida")])


def test_a_shot_added_at_the_head_of_the_last_part_plays_on_the_theme(parts):
    from tm.cli import main

    assert main(["shot", "t", "--add", "n1", "--to", "5", "--part", "Despedida"]) == 0
    assert _heads() == (5, [(1, "Llegada"), (5, "Despedida")])
    assert main(["shot", "t", "--add", "n2", "--to", "5", "--part", "Llegada"]) == 0  # al final de «Llegada»
    assert _heads() == (6, [(1, "Llegada"), (6, "Despedida")])


def test_a_shot_moved_in_as_the_head_of_the_part_takes_its_theme(parts):
    """Un tema en la cabeza de una parte es de esa parte: el plano que pasa a abrir «Despedida» abre el tema."""
    from tm.cli import main

    assert main(["shot", "t", "2", "--to", "4", "--part", "Despedida"]) == 0
    assert _heads() == (4, [(1, "Llegada"), (4, "Despedida")])


def test_a_shot_moved_out_of_the_part_leaves_the_theme_with_the_part(parts):
    from tm.cli import main

    assert main(["shot", "t", "6", "--to", "5", "--part", "Llegada"]) == 0
    assert _heads() == (6, [(1, "Llegada"), (6, "Despedida")])


def test_an_effect_on_a_part_head_stays_with_its_part(parts):
    from tm.cli import main
    from tm.project import load, save

    p = load("t")
    p.audio = [AudioTrack(id="fx", window=(0.0, 3.0), at={"shot": 5, "bar": 0}, mode="over", transition="cut")]
    save(p)
    assert main(["shot", "t", "2", "--to", "4", "--part", "Despedida"]) == 0
    assert _heads()[0] == 4


def test_a_shot_added_by_capture_time_keeps_the_theme_on_its_part(parts):
    """Sin `--to` ni `--part`, el plano entra por su hora: antes del tema empuja el tema un plano (sigue abriendo
    «Despedida»); dentro de «Despedida», el tema no se mueve."""
    from tm.cli import main
    from tm.project import load, save

    p = load("t")
    p.assets += [_photo("d1", 2.5), _photo("d2", 5.5)]
    p.assets[-1].pantry = p.assets[-2].pantry = True
    save(p)
    assert main(["shot", "t", "--add", "d1"]) == 0
    assert [i.uuid for i in load("t").edit.items].index("d1") == 3
    assert _heads() == (6, [(1, "Llegada"), (6, "Despedida")])
    assert main(["shot", "t", "--add", "d2"]) == 0
    assert [i.uuid for i in load("t").edit.items].index("d2") == 7
    assert _heads() == (6, [(1, "Llegada"), (6, "Despedida")])


XXS_OVER = "suena sobre «Avengers», que sustituye a la canción"


def test_an_xxs_over_a_replacing_theme_is_refused(parts, capsys):
    """Pedir medio compás sobre un tema que sustituye a la canción se rechaza y se dice: ahí un plano dura al menos un
    compás del tema. Antes del tema, sí."""
    from conftest import project_file
    from tm.cli import main
    from tm.project import load

    before = project_file("t").read_bytes()
    capsys.readouterr()
    assert main(["shot", "t", "6", "--bars", "0.5"]) == 2
    assert XXS_OVER in capsys.readouterr().err
    assert project_file("t").read_bytes() == before
    assert main(["shot", "t", "3", "--bars", "0.5"]) == 0
    assert load("t").edit.items[2].bars == 0.5


def test_a_short_shot_that_lands_under_a_theme_plays_one_theme_bar(tmp_tm_home):
    """Un Muy corto de una canción rápida (un compás suyo) que pasa debajo de un tema lento suena un compás del tema,
    como lo toca la línea de tiempo: moverlo ahí se acepta, el tablero lo cuenta como un compás (Corto), y después se
    sigue pudiendo mover y quitar planos."""
    from tm.board import board, move, remove
    from tm.project import save

    p = _with_track([1, 1, 0.5, 1, 2, 1, 1], at=5, main=_analysis(bpm=150), window=(5.0, 40.0))
    save(p)
    move(p, 3, 6, EPIC)  # el Muy corto, debajo del tema
    shot = board(p, EPIC)["shots"][5]
    assert (shot["uuid"], shot["theme"], shot["beats"], shot["bars"], shot["bars_exact"]) == ("p2", "Avengers", 4, 1, 1)
    move(p, 1, 2, EPIC)
    remove(p, 2, EPIC)
    assert len(p.edit.items) == 6


def test_a_new_main_song_leaves_the_lengths_over_a_replacing_theme_alone():
    """`keep_xxs` traduce los largos con nombre (XXS, Muy corto) a la canción nueva del montaje. Los planos sobre un
    «replace» cuentan los compases del tema, que no cambia: se quedan como estaban."""
    from tm.board import keep_xxs

    fast = _analysis(bpm=150)  # compás de 1,6 s: Corto son dos compases
    p = _with_track([1, 1, 1, 1, 0.5, 0.5, 1], at=5, main=fast, track=_track_analysis(bpm=150))
    p.edit.items[1].bars = 0.5  # Muy corto sobre la canción
    assert timeline.unit(p) == 2
    p.music[0].analysis = _analysis()  # 120 bpm: compás de 2 s, Corto es uno
    changed, _ = keep_xxs(p, 2)
    assert changed and (p.edit.items[1].bars, p.edit.items[1].named) == (1, "xs")
    assert [(i.bars, i.named) for i in p.edit.items[4:6]] == [(0.5, None), (0.5, None)]


def test_a_shot_edit_checks_with_the_anchor_already_moved(tmp_tm_home):
    """Con el tema lleno justo, añadir un plano antes de él cabe: la comprobación ya ve el tema un plano después."""
    from tm.cli import main
    from tm.project import load, save

    bars = [1, 1, 1, 1]
    while True:  # cuántos Cortos llenan el tramo 30–40 s del tema sin pasarse
        p = _with_track(bars + [1], at=5, window=(30.0, 40.0))
        if timeline.overrun(p)[0] > 0:
            break
        bars = bars + [1]
    p = _with_track(bars, at=5, window=(30.0, 40.0))
    assert timeline.overrun(p)[0] == 0
    p.assets.append(_photo("n1", 30))
    for a in p.assets:
        a.pantry = True
    save(p)
    assert main(["shot", "t", "--add", "n1", "--to", "2"]) == 0
    assert load("t").audio[0].at == {"shot": 6}


def _edit(tmp_path, items):
    import json

    from tm.cli import main
    from tm.project import load

    p = load("t")
    spec = {**p.edit.model_dump(mode="json", exclude_defaults=True), "rev": p.edit_rev,
            "items": [i.model_dump(mode="json", exclude_defaults=True) for i in items]}
    f = tmp_path / "montaje.json"
    f.write_text(json.dumps(spec))
    return main(["edit", "t", str(f)])


def test_tm_edit_keeps_the_theme_at_its_place(parts, tmp_path, capsys):
    """Claude añade dos planos al final de «Llegada» con tm edit: el tema sigue en la cabeza de «Despedida»."""
    from tm.project import load

    items = load("t").edit.items
    new = items[:4] + [EditItem(uuid="n1", bars=1), EditItem(uuid="n2", bars=1)] + items[4:]
    assert _edit(tmp_path, new) == 0
    assert _heads() == (7, [(1, "Llegada"), (7, "Despedida")])
    assert "audio 1" in capsys.readouterr().out  # se lo dice a Claude


def test_tm_edit_with_a_new_part_before_keeps_the_theme_on_its_part(parts, tmp_path, capsys):
    """Claude mete una parte nueva, «Mercado», antes de «Despedida»: el tema sigue abriendo «Despedida»."""
    from tm.project import load

    items = load("t").edit.items
    new = items[:4] + [EditItem(uuid="n1", bars=1, act="Mercado"), EditItem(uuid="n2", bars=1)] + items[4:]
    assert _edit(tmp_path, new) == 0
    assert _heads() == (7, [(1, "Llegada"), (5, "Mercado"), (7, "Despedida")])
    assert "audio 1" in capsys.readouterr().out


def test_tm_edit_refuses_when_it_cannot_find_where_the_theme_went(parts, tmp_path, capsys):
    from conftest import project_file
    from tm.project import load

    before = project_file("t").read_bytes()
    items = load("t").edit.items
    new = items[:3] + [EditItem(uuid="n1", bars=1, act="Otra")] + items[5:]  # sin el 4 ni el 5
    assert _edit(tmp_path, new) == 2
    assert "audio 1" in capsys.readouterr().err
    assert project_file("t").read_bytes() == before


def test_a_replace_at_shot_one_is_refused(saved, capsys):
    code, _, err = _tm(capsys, "add", "t", "x", "--at", "1")
    assert code == 2 and "elígela como canción del montaje" in err


def test_a_shot_edit_that_leaves_a_replace_at_shot_one_is_refused(saved, capsys, tmp_path):
    """Con `tm shot` o con `tm edit`: el mismo rechazo que `tm audio`, y no se toca nada."""
    from conftest import project_file
    from tm.cli import main
    from tm.project import load

    assert _tm(capsys, "add", "t", "x", "--at", "2")[0] == 0
    before = project_file("t").read_bytes()
    capsys.readouterr()
    assert main(["shot", "t", "1", "--remove"]) == 2
    assert "elígela como canción del montaje" in capsys.readouterr().err
    assert project_file("t").read_bytes() == before
    assert _edit(tmp_path, load("t").edit.items[1:]) == 2
    assert "elígela como canción del montaje" in capsys.readouterr().err
    assert project_file("t").read_bytes() == before


@pytest.mark.parametrize("window", ["33,40", "27.5,40"])  # 27,5: pasa al compás siguiente (29,6), ya sin golpes
def test_a_replace_window_must_start_before_the_last_downbeat(saved, capsys, window):
    """Golpes hasta el 29,6 s y archivo de 40: un tramo que empieza en la cola sin golpes no tiene compases, ni uno
    que empieza antes pero pasa al compás de después (como cuenta `tm timeline`)."""
    from tm.project import load, save

    p = load("t")
    tail = _track_analysis(duration=40.0)
    p.music[1].analysis = tail.model_copy(update={"beats": [b for b in tail.beats if b < 29.7],
                                                  "downbeats": [d for d in tail.downbeats if d < 29.7]})
    save(p)
    code, _, err = _tm(capsys, "add", "t", "x", "--at", "5", "--window", window)
    assert code == 2 and "golpes" in err


def test_grouping_two_photos_before_a_theme_keeps_it_on_its_part(parts):
    """«Agrupar»: el tema (un «replace» desde la cabeza de «Despedida») sigue donde empieza «Despedida», que ahora es
    un plano antes; y vuelve a su sitio al desagrupar."""
    from tm.cli import main

    assert main(["shot", "t", "2", "--group", "right"]) == 0
    assert _heads() == (4, [(1, "Llegada"), (4, "Despedida")])
    assert main(["shot", "t", "2", "--ungroup"]) == 0
    assert _heads() == (5, [(1, "Llegada"), (5, "Despedida")])


def test_grouping_inside_the_themes_part_leaves_it_where_it_starts(parts):
    from tm.cli import main

    assert main(["shot", "t", "5", "--group", "right"]) == 0  # la cabeza con la de al lado: el tema, en el par
    assert _heads() == (5, [(1, "Llegada"), (5, "Despedida")])
    assert main(["shot", "t", "5", "--ungroup"]) == 0
    assert _heads() == (5, [(1, "Llegada"), (5, "Despedida")])


def test_an_ungroup_with_the_theme_in_the_middle_of_a_part_keeps_its_boundary(saved):
    """Sin partes: el tema empieza en el plano 5; desagrupar el 2 lo lleva al 6 (la misma frontera de la historia)."""
    from tm.cli import main
    from tm.project import load, save

    p = load("t")
    p.audio = [AudioTrack(id="x", window=(5.0, 26.0), at={"shot": 5}, mode="replace", transition="cut")]
    save(p)
    assert main(["shot", "t", "2", "--group", "right"]) == 0
    assert load("t").audio[0].at["shot"] == 4
    assert main(["shot", "t", "2", "--ungroup"]) == 0
    assert load("t").audio[0].at["shot"] == 5


def test_a_replace_that_starts_on_the_photo_grouped_into_shot_1_starts_after_the_pair(saved, capsys):
    """Un «replace» desde el plano 2, y el 2 entra en un par con el 1: el tema empieza justo después del par (nunca en el
    plano 1, donde sonaría en todo el montaje)."""
    from tm.cli import main
    from tm.project import load

    assert _tm(capsys, "add", "t", "x", "--at", "2")[0] == 0
    assert main(["shot", "t", "1", "--group", "right"]) == 0
    p = load("t")
    assert p.audio[0].at["shot"] == 2 and p.edit.items[1].uuid == "p2"


def test_deshacer_a_group_leaves_a_theme_right_after_the_pair_where_it_was(saved):
    """I-1: un «replace» que empieza justo después de las dos fotos (p4, el plano 5). Agrupar el 3 y el 4 lo deja justo
    después del par; «Deshacer», justo después de las dos otra vez (no en la que sale del par), con el mismo total."""
    from tm.cli import main
    from tm.project import load, save

    p = load("t")
    p.audio = [AudioTrack(id="x", window=(5.0, 26.0), at={"shot": 5}, mode="replace", transition="cut")]
    save(p)
    assert main(["shot", "t", "4", "--bars", "1"]) == 0  # guarda la línea de tiempo con el tema
    total = load("t").timeline.duration
    assert main(["shot", "t", "3", "--group", "right"]) == 0
    assert load("t").audio[0].at["shot"] == 4
    assert main(["shot", "t", "3", "--ungroup"]) == 0
    p = load("t")
    assert (p.audio[0].at["shot"], p.edit.items[4].uuid) == (5, "p4")
    assert p.timeline.duration == pytest.approx(total)


def test_ungrouping_a_pair_from_claude_keeps_a_theme_right_after_it_after_both(saved):
    from test_timeline_bars import _photo
    from tm.cli import main
    from tm.project import load, save

    p = load("t")
    p.assets.append(_photo("n1", 30))
    p.edit.items[3].pair_with = "n1"
    p.audio = [AudioTrack(id="x", window=(5.0, 26.0), at={"shot": 5}, mode="replace", transition="cut")]
    save(p)
    assert main(["shot", "t", "4", "--ungroup"]) == 0
    p = load("t")
    assert (p.audio[0].at["shot"], p.edit.items[5].uuid) == (6, "p4")
