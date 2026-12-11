"""El final «post-créditos»: la canción se funde a silencio con la imagen a negro, unos segundos de negro y una tarjeta
en silencio, y un tema que entra con un corte en su compás. Más: el destello y el zoom fijos por plano, y el final
natural de una canción (la cola que suena después de su último golpe). Canciones sintéticas con los golpes conocidos:
se lee dónde cae cada corte."""
import numpy as np
import pytest

from test_audio_tracks import _track_analysis
from test_timeline_bars import EPIC, _analysis, _photo, _project
from tm import music, timeline
from tm.project import AudioTrack, Card, EditItem, MusicAnalysis, MusicCandidate, Section


def ap(x):
    return pytest.approx(x, abs=1e-3)


BAR_T = 4 * 60 / 90  # compás del tema (90 bpm)


def _ending(fade=1.0, gap=None, theme=None, window=(5.0, 26.0), theme_bars=(1, 2)):
    """Cuatro fotos de un compás sobre la canción (120 bpm desde el 10: compás de 2 s); la cuarta acaba la canción con
    un fundido de `fade` s. Después, en silencio: 1 s de negro, una tarjeta de 2,5 s y 0,5 s de negro. Y el tema
    («replace», corte) desde el plano siguiente, con dos fotos."""
    gap = gap if gap is not None else [EditItem(black=True, seconds=1.0),
                                       EditItem(card={"text": "Los Vengadores volverán pronto…"}, seconds=2.5, fade_in=0.5, fade_out=0.5),
                                       EditItem(black=True, seconds=0.5)]
    items = [EditItem(uuid=f"p{i}", bars=1) for i in range(4)]
    items[3].music_out = {"fade": fade}
    items += gap + [EditItem(uuid=f"p{4 + k}", bars=b) for k, b in enumerate(theme_bars)]
    p = _project(items, [_photo(f"p{i}", i) for i in range(4 + len(theme_bars))], lengths="steps")
    p.music.append(MusicCandidate(id="x", title="Avengers", url="u", reason="r", path="/x.m4a",
                                  analysis=theme or _track_analysis(), window=(0.0, 30.0), status="proposed"))
    p.audio = [AudioTrack(id="x", window=window, at={"shot": 5 + len(gap)}, mode="replace", transition="cut")]
    return p


# ---- B. La canción se funde a silencio, silencio, y un tema que entra con corte ----------------------------------


def test_the_gap_is_timed_in_seconds_and_the_theme_starts_after_it():
    p = _ending()
    tl = timeline.build(p, EPIC)
    assert [it.kind for it in tl.items] == ["photo"] * 4 + ["black", "card", "black"] + ["photo"] * 2
    assert [(it.t_in, it.t_out) for it in tl.items[3:7]] == [ap((6.0, 8.0)), ap((8.0, 9.0)), ap((9.0, 11.5)),
                                                            ap((11.5, 12.0))]
    assert [it.t_out - it.t_in for it in tl.items[7:]] == ap([BAR_T, 2 * BAR_T])
    assert tl.duration == ap(12.0 + 3 * BAR_T)


def test_the_mix_fades_the_song_to_silence_and_cuts_the_theme_in_on_its_downbeat():
    p = _ending()
    song, theme = timeline.build(p, EPIC).mix["pieces"]
    # la canción acaba con el plano 4, fundiéndose en su último segundo; nada centrado en el compás
    assert song["span"] == ap([0.0, 8.0]) and song["t_out"] == ap(8.0) and song["fade_out"] == ap(1.0)
    # el tema arranca justo al acabar el silencio, en su compás (sin adelantarse medio fundido)
    s0 = 0.3 + 8 * 60 / 90  # el compás del tema más cercano a 5,0
    assert theme["span"][0] == ap(12.0) and theme["t_in"] == ap(12.0) and theme["src_in"] == ap(s0)
    assert theme["fade_in"] == ap(timeline.DECLICK)


def test_the_picture_fades_to_black_with_the_song():
    tl = timeline.build(_ending(fade=1.5), EPIC)
    assert tl.items[3].fade_black == ap(1.5)
    assert not hasattr(tl.items[2], "fade_black") or tl.items[2].fade_black is None


def test_nothing_in_the_gap_gets_a_soft_transition_or_an_accent():
    style = {**EPIC, "transitions": {"calm": "crossfade", "high": "crossfade", "section": "dip", "drop": "dip",
                                     "high_every": 1}, "max_soft_transitions": 20}
    tl = timeline.build(_ending(), style)
    assert [it.transition_in for it in tl.items[4:8]] == ["cut"] * 4
    assert all(it.accent == "none" for it in tl.items[4:7])


def test_the_board_counts_the_silence():
    from tm.board import board

    b = board(_ending(window=(5.0, 0.3 + 8 * 60 / 90 + 3 * BAR_T)), EPIC)  # el tramo, los 3 compases de encima
    assert b["ready"] and b["total_s"] == ap(12.0 + 3 * BAR_T)
    gap = b["shots"][4:7]
    assert [s["silent"] for s in b["shots"]] == [False] * 4 + [True] * 3 + [False] * 2
    assert [s["kind"] for s in gap] == ["black", "card", "black"] and [s["seconds"] for s in gap] == ap([1, 2.5, .5])
    assert gap[1]["card"]["text"] == "Los Vengadores volverán pronto…"
    assert [s for s in b["song"]["sections"] if s["kind"] == "silence"] == [
        {"kind": "silence", "label": "Silencio", "start": ap(8.0), "end": ap(12.0)}]
    assert not any("Avengers" in w for w in b["warnings"]), b["warnings"]


def test_an_over_on_the_first_shot_after_the_silence_starts_with_that_shot():
    """Un efecto encima («over», un golpe o un «whoosh») en el plano del tema que sigue al silencio: empieza con ese
    plano (12,0), no en el silencio; un compás después, un compás del tema más tarde."""
    p = _ending()
    p.music.append(MusicCandidate(id="w", title="Whoosh", url="u", reason="r", path="/w.m4a",
                                  analysis=_track_analysis(), window=(0.0, 30.0), status="proposed"))
    p.audio.append(AudioTrack(id="w", window=(1.0, 3.0), at={"shot": 8, "bar": 0}, mode="over", transition="cut"))
    over = [x for x in timeline.build(p, EPIC).mix["pieces"] if x["kind"] == "over"]
    assert over[0]["span"] == [ap(12.0), ap(14.0)]
    p.audio[1].at = {"shot": 8, "bar": 1}
    over = [x for x in timeline.build(p, EPIC).mix["pieces"] if x["kind"] == "over"]
    assert over[0]["span"][0] == ap(12.0 + BAR_T)


def test_a_song_that_ends_in_silence_with_no_theme_after():
    p = _ending()
    p.audio = []
    p.edit.items = p.edit.items[:7]
    tl = timeline.build(p, EPIC)
    assert tl.duration == ap(12.0) and tl.mix["pieces"][0]["span"] == ap([0.0, 8.0])


def test_moving_the_fade_shot_keeps_the_song_ending_at_the_same_place():
    """El silencio es un sitio de la historia: si el plano que acaba la canción se va a otro sitio, la canción sigue
    acabando en la misma frontera (como un audio anclado, `tm.audio.reanchor`)."""
    from tm.board import move

    p = _ending()
    move(p, 4, 2, EPIC)
    items = p.edit.items
    assert [i.uuid for i in items[:4]] == ["p0", "p3", "p1", "p2"]
    assert items[3].music_out == {"fade": 1.0} and items[1].music_out is None


def test_removing_the_fade_shot_hands_the_ending_to_the_one_before():
    from tm.board import remove

    p = _ending()
    p.assets[3].pantry = True
    remove(p, 4, EPIC)
    assert p.edit.items[2].music_out == {"fade": 1.0}
    assert p.audio[0].at["shot"] == 7  # el tema sigue después del silencio


def test_a_shot_moved_into_the_gap_plays_in_silence_for_as_long_as_it_lasted():
    from tm.board import move

    p = _ending()
    move(p, 2, 6, EPIC)  # p1 entre la tarjeta y el último negro
    tl = timeline.build(p, EPIC)
    k = next(k for k, it in enumerate(tl.items) if it.uuid == "p1")
    assert getattr(tl.items[k], "silent", False) and tl.items[k].t_out - tl.items[k].t_in == ap(2.0)
    assert p.audio[0].at["shot"] == 8  # el tema, después de todo el silencio


# ---- A. La tarjeta -------------------------------------------------------------------------------------------------


def test_card_and_black_items_need_nothing_from_the_pantry_but_their_seconds():
    with pytest.raises(ValueError):
        EditItem()
    with pytest.raises(ValueError, match="seconds"):  # sin ellos, el montaje entero dejaría de ser por pasos
        EditItem(black=True)
    assert EditItem(black=True, seconds=1).uuid == ""


def test_a_card_and_a_black_have_their_own_key_for_the_app():
    """Sin uuid, la app los nombra por su `key` («card-…», «black-…», el `--expect` de moverlos o quitarlos): cada uno
    el suyo, que se queda al guardar y al moverlo, y que tm reconoce."""
    from tm.board import Refused, expect_shot, move, shot_key

    p = _ending()
    keys = [p.edit.items[k].key for k in (4, 5, 6)]
    assert keys[0].startswith("black-") and keys[1].startswith("card-") and keys[2].startswith("black-")
    assert len(set(keys)) == 3 and [shot_key(p.edit.items[k]) for k in (4, 5, 6)] == keys
    again = EditItem.model_validate(p.edit.items[5].model_dump(mode="json", exclude_defaults=True))
    assert again.key == keys[1]  # en montaje.json, y de vuelta
    move(p, 6, 5, EPIC)
    assert [p.edit.items[k].key for k in (4, 5)] == [keys[1], keys[0]]
    expect_shot(p, None, 5, keys[1])
    with pytest.raises(Refused, match="ha cambiado"):
        expect_shot(p, None, 6, keys[1])


def test_the_render_props_carry_the_card_and_the_fade(monkeypatch):
    from tm import render

    p = _ending()
    p.timeline = timeline.build(p, EPIC)
    monkeypatch.setattr(render, "style_for", lambda project: EPIC)
    props = render.montage_props(p, "final", lambda m: {"file": m.uuid, "look": None, "size": (4000, 3000)}, None)
    card = props["items"][5]
    assert (card["kind"], card["file"], card["card"]["text"]) == ("card", None, "Los Vengadores volverán pronto…")
    assert (card["fadeIn"], card["fadeOut"], card["from"], card["durationInFrames"]) == (15, 15, 270, 75)
    assert props["items"][3]["fadeBlack"] == 30 and "fadeBlack" not in props["items"][2]
    assert props["items"][4]["kind"] == "black"


# ---- C. Destello por plano -----------------------------------------------------------------------------------------


def test_flash_lands_on_the_cut_into_that_shot():
    style = {**EPIC, "transitions": {"calm": "crossfade", "high": "crossfade", "section": "crossfade",
                                     "drop": "crossfade", "high_every": 1}, "max_soft_transitions": 20}
    p = _project([EditItem(uuid=f"p{i}", bars=1, accent="flash" if i == 2 else "auto") for i in range(5)],
                 [_photo(f"p{i}", i) for i in range(5)], lengths="steps")
    tl = timeline.build(p, style)
    assert tl.items[2].accent == "flash" and tl.items[2].transition_in == "cut"
    assert sum(it.accent == "flash" for it in tl.items) == 1


# ---- D. Zoom fijo por plano ----------------------------------------------------------------------------------------


def _zooms(p, monkeypatch):
    from tm import render

    p.timeline = timeline.build(p, EPIC)
    monkeypatch.setattr(render, "style_for", lambda project: EPIC)
    props = render.montage_props(p, "final", lambda m: {"file": m.uuid, "look": None, "size": (4000, 3000)}, None)
    return p.timeline, props["items"]


def test_zoom_wins_over_parity_and_meets_in_the_middle(monkeypatch):
    p = _project([EditItem(uuid="p0", bars=1), EditItem(uuid="p1", bars=1, zoom="out"),
                  EditItem(uuid="p2", bars=1, zoom="in"), EditItem(uuid="p3", bars=1, zoom="none")],
                 [_photo(f"p{i}", i) for i in range(4)], lengths="steps")
    tl, items = _zooms(p, monkeypatch)
    assert [(it.motion["from"], it.motion["to"]) for it in tl.items[1:3]] == [(1.08, 1.0), (1.0, 1.08)]
    width = [(i["motion"]["start"][2], i["motion"]["end"][2]) for i in items]
    assert width[1][0] < width[1][1]  # «out»: empieza cerca (ancho menor) y se abre
    assert width[2][0] > width[2][1]  # «in»: se acerca
    assert items[1]["motion"]["end"] == items[2]["motion"]["start"]  # la misma foto: se encuentran en el medio
    assert items[3]["motion"]["start"] == items[3]["motion"]["end"]  # quieta


def test_parity_remains_the_default_and_fixed_zooms_survive_a_move(monkeypatch):
    from tm.board import move

    p = _project([EditItem(uuid=f"p{i}", bars=1, zoom="out" if i == 0 else None) for i in range(4)],
                 [_photo(f"p{i}", i) for i in range(4)], lengths="steps")
    move(p, 1, 2, EPIC)
    tl = timeline.build(p, EPIC)
    assert tl.items[1].uuid == "p0" and (tl.items[1].motion["from"], tl.items[1].motion["to"]) == (1.08, 1.0)
    assert (tl.items[0].motion["from"], tl.items[0].motion["to"]) == (1.0, 1.08)  # par: hacia dentro
    assert "zoom" not in tl.items[0].motion


# ---- E. El final natural de una canción ---------------------------------------------------------------------------


def _ringing(last_beat=30.0, ring_to=32.0, duration=40.0):
    """120 bpm hasta `last_beat`; después el último acorde se apaga en línea recta en dB, de 0 a −60 dB en
    `ring_to` (cruza −40 dB a dos tercios), y silencio digital hasta `duration`."""
    beats = np.arange(0.0, last_beat + 1e-6, 0.5)
    t = np.arange(0, duration, 0.1)
    db = np.where(t <= last_beat, 0.0, -60 * (t - last_beat) / (ring_to - last_beat))
    energy = np.where(t <= ring_to, 10 ** (db / 20), 0.0)
    return MusicAnalysis(bpm=120, beats=beats.tolist(), downbeats=beats[::4].tolist(),
                         sections=[Section(start=0, end=duration, label="x")], energy=energy.tolist(), energy_hz=10,
                         duration=duration)


def test_the_natural_end_is_where_the_tail_stays_40_db_below_the_loud_level():
    a = _ringing()
    assert music.natural_end(a) == pytest.approx(30.0 + 2.0 * 40 / 60, abs=0.11)
    assert music.natural_end(_analysis()) == 60  # suena fuerte hasta el final del archivo: su final


def test_an_analysis_with_its_end_uses_it():
    a = _ringing().model_copy(update={"end": 31.0})
    assert music.natural_end(a) == 31.0


def test_the_tail_end_is_measured_on_the_audio():
    """Del audio (cada 10 ms): un ruido fuerte hasta el 3, que cae 60 dB en 1 s y luego silencio digital."""
    sr = 22050
    t = np.arange(int(6 * sr)) / sr
    rng = np.random.default_rng(1)
    gain = np.where(t < 3, 1.0, 10 ** (-60 * np.clip(t - 3, 0, None) / 20))
    y = 0.5 * rng.standard_normal(len(t)) * np.where(t < 4.0, gain, 0.0)
    assert music.tail_end(y, sr, last_beat=2.9) == pytest.approx(3 + 40 / 60, abs=0.03)


def test_a_montage_on_its_songs_last_beat_is_not_stretched_into_the_tail():
    """La canción del montaje (sin otros audios ni campos nuevos): golpes hasta el 60, su acorde hasta el 63,7 y
    silencio hasta el 70; diez fotos de un compás desde el 40 acaban en el último golpe. Todo como antes de E: el
    montaje dura 20 s, no quedan tiempos (la cola no tiene golpes que pedir), la canción entera dura hasta el 63,7, con nueve fotos
    quedan 4 tiempos, y si el último golpe es el 59,5, diez fotos no caben."""
    a = _ringing(last_beat=60.0, ring_to=65.55, duration=70.0)
    assert music.natural_end(a) == pytest.approx(63.7, abs=0.06)

    def montage(n, analysis=a):
        return _project([EditItem(uuid=f"p{k}", bars=1) for k in range(n)], [_photo(f"p{k}", k) for k in range(n)],
                        analysis=analysis, window=(40.0, 70.0), lengths="steps")

    p = montage(10)
    assert timeline.build(p, EPIC).duration == ap(20.0)
    assert timeline.spare_beats(p) == 0
    # «La canción entera dura…»: hasta su final natural, adonde llegaría «Hasta el final de la canción»
    assert timeline.song_left(p)[1] == pytest.approx(63.7, abs=0.06)
    assert timeline.spare_beats(montage(9)) == 4
    short = _ringing(last_beat=59.5, ring_to=65.55, duration=70.0)
    with pytest.raises(ValueError, match="sobran"):
        timeline.build(montage(10, short), EPIC)


def test_a_theme_whose_window_reaches_past_its_last_beat_rings_to_its_natural_end():
    """Un «replace» cuyo tramo pasa de su último golpe (como el de los Vengadores): el último plano puede pasar del
    último golpe hasta el final natural, y la música acaba ahí; los planos de antes, no (sobran); y si el tramo acaba
    en el último golpe, el último plano acaba ahí, como antes."""
    theme = _ringing(last_beat=30.0, ring_to=33.0)
    end = music.natural_end(theme)  # 32,0
    first = 22.0  # compás del tramo: 4 compases de golpes hasta el 30
    p = _ending(theme=theme, window=(first, end), theme_bars=(1, 4))  # 5 compases: el último pasa del 30
    tl = timeline.build(p, EPIC)
    piece = tl.mix["pieces"][-1]
    assert piece["src_in"] + tl.duration - piece["t_in"] == ap(end) and tl.mix["end"] == "natural"
    p.edit.items[-1].bars = 5  # 6 compases: 34 > 32, ni con la cola
    with pytest.raises(ValueError, match="sobran"):
        timeline.build(p, EPIC)
    p = _ending(theme=theme, window=(first, end), theme_bars=(5, 1))  # el de antes pasa del último golpe
    with pytest.raises(ValueError, match="sobran"):
        timeline.build(p, EPIC)
    p = _ending(theme=theme, window=(first, 30.0), theme_bars=(1, 3))  # tramo hasta el último golpe: acaba ahí
    tl = timeline.build(p, EPIC)
    piece = tl.mix["pieces"][-1]
    assert piece["src_in"] + tl.duration - piece["t_in"] == ap(30.0)


def test_storyboard_and_timeline_agree_on_a_theme_with_a_tail():
    """Un tema con golpes hasta el 30 y cola hasta el 31,4, desde su compás del 22 (4 compases de golpes): el storyboard
    pide alargar lo que no llega, no pide nada a lo que acaba en el final natural, y lo que el timeline rechaza lo
    avisa también."""
    from tm.storyboard import lint

    theme = _ringing(last_beat=30.0, ring_to=32.0)
    end = music.natural_end(theme)
    p = _ending(theme=theme, window=(22.0, end), theme_bars=(1, 2))
    p.timeline = timeline.build(p, EPIC)
    assert any("Avengers" in w and "se corta antes de su final" in w for w in lint(p, EPIC))
    p.edit.items[-1].bars = 3
    tl = p.timeline = timeline.build(p, EPIC)
    theme_piece = tl.mix["pieces"][-1]
    assert theme_piece["src_in"] + tl.duration - theme_piece["t_in"] == ap(end)
    assert tl.mix["end"] == "natural"
    assert not any("Avengers" in w for w in lint(p, EPIC)), lint(p, EPIC)
    p.edit.items[-1].bars = 4
    with pytest.raises(ValueError, match="sobran"):
        timeline.build(p, EPIC)
    assert any("Avengers" in w for w in lint(p, EPIC))


# ---- Las tarjetas y los negros en el storyboard (tm y la app) ------------------------------------------------------


def test_a_card_and_a_black_move_and_go_like_any_shot():
    """La tarjeta y los dos negros se mueven y se quitan como cualquier plano (la app los nombra por su posición: los
    tres tienen uuid «»); quitar uno no devuelve nada a «Fuera»."""
    from tm.board import move, remove

    p = _ending()
    move(p, 6, 5, EPIC)  # la tarjeta antes del primer negro
    assert [i.card is not None for i in p.edit.items[4:7]] == [True, False, False]
    remove(p, 7, EPIC)  # el último negro
    assert [(i.black, i.card is not None) for i in p.edit.items[4:6]] == [(False, True), (True, False)]
    tl = timeline.build(p, EPIC)
    assert [it.kind for it in tl.items[4:6]] == ["card", "black"] and tl.items[6].t_in == ap(11.5)
    assert p.audio[0].at["shot"] == 7  # el tema sigue después del silencio


def test_a_card_or_a_black_keeps_its_seconds_and_is_not_swapped_or_grouped():
    """Su largo lo pone Claude (`seconds`): ni «Corto/Normal/Largo», ni cambiarlo por otra foto, ni agruparlo."""
    from tm.board import Refused, group_refusal, replace, set_bars, set_whole_bars

    p = _ending()
    for n in (5, 6):
        with pytest.raises(Refused, match="no se puede cambiar su duración"):
            set_bars(p, n, 2, EPIC)
        with pytest.raises(Refused, match="no se puede cambiar su duración"):
            set_whole_bars(p, n, 2, EPIC)
        with pytest.raises(Refused, match="no se puede cambiar por otro"):
            replace(p, n, "p0", EPIC)
    assert "es un negro" in group_refusal(p, 4, "right")
    assert p.edit.items[4].bars is None and p.edit.items[5].seconds == 2.5


def test_the_storyboard_shows_the_ending(tmp_tm_home, tmp_path):
    """`tm storyboard` con tarjeta y negros: un cuadro negro por cada uno, la tarjeta con su texto en la página, sin
    pedirles para qué ni tipo de plano, y sin decir que dos negros «se ven casi iguales»."""
    import cv2

    from tm.storyboard import storyboard, storyboard_page

    p = _ending(window=(5.0, 0.3 + 8 * 60 / 90 + 3 * BAR_T))
    for k, a in enumerate(p.assets):
        f = tmp_path / f"{a.uuid}.jpg"
        cv2.imwrite(str(f), np.random.default_rng(k).integers(0, 255, (60, 80, 3), np.uint8))
        a.previews = [str(f)]
    for i in p.edit.items:
        if i.media:
            i.why, i.shot = "x", "general"
    p.timeline = timeline.build(p, EPIC)
    sheet, issues = storyboard(p, EPIC)
    assert sheet.exists()
    import re

    about = [w for w in issues if set(re.findall(r"\b\d+\b", w.split(":")[0])) & {"5", "6", "7"}]
    assert not about, about
    page = storyboard_page(p, EPIC, beat=0.5).read_text()
    assert "tarjeta: «Los Vengadores volverán pronto…»" in page and "negro" in page and "en silencio" in page


def test_the_draft_lanes_of_a_montage_with_a_card(tmp_tm_home):
    """Las franjas de «Borrador» de una versión con tarjeta y negros: cada uno su franja, sin miniatura; y la
    «Silencio» en la de la música."""
    from tm.draft import lanes

    p = _ending(window=(5.0, 0.3 + 8 * 60 / 90 + 3 * BAR_T))
    p.timeline = timeline.build(p, EPIC)
    got = lanes(p, 1)
    assert [x["thumb"] for x in got["shots"][4:7]] == [None, None, None]
    assert [(x["t_in"], x["t_out"]) for x in got["shots"][4:7]] == [(ap(8.0), ap(9.0)), (ap(9.0), ap(11.5)),
                                                                     (ap(11.5), ap(12.0))]
    assert any(x["kind"] == "silence" for x in got["song"]["sections"])


def test_the_page_moves_and_removes_a_card_by_the_key_the_board_gives_it(tmp_tm_home, capsys):
    """Lo que hace la app (`tm board --json` y después `tm shot … --expect <la clave del plano>`), con el tm de verdad:
    la tarjeta y el negro llegan con su `key` como uuid, y con él se mueven y se quitan."""
    import json

    from tm.cli import main
    from tm.project import load, save

    p = _ending(window=(5.0, 0.3 + 8 * 60 / 90 + 3 * BAR_T))
    save(p)
    capsys.readouterr()
    assert main(["board", "t", "--json"]) == 0
    shots = json.loads(capsys.readouterr().out)["shots"]
    black, card = shots[4]["uuid"], shots[5]["uuid"]
    assert black.startswith("black-") and card.startswith("card-")
    assert main(["shot", "t", "6", "--to", "5", "--expect", card, "--json"]) == 0
    assert main(["shot", "t", "6", "--remove", "--expect", black, "--json"]) == 0
    items = load("t").edit.items
    assert [i.key for i in items[4:6]] == [card, shots[6]["uuid"]]
    assert main(["shot", "t", "5", "--remove", "--expect", black, "--json"]) == 2  # ya no es el negro: no toca nada


def test_a_card_or_a_black_only_goes_in_the_silence(tmp_tm_home, capsys):
    """Arrastrar la tarjeta (o un negro) a la canción o al tema: tm se niega con su frase y no guarda nada; y un
    proyecto editado a mano con una tarjeta sobre la canción no rompe `tm board`."""
    import json

    from tm.cli import main
    from tm.project import load, save

    p = _ending(window=(5.0, 0.3 + 8 * 60 / 90 + 3 * BAR_T))
    save(p)
    capsys.readouterr()
    assert main(["board", "t", "--json"]) == 0
    shots = json.loads(capsys.readouterr().out)["shots"]
    before = [i.key or i.uuid for i in load("t").edit.items]
    for n, to in ((6, 1), (6, 3), (5, 2), (6, 9)):
        assert main(["shot", "t", str(n), "--to", str(to), "--expect", shots[n - 1]["uuid"], "--json"]) == 2
        assert "Un cartel o un negro solo puede ir en el silencio entre la canción y el tema." in \
            capsys.readouterr().err
        assert [i.key or i.uuid for i in load("t").edit.items] == before
    assert main(["shot", "t", "4", "--remove", "--expect", "p3", "--json"]) == 0  # el del fundido: el silencio sigue
    capsys.readouterr()
    good = load("t")
    for n, to, kind in ((5, 1, "card"), (5, 3, "card"), (4, 2, "black")):  # a mano: sobre la canción
        p = good.model_copy(deep=True)
        p.edit.items.insert(to - 1, p.edit.items.pop(n - 1))
        save(p)
        assert main(["board", "t", "--json"]) == 0
        assert json.loads(capsys.readouterr().out)["shots"][to - 1]["kind"] == kind


def test_tm_edit_refuses_a_card_on_the_song(tmp_tm_home, tmp_path, capsys):
    import json

    from tm.cli import main
    from tm.project import save

    p = _ending()
    save(p)
    spec = p.edit.model_dump(mode="json", exclude_defaults=True)
    spec["items"].insert(1, spec["items"].pop(5))  # la tarjeta, en la canción
    f = tmp_path / "montaje.json"
    f.write_text(json.dumps(spec))
    capsys.readouterr()
    assert main(["edit", "t", str(f), "--force"]) == 2
    assert "solo puede ir en el silencio" in capsys.readouterr().err


def test_tm_edit_keeps_a_good_ending_when_the_song_part_changes(tmp_tm_home, tmp_path, capsys):
    """Una foto más o una menos antes del fundido: el tema se reancla y el negro sigue en el silencio."""
    import json

    from tm.cli import main
    from tm.project import load, save

    p = _ending()
    p.assets.append(_photo("p9", 9))
    save(p)
    base = p.edit.model_dump(mode="json", exclude_defaults=True)
    for change in ("add", "drop"):
        spec = json.loads(json.dumps(base))
        if change == "add":
            spec["items"].insert(1, {"uuid": "p9", "bars": 1})
        else:
            spec["items"].pop(1)
        f = tmp_path / f"{change}.json"
        f.write_text(json.dumps(spec))
        save(p)
        assert main(["edit", "t", str(f), "--force"]) == 0, capsys.readouterr().err
        q = load("t")
        assert q.audio[0].at == {"shot": len(spec["items"]) - 1}


def test_a_theme_window_that_ends_inside_its_tail_stops_there():
    """Golpes hasta el 30, final natural en el 32,1 y el tramo hasta el 31: el último plano pasa del último golpe hasta
    el final del tramo (31), no hasta el final natural, y ahí funde (no es su final)."""
    theme = _ringing(last_beat=30.0, ring_to=33.0)
    assert music.natural_end(theme) > 31.5
    p = _ending(theme=theme, window=(22.0, 31.0), theme_bars=(1, 3))  # llega al último golpe
    tl = timeline.build(p, EPIC)
    piece = tl.mix["pieces"][-1]
    assert piece["src_in"] + tl.duration - piece["t_in"] == ap(31.0)
    assert tl.mix["end"] == "fade"
