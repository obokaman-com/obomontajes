"""La música baja bajo el sonido real de un clip solo mientras suena (ducking), medido en el audio del render.

Material sintético: la música es un tono fijo de 3 kHz y el clip lleva un fondo de ruido grave con ráfagas como de
voz (ruido de 200–800 Hz modulado a 4 Hz, el ritmo de las sílabas) 15 dB por encima. Midiendo el audio del render
en la banda del tono, cada 10 ms, se lee el volumen de la música y se compara con la curva diseñada."""
import json
import subprocess
from math import cos, pi

import numpy as np
import pytest
import soundfile as sf
from scipy.signal import butter, sosfilt

from conftest import make_project
from tm.project import Asset, MusicCandidate, Timeline, TimelineItem, save
from tm.render import prepare, run
from test_render import T0, ff

SR = 48000
# lo que se oye: la música que prepara tm (rápido) o el vídeo de verdad (Remotion, pasada lenta)
HOW = pytest.mark.parametrize("how", ["mix", pytest.param("render", marks=pytest.mark.slow)])
TONE = 3000.0
DEPTH, FADE, HOLD = -12.0, 0.5, 1.0  # lo diseñado (Audacity Auto Duck; ver edit-spec)
CLIP_AT = 2.0  # el clip empieza en el segundo 2 del montaje
BURSTS = [(1.0, 2.0), (2.4, 3.2), (6.2, 7.0)]  # segundos del clip; la pausa de 0,4 s es más corta que HOLD
DUCKED = [(CLIP_AT + 1.0, CLIP_AT + 3.2), (CLIP_AT + 6.2, CLIP_AT + 7.0)]  # tramos que bajan, en el montaje


def designed(t: float) -> float:
    """dB de la música en el segundo `t` del montaje: baja en FADE s antes de que empiece el sonido (fundido fuera,
    como Premiere «Fade Position: outside»), se queda a DEPTH mientras suena y vuelve en FADE s al acabar. Coseno."""
    g = 0.0
    for s, e in DUCKED:
        if s - FADE <= t < s:
            g = min(g, DEPTH * (1 - cos(pi * (t - (s - FADE)) / FADE)) / 2)
        elif s <= t <= e:
            g = min(g, DEPTH)
        elif e < t < e + FADE:
            g = min(g, DEPTH * (1 + cos(pi * (t - e) / FADE)) / 2)
    return g


def _clip_audio(seconds: float) -> np.ndarray:
    rng = np.random.default_rng(7)
    t = np.arange(int(seconds * SR)) / SR
    band = sosfilt(butter(4, [200, 800], "bandpass", fs=SR, output="sos"), rng.standard_normal(len(t)))
    band /= np.sqrt(np.mean(band ** 2))
    bed = 0.05 * sosfilt(butter(4, [200, 800], "bandpass", fs=SR, output="sos"), rng.standard_normal(len(t)))
    bed *= 0.05 / np.sqrt(np.mean(bed ** 2))
    voice = np.zeros_like(t)
    for a, b in BURSTS:
        k = (t >= a) & (t < b)
        edge = np.clip(np.minimum(t[k] - a, b - t[k]) / 0.01, 0, 1)  # 10 ms de entrada y salida: sin chasquido
        voice[k] = 0.05 * 10 ** (15 / 20) * band[k] * (0.6 + 0.4 * np.sin(2 * np.pi * 4 * (t[k] - a))) * edge
    return (bed + voice).astype(np.float32)


def _steady(seconds: float, swell: float = 0.0) -> np.ndarray:
    """Sonido constante que llena el plano (el mar, una cascada, el público): ruido grave, con `swell` de vaivén a 3 Hz
    (una ovación)."""
    rng = np.random.default_rng(11)
    t = np.arange(int(seconds * SR)) / SR
    x = sosfilt(butter(4, [200, 800], "bandpass", fs=SR, output="sos"), rng.standard_normal(len(t)))
    x *= 0.1 / np.sqrt(np.mean(x ** 2))
    return (x * (1 - swell + swell * np.abs(np.sin(2 * np.pi * 3 * t)))).astype(np.float32)


def make_duck_project(tmp_path, audio: np.ndarray, natural_audio: float = 0.8):
    """Foto, clip con `audio` desde CLIP_AT y otra foto hasta los 12 s; la música, un tono de TONE Hz."""
    secs = len(audio) / SR
    d = tmp_path / "src"
    d.mkdir()
    sf.write(d / "voice.wav", audio, SR)
    ff("-f", "lavfi", "-i", f"testsrc2=size=1280x720:rate=30:duration={secs:g}", "-i", d / "voice.wav",
       "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-shortest", d / "clip.mp4")
    t = np.arange(14 * SR) / SR
    sf.write(d / "song.wav", (0.2 * np.sin(2 * np.pi * TONE * t)).astype(np.float32), SR)
    ff("-f", "lavfi", "-i", "color=c=gray:size=1600x1200:duration=1", "-frames:v", "1", d / "p.jpg")
    assets = [Asset(uuid="p", kind="photo", filename="p.jpg", created=T0, width=1600, height=1200,
                    original=str(d / "p.jpg")),
              Asset(uuid="c", kind="video", filename="clip.mp4", created=T0, width=1280, height=720, duration=secs,
                    original=str(d / "clip.mp4"))]
    music = MusicCandidate(id="m", title="t", url="u", reason="r", path=str(d / "song.wav"), status="chosen")
    still = {"type": "none"}
    tl = Timeline(fps=30, duration=12.0, music_id="m", music_offset=0.0, items=[
        TimelineItem(uuid="p", kind="photo", t_in=0, t_out=CLIP_AT, motion=still),
        TimelineItem(uuid="c", kind="video", t_in=CLIP_AT, t_out=CLIP_AT + secs, src_in=0.0, src_out=secs,
                     motion=still, natural_audio=natural_audio),
        TimelineItem(uuid="p", kind="photo", t_in=CLIP_AT + secs, t_out=12.0, motion=still),
    ])
    return make_project("duck").model_copy(update={"assets": assets, "music": [music], "timeline": tl})


@pytest.fixture
def duck_project(tmp_path, tmp_tm_home):
    return make_duck_project(tmp_path, _clip_audio(8.0))


def prepared_music_db(project):
    """La música que recibe el render (ya bajada; el render no la toca), medida como en el vídeo."""
    props = prepare(project, "draft")
    return music_db(props.parent / json.loads(props.read_text())["audio"])


def music_db(path) -> tuple[np.ndarray, np.ndarray]:
    """Nivel de la música (el tono) cada 10 ms en el audio de `path`, en dB respecto a su nivel sin bajar (el primer
    plano, una foto sin sonido). Ventana de Hann de 20 ms centrada en cada instante."""
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-vn", "-ac", "1", "-ar", str(SR), "-f", "f32le",
                          "-"], capture_output=True, check=True).stdout
    x = np.frombuffer(raw, np.float32)
    n, hop = int(0.02 * SR), int(0.01 * SR)
    win = np.hanning(n)
    probe = win * np.exp(-2j * np.pi * TONE * np.arange(n) / SR)
    starts = np.arange(0, len(x) - n, hop)
    amp = np.array([abs(np.dot(x[s:s + n], probe)) for s in starts])
    t = (starts + n / 2) / SR
    db = 20 * np.log10(amp + 1e-12)
    return t, db - np.median(db[(t > 0.3) & (t < CLIP_AT - 0.7)])


def _crossing(t, db, level, after):
    k = np.argmax((t > after) & (db < level))
    return t[k]


@HOW
def test_music_ducks_only_while_the_clip_sounds(duck_project, how):
    if how == "mix":
        t, db = prepared_music_db(duck_project)
    else:
        save(duck_project)
        t, db = music_db(run(duck_project, "draft"))
    want = np.array([designed(x) for x in t])

    def level(a, b):
        return float(np.median(db[(t >= a) & (t < b)]))

    # suena el clip (su fondo), pero nadie habla aún: la música sigue entera
    assert level(CLIP_AT + 0.05, CLIP_AT + 0.4) == pytest.approx(0, abs=0.5)
    # mientras hablan, y en la pausa corta entre frases (más corta que HOLD), baja DEPTH
    assert level(CLIP_AT + 1.05, CLIP_AT + 1.95) == pytest.approx(DEPTH, abs=1)
    assert level(CLIP_AT + 2.05, CLIP_AT + 2.35) == pytest.approx(DEPTH, abs=1)
    # en el silencio largo vuelve entera, y tras la última ráfaga y el final del clip también
    assert level(CLIP_AT + 3.2 + FADE + 0.05, CLIP_AT + 6.2 - FADE - 0.05) == pytest.approx(0, abs=0.5)
    assert level(CLIP_AT + 7.0 + FADE + 0.05, 11.4) == pytest.approx(0, abs=0.5)
    # las transiciones duran lo diseñado: del 10 % al 90 % de la bajada y de la subida
    lo, hi = 0.1 * DEPTH, 0.9 * DEPTH
    for s, e in DUCKED:
        def down(c):
            return _crossing(t, c, hi, s - FADE - 0.1) - _crossing(t, c, lo, s - FADE - 0.1)

        def up(c):
            return _crossing(t, -c, -lo, e) - _crossing(t, -c, -hi, e)

        assert down(db) == pytest.approx(down(want), abs=0.04)
        assert up(db) == pytest.approx(up(want), abs=0.04)
        assert _crossing(t, db, lo, s - FADE - 0.1) == pytest.approx(_crossing(t, want, lo, s - FADE - 0.1), abs=0.04)
    # y la curva medida sigue a la diseñada en todo el montaje, sin saltos
    keep = (t > 0.3) & (t < 11.4)  # el último medio segundo es el fundido final de la canción
    assert float(np.max(np.abs(db[keep] - want[keep]))) < 1.0


@pytest.mark.parametrize("seconds,swell", [(4.0, 0.0), (1.5, 0.5)], ids=["mar-constante", "ovacion-de-borde-a-borde"])
def test_steady_sound_ducks_the_whole_time_it_is_heard(tmp_path, tmp_tm_home, seconds, swell):
    """Un sonido que llena el plano no sobresale de su propio fondo, pero se oye: la música baja todo el plano."""
    t, db = prepared_music_db(make_duck_project(tmp_path, _steady(seconds, swell)))

    def level(a, b):
        return float(np.median(db[(t >= a) & (t < b)]))

    assert level(CLIP_AT + 0.05, CLIP_AT + seconds - 0.05) == pytest.approx(DEPTH, abs=1)
    assert level(CLIP_AT + seconds + FADE + 0.05, 11.4) == pytest.approx(0, abs=0.5)


def test_a_quiet_natural_audio_still_ducks_while_the_clip_sounds(tmp_path, tmp_tm_home):
    """El volumen del clip en la mezcla no decide si suena: con 0,1 la música baja igual que con 0,8."""
    t, db = prepared_music_db(make_duck_project(tmp_path, _clip_audio(8.0), natural_audio=0.1))
    want = np.array([designed(x) for x in t])
    keep = (t > 0.3) & (t < 11.4)
    assert float(np.max(np.abs(db[keep] - want[keep]))) < 1.0


def test_without_natural_audio_the_music_is_left_alone(duck_project):
    tl = duck_project.timeline
    items = [it.model_copy(update={"natural_audio": 0.0}) for it in tl.items]
    p = duck_project.model_copy(update={"timeline": tl.model_copy(update={"items": items})})
    props = json.loads(prepare(p, "draft").read_text())
    assert props["audio"] == "music_0.00_12.00_0.50.m4a"  # el mismo archivo de siempre
