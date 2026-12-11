"""El final «post-créditos» en el vídeo de verdad (Remotion): se mide lo que se ve y lo que se oye, fotograma a fotograma
y muestra a muestra. La canción es un seno de 440 Hz; el tema, ráfagas de 1000 Hz de 60 ms en cada uno de sus tiempos
(90 bpm, desde el 0,3 s) hasta su último golpe, y después su último acorde, un seno de 1000 Hz que cae 60 dB en 2 s, y
silencio digital. Cada foto es de un color con un círculo blanco en el centro: su radio en pantalla dice el zoom.

Montaje (fotogramas a 30 fps):
  p1 compás de la canción (0–2 s) · p2 compás de la canción, zoom «none» y `music_out` de 1 s (2–4 s; imagen y canción
  se funden del 3 al 4) · negro 1 s · tarjeta 2 s (fundidos de 0,5 s) · negro 0,5 s · el tema entra en el 7,5 s, con
  corte, sobre p1 (destello, zoom «out») y p2 (zoom «in»), que llega a su último golpe y sigue hasta su final natural.

`TM_ENDING_PLOT=<carpeta>` deja las gráficas medida contra teoría."""
import os
import subprocess

import numpy as np
import pytest
import soundfile as sf

from test_audio_render import _analysis, _levels, _render, _sine
from test_render import fixture_project  # noqa: F401  (el material: dos fotos y un clip)
from tm import music
from tm.project import AudioTrack, Card, EditItem, EditSpec, MusicAnalysis, MusicCandidate, Section

pytestmark = pytest.mark.slow  # un render de verdad (Remotion): pasada lenta

SR = 48000
FPS = 30
W, H = 960, 540
BEAT = 60 / 90
FIRST, LAST = 0.3 + 8 * BEAT, 0.3 + 16 * BEAT  # el compás donde entra el tema (5,633) y su último golpe (10,967)
CUT = 7.5  # donde entra el tema


def _theme(path):
    t = np.arange(int(20 * SR)) / SR
    y = np.zeros_like(t)
    for b in np.arange(0.3, LAST + 1e-6, BEAT):  # una ráfaga por tiempo, con 5 ms de rampa
        k = (t >= b) & (t < b + 0.06)
        ramp = np.clip(np.minimum(t[k] - b, b + 0.06 - t[k]) / 0.005, 0, 1)
        y[k] = 0.3 * np.sin(2 * np.pi * 1000 * (t[k] - b)) * ramp
    ring = (t >= LAST + 0.06) & (t < LAST + 2.06)  # el acorde: −60 dB en 2 s, y nada
    y[ring] = 0.3 * np.sin(2 * np.pi * 1000 * t[ring]) * 10 ** (-3 * (t[ring] - LAST - 0.06) / 2)
    sf.write(path, y, SR)
    beats = np.arange(0.3, LAST + 1e-6, BEAT)
    import librosa

    y22 = librosa.resample(y, orig_sr=SR, target_sr=22050)
    end = music.tail_end(y22, 22050, float(beats[-1]))
    return MusicAnalysis(bpm=90, beats=beats.tolist(), downbeats=beats[::4].tolist(),
                         sections=[Section(start=0, end=20, label="x")], energy=[0.5] * 200, energy_hz=10,
                         duration=20.0, end=end)


def _ending_render(fixture_project, tmp_path):  # noqa: F811
    d = tmp_path / "songs"
    d.mkdir()
    _sine(d / "main.wav", 440.0, 30)
    theme = _theme(d / "theme.wav")
    p = fixture_project
    p.music = [MusicCandidate(id="m", title="Canción", url="u", reason="r", path=str(d / "main.wav"), status="chosen",
                              analysis=_analysis(120, 30), window=(10.0, 20.0)),
               MusicCandidate(id="x", title="Avengers", url="u", reason="r", path=str(d / "theme.wav"),
                              analysis=theme, window=(5.6, 20.0))]
    p.edit = EditSpec(style="epic-trailer", opening="best_shot", lengths="steps", items=[
        EditItem(uuid="p1", bars=1),
        EditItem(uuid="p2", bars=1, zoom="none", music_out={"fade": 1.0}),
        EditItem(black=True, seconds=1.0),
        EditItem(card=Card(text="Los Vengadores volverán pronto…"), seconds=2.0, fade_in=0.5, fade_out=0.5),
        EditItem(black=True, seconds=0.5),
        EditItem(uuid="p1", bars=1, accent="flash", zoom="out"),
        EditItem(uuid="p2", bars=1, zoom="in"),
    ])
    p.audio = [AudioTrack(id="x", window=(5.6, theme.end), at={"shot": 6}, mode="replace", transition="cut")]
    p.timeline = None
    out = _render(p, "render")
    return p, out, theme


def _frames(path) -> np.ndarray:
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                         check=True, capture_output=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, H, W, 3).astype(float)


def _samples(path) -> np.ndarray:
    wav = path.with_name(path.stem + "-raw.wav")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(path), "-ac", "1", "-ar", str(SR), "-c:a", "pcm_f32le",
                    str(wav)], check=True)
    return sf.read(wav)[0]


def _radius(frame) -> float:
    """Radio del círculo blanco (px): de su área, los píxeles casi blancos."""
    return float(np.sqrt((frame.min(axis=2) > 200).sum() / np.pi))


class _Seen:
    """Lo medido en el vídeo, una vez por sesión: los seis tests de abajo miran el mismo render."""

    def __init__(self, p, out, theme):
        self.p, self.out, self.theme, self.tl = p, out, theme, p.timeline
        self.frames = _frames(out)
        self.y = _samples(out)
        self.luma = self.frames.mean(axis=(1, 2, 3))
        self.t, self.a440 = _levels(out, 440.0)
        self.full = float(np.median(self.a440[(self.t > 1) & (self.t < 2.9)]))  # la canción entera: 0,3 en su archivo


_SEEN: dict = {}
_PLOTS: dict = {}


@pytest.fixture
def seen(fixture_project, tmp_path_factory):  # noqa: F811
    if "x" not in _SEEN:
        _SEEN["x"] = _Seen(*_ending_render(fixture_project, tmp_path_factory.mktemp("ending")))
    return _SEEN["x"]


def test_the_picture_and_the_song_fade_together(seen):
    """Del 3 al 4, imagen y canción con la misma curva, cos(π/2 · x), y pasan por la mitad y por el 5 % en el mismo
    fotograma."""
    luma, t, a440, full = seen.luma, seen.t, seen.a440, seen.full
    base = luma[60:89].mean()  # p2 quieto (zoom «none») antes del fundido
    f = np.arange(90, 120)
    pic = luma[f] / base
    pic_th = np.cos(np.pi / 2 * (f - 90) / 30)
    zone = (t > 3.0) & (t < 4.0)
    snd_th = np.cos(np.pi / 2 * np.clip(t - 3.0, 0, 1))
    _PLOTS["fundido"] = (f / FPS, pic, pic_th, t[zone], a440[zone] / full, snd_th[zone])
    _plot(_PLOTS)
    assert np.abs(pic - pic_th).max() < 0.03
    assert np.abs(a440[zone] / full - snd_th[zone]).max() < 0.06
    for level in (0.5, 0.05):
        t_pic = 3.0 + np.interp(-level, -pic, (f - 90) / 30)
        t_snd = t[zone][np.argmax(a440[zone] / full < level)]
        assert abs(t_pic - t_snd) < 1 / FPS, (level, t_pic, t_snd)


def test_the_gap_is_digital_silence(seen):
    """Del final del fundido al compás del tema, ceros. El AAC del vídeo deja un rastro por debajo de −80 dB en sus
    bordes: hasta 32 ms después del fundido (un bloque de 1024 muestras y su solape) y 3 ms antes del golpe del tema
    (su pre-eco); entre los dos, ni una muestra. Y negro, con la tarjeta en medio."""
    y, luma = seen.y, seen.luma
    assert np.abs(y[int(4.05 * SR):int((CUT - 0.005) * SR)]).max() == 0.0
    assert 20 * np.log10(np.abs(y[int(4.0 * SR):int(CUT * SR)]).max()) < -80
    assert luma[120:150].max() < 2 and luma[210:225].max() < 2


def test_the_card_text_fades_in_and_out_in_straight_lines(seen):
    frames = seen.frames
    box = frames[150:210, int(H * 0.45):int(H * 0.55), int(W * 0.15):int(W * 0.85)].mean(axis=(1, 2, 3))
    op = box / box[15:45].mean()
    k = np.arange(60)
    op_th = np.minimum(np.clip(k / 15, 0, 1), np.clip((59 - k) / 15, 0, 1))
    _PLOTS["tarjeta"] = (k, op, op_th)
    _plot(_PLOTS)
    assert box[15:45].mean() > 5  # se ve algo
    assert np.abs(op - op_th).max() < 0.05


def test_the_theme_cuts_in_on_its_downbeat(seen):
    """Su primera muestra (la ráfaga de su golpe) en el 7,5, a menos de un fotograma; el corte de imagen, en el 225."""
    y, luma = seen.y, seen.luma
    onset = (np.argmax(np.abs(y[int(7.0 * SR):]) > 1e-3) + int(7.0 * SR)) / SR
    assert onset == pytest.approx(CUT, abs=1 / FPS), onset
    assert luma[224] < 2 and luma[225] > 50


def test_the_flash_lands_on_the_cut(seen):
    """`flashOpacity`: blanco al 55 % encima en el primer fotograma del plano (el 225), que baja a 0 en el quinto."""
    luma = seen.luma
    base = luma[232]
    assert luma[225] == pytest.approx(base + 0.55 * (255 - base), abs=3)
    assert luma[226] > luma[227] > luma[228] and abs(luma[230] - base) < 3


def test_the_zooms_go_out_then_in_and_meet(seen):
    """p1 se abre («out»: el círculo se encoge), p2 se cierra («in»: crece), y se encuentran en el medio."""
    frames, tl = seen.frames, seen.tl
    p1 = [_radius(frames[i]) for i in (232, 304)]
    j = round(tl.items[6].t_in * FPS)
    p2 = [_radius(frames[i]) for i in (j, j + 70)]
    assert p1[0] > p1[1] * 1.03 and p2[1] > p2[0] * 1.03
    assert _radius(frames[j - 1]) == pytest.approx(p2[0], rel=0.02)


def test_the_theme_rings_to_its_natural_end(seen):
    """El último plano pasa del último golpe hasta el final natural del tema, y la música acaba ahí sin fundido: su
    acorde (−30 dB/s) se oye entero, tal cual, y el montaje acaba cuando ya no se oye."""
    t, tl, theme = seen.t, seen.tl, seen.theme
    end = CUT + theme.end - FIRST
    _, a1000 = _levels(seen.out, 1000.0)
    a1000 = a1000 * 0.3 / seen.full  # los dos a 0,3 en su archivo: la canción medida da la ganancia de la cadena
    ring = (t > LAST - FIRST + CUT + 0.1) & (t < end - 0.05)
    th = 10 ** (-3 * (t[ring] - (LAST - FIRST + CUT) - 0.06) / 2)
    _PLOTS["cola"] = (t[ring], a1000[ring] / 0.3, th)
    _plot(_PLOTS)
    assert tl.duration == pytest.approx(end, abs=1e-3) and tl.mix["end"] == "natural"
    assert np.abs(20 * np.log10(a1000[ring] / 0.3 + 1e-9) - 20 * np.log10(th)).max() < 1.5
    assert 20 * np.log10(a1000[(t > end - 0.06) & (t < end - 0.02)].max() / 0.3) < -38


def _plot(plots):
    target = os.environ.get("TM_ENDING_PLOT")
    if not target:
        return
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    if set(plots) != {"fundido", "tarjeta", "cola"}:
        return
    fig, axes = plt.subplots(1, 3, figsize=(15, 3.8), dpi=110)
    t_pic, pic, pic_th, t_snd, snd, snd_th = plots["fundido"]
    ax = axes[0]
    ax.plot(t_pic, pic_th, color="#999", lw=4, label="teoría: cos(π/2·x)")
    ax.plot(t_pic, pic, "o", ms=3, color="#d1495b", label="imagen medida (brillo)")
    ax.plot(t_snd, snd, color="#00798c", lw=1.2, label="canción medida (440 Hz)")
    ax.set_title("Fundido a negro y a silencio (3–4 s)")
    ax.set_xlabel("segundo del montaje")
    ax.legend(fontsize=8)
    k, op, op_th = plots["tarjeta"]
    ax = axes[1]
    ax.plot(k, op_th, color="#999", lw=4, label="teoría")
    ax.plot(k, op, "o", ms=3, color="#d1495b", label="texto medido")
    ax.set_title("Opacidad de la tarjeta (2 s, fundidos de 0,5 s)")
    ax.set_xlabel("fotograma de la tarjeta")
    ax.legend(fontsize=8)
    t, a, th = plots["cola"]
    ax = axes[2]
    ax.plot(t, 20 * np.log10(th), color="#999", lw=4, label="teoría (−30 dB/s)")
    ax.plot(t, 20 * np.log10(a + 1e-9), color="#d1495b", lw=1.2, label="tema medido (1000 Hz)")
    ax.axhline(-40, color="#666", lw=0.8, ls="--")
    ax.set_title("La cola del tema hasta su final natural")
    ax.set_xlabel("segundo del montaje")
    ax.set_ylabel("dB")
    ax.legend(fontsize=8)
    fig.tight_layout()
    os.makedirs(target, exist_ok=True)
    fig.savefig(os.path.join(target, "final-medido.png"))
