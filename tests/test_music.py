import subprocess

import numpy as np
import pytest
import soundfile as sf

from tm.music import FetchError, analyze, best_window, export_mp3, fetch, search

SR = 44100


def _click_track(path, seconds, bpm=120, jump_at=None):
    t = np.arange(int(seconds * SR)) / SR
    y = np.zeros_like(t)
    beat = 60 / bpm
    click = lambda f, n: np.sin(2 * np.pi * f * np.arange(n) / SR) * np.exp(-np.arange(n) / (SR * 0.02))
    for i, start in enumerate(np.arange(0, seconds, beat)):
        n = int(0.08 * SR)
        s = int(start * SR)
        seg = click(1500 if i % 4 == 0 else 900, min(n, len(y) - s))
        y[s:s + len(seg)] += seg * (1.0 if i % 4 == 0 else 0.55)
    # base sostenida para que haya "música" y una subida de energía clara
    pad = 0.08 * np.sin(2 * np.pi * 110 * t)
    if jump_at is not None:
        gain = np.where(t < jump_at, 0.35, 1.0)
        y, pad = y * gain, pad * gain * 3
    sf.write(path, np.stack([y + pad] * 2, axis=1) * 0.5, SR)
    return path


@pytest.fixture(scope="module")
def click_120(tmp_path_factory):
    return _click_track(tmp_path_factory.mktemp("m") / "click120.wav", 60, jump_at=32)


@pytest.fixture(scope="module")
def click_20s(tmp_path_factory):
    return _click_track(tmp_path_factory.mktemp("m") / "click20.wav", 20)


@pytest.fixture(scope="module")
def a120(click_120):
    return analyze(click_120)


def test_analyze_click_track(a120):
    assert a120.bpm == pytest.approx(120, abs=1)
    assert np.median(np.diff(a120.beats)) == pytest.approx(0.5, abs=0.02)
    assert np.median(np.diff(a120.downbeats)) == pytest.approx(2.0, abs=0.05)
    assert a120.duration == pytest.approx(60, abs=0.1) and a120.sections


def test_analysis_is_cached(click_120, a120):
    assert click_120.with_name(click_120.name + ".analysis.json").exists()
    assert analyze(click_120) == a120


def test_an_old_cached_analysis_gets_its_natural_end(click_120, a120):
    """Un análisis guardado antes de la versión 2 (sin `end`) se completa sin volver a analizar: el final natural del
    audio (la base de 110 Hz suena hasta el final, así que es el final del archivo) y la versión, también en el
    archivo."""
    from tm.music import ANALYSIS_VERSION

    cache = click_120.with_name(click_120.name + ".analysis.json")
    assert a120.end == pytest.approx(a120.duration, abs=0.05) and a120.version == ANALYSIS_VERSION == 2
    old = a120.model_copy(update={"end": None, "version": None, "bpm": 119.5})  # bpm: se ve que no reanaliza
    cache.write_text(old.model_dump_json(exclude_none=True))
    got = analyze(click_120)
    assert got.bpm == 119.5 and got.end == pytest.approx(a120.end, abs=0.02) and got.version == 2
    assert analyze(click_120) == got  # y queda guardado
    cache.write_text(a120.model_dump_json())


def test_best_window_starts_on_downbeat_and_ends_on_phrase(a120):
    s, e = best_window(a120, 30)
    assert min(abs(s - d) for d in a120.downbeats) < 0.03 and 27 <= e - s <= 33
    assert s < 32 < e  # contiene la subida de energía


def test_best_window_none_when_too_short(click_20s):
    assert best_window(analyze(click_20s), 30) is None


def test_search_filters_live_and_bad_durations(monkeypatch):
    entries = [
        {"id": "a", "title": "Song (Official Audio)", "channel": "X - Topic", "duration": 215, "live_status": "not_live"},
        {"id": "b", "title": "Song LIVE", "channel": "X", "duration": 300, "live_status": "was_live"},
        {"id": "c", "title": "Short", "channel": "X", "duration": 40, "live_status": None},
        {"id": "d", "title": "Mix 1h", "channel": "X", "duration": 3600, "live_status": None},
    ]
    monkeypatch.setattr("tm.music._ydl_search", lambda q, n: entries)
    assert [r["id"] for r in search("song")] == ["a"]


def test_fetch_failure_is_reported(monkeypatch, tmp_tm_home):
    def boom(url, outdir):
        raise Exception("Video unavailable")

    monkeypatch.setattr("tm.music._ydl_download", boom)
    with pytest.raises(FetchError) as e:
        fetch("https://youtu.be/xxxx")
    assert "unavailable" in e.value.reason


def test_export_mp3(click_20s, tmp_path):
    out = export_mp3(click_20s, tmp_path / "x.mp3")
    probe = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_name", "-of", "csv=p=0", out],
                           capture_output=True, text=True).stdout.strip()
    assert probe == "mp3"
