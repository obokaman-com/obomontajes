"""El sonido real de un clip entra y sale con un fundido corto, cruzado con la música, medido en las dos bandas.

Material sintético: el clip suena como un tono fijo de 500 Hz que llena el plano y la música es el tono de 3 kHz de
test_duck. Cada 10 ms se lee el nivel de cada banda: el del clip tiene que seguir el fundido de igual potencia
(`afade` `qsin`, como Final Cut «Apply Fades», medio segundo) en sus dos bordes, y la bajada y la subida de la música
caer encima de esos fundidos (un fundido cruzado), no antes ni después del plano."""
import json
import subprocess
from math import cos, pi, sin

import numpy as np
import pytest

from test_duck import CLIP_AT, DEPTH, SR, TONE, make_duck_project
from tm.prep import CLIP_FADE_S, DUCK_FADE_S
from tm.render import prepare, read_status, run, sounding
from tm.project import save

CLIP_TONE = 500.0
SECS = 4.0  # el plano con sonido, de CLIP_AT a CLIP_AT + SECS
F = CLIP_FADE_S
# lo que prepara tm (rápido) o el vídeo de verdad, con cada motor (pasada lenta)
HOW = pytest.mark.parametrize("how", ["mix", pytest.param("nativo", marks=pytest.mark.slow),
                                      pytest.param("remotion", marks=pytest.mark.slow)])


def _tone(seconds: float) -> np.ndarray:
    t = np.arange(int(seconds * SR)) / SR
    return (0.1 * np.sin(2 * np.pi * CLIP_TONE * t)).astype(np.float32)


def band_db(path, freq: float) -> tuple[np.ndarray, np.ndarray]:
    """Nivel (dB, sin referir) de la banda de `freq` en el audio de `path`, cada 10 ms: ventana de Hann de 20 ms."""
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-vn", "-ac", "1", "-ar", str(SR), "-f", "f32le",
                          "-"], capture_output=True, check=True).stdout
    x = np.frombuffer(raw, np.float32)
    n, hop = int(0.02 * SR), int(0.01 * SR)
    probe = np.hanning(n) * np.exp(-2j * np.pi * freq * np.arange(n) / SR)
    starts = np.arange(0, len(x) - n, hop)
    amp = np.array([abs(np.dot(x[s:s + n], probe)) for s in starts])
    return (starts + n / 2) / SR, 20 * np.log10(amp + 1e-12)


def clip_gain(t: float) -> float:
    """El fundido del clip (amplitud, de 0 a 1) en el segundo `t` desde que empieza el plano: un cuarto de seno."""
    if t <= 0 or t >= SECS:
        return 0.0
    return sin(pi / 2 * min(1.0, min(t, SECS - t) / F))


def music_designed(t: float) -> float:
    """dB de la música en el segundo `t` del montaje: baja en coseno (`DUCK_FADE_S`) hasta que el clip ha entrado del
    todo y empieza a subir cuando el clip empieza a irse."""
    a, b = CLIP_AT + F, CLIP_AT + SECS - F
    if a - DUCK_FADE_S <= t < a:
        return DEPTH * (1 - cos(pi * (t - (a - DUCK_FADE_S)) / DUCK_FADE_S)) / 2
    if a <= t <= b:
        return DEPTH
    if b < t < b + DUCK_FADE_S:
        return DEPTH * (1 + cos(pi * (t - b) / DUCK_FADE_S)) / 2
    return 0.0


@pytest.fixture
def fade_project(tmp_path, tmp_tm_home):
    return make_duck_project(tmp_path, _tone(SECS))


def _heard(project, how, monkeypatch):
    """(audio del clip, música, segundo del montaje en que empieza el primero): lo que prepara tm, o el vídeo
    renderizado con el motor `how` (los dos sonidos, en él)."""
    if how != "mix":
        monkeypatch.setenv("TM_ENGINE", how)
        save(project)
        out = run(project, "draft")
        assert read_status(project.slug, "draft")["engine"] == how  # sin caer en el otro
        return out, out, 0.0
    props_path = prepare(project, "draft")
    props = json.loads(props_path.read_text())
    clip = next(it for it in props["items"] if sounding(it))
    return props_path.parent / sounding(clip), props_path.parent / props["audio"], CLIP_AT


@HOW
def test_the_clip_sound_fades_in_and_out_with_equal_power(fade_project, how, monkeypatch):
    clip_file, _, shift = _heard(fade_project, how, monkeypatch)
    t, db = band_db(clip_file, CLIP_TONE)
    t = t + shift - CLIP_AT  # segundos desde que empieza el plano
    full = float(np.median(db[(t > F + 0.3) & (t < SECS - F - 0.3)]))
    want = np.array([20 * np.log10(max(clip_gain(x), 1e-6)) for x in t])
    # en todo el plano, desde que el fundido pasa de −20 dB, el nivel medido sigue al teórico, sin escalón
    heard = (t > 0.02) & (t < SECS - 0.02) & (want > -20)
    assert float(np.max(np.abs((db - full)[heard] - want[heard]))) < 1.0
    # el primer y el último fotograma casi no suenan: no entra ni se va de golpe
    assert float(np.max(db[(t > 0.005) & (t < 0.02)])) - full < -20
    assert float(np.max(db[(t > SECS - 0.02) & (t < SECS - 0.005)])) - full < -20


@HOW
def test_the_music_crosses_with_the_clip_fades(fade_project, how, monkeypatch):
    _, music_file, _ = _heard(fade_project, how, monkeypatch)
    t, db = band_db(music_file, TONE)
    db = db - float(np.median(db[(t > 0.3) & (t < CLIP_AT - 0.7)]))
    want = np.array([music_designed(x) for x in t])
    keep = (t > 0.3) & (t < 11.4)  # el último medio segundo es el fundido final de la canción
    assert float(np.max(np.abs(db[keep] - want[keep]))) < 1.0
    # antes del plano la música sigue entera: no deja un hueco antes de que entre el clip, ni después de irse
    assert float(np.median(db[(t > CLIP_AT - 0.4) & (t < CLIP_AT - 0.05)])) == pytest.approx(0, abs=0.5)
    assert float(np.median(db[(t > CLIP_AT + SECS + 0.05) & (t < CLIP_AT + SECS + 0.4)])) == pytest.approx(0, abs=0.5)


def test_the_fades_dont_turn_a_short_clips_ambience_into_sound(tmp_path, tmp_tm_home):
    """Los bordes fundidos son lo más bajo del clip: en un plano corto no deben bajar el fondo con el que se decide qué
    sobresale. Un clip de 2,4 s con voz de 1,0 a 2,0 s: la música baja por la voz, no por el ambiente del principio."""
    from test_duck import _clip_audio, prepared_music_db

    t, db = prepared_music_db(make_duck_project(tmp_path, _clip_audio(2.4)))
    assert float(np.median(db[(t > CLIP_AT + 0.05) & (t < CLIP_AT + 0.45)])) == pytest.approx(0, abs=0.5)
    assert float(np.median(db[(t > CLIP_AT + 1.05) & (t < CLIP_AT + 1.85)])) == pytest.approx(DEPTH, abs=1)
