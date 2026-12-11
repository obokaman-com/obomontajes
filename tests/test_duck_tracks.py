"""Con otros audios, cada tramo baja bajo el sonido real de los clips solo mientras suena, como la canción sola
(`test_duck.py`), medido en el audio del vídeo de verdad: un tema que sustituye a la canción, un efecto encima y la
canción bajo el efecto. Cada audio es un tono propio; se mide su banda cada 10 ms."""
import json
import subprocess

import numpy as np
import pytest
import soundfile as sf

from mixdown import mixdown
from test_duck import CLIP_AT, DEPTH, FADE, HOW, SR, _clip_audio, designed, make_duck_project
from tm.project import MusicCandidate, save
from tm.render import prepare, run


def _heard(p, how):
    """Lo que se oye: la mezcla de los audios que prepara tm, o el vídeo de verdad (Remotion, pasada lenta)."""
    if how == "mix":
        return mixdown(prepare(p, "draft"))
    save(p)
    return run(p, "draft")

MAIN_HZ, THEME_HZ, FX_HZ = 3000.0, 2000.0, 4500.0  # lejos de la voz (200–800 Hz)


def _tone(path, hz, seconds, amp=0.2):
    t = np.arange(int(seconds * SR)) / SR
    sf.write(path, (amp * np.sin(2 * np.pi * hz * t)).astype(np.float32), SR)


def _piece(id, kind, track, t_in, t_out, src_in, fade_in=0.0, fade_out=0.0):
    return {"id": id, "kind": kind, "track": track, "span": [round(t_in, 4), round(t_out, 4)], "t_in": t_in,
            "t_out": t_out, "src_in": src_in, "fade_in": fade_in, "fade_out": fade_out, "gain": 0.0}


def _with_mix(tmp_path, pieces, extra):
    """El montaje de `test_duck` (el clip con voz de 2 a 10 s) con `pieces` sonando en vez de la canción sola."""
    p = make_duck_project(tmp_path, _clip_audio(8.0))
    d = tmp_path / "src"
    for mid, hz in extra:
        _tone(d / f"{mid}.wav", hz, 14)
        p.music.append(MusicCandidate(id=mid, title=mid, url="u", reason="r", path=str(d / f"{mid}.wav"),
                                      status="proposed"))
    tl = p.timeline.model_copy(update={"mix": {"pieces": pieces, "end": "fade"}})
    return p.model_copy(update={"timeline": tl})


def _db(path, hz, ref):
    """Nivel de `hz` cada 10 ms en el audio de `path`, en dB respecto a su mediana en `ref` (a, b)."""
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-vn", "-ac", "1", "-ar", str(SR), "-f", "f32le",
                          "-"], capture_output=True, check=True).stdout
    x = np.frombuffer(raw, np.float32)
    n, hop = int(0.02 * SR), int(0.01 * SR)
    probe = np.hanning(n) * np.exp(-2j * np.pi * hz * np.arange(n) / SR)
    starts = np.arange(0, len(x) - n, hop)
    t = (starts + n / 2) / SR
    db = 20 * np.log10(np.array([abs(np.dot(x[s:s + n], probe)) for s in starts]) + 1e-12)
    return t, db - np.median(db[(t > ref[0]) & (t < ref[1])])


def _level(t, db, a, b):
    return float(np.median(db[(t >= a) & (t < b)]))


@HOW
def test_a_replacing_theme_ducks_only_while_the_clip_sounds(tmp_path, tmp_tm_home, how):
    """La canción hasta el 0,5 y desde ahí otro tema: el tema baja bajo la voz del clip como bajaría la canción, y
    Remotion no lo vuelve a bajar (solo le pone su ganancia)."""
    p = _with_mix(tmp_path, [_piece("m", "song", None, 0.0, 0.505, 0.0, fade_out=0.01),
                             _piece("x", "replace", 0, 0.495, 12.0, 0.495, fade_in=0.01)], [("x", THEME_HZ)])
    t, db = _db(_heard(p, how), THEME_HZ, (0.7, 1.3))
    want = np.array([designed(x) for x in t])
    assert _level(t, db, CLIP_AT + 1.05, CLIP_AT + 1.95) == pytest.approx(DEPTH, abs=1)
    assert _level(t, db, CLIP_AT + 3.2 + FADE + 0.05, CLIP_AT + 6.2 - FADE - 0.05) == pytest.approx(0, abs=0.5)
    keep = (t > 0.7) & (t < 11.4)
    assert float(np.max(np.abs(db[keep] - want[keep]))) < 1.0


@HOW
def test_an_effect_over_the_song_ducks_under_the_clip_and_the_song_under_both(tmp_path, tmp_tm_home, how):
    """Un efecto encima de 4 a 9 s, dentro del clip: baja bajo la voz como la canción; la canción baja bajo el efecto
    y bajo la voz (la misma curva, a −12 dB mientras suene cualquiera de los dos)."""
    p = _with_mix(tmp_path, [_piece("m", "song", None, 0.0, 12.0, 0.0),
                             _piece("fx", "over", 0, 4.0, 9.0, 0.0, fade_in=0.01, fade_out=0.01)], [("fx", FX_HZ)])
    out = _heard(p, how)
    t, fx = _db(out, FX_HZ, (6.0, 7.5))  # el efecto, sin voz encima entre 5,7 y 7,7
    want = np.array([designed(x) for x in t])
    keep = (t > 4.05) & (t < 8.95)
    assert _level(t, fx, 4.1, 5.1) == pytest.approx(DEPTH, abs=1)
    assert float(np.max(np.abs(fx[keep] - want[keep]))) < 1.0
    t, song = _db(out, MAIN_HZ, (0.3, 1.3))
    assert _level(t, song, CLIP_AT + 1.05, 8.95) == pytest.approx(DEPTH, abs=1)  # la voz y luego el efecto
    assert float(np.max(song[(t > 3.05) & (t < 8.95)])) < DEPTH + 1  # sin subir entre medias
    assert _level(t, song, 10.1, 11.4) == pytest.approx(0, abs=0.5)


def test_without_clip_sound_or_effects_the_track_files_are_the_same(tmp_path, tmp_tm_home):
    """Sin sonido real ni «over», cada tramo es el WAV de siempre: el mismo nombre, sin curva."""
    p = _with_mix(tmp_path, [_piece("m", "song", None, 0.0, 0.505, 0.0, fade_out=0.01),
                             _piece("x", "replace", 0, 0.495, 12.0, 0.495, fade_in=0.01)], [("x", THEME_HZ)])
    items = [it.model_copy(update={"natural_audio": 0.0}) for it in p.timeline.items]
    p = p.model_copy(update={"timeline": p.timeline.model_copy(update={"items": items})})
    tracks = json.loads(prepare(p, "draft").read_text())["tracks"]
    assert [x["file"].rsplit("_", 1)[0] for x in tracks] == ["track_song", "track_replace"]  # sin «_d…»
    assert [x["gain"] for x in tracks] == [1, 1]
