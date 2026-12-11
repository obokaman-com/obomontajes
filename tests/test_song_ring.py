"""«Hasta el final de la canción»: el último plano (`named="end"`) dura desde su corte hasta el final natural de la
canción, encaje o no en compases, y la música acaba sola, sin fundido. Canción sintética: golpes cada 0,5 s hasta el
20, cola hasta su final natural en el 23 y silencio hasta el 26; los planos, desde el 10 (20 tiempos, 5 compases de
2 s, hasta su último golpe)."""
import numpy as np
import pytest

from test_render import fixture_project  # noqa: F401  (el material: dos fotos y un clip)
from test_timeline_bars import EPIC, _photo, _project
from tm import timeline
from tm.project import AudioTrack, EditItem, MusicAnalysis, MusicCandidate, Section


def ap(x):
    return pytest.approx(x, abs=1e-3)


def _tailed(end=23.0, duration=26.0):
    beats = np.arange(0, 20.001, 0.5)
    return MusicAnalysis(bpm=120, beats=beats.tolist(), downbeats=beats[::4].tolist(),
                         sections=[Section(start=0, end=duration, label="x")], energy=[0.5] * int(duration * 10),
                         energy_hz=10, duration=duration, end=end)


def _montage(bars, end=None, natural=23.0, window=(10.0, 26.0)):
    """Fotos con `bars` sobre la canción desde el 10; con `end`, la última es «Hasta el final de la canción»."""
    items = [EditItem(uuid=f"p{i}", bars=b) for i, b in enumerate(bars)]
    if end:
        items[-1].named = "end"
    return _project(items, [_photo(f"p{i}", i) for i in range(len(bars))], analysis=_tailed(natural), window=window)


def test_without_it_the_montage_ends_on_the_last_beat_as_before():
    p = _montage([1, 1, 1, 1, 1])  # aunque su tramo pase del último golpe
    assert timeline.build(p, EPIC).duration == ap(10.0) and not timeline.rings(p)


def test_the_last_shot_lasts_from_its_cut_to_the_natural_end():
    tl = timeline.build(_montage([1, 1, 1, 1, 1], end=True), EPIC)
    assert [it.t_out for it in tl.items] == ap([2.0, 4.0, 6.0, 8.0, 13.0])  # los cortes de antes, en su sitio
    p = _montage([1, 1, 1, 1, 1], end=True)
    assert timeline.overrun(p) == (0, 0.0) and timeline.spare_beats(p) == 0 and timeline.rings(p)
    assert timeline.end_seconds(p) == ap(5.0)


@pytest.mark.parametrize("bars", [[1, 1, 1, 1, 3], [1, 1, 1, 1]])
def test_its_own_steps_do_not_count(bars):
    """Sus pasos no cuentan, ni si se pasan ni si se quedan cortos (México: 3 compases acababan un tiempo antes del
    último golpe): acaba en el final."""
    assert timeline.build(_montage(bars, end=True), EPIC).duration == ap(13.0)


def test_a_last_shot_that_starts_on_the_last_beat_cannot_reach_it():
    with pytest.raises(ValueError, match="sobran"):
        timeline.build(_montage([1, 1, 1, 1, 1, 1], end=True), EPIC)
    assert timeline.end_seconds(_montage([1, 1, 1, 1, 1, 1])) is None


def test_a_song_without_a_tail_ends_on_its_last_beat():
    p = _montage([1, 1, 1, 1], end=True, natural=20.2)
    assert timeline.build(p, EPIC).duration == ap(10.0) and not timeline.rings(p)


def test_only_the_last_shot_counts():
    p = _montage([1, 1, 1, 1, 1])
    p.edit.items[2].named = "end"
    assert timeline.build(p, EPIC).duration == ap(10.0)


def test_with_other_audios_the_song_rings_the_same_and_the_mix_ends_natural():
    p = _montage([1, 1, 1, 1], end=True)
    p.music.append(MusicCandidate(id="fx", title="Efecto", url="u", reason="r", path="/fx.wav", status="proposed",
                                  analysis=_tailed(3.0, 3.0), window=(0.0, 1.0)))
    p.audio = [AudioTrack(id="fx", window=(0.0, 1.0), at={"shot": 2}, mode="over", transition="cut")]
    tl = timeline.build(p, EPIC)
    assert tl.duration == ap(13.0) and tl.mix["end"] == "natural"
    assert timeline.end_seconds(p) == ap(7.0) and timeline.overrun(p) == (0, 0.0)


def test_the_whole_song_lasts_to_its_natural_end():
    """«La canción entera dura…» y «Ajustar a la canción»: hasta su final natural, no hasta su último golpe."""
    assert timeline.song_left(_montage([1], window=(10.0, 20.0)))[:2] == ap((10.0, 23.0))


def test_tm_shot_to_end_is_only_for_the_last_shot_and_a_new_length_undoes_it(tmp_tm_home):
    from tm.board import Refused, set_bars, set_end

    p = _montage([1, 1, 1, 1, 1])
    with pytest.raises(Refused, match="último"):
        set_end(p, 3, EPIC)
    said, _ = set_end(p, 5, EPIC)
    assert "final" in said and p.edit.items[-1].named == "end" and p.timeline.duration == ap(13.0)
    set_bars(p, 5, 1, EPIC)
    assert p.edit.items[-1].named is None and p.timeline.duration == ap(10.0)


HOW = pytest.mark.parametrize("how", ["mix", pytest.param("render", marks=pytest.mark.slow)])


@pytest.fixture
def ringing(fixture_project, tmp_path):  # noqa: F811
    """La canción de verdad: un seno de 440 Hz lleno hasta su último golpe (20 s), su cola bajando 40 dB hasta su
    final natural (23 s) y silencio hasta el 26. Cinco fotos de un compás desde el 10."""
    import soundfile as sf

    sr = 48000
    t = np.arange(int(26 * sr)) / sr
    env = np.where(t < 20, 1.0, np.where(t < 23, 10 ** (-2 * (t - 20) / 3), 0.0))
    path = tmp_path / "song.wav"
    sf.write(path, 0.3 * env * np.sin(2 * np.pi * 440 * t), sr)
    p = fixture_project
    p.music = [MusicCandidate(id="m", title="Canción", url="u", reason="r", path=str(path), status="chosen",
                              analysis=_tailed(), window=(10.0, 26.0))]
    from tm.project import EditSpec

    p.edit = EditSpec(style="epic-trailer", opening="best_shot", lengths="steps",
                      items=[EditItem(uuid=u, bars=1) for u in ("p1", "p2", "p1", "p2", "p1")])
    p.edit.items[-1].named = "end"
    p.timeline = None
    return p


@HOW
def test_the_last_shot_plays_the_songs_tail_as_it_is(ringing, how):
    from test_audio_render import _levels, _render

    out = _render(ringing, how)
    t, a = _levels(out, 440.0)
    full = np.median(a[(t > 1) & (t < 9)])
    # la cola tal cual (la del fichero, desde su segundo 20 = el 10 del montaje), sin fundido encima: acaba sola, como
    # un «replace» que llega a su final
    tail = 10 ** (-2 * (t - 10) / 3)
    zone = (t > 10.2) & (t < 12.8)
    assert np.abs(20 * np.log10(a[zone] / full / tail[zone])).max() < 1.0  # ±1 dB de la cola de verdad
    assert t[-1] == pytest.approx(13.0, abs=0.05)  # hasta su final natural


def test_the_default_window_never_rings(monkeypatch):
    """Sin tramo elegido, el de por defecto (`best_window`) puede pasar del último golpe: no cuenta, la cola solo suena
    si se pide."""
    monkeypatch.setattr(timeline, "_window", lambda project, music: (10.0, 26.0))
    p = _montage([1, 1, 1, 1, 1], window=None)
    assert timeline.build(p, EPIC).duration == ap(10.0) and not timeline.rings(p)
