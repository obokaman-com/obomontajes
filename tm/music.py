"""Música: búsqueda y descarga en YouTube (yt-dlp), análisis de ritmo y estructura, y elección del tramo."""
import json
import subprocess
import tempfile
from pathlib import Path

import numpy as np

from tm import config
from tm.project import MusicAnalysis, Section

ENERGY_HZ = 10.0
MIN_S, MAX_S = 60, 12 * 60


class FetchError(Exception):
    def __init__(self, url: str, reason: str):
        self.url, self.reason = url, reason
        super().__init__(f"no se pudo descargar {url}: {reason}")


# --- YouTube -----------------------------------------------------------------

def _ydl_search(query: str, n: int) -> list[dict]:
    from yt_dlp import YoutubeDL

    with YoutubeDL({"quiet": True, "extract_flat": True, "skip_download": True}) as ydl:
        return ydl.extract_info(f"ytsearch{n}:{query}", download=False).get("entries") or []


def search(query: str, n: int = 5) -> list[dict]:
    out = []
    for e in _ydl_search(query, n):
        live = (e.get("live_status") or "") in ("is_live", "was_live", "is_upcoming")
        dur = e.get("duration") or 0
        if live or not (MIN_S <= dur <= MAX_S):
            continue
        out.append({"id": e["id"], "title": e.get("title"), "channel": e.get("channel") or e.get("uploader"),
                    "duration": dur, "url": e.get("url") or f"https://www.youtube.com/watch?v={e['id']}"})
    return out


def _ydl_download(url: str, outdir: Path) -> Path:
    from yt_dlp import YoutubeDL

    opts = {"quiet": True, "format": "bestaudio", "noplaylist": True,
            "outtmpl": str(outdir / "%(id)s.%(ext)s"), "overwrites": False}
    with YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=False)
        path = Path(ydl.prepare_filename(info))
        if not path.exists():
            ydl.download([url])
        return path


def fetch(url: str) -> Path:
    """Descarga el audio en su formato original (m4a/opus): YouTube no sirve MP3 y convertir pierde calidad."""
    outdir = config.music_dir()
    outdir.mkdir(parents=True, exist_ok=True)
    try:
        return _ydl_download(url, outdir)
    except Exception as e:  # yt-dlp lanza tipos variados; el motivo es lo que importa
        raise FetchError(url, str(e)) from e


def export_mp3(path: Path, out: Path) -> Path:
    out.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(path), "-codec:a", "libmp3lame", "-q:a", "2", str(out)],
                   check=True)
    return out


# --- Análisis ----------------------------------------------------------------

def _to_wav(path: Path, dest: Path) -> Path:
    """Beat This! no lee WebM/Opus: todo se analiza desde un WAV temporal."""
    wav = dest / "audio.wav"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(path), "-ac", "2", "-ar", "44100", str(wav)], check=True)
    return wav


def _beats(wav: Path) -> tuple[np.ndarray, np.ndarray]:
    import torch
    from beat_this.inference import File2Beats

    device = "mps" if torch.backends.mps.is_available() else "cpu"
    beats, downbeats = File2Beats(checkpoint_path="final0", device=device, dbn=False)(str(wav))
    return np.asarray(beats, float), np.asarray(downbeats, float)


def _plausible_downbeats(beats: np.ndarray, downbeats: np.ndarray, wav: Path) -> np.ndarray:
    """Si los compases no son verosímiles (casi uno por golpe), se deducen cada 4 golpes desde el acento más fuerte."""
    if len(beats) < 8:
        return downbeats
    beat = np.median(np.diff(beats))
    if len(downbeats) > 1 and np.median(np.diff(downbeats)) >= 1.5 * beat:
        return downbeats
    import librosa

    y, sr = librosa.load(str(wav), sr=22050, mono=True)
    onset = librosa.onset.onset_strength(y=y, sr=sr)
    times = librosa.times_like(onset, sr=sr)
    strength = np.interp(beats, times, onset)
    phase = int(np.argmax([strength[k::4].mean() for k in range(4)]))
    return beats[phase::4]


def _sections_allin1(wav: Path, workdir: Path) -> list[Section]:
    import allin1_mlx

    r = allin1_mlx.analyze(str(wav), out_dir=str(workdir / "aio"))
    r = r[0] if isinstance(r, list) else r
    return [Section(start=float(s.start), end=float(s.end), label=str(s.label)) for s in r.segments]


def _sections_fallback(downbeats: np.ndarray, duration: float) -> list[Section]:
    """Si All-In-One falla: frases de 8 compases."""
    edges = list(downbeats[::8]) or [0.0]
    edges = [0.0] + [e for e in edges if e > 0] + [duration]
    return [Section(start=a, end=b, label="phrase") for a, b in zip(edges, edges[1:]) if b > a]


def _energy(wav: Path) -> tuple[np.ndarray, float]:
    import librosa

    y, sr = librosa.load(str(wav), sr=22050, mono=True)
    rms = librosa.feature.rms(y=y, frame_length=4096, hop_length=int(sr / ENERGY_HZ))[0]
    rms = rms / (rms.max() or 1.0)
    return rms, len(y) / sr


# El final natural de una canción: su último acorde sigue sonando después del último golpe (el de «The Avengers», del
# 115,9 al ~120 s, y después 7 s de silencio en el archivo). Como detectan el silencio los editores de audio (Audacity,
# «Truncate Silence»: por debajo de un umbral durante al menos 0,5 s; ffmpeg `silencedetect`, −60 dB durante 2 s), el
# final es el primer punto después del último golpe desde el que el RMS se queda TAIL_DB por debajo de lo fuerte de la
# canción (su percentil 95) durante TAIL_HOLD_S. −40 dB: la cola ya no se oye debajo de nada, y cortar ahí no se nota.
TAIL_DB = 40.0
TAIL_HOLD_S = 0.5
TAIL_HOP_S = 0.01  # del audio, cada 10 ms (sobre 2048 muestras a 22050 Hz, 93 ms)
ANALYSIS_VERSION = 2  # 2: con `end` (el final natural); una caché sin él se completa al leerla


def _tail(db: np.ndarray, hz: float, last_beat: float, duration: float) -> float:
    """El final natural sobre una curva de RMS en dB (`hz` valores por segundo, centrados): ver TAIL_DB."""
    ok = db[np.isfinite(db)]
    if not len(ok):
        return duration
    quiet = db < float(np.percentile(ok, 95)) - TAIL_DB
    need = max(1, int(round(TAIL_HOLD_S * hz)))
    i0 = max(0, int(np.ceil(last_beat * hz)))
    for i in range(i0, len(db)):
        if quiet[i:i + need].all():  # también si el archivo acaba antes, en silencio
            return round(float(min(duration, max(last_beat, i / hz))), 3)
    return duration


def tail_end(y: np.ndarray, sr: int, last_beat: float) -> float:
    """El final natural medido en el audio (mono): RMS cada 10 ms."""
    import librosa

    hop = max(1, int(round(TAIL_HOP_S * sr)))
    rms = librosa.feature.rms(y=y, frame_length=2048, hop_length=hop)[0]
    with np.errstate(divide="ignore"):
        db = 20 * np.log10(rms)
    return _tail(db, sr / hop, last_beat, len(y) / sr)


def natural_end(a: MusicAnalysis) -> float:
    """Hasta dónde suena la canción (s): `end` del análisis o, en uno de antes, el mismo criterio sobre su `energy`
    (RMS cada 0,1 s)."""
    if a.end is not None:
        return a.end
    last = a.beats[-1] if a.beats else 0.0
    if len(a.energy) / a.energy_hz < last + TAIL_HOLD_S:  # sin energía después del último golpe: no se sabe de cola
        beat = float(np.median(np.diff(a.beats))) if len(a.beats) > 1 else 0.5
        return a.duration if a.duration - last <= beat + 1e-6 else last
    with np.errstate(divide="ignore"):
        db = 20 * np.log10(np.asarray(a.energy, float))
    return _tail(db, a.energy_hz, last, a.duration)


def _end_of(wav: Path, beats) -> float:
    import librosa

    y, sr = librosa.load(str(wav), sr=22050, mono=True)
    return tail_end(y, sr, float(beats[-1]) if len(beats) else 0.0)


def analyze(path: Path) -> MusicAnalysis:
    path = Path(path)
    cache = path.with_name(path.name + ".analysis.json")
    if cache.exists():
        a = MusicAnalysis.model_validate_json(cache.read_text())
        if a.end is None:  # de antes de ANALYSIS_VERSION 2: solo falta su final natural
            with tempfile.TemporaryDirectory() as tmp:
                a.end = _end_of(_to_wav(path, Path(tmp)), a.beats)
            a.version = ANALYSIS_VERSION
            cache.write_text(a.model_dump_json())
        return a
    with tempfile.TemporaryDirectory() as tmp:
        wav = _to_wav(path, Path(tmp))
        beats, downbeats = _beats(wav)
        downbeats = _plausible_downbeats(beats, downbeats, wav)
        energy, duration = _energy(wav)
        end = _end_of(wav, beats)
        try:
            sections = _sections_allin1(wav, Path(tmp))
        except Exception:
            sections = _sections_fallback(downbeats, duration)
    bpm = float(60 / np.median(np.diff(beats))) if len(beats) > 1 else 0.0
    a = MusicAnalysis(bpm=bpm, beats=beats.tolist(), downbeats=downbeats.tolist(), sections=sections,
                      energy=energy.tolist(), energy_hz=ENERGY_HZ, duration=duration, end=end,
                      version=ANALYSIS_VERSION)
    cache.write_text(a.model_dump_json())
    return a


# --- Tramo -------------------------------------------------------------------

def _energy_at(a: MusicAnalysis, s: float, e: float) -> np.ndarray:
    en = np.asarray(a.energy)
    return en[int(s * a.energy_hz):max(int(s * a.energy_hz) + 1, int(e * a.energy_hz))]


def best_window(a: MusicAnalysis, target_s: float, tolerance_s: float = 3) -> tuple[float, float] | None:
    """Tramo que empieza en compás, acaba en final de sección o de frase (4 compases) y dura target ± tolerancia.

    Prefiere el que contiene la mayor subida de energía y llega al pico en su parte final.
    """
    downs = list(a.downbeats)
    ends = sorted({round(s.end, 3) for s in a.sections} | {round(a.duration, 3)})
    best, best_score = None, -np.inf
    for i, s in enumerate(downs):
        phrase_ends = [downs[j] for j in range(i + 4, len(downs), 4)]
        for e in phrase_ends + ends:
            if not (target_s - tolerance_s <= e - s <= target_s + tolerance_s) or e > a.duration + 0.01:
                continue
            en = _energy_at(a, s, e)
            if len(en) < 4:
                continue
            head = en[: max(1, len(en) // 4)].mean()
            peak_pos = int(np.argmax(en)) / len(en)
            rise = float(en.max() - head)
            score = rise + 0.3 * float(en.mean()) + (0.2 if peak_pos >= 0.4 else 0.0) - 0.02 * abs(e - s - target_s)
            if score > best_score:
                best, best_score = (float(s), float(e)), score
    return best



# --- La lista para la app ------------------------------------------------------

ENV_POINTS = 300


def _envelope(c) -> list[float]:
    """300 valores de 0 a 1: la energía dentro del tramo, reducida por máximos y normalizada por su máximo."""
    an = c.analysis
    if not an or not an.energy or not c.window:
        return []
    hz = an.energy_hz or ENERGY_HZ
    lo = max(0, int(c.window[0] * hz))
    seg = an.energy[lo:max(lo, int(round(c.window[1] * hz)))]
    if not seg:
        return []
    n = len(seg)
    out = []
    for i in range(ENV_POINTS):
        a = min(n - 1, i * n // ENV_POINTS)
        b = max(a + 1, (i + 1) * n // ENV_POINTS)
        out.append(max(seg[a:b]))
    top = max(out)
    return [round(max(0.0, v) / top, 3) if top > 0 else 0.0 for v in out]


def _images(p, count: int) -> list[str | None]:
    """Una vista previa distinta por canción: primero los «sí o sí», luego el resto de la despensa, luego lo sin decidir."""
    with_preview = [a for a in p.assets if a.previews]
    order = [a for a in with_preview if a.sure]
    order += [a for a in with_preview if a.pantry is True and not a.sure]
    order += [a for a in with_preview if a.pantry is None and not a.sure]  # lo que se dejó fuera nunca sale
    imgs = [a.previews[0] for a in order[:count]]
    return imgs + [None] * (count - len(imgs))


def listing(p) -> dict:
    songs = [m for m in p.music if m.window]
    images = _images(p, len(songs))
    chosen = next((m.id for m in p.music if m.status == "chosen"), None)
    return {"chosen": chosen, "favorite": songs[0].id if songs else None, "items": [
        {"id": m.id, "title": m.title, "reason": m.reason, "status": m.status,
         "bpm": m.analysis.bpm if m.analysis else None, "window": list(m.window),
         "window_s": round(m.window[1] - m.window[0], 3), "env": _envelope(m), "file": m.path,
         "duration": m.analysis.duration if m.analysis else None, "image": img}
        for m, img in zip(songs, images)]}
