"""Otros audios en el vídeo de verdad (Remotion): se mide el sonido. La canción es un seno de 440 Hz y el otro tema uno de
1000 Hz: la amplitud de cada frecuencia, cada 5 ms, dice cuándo suena cada uno y con qué volumen."""
import subprocess

import numpy as np
import pytest
import soundfile as sf

from mixdown import mixdown
from test_render import fixture_project  # noqa: F401  (el material: dos fotos y un clip)
from tm.project import AudioTrack, EditItem, EditSpec, MusicAnalysis, MusicCandidate, Section, save
from tm.render import prepare, run

# lo que se oye: la mezcla de los audios que prepara tm (rápido) o el vídeo de verdad (Remotion, pasada lenta)
HOW = pytest.mark.parametrize("how", ["mix", pytest.param("render", marks=pytest.mark.slow)])

SR = 48000
MAIN_HZ, TRACK_HZ, FX_HZ = 440.0, 1000.0, 2500.0
STEP = 0.005  # una medida cada 5 ms
WIN = 0.02  # sobre 20 ms (8,8 periodos de 440 Hz)


def _analysis(bpm: float, duration: float, offset: float = 0.0) -> MusicAnalysis:
    beats = np.arange(offset, duration, 60 / bpm)
    return MusicAnalysis(bpm=bpm, beats=beats.tolist(), downbeats=beats[::4].tolist(),
                         sections=[Section(start=0, end=duration, label="x")], energy=[0.5] * int(duration * 10),
                         energy_hz=10, duration=duration)


def _sine(path, hz: float, seconds: float):
    t = np.arange(int(seconds * SR)) / SR
    sf.write(path, 0.3 * np.sin(2 * np.pi * hz * t), SR)


@pytest.fixture
def two_songs(fixture_project, tmp_path):  # noqa: F811
    """Cuatro planos de un compás: los dos primeros sobre la canción (120 bpm desde el 10: compás de 2 s), los dos
    últimos sobre el tema (90 bpm: compás de 2,667 s). El cambio, en el segundo 4 del montaje."""
    d = tmp_path / "songs"
    d.mkdir()
    _sine(d / "main.wav", MAIN_HZ, 30)
    _sine(d / "track.wav", TRACK_HZ, 20)
    _sine(d / "fx.wav", FX_HZ, 3)
    p = fixture_project
    p.music = [MusicCandidate(id="m", title="Canción", url="u", reason="r", path=str(d / "main.wav"), status="chosen",
                              analysis=_analysis(120, 30), window=(10.0, 20.0)),
               MusicCandidate(id="x", title="Tema", url="u", reason="r", path=str(d / "track.wav"),
                              analysis=_analysis(90, 20, 0.3), window=(0.0, 10.0)),
               MusicCandidate(id="fx", title="Efecto", url="u", reason="r", path=str(d / "fx.wav"),
                              analysis=_analysis(120, 3), window=(0.0, 3.0))]
    p.edit = EditSpec(style="epic-trailer", opening="best_shot", lengths="steps",
                      items=[EditItem(uuid=u, bars=1) for u in ("p1", "p2", "p1", "p2")])
    p.timeline = None
    return p


def _levels(path, hz: float) -> tuple[np.ndarray, np.ndarray]:
    """(instantes, amplitud de `hz`) del audio del vídeo: proyección sobre seno y coseno en ventanas de 20 ms."""
    wav = path.with_suffix(".wav")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(path), "-ac", "1", "-ar", str(SR), str(wav)], check=True)
    y, _ = sf.read(wav)
    n = int(WIN * SR)
    t = np.arange(n) / SR
    c, s = np.cos(2 * np.pi * hz * t), np.sin(2 * np.pi * hz * t)
    hann = np.hanning(n)
    times, amps = [], []
    for k in range(0, len(y) - n, int(STEP * SR)):
        seg = y[k:k + n] * hann
        amps.append(2 * np.hypot(seg @ c, seg @ s) / hann.sum())
        times.append((k + n / 2) / SR)
    return np.array(times), np.array(amps)


def _crossing(t, a, level, rising):
    """Primer instante en que la amplitud cruza `level` (sube o baja)."""
    for i in range(1, len(a)):
        if (a[i - 1] < level <= a[i]) if rising else (a[i - 1] > level >= a[i]):
            return t[i - 1] + (t[i] - t[i - 1]) * (level - a[i - 1]) / (a[i] - a[i - 1])
    return None


def _render(p, how):
    import os
    import shutil

    if how == "mix":
        return mixdown(prepare(p, "draft"))
    save(p)
    out = run(p, "draft")
    if os.environ.get("TM_AUDIO_KEEP"):  # para mirarlo a mano
        shutil.copy(out, os.environ["TM_AUDIO_KEEP"])
    return out


@HOW
def test_a_cut_switches_songs_on_the_bar(two_songs, how):
    p = two_songs
    p.audio = [AudioTrack(id="x", window=(0.0, 6.0), at={"shot": 3}, mode="replace", transition="cut")]
    out = _render(p, how)
    t, main = _levels(out, MAIN_HZ)
    _, track = _levels(out, TRACK_HZ)
    full = np.median(main[(t > 1) & (t < 3)])
    down = _crossing(t, main / full, 0.5, rising=False)
    up = _crossing(t, track / full, 0.5, rising=True)
    # el cambio, en el compás del segundo 4: la principal se va y el tema entra a la vez, en menos de 20 ms
    assert down == pytest.approx(4.0, abs=0.015) and up == pytest.approx(4.0, abs=0.015)
    assert np.all(main[(t > 4.05) & (t < 9.0)] < 0.02 * full)  # y no vuelve
    assert np.median(track[(t > 4.5) & (t < 9.0)]) == pytest.approx(full, rel=0.1)


@HOW
def test_a_crossfade_is_equal_power_half_a_bar_centred_on_the_bar(two_songs, how, tmp_path):
    p = two_songs
    # desde el compás del 2,967 del tema: tiene medio fundido de material antes de su compás
    p.audio = [AudioTrack(id="x", window=(2.0, 8.0), at={"shot": 3}, mode="replace", transition="crossfade")]
    out = _render(p, how)
    t, main = _levels(out, MAIN_HZ)
    _, track = _levels(out, TRACK_HZ)
    full = np.median(main[(t > 1) & (t < 3)])
    # teoría: medio compás de la que sale (1 s) centrado en el 4; la que sale, coseno; la que entra, seno
    x = np.clip((t - 3.5) / 1.0, 0, 1)
    out_th, in_th = np.cos(np.pi / 2 * x), np.sin(np.pi / 2 * x)
    zone = (t > 3.3) & (t < 4.7)
    err_out = np.abs(main[zone] / full - out_th[zone])
    err_in = np.abs(track[zone] / full - in_th[zone])
    assert err_out.max() < 0.06 and err_in.max() < 0.06
    power = (main[zone] ** 2 + track[zone] ** 2) / full ** 2
    assert 10 * np.log10(power.min()) > -0.6 and 10 * np.log10(power.max()) < 0.6  # igual potencia: ±0,6 dB
    if how == "render":  # la gráfica que se enseña es la del vídeo de verdad
        _plot(tmp_path, t, main / full, track / full, out_th, in_th)


@HOW
def test_a_two_bar_crossfade_is_equal_power_and_keeps_its_length_without_lead_in(two_songs, how, tmp_path):
    p = two_songs
    # `fade_bars=2`: dos compases de la que sale (4 s). Desde su primer compás (0,3 s) el tema solo tiene 0,3 s antes:
    # el fundido va de 3,7 a 7,7 y la canción sigue debajo después del compás del 4
    p.audio = [AudioTrack(id="x", window=(0.0, 6.0), at={"shot": 3}, mode="replace", transition="crossfade",
                          fade_bars=2.0)]
    out = _render(p, how)
    t, main = _levels(out, MAIN_HZ)
    _, track = _levels(out, TRACK_HZ)
    full = np.median(main[(t > 1) & (t < 3)])
    x = np.clip((t - 3.7) / 4.0, 0, 1)
    out_th, in_th = np.cos(np.pi / 2 * x), np.sin(np.pi / 2 * x)
    zone = (t > 3.5) & (t < 7.9)
    assert np.abs(main[zone] / full - out_th[zone]).max() < 0.06
    assert np.abs(track[zone] / full - in_th[zone]).max() < 0.06
    power = (main[zone] ** 2 + track[zone] ** 2) / full ** 2
    assert 10 * np.log10(power.min()) > -0.6 and 10 * np.log10(power.max()) < 0.6
    if how == "render":
        _plot(tmp_path, t, main / full, track / full, out_th, in_th, zone=(3.0, 8.5), bar=4.0,
              title="Fundido de igual potencia de dos compases, medido en el vídeo")


@HOW
def test_an_over_track_ducks_the_song(two_songs, how):
    p = two_songs
    p.audio = [AudioTrack(id="fx", window=(0.0, 1.0), at={"shot": 2}, mode="over", transition="cut")]
    out = _render(p, how)
    t, main = _levels(out, MAIN_HZ)
    _, fx = _levels(out, FX_HZ)
    full = np.median(main[(t > 0.5) & (t < 1.5)])
    # el efecto suena de 2 a 3 s (plano 2), con un fundido de 0,25 s al final (no acaba en el final de su archivo); la
    # canción baja 12 dB (×0,25) debajo, con rampas de 150 ms
    assert np.median(fx[(t > 2.05) & (t < 2.7)]) == pytest.approx(full, rel=0.1)
    assert _crossing(t, fx / full, 0.5, rising=True) == pytest.approx(2.0, abs=0.015)
    assert np.median(main[(t > 2.3) & (t < 2.7)]) == pytest.approx(0.25 * full, rel=0.2)
    assert np.median(main[(t > 3.4) & (t < 3.9)]) == pytest.approx(full, rel=0.1)


def _plot(folder, t, main, track, out_th, in_th, zone=(3.0, 5.0), bar=4.0,
          title="Fundido de igual potencia de medio compás, medido en el vídeo"):
    """La gráfica medida contra teórica (la prueba que se enseña): en tests/out si existe, si no en tmp."""
    import os

    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    target = os.environ.get("TM_AUDIO_PLOT")
    if not target:
        return
    zone = (t > zone[0]) & (t < zone[1])
    fig, ax = plt.subplots(figsize=(8, 3.6), dpi=120)
    ax.plot(t[zone], out_th[zone], color="#999", lw=3, label="teoría (cos / sen)")
    ax.plot(t[zone], in_th[zone], color="#999", lw=3)
    ax.plot(t[zone], main[zone], color="#d1495b", lw=1.2, label="canción medida (440 Hz)")
    ax.plot(t[zone], track[zone], color="#00798c", lw=1.2, label="tema medido (1000 Hz)")
    ax.plot(t[zone], np.sqrt(main[zone] ** 2 + track[zone] ** 2), color="#333", lw=1, ls="--",
            label="potencia total (√(a²+b²))")
    ax.axvline(bar, color="#666", lw=0.8)
    ax.set_xlabel("segundo del montaje (compás en el 4)")
    ax.set_ylabel("amplitud / amplitud llena")
    ax.legend(fontsize=8, loc="center left")
    ax.set_title(title)
    fig.tight_layout()
    fig.savefig(target)
