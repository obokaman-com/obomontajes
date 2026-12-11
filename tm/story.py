"""Guion de cada vídeo: hojas con un fotograma por segundo y transcripción local del audio.

El director (Claude) mira las hojas, lee la transcripción y escribe el guion de cada vídeo con `set_story`:
qué pasa en cada tramo, cuál es el momento estrella (`star`) y qué hay que evitar (`avoid`, p. ej. el piloto en cuadro).
"""
import re
import subprocess
from pathlib import Path

from tm.project import Asset, Project
from tm.sheets import contact_sheet

# Frases que Whisper se inventa sobre ruido (hélices, viento) o silencio.
HALLUCINATIONS = {"thank you", "thank you very much", "thanks for watching", "gracias", "muchas gracias",
                  "subtítulos realizados por la comunidad de amara.org", "you", "bye"}
WHISPER_MODEL = "mlx-community/whisper-large-v3-turbo"


def _norm(text: str) -> str:
    return re.sub(r"[^\wáéíóúüñ ]", "", text.lower()).strip()


def clean_transcript(segments: list[dict]) -> list[dict]:
    """Quita las alucinaciones típicas de Whisper y los tramos donde él mismo duda que haya voz."""
    out = []
    for s in segments:
        if s.get("no_speech", 0) > 0.6 or _norm(s["text"]) in HALLUCINATIONS or not _norm(s["text"]):
            continue
        out.append({"start": s["start"], "end": s["end"], "text": s["text"].strip()})
    return out


class CannotListen(Exception):
    """Un vídeo que no se puede escuchar; el mensaje ya está pensado para quien usa la app."""


def has_audio(path: Path) -> bool:
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a", "-show_entries", "stream=index",
                        "-of", "csv=p=0", str(path)], capture_output=True, text=True)
    if r.returncode != 0:
        detail = " ".join(r.stderr.split())[:100] or f"ffprobe terminó con {r.returncode}"
        raise CannotListen(f"no se pudo leer el vídeo ({detail})")
    return bool(r.stdout.strip())


def transcribe(path: Path) -> list[dict]:
    """Transcripción local (no sube nada): devuelve los segmentos ya filtrados."""
    if not has_audio(path):
        raise CannotListen("no tiene audio")
    import mlx_whisper

    r = mlx_whisper.transcribe(str(path), path_or_hf_repo=WHISPER_MODEL, condition_on_previous_text=False)
    return clean_transcript([{"start": round(x["start"], 1), "end": round(x["end"], 1), "text": x["text"],
                              "no_speech": x.get("no_speech_prob", 0)} for x in r["segments"]])


def story_sheets(asset: Asset, out_dir: Path, per_sheet: int = 36) -> list[Path]:
    """Hojas de guion: un fotograma por segundo (cada dos en vídeos de más de un minuto), con su segundo."""
    if not asset.original or not Path(asset.original).exists():
        raise FileNotFoundError(f"falta el original de {asset.filename}: descárgalo antes (tm fetch-videos)")
    step = 1 if (asset.duration or 0) <= 60 else 2
    fdir = out_dir / asset.uuid[:8]
    if not any(fdir.glob("f*.jpg")):
        fdir.mkdir(parents=True, exist_ok=True)
        # Un fotograma cada `step` s empezando por el primero: así un clip de medio segundo también tiene el suyo.
        pick = f"select='isnan(prev_selected_t)+gte(t-prev_selected_t\\,{step})'"
        subprocess.run(["ffmpeg", "-v", "error", "-i", asset.original, "-vf", f"{pick},scale=240:-2",
                        "-fps_mode", "vfr", str(fdir / "f%04d.jpg")], check=True)
    frames = sorted(fdir.glob("f*.jpg"))
    sheets = []
    for n in range(0, len(frames), per_sheet):
        sheet = out_dir / f"{asset.uuid[:8]}_{n // per_sheet}.jpg"
        if not sheet.exists():
            contact_sheet(frames[n:n + per_sheet], sheet, cols=6, cell=240,
                          label=lambda f: f"{(int(f.stem[1:]) - 1) * step}s")
        sheets.append(sheet)
    return sheets


def set_story(project: Project, notes: dict[str, list[dict] | str]) -> Project:
    """Guarda el guion de cada vídeo (lista de tramos) o la descripción de cada foto (texto).

    La clave es el uuid o su principio (los 8 primeros caracteres bastan)."""
    for key, beats in notes.items():
        matches = [a for a in project.assets if a.uuid.startswith(key)]
        if len(matches) != 1:
            raise ValueError(f"el guion «{key}» no corresponde a un único elemento del proyecto")
        if isinstance(beats, str):  # una foto: su descripción
            matches[0].description = beats
        else:
            matches[0].story = beats
    return project
