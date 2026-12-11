"""Render: prepara intermedios y props, y llama a Remotion. Borrador y final usan el mismo montaje."""
import codecs
import collections
import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Callable, Literal

import numpy as np

from tm import config
from tm.errors import Refused
from tm.focus import face_center, focus_point, frame_on, image_size, plan, subject
from tm.prep import (CLIP_FADE_S, DUCK_STEP_S, PHOTO_MARGIN, clip_fade, duck_curve, ducked_music, ducked_wav,
                     grade_filter, intermediate, sound_levels, sound_spans, upright_hdr)
from tm.project import Project, load, locked, now_at, parse_at, update
from tm.speed import EASE_S, screen_seconds, source_end

Quality = Literal["draft", "final"]
RENDER_DIR = config.REPO / "render"
PAIR_GAP = 8  # px entre las dos verticales, a 1080p
# Duración de cada transición suave, en fotogramas a 30 fps. El plano saliente sigue debajo ese tiempo.
TRANSITION_FRAMES = {"crossfade": 10, "whip": 8, "dip": 12, "cut": 0}


def _size(project: Project, quality: Quality) -> tuple[int, int]:
    """Ancho y alto del vídeo: 16:9 o, en un montaje vertical, 9:16 (1080×1920, como pide Instagram)."""
    w, h = (960, 540) if quality == "draft" else (3840, 2160) if project.resolution == "4k" else (1920, 1080)
    return (h, w) if project.format == "vertical" else (w, h)


def pair_gap(w: int, h: int) -> int:
    """La raya entre las dos mitades de un par: `PAIR_GAP` a 1080p, a escala del lado largo del vídeo."""
    return round(PAIR_GAP * max(w, h) / 1920)


def style_for(project: Project) -> dict:
    name = project.edit.style if project.edit else "epic-trailer"
    return json.loads((RENDER_DIR / "styles" / f"{name}.json").read_text())


def ensure_originals(project: Project, uuids: list[str]) -> set[str]:
    """Exporta lo que falta. Una foto editada en Fotos se dibuja editada, y un vídeo editado sin cambiar sus tiempos
    también (`photos_source.same_timing`): si lo exportado es el original o una edición anterior
    (`photos_source.edited_dir` lleva la marca de la edición), se vuelve a exportar; si se deshizo la edición, vuelve
    el original. De un vídeo que cambia de archivo se rehacen su copia ligera y sus miniaturas. Devuelve los uuids que
    cambian de archivo."""
    import tm.photos_source as ps

    kinds = {a.uuid: a.kind for a in project.assets if a.uuid in uuids}
    edits = ps.edit_stamps([u for u, k in kinds.items() if k in ("photo", "video")])
    timing = ps.same_timing([u for u in edits if kinds[u] == "video"])
    edits = {u: s for u, s in edits.items() if kinds[u] == "photo" or u in timing}

    def current(a) -> bool:
        if not (a.original and Path(a.original).exists()):
            return False
        if a.kind not in ("photo", "video"):
            return True
        folder = Path(a.original).parent.name
        return folder == f"edited-{edits[a.uuid]}" if a.uuid in edits else not folder.startswith("edited-")

    missing = [a.uuid for a in project.assets if a.uuid in uuids and not current(a)]
    if not missing:
        return set()
    from tm.collection import reuse_originals

    reused = reuse_originals(project, missing, current)
    rest = [u for u in missing if u not in reused]
    got = ps.export_originals(rest, config.material_dir(project.slug)) if rest else {}
    for a in project.assets:
        if a.uuid in got:
            a.original = str(got[a.uuid])
    changed = reused | set(got)
    _refresh_video_copies(project, [a for a in project.assets if a.uuid in changed and a.kind == "video"])
    return changed


def _refresh_video_copies(project: Project, videos) -> None:
    """Un vídeo con otro archivo (su versión editada en Fotos, o el original otra vez): su copia ligera
    (`cache/proxy`, la que miran el storyboard y `tm look`) se rehace con él, sus miniaturas del storyboard se borran
    (se rehacen al pedirlas) y sus fotogramas por segundo son los del archivo nuevo."""
    from tm.prep import clip_fps, to_sdr_proxy

    cache = config.project_dir(project.slug) / "cache"
    for a in videos:
        for old in (cache / "board").glob(f"{a.uuid}_*.jpg"):
            old.unlink(missing_ok=True)
        proxy = cache / "proxy" / f"{a.uuid}.mp4"
        if proxy.exists():
            proxy.unlink()
            to_sdr_proxy(Path(a.original), proxy)
        a.fps = clip_fps(Path(a.original)) or a.fps


def _hold(it, src_out: float, slot_s: float, fps: int) -> float:
    """Segundos de último fotograma quieto que necesita un clip que no llena su plano (el montaje frena un vídeo
    corto solo hasta cierto punto; ver timeline._fit_clip). 0 si lo llena. Lleva un fotograma de margen."""
    missing = slot_s - screen_seconds(it.src_in, src_out, it.speed, it.ramp)
    return round(missing + 1 / fps, 3) if missing > 1 / fps else 0.0


def _pair_clips(it, assets) -> list[tuple[int, object]]:
    """Los lados de vídeo de un par (0, izquierda; 1, derecha), cada uno como un plano de vídeo suelto (con su tramo,
    su velocidad, su límite y su encuadre): pasan por lo mismo que uno."""
    out = []
    if assets[it.uuid].kind == "video":
        out.append((0, it))
    if assets[it.pair_uuid].kind == "video" and getattr(it, "pair_src_in", None) is not None:
        out.append((1, it.model_copy(update={
            "uuid": it.pair_uuid, "src_in": it.pair_src_in, "src_out": getattr(it, "pair_src_out", None),
            "speed": getattr(it, "pair_speed", 1.0), "ramp": None, "src_limit": getattr(it, "pair_src_limit", None),
            "frame": getattr(it, "pair_frame", None)})))
    return out


@dataclass
class Media:
    """Material que necesita un plano (o una mitad de un par), con todo ya decidido: tramo del clip (con el extra que
    sigue debajo de la transición), velocidad, encuadre y segundos de último fotograma quieto."""
    uuid: str
    kind: str  # "photo" | "video"
    size: tuple[int, int]
    src_in: float | None = None
    src_out: float | None = None
    speed: float = 1.0
    ramp: dict | None = None
    frame: list[float] | None = None
    hold: float = 0.0
    half: bool = False  # una mitad de un par: recortada hacia las caras, como siempre
    plays: float | None = None  # segundos que suena en el montaje (el plano y lo que sigue bajo la transición)


def montage_props(project: Project, quality: Quality, media: Callable[[Media], dict], audio: str | None) -> dict:
    """Props de `Montage` (render/src/types.ts) sin tocar ningún archivo: qué plano va cuándo, cuánto sigue debajo de
    la transición siguiente y con qué material. `media` da el material de cada plano: `file` y, en fotos, `look` (lo
    que ha visto Vision, `tm.focus.detect`, o None) y `size` (ancho y alto del archivo que se dibuja; sin él, los del
    elemento); lo demás que devuelva se añade al plano tal cual. Una foto suelta
    lleva en `motion` su encuadre inicial y final (`tm.focus.plan`), la proporción y si llena el cuadro o va entera."""
    tl = project.timeline
    if tl is None:
        raise ValueError("el proyecto no tiene línea de tiempo: ejecuta antes `tm timeline`")
    w, h = _size(project, quality)
    assets = {a.uuid: a for a in project.assets}
    gap = pair_gap(w, h)
    transition = [it.transition_in for it in tl.items]  # un fundido sin material para debajo pasa a corte

    items = []
    for k, it in enumerate(tl.items):
        black = getattr(it, "fade_black", None)  # la imagen se funde a negro al final del plano (`music_out`)
        if it.kind in ("card", "black"):  # sin material: una tarjeta de texto sobre negro, o negro
            entry = {"uuid": it.uuid, "kind": it.kind, "from": round(it.t_in * tl.fps),
                     "durationInFrames": round(it.t_out * tl.fps) - round(it.t_in * tl.fps), "motion": {"type": "none"},
                     "transition_in": "cut", "accent": "none", "natural_audio": 0.0, "extend": 0,
                     "transitionFrames": 0, "file": None}
            if it.kind == "card":
                entry.update(card=it.card, fadeIn=round(it.fade_in * tl.fps), fadeOut=round(it.fade_out * tl.fps))
            if black:
                entry["fadeBlack"] = round(black * tl.fps)
            items.append(entry)
            continue
        kind = assets[it.uuid].kind
        nxt = k + 1 if k + 1 < len(tl.items) else None
        overlap = TRANSITION_FRAMES.get(transition[nxt], 0) if nxt and transition[nxt] in ("crossfade", "whip") else 0
        src_out = it.src_out
        slot = it.t_out - it.t_in
        if it.pair_uuid:  # un par: cada lado de vídeo sigue bajo la transición como un clip suelto (abajo)
            kind = "photo"
        clip = kind == "video" and it.src_in is not None and src_out is not None
        # Un clip que no llena su plano ya acaba en su último fotograma quieto: ese mismo fotograma cubre la transición
        # (sin leer material de fuera de su tramo) y el fundido se mantiene.
        held = clip and _hold(it, src_out, slot, tl.fps) > 0
        if kind == "video" and overlap and not held:
            # el clip saliente necesita material extra para seguir visible bajo la transición
            extra = overlap / tl.fps
            avail = it.src_limit if it.src_limit is not None else (assets[it.uuid].duration or 0)  # sin entrar en un avoid
            extra *= 1.0 if it.ramp else it.speed  # tiempo de clip: al final de una rampa ya va a velocidad normal
            if src_out is not None and src_out + extra <= avail + 1e-6:
                src_out = src_out + extra
            elif src_out is None or it.src_in is None or src_out <= it.src_in:  # ni un fotograma que sostener
                overlap = 0
                transition[nxt] = "cut"
            # si no: el clip acaba donde acaba su material limpio (o el clip) y su último fotograma quieto cubre el
            # fundido, como en un clip que no llena su plano; no lee de más allá (de un avoid, por ejemplo)
        entry = {"uuid": it.uuid, "kind": "pair" if it.pair_uuid else kind,
                 "from": round(it.t_in * tl.fps), "durationInFrames": round(it.t_out * tl.fps) - round(it.t_in * tl.fps),
                 "motion": it.motion, "transition_in": transition[k], "accent": it.accent,
                 "natural_audio": it.natural_audio, "extend": overlap,
                 "transitionFrames": TRANSITION_FRAMES.get(transition[k], 0)}
        if it.pair_uuid:
            # una mitad: lado a lado en horizontal; en vertical, una encima de la otra
            half = ((w - gap) // 2, h) if w >= h else (w, (h - gap) // 2)
            # cada lado de vídeo: material extra bajo la transición siguiente, o su último fotograma quieto, como un clip
            # suelto; si alguno no tiene ni un fotograma que sostener, la transición pasa a corte
            ends = {}
            for side, c in _pair_clips(it, assets):
                end = c.src_out
                if c.src_in is None or end is None or end <= c.src_in:
                    if overlap:
                        overlap, transition[nxt] = 0, "cut"
                    continue
                if overlap and not _hold(c, end, slot, tl.fps) > 0:
                    more = overlap / tl.fps * c.speed
                    avail = c.src_limit if c.src_limit is not None else (assets[c.uuid].duration or 0)
                    if end + more <= avail + 1e-6:
                        end += more
                ends[side] = (c, end)
            entry["extend"] = overlap

            def side_media(side: int, uuid: str) -> dict:
                if side not in ends:
                    return media(Media(uuid, "photo", half, half=True))
                c, end = ends[side]
                hold = _hold(c, end, slot + overlap / tl.fps, tl.fps)
                return media(Media(uuid, "video", half, c.src_in, end, c.speed, None, c.frame, hold, half=True,
                                   plays=(entry["durationInFrames"] + overlap) / tl.fps))

            left, right = side_media(0, it.uuid), side_media(1, it.pair_uuid)
            if ends:
                entry["sides"] = ["video" if s in ends else "photo" for s in (0, 1)]
                sound = 1 if getattr(it, "pair_sound", False) else 0  # solo suena un lado, y si es un vídeo
                if it.natural_audio > 0 and sound in ends:
                    entry["soundSide"] = sound
            entry["file"], entry["pair_file"] = left.pop("file"), right.pop("file")
            for got in (left, right):
                got.pop("look", None), got.pop("size", None)
            entry.update(left)
            entry.update({f"pair_{key}": v for key, v in right.items()})
        else:
            hold = _hold(it, src_out, slot + overlap / tl.fps, tl.fps) if clip else 0.0
            got = media(Media(it.uuid, kind, (w, h), it.src_in, src_out, it.speed, it.ramp, it.frame, hold,
                              plays=(entry["durationInFrames"] + overlap) / tl.fps if kind == "video" else None))
            entry["file"] = got.pop("file")
            look = got.pop("look", None) or {}
            drawn = got.pop("size", None)
            if kind == "photo":  # de la foto entera hacia lo que importa, sin dejar fuera a nadie
                a = assets[it.uuid]
                pw, ph = drawn or (a.width, a.height)  # lo que se dibuja; si no se pudo leer, el elemento
                cam = plan(pw, ph, w, h, subject(look), focus_point(look))
                if it.motion.get("type") != "kenburns" or it.motion.get("zoom") == "none":
                    cam["end"] = cam["start"]
                elif it.motion.get("zoom") == "out":  # fijo: del encuadre cercano a la foto entera
                    cam["start"], cam["end"] = cam["end"], cam["start"]
                entry["motion"] = {"type": it.motion.get("type", "kenburns"), "fit": cam["fit"],
                                   "aspect": round(pw / ph, 6) if pw and ph else round(w / h, 6),
                                   "start": cam["start"], "end": cam["end"]}
            entry.update(got)
        if black:
            entry["fadeBlack"] = round(black * tl.fps)
        items.append(entry)

    return {"fps": tl.fps, "width": w, "height": h, "durationInFrames": round(tl.duration * tl.fps),
            "audio": audio, "items": items, "titles": tl.titles, "style": style_for(project), "pairGap": gap,
            "fadeOutFrames": round(tl.fade_out * tl.fps)}


def _end_fade(project: Project, tl) -> float:
    """Segundos del fundido final de la música: el del estilo (0,5 s si no dice) o el de la imagen, el mayor."""
    return max(float(style_for(project).get("music_fade_out_s", 0.5)), tl.fade_out)


def _track_frames(p: dict, fps: int) -> tuple[int, int, float]:
    """(primer fotograma, fotogramas, segundos desde ese fotograma hasta `t_in`) de una pieza de `mix`: empieza en el
    fotograma de antes de que suene y acaba en el de después, para que nada se pierda en el redondeo."""
    import math

    f0 = math.floor(p["t_in"] * fps + 1e-6)
    f1 = math.ceil(p["t_out"] * fps - 1e-6)
    return f0, max(1, f1 - f0), p["t_in"] - f0 / fps


def sounding(item: dict) -> str | None:
    """El archivo cuyo sonido real se oye en un plano de las props: el de un vídeo con volumen, o el del lado que suena
    de un par (`soundSide`); None si no suena nada."""
    if item.get("natural_audio", 0) <= 0 or not item.get("file"):
        return None
    if item["kind"] == "video":
        return item["file"]
    if item["kind"] == "pair" and "soundSide" in item:
        return (item["file"], item["pair_file"])[item["soundSide"]]
    return None


def _clip_spans(props: dict, tl, pub: Path) -> list[tuple[float, float]]:
    """Tramos del montaje (s) en que suena el sonido real de un clip (`tm.prep.sound_spans`), medido en su intermedio
    (a nivel de voz, con lo que sigue bajo la transición); con cualquier volumen del clip mayor que 0. Cada tramo queda
    dentro de los fundidos del clip (`clip_fade`): la música baja mientras el clip entra y sube mientras se va, un
    fundido cruzado, en vez de bajar antes del plano y subir después. Se mide solo entre los dos fundidos: sus bordes
    son lo más bajo del clip y bajarían el fondo con el que se decide qué sobresale (en un plano corto, el ambiente
    contaría como voz)."""
    spans = []
    for item in props["items"]:
        if sounding(item):
            at = item["from"] / tl.fps
            levels = sound_levels(pub / sounding(item))
            heard = min(len(levels) * DUCK_STEP_S, (item["durationInFrames"] + (item.get("extend") or 0)) / tl.fps)
            f = clip_fade(heard)
            inside = levels[round(f / DUCK_STEP_S):round((heard - f) / DUCK_STEP_S)]
            spans += [(at + f + a, at + f + b) for a, b in sound_spans(inside)]
    return spans


def _render_tracks(project: Project, tl, pub: Path, clips: list[tuple[float, float]] = ()) -> list[dict]:
    """Con otros audios: un WAV por pieza de `tl.mix`, recortado de su canción a la muestra, con sus fundidos de igual
    potencia (`afade` `qsin`: seno y coseno de un cuarto de onda) y el fundido final, que Remotion coloca en su
    fotograma (`fx/tracks.ts`) con solo su ganancia. WAV y no AAC: el AAC lleva un retardo de codificador (~21 ms) que
    movería el compás.

    Cada pieza baja bajo el sonido real de los clips (`clips`) solo mientras suena, con la curva de la canción sola
    (`tm.prep.duck_curve`), aplicada muestra a muestra. Lo que suena debajo (la canción y cada «replace») baja también
    bajo cada «over», en la misma curva, todo su tramo (como hasta ahora en Remotion: un efecto con golpe y cola no
    deja subir la canción a medias). Con curva, su hash va en el nombre; sin ella, el WAV de siempre."""
    base = _track_wavs(project, tl, pub)
    fps, D = tl.fps, tl.duration
    overs = [(p["t_in"], p["t_out"]) for p in tl.mix["pieces"] if p["kind"] == "over"]
    curves = {"over": duck_curve(list(clips), D) if clips else None,
              "bed": duck_curve(list(clips) + overs, D) if clips or overs else None}
    out = []
    for p, piece in zip(tl.mix["pieces"], base):
        curve = curves["over" if p["kind"] == "over" else "bed"]
        start, length = piece["from"] / fps, piece["durationInFrames"] / fps
        if curve is not None:
            grid = np.arange(len(curve)) * DUCK_STEP_S
            local = np.interp(start + np.arange(int(np.ceil(length / DUCK_STEP_S)) + 1) * DUCK_STEP_S, grid, curve)
            if np.any(local < -0.01):
                key = hashlib.md5(np.round(local, 2).tobytes()).hexdigest()[:8]
                name = piece["file"].removesuffix(".wav") + f"_d{key}.wav"
                if not (pub / name).exists():
                    ducked_wav(pub / piece["file"], curve, start, pub / name)
                piece = {**piece, "file": name}
        out.append(piece)
    return out


def _track_wavs(project: Project, tl, pub: Path) -> list[dict]:
    """Los WAV de `_render_tracks` antes de bajar nada: recortados, con sus fundidos y su ganancia."""
    music = {m.id: m for m in project.music}
    mix, fps, D = tl.mix, tl.fps, tl.duration
    fade = _end_fade(project, tl) if mix["end"] == "fade" else 0.0
    out = []
    for p in mix["pieces"]:
        m = music.get(p["id"])
        if m is None or not m.path:
            raise ValueError(f"«{p['id']}» no está descargada: vuelve a añadirla con tm music add")
        f0, n, lead = _track_frames(p, fps)
        length = n / fps
        ss = p["src_in"] - lead  # segundo de la canción en el primer fotograma
        pad = max(0.0, -ss)
        local_in, local_out = lead, p["t_out"] - f0 / fps
        filters = [f"adelay={round(pad * 1000, 3)}:all=1"] if pad > 0 else []
        filters += [f"apad=whole_dur={length:.6f}", f"atrim=end={length:.6f}"]
        if p["fade_in"] > 0:
            filters.append(f"afade=t=in:st={max(0.0, local_in):.6f}:d={p['fade_in']:.6f}:curve=qsin")
        if p["fade_out"] > 0:
            filters.append(f"afade=t=out:st={max(0.0, local_out - p['fade_out']):.6f}:d={p['fade_out']:.6f}:curve=qsin")
        if fade > 0 and p["t_out"] >= D - 1e-3:
            filters.append(f"afade=t=out:st={max(0.0, D - fade - f0 / fps):.6f}:d={fade:.6f}")
        if p["gain"]:
            filters.append(f"volume={p['gain']}dB")
        af = ",".join(filters)
        key = hashlib.md5(f"{m.path}|{ss:.6f}|{length:.6f}|{af}".encode()).hexdigest()[:12]
        name = f"track_{p['kind']}_{key}.wav"
        if not (pub / name).exists():
            tmp = pub / f".{name}.{os.getpid()}.wav"
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{max(0.0, ss):.6f}", "-i", m.path, "-af", af,
                            "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", str(tmp)], check=True)
            os.replace(tmp, pub / name)
        out.append({"file": name, "kind": p["kind"], "from": f0, "durationInFrames": n, "gain": 1})
    return out


def _preview_tracks(project: Project, tl) -> list[dict]:
    """Los mismos tramos para la vista previa, sin ffmpeg: la canción entera desde su fotograma (`trimBefore`) y los
    fundidos y la ganancia para que los haga el Player."""
    music = {m.id: m for m in project.music}
    fps, D = tl.fps, tl.duration
    fade = _end_fade(project, tl) if tl.mix["end"] == "fade" else 0.0
    out = []
    for p in tl.mix["pieces"]:
        m = music.get(p["id"])
        f0, n, lead = _track_frames(p, fps)
        ss = p["src_in"] - lead
        out.append({"file": m.path if m else None, "kind": p["kind"], "from": f0 + max(0, round(-ss * fps)),
                    "durationInFrames": n, "gain": round(10 ** (p["gain"] / 20), 4),
                    "trimBefore": max(0, round(ss * fps)), "fadeIn": round((lead + p["fade_in"]) * fps, 3),
                    "fadeOut": round((f0 / fps + n / fps - p["t_out"] + p["fade_out"]) * fps, 3),
                    "endFade": round(fade * fps, 3) if fade and p["t_out"] >= D - 1e-3 else 0})
    return out


def current_timeline(project: Project):
    """La línea de tiempo con la que sale el vídeo. En duración fija, rehecha con la rejilla de ahora, como la vista
    previa y el board (si se pasa de la canción, igual: `prepare` lo rechaza): la guardada puede ser de antes (otro
    motor, otra canción) y cortaría distinto. Si no, la guardada (el reparto libre no se rehace solo)."""
    from tm.timeline import build, fixed

    return build(project, style_for(project), overflow=True) if fixed(project) else project.timeline


# Intermedios a la vez: cada uno es su propio ffmpeg (x264 ya usa varios hilos) o una foto. Medido en frío en el Disney
# (57 planos: 9 vídeos y 45 fotos; M6 de 12 núcleos), en segundos con 1/2/4/6/8 a la vez: borrador 24,9/17,3/13,9/13,2/
# 12,5; final 51,5/42,3/43,8/41,7/41,8 (el final lo manda el x264 «medium» de los vídeos más largos, 23 s el mayor, que
# ya llena los núcleos: desde 2 casi no se gana). Desde 4-6 el borrador apenas mejora; 6, como `CONCURRENCY`.
PREP_WORKERS = 6


def _build_all(jobs: list[tuple[Path, Callable[[Path, Path | None], None]]]) -> None:
    """Hace los intermedios en paralelo. Cada uno se escribe en un archivo oculto y solo al acabar bien se renombra a
    su sitio: si uno falla, no queda ningún archivo a medias (que la próxima vez pasaría por bueno). Si fallan varios,
    sale el error del primero en orden del montaje, como en serie. La conversión de HDR a SDR de AVFoundation es con
    pérdida y cambia con la carga del ordenador (medido: bajo ocho x264 a la vez, 1 de 6 salió distinta), así que se
    hace antes, una a una y con el ordenador libre; ffmpeg ya recibe el SDR."""
    import tempfile
    from concurrent.futures import ThreadPoolExecutor

    from tm.prep import _sdr_source

    def one(out: Path, build: Callable[[Path, Path | None], None], sdr: Path | None) -> None:
        tmp = out.with_name(f".{out.stem}.{os.getpid()}.part{out.suffix}")
        try:
            build(tmp, sdr)
            if tmp.exists():  # (los tests con un `intermediate` falso no escriben nada)
                os.replace(tmp, out)
        finally:
            tmp.unlink(missing_ok=True)
            tmp.with_name(tmp.stem + ".grade" + tmp.suffix).unlink(missing_ok=True)

    if not jobs:
        return
    with tempfile.TemporaryDirectory() as tmp, ThreadPoolExecutor(max_workers=min(PREP_WORKERS, len(jobs))) as pool:
        converted: dict[Path, Path | None] = {}
        for k, (out, build) in enumerate(jobs):
            converted[out] = None
            if build.clip:
                src, start, dur = build.clip
                (Path(tmp) / str(k)).mkdir()
                try:
                    source, seek = _sdr_source(src, start, dur, Path(tmp) / str(k))
                    converted[out] = source if seek is None and source != src else None
                except Exception:  # lo vuelve a intentar `intermediate` y falla con su error, en su sitio del orden
                    pass
        # los vídeos primero (los largos, que mandan en el tiempo total); los errores se miran en el orden del montaje
        futures = {out: pool.submit(one, out, build, converted[out])
                   for out, build in sorted(jobs, key=lambda j: j[0].suffix != ".mp4")}
        try:
            for out, _ in jobs:
                futures[out].result()
        except BaseException:
            for f in futures.values():
                f.cancel()
            raise


def prepare(project: Project, quality: Quality) -> Path:
    project.timeline = current_timeline(project)  # la de este render: también la de sus franjas (`_lanes`)
    tl = project.timeline
    if tl is None:
        raise ValueError("el proyecto no tiene línea de tiempo: ejecuta antes `tm timeline`")
    music = next((m for m in project.music if m.id == tl.music_id), None)
    if music is None or not music.path:
        raise ValueError("la canción de la línea de tiempo no está descargada")
    end = music.analysis.duration if music.analysis else None
    mix = getattr(tl, "mix", None)
    if mix:  # con otros audios, cada tramo de lo que suena debajo tiene que caber en su canción
        from tm.timeline import _secs

        songs = {m.id: m for m in project.music}
        for p in mix["pieces"]:
            m = songs.get(p["id"])
            if p["kind"] == "over" or not (m and m.analysis):
                continue
            past = p["src_in"] + p["t_out"] - p["t_in"] - m.analysis.duration
            if past > 1 / tl.fps:
                raise ValueError(f"«{m.title}» se acaba {_secs(past)} s antes que sus planos: acorta algún plano")
        end = None
    if end is not None and tl.music_offset + tl.duration > end + 1 / tl.fps:  # el storyboard deja guardar uno así
        from tm.timeline import _secs

        raise ValueError(f"la canción se acaba {_secs(tl.music_offset + tl.duration - end)} s antes que el montaje: "
                         f"acorta algún plano")
    pub = config.project_dir(project.slug) / "cache" / quality
    pub.mkdir(parents=True, exist_ok=True)
    uuids = [i.uuid for i in tl.items] + [i.pair_uuid for i in tl.items if i.pair_uuid]
    ensure_originals(project, uuids)
    assets = {a.uuid: a for a in project.assets}

    style = style_for(project)
    grade = grade_filter(style.get("color"))

    def plan_media(m: Media) -> tuple[Path, dict, Callable[[Path, Path | None], None]]:
        """Dónde va el intermedio, lo que ha visto Vision (fotos) y cómo se hace (sin hacerlo aún). Una foto suelta va
        entera (el encuadre lo hace PhotoShot); la mitad de un par, recortada hacia las caras."""
        uuid, kind, src_in, src_out, size, speed, ramp, hold = (m.uuid, m.kind, m.src_in, m.src_out, m.size, m.speed,
                                                                 m.ramp, m.hold)
        a = assets[uuid]
        ext = "mp4" if kind == "video" else "jpg"
        crop = tuple(m.frame) if m.frame else (0.5, 0.5)
        seen = _cached_look(project, a, Path(a.original)) if kind == "photo" else None
        whole = kind == "photo" and not m.half
        if kind == "photo" and m.half:  # recortada sobre el archivo que se dibuja (editada, puede cambiar de forma)
            pw, ph = image_size(Path(a.original)) or (a.width, a.height)
            crop, _ = frame_on(pw, ph, size[0] * PHOTO_MARGIN, size[1] * PHOTO_MARGIN,
                               face_center(seen) if seen else None)
        look = hashlib.md5((grade or "").encode()).hexdigest()[:6]  # otro tratamiento de color, otro archivo
        if kind == "video":
            look += "_v"  # sonido real a nivel de voz: los intermedios de antes no lo tenían
        framing = "" if crop == (0.5, 0.5) else f"_c{crop[0]:.3f}-{crop[1]:.3f}"
        if whole:
            framing += "_whole"  # la foto entera (las de antes llevaban el recorte hecho)
        if Path(a.original).parent.name.startswith("edited-"):
            framing += "_e" + Path(a.original).parent.name.removeprefix("edited-")  # la versión editada en Fotos
        if kind == "video" and upright_hdr(Path(a.original)):
            framing += "_u"  # vertical y HDR: no reutiliza uno sacado tumbado (`prep.upright_hdr`)
        if speed != 1.0 or ramp:
            # «e»: la rampa frena con curva (las de antes cambiaban en seco)
            framing += f"_x{speed:g}" + (f"_r{ramp['until']:g}-{ramp['speed']:g}-{ramp.get('to', 1):g}-e{ramp.get('ease', EASE_S):g}log" if ramp else "")
        if hold:
            framing += f"_h{hold:g}"
        if kind == "video" and speed == 1.0 and not ramp and m.plays:
            # su sonido, recortado a lo que suena (el plano, o el tramo si acaba antes) y con sus fundidos
            heard = min(m.plays, src_out - (src_in or 0.0)) if src_out is not None else m.plays
            framing += f"_f{heard:.3f}-{clip_fade(heard):.3f}"
        key = f"{uuid}_{src_in or 0:.2f}_{src_out or 0:.2f}_{size[0]}x{size[1]}{framing}_{look}.{ext}"

        def build(dest: Path, sdr: Path | None = None) -> None:
            intermediate(Path(a.original), kind, src_in, src_out, size, dest, crop_center=crop, quality=quality,
                         grade=grade, speed=speed, ramp=ramp, hold=hold, whole=whole, sdr=sdr, plays=m.plays)

        build.clip = (Path(a.original), src_in or 0.0, (src_out - (src_in or 0.0)) if src_out is not None else None) \
            if kind == "video" else None
        return pub / key, seen, build

    # Primero se recorre el montaje solo para saber qué intermedios faltan (Vision y el resto de lo que depende del
    # orden, en este hilo y en orden); luego ffmpeg los hace en paralelo; y se vuelve a recorrer con todo hecho.
    todo: dict[Path, Callable[[Path, Path | None], None]] = {}
    seen_in_order: list[dict | None] = []

    def collect(m: Media) -> dict:
        out, seen, build = plan_media(m)
        seen_in_order.append(seen)
        if not out.exists():
            todo.setdefault(out, build)
        return {"file": out.name, "look": seen, "size": None}

    montage_props(project, quality, collect, None)
    _build_all(list(todo.items()))
    looks = iter(seen_in_order)  # lo que vio Vision la primera vez: no se vuelve a preguntar

    def make(m: Media) -> dict:
        out, _, _ = plan_media(m)
        return {"file": out.name, "look": next(looks), "size": image_size(out) if m.kind == "photo" else None}

    if mix:  # otros audios: un archivo por tramo (con sus fundidos y bajado bajo los clips), que Remotion coloca
        props = montage_props(project, quality, make, None)
        props["titleFont"] = _title_font(pub)
        props["tracks"] = _render_tracks(project, tl, pub, _clip_spans(props, tl, pub))
        path = pub / "props.json"
        path.write_text(json.dumps(props, ensure_ascii=False, indent=1))
        return path
    # hasta su final natural (`timeline.rings`), la canción acaba sola: sin fundido encima, como un «replace»
    from tm.timeline import rings

    fade = 0.0 if rings(project) else max(float(style.get("music_fade_out_s", 0.5)), tl.fade_out)
    name = f"music_{tl.music_offset:.2f}_{tl.duration:.2f}_{fade:.2f}"
    props = montage_props(project, quality, make, f"{name}.m4a")
    props["titleFont"] = _title_font(pub)
    # La música baja bajo el sonido real de los clips solo mientras suena (tm.prep.duck_curve, `_clip_spans`). La
    # curva va en el nombre.
    spans = _clip_spans(props, tl, pub)
    curve = duck_curve(spans, tl.duration) if spans else None
    if curve is not None:
        name += "_d" + hashlib.md5(np.round(curve, 2).tobytes()).hexdigest()[:8]
    audio = pub / f"{name}.m4a"
    props["audio"] = audio.name
    if curve is not None and not audio.exists():
        ducked_music(Path(music.path), tl.music_offset, tl.duration, fade, curve, audio)
    elif not audio.exists():
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{tl.music_offset:.3f}", "-t", f"{tl.duration:.3f}",
                        "-i", music.path, "-af", f"afade=t=out:st={max(0, tl.duration - fade):.3f}:d={fade}" if fade else "anull",
                        "-c:a", "aac", "-b:a", "256k", str(audio)], check=True)
    path = pub / "props.json"
    path.write_text(json.dumps(props, ensure_ascii=False, indent=1))
    return path


SYSTEM_FONT = Path("/System/Library/Fonts/SFNS.ttf")  # SF Pro, variable: la de -apple-system en macOS


def _title_font(pub: Path) -> str:
    """La fuente de los rótulos, SF Pro, en la carpeta pública del render: su navegador no conoce -apple-system y
    caería en Helvetica Neue (render/src/fx/TitleCard.tsx). Una copia de la del sistema, que se rehace si macOS la
    cambia; no sale del Mac."""
    out = pub / SYSTEM_FONT.name
    src = SYSTEM_FONT.stat()
    if not out.exists() or out.stat().st_size != src.st_size or out.stat().st_mtime < src.st_mtime:
        shutil.copyfile(SYSTEM_FONT, out)  # solo el contenido: los permisos de un archivo del sistema no se copian
    return out.name


PREVIEW_PHOTO_SIDE = 2048  # lado largo de la copia de una foto para la vista previa en vivo (el cuadro es de 960)


def _exported(project: Project, asset, edits: dict[str, int]) -> Path | None:
    """El original de una foto ya bajado y al día (la versión editada si se editó en Fotos, como `ensure_originals`):
    el que apunta el proyecto o, si no, el que haya en `material/` (el render lo apunta al acabar; si falla antes, el
    archivo está pero el proyecto no lo sabe). None si no hay."""
    own = config.material_dir(project.slug) / asset.uuid[:8]
    want = own / f"edited-{edits[asset.uuid]}" if asset.uuid in edits else own
    if asset.original and Path(asset.original).exists() and Path(asset.original).parent == want:
        return Path(asset.original)
    if asset.original and Path(asset.original).exists() and asset.uuid not in edits \
            and not Path(asset.original).parent.name.startswith("edited-"):
        return Path(asset.original)  # un original de otra carpeta (un proyecto de antes): vale si no está editada
    try:
        files = sorted(f for f in want.iterdir() if f.is_file() and not f.name.startswith("."))
    except OSError:
        return None
    return files[0] if files else None


def _preview_photo(project: Project, asset, edits: dict[str, int]) -> str | None:
    """La foto para la vista previa en vivo, sacada de su original exportado: en sRGB y JPEG (el navegador no pinta
    HEIC), de PREVIEW_PHOTO_SIDE de lado largo. La vista previa de Fotos de una foto de la biblioteca compartida se
    queda en unos 550 px y se ve borrosa. Se guarda en cache/preview por original (ruta, fecha y tamaño): se hace una
    vez. None si no hay original exportado o no se puede leer (entonces, la vista previa de Fotos)."""
    import cv2

    from tm.prep import _srgb

    src = _exported(project, asset, edits)
    try:
        st = src.stat() if src else None
    except OSError:
        st = None
    if st is None:
        return None
    ident = hashlib.md5(f"{src}|{st.st_mtime_ns}|{st.st_size}|{PREVIEW_PHOTO_SIDE}".encode()).hexdigest()[:10]
    out = config.project_dir(project.slug) / "cache" / "preview" / f"{asset.uuid}-{ident}.jpg"
    if out.exists():
        return str(out)
    img = _srgb(src, PREVIEW_PHOTO_SIDE)
    if img is None:
        return None
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(".tmp.jpg")
    cv2.imwrite(str(tmp), img, [cv2.IMWRITE_JPEG_QUALITY, 90])
    tmp.replace(out)
    return str(out)


def _cached_look(project: Project, asset, src: Path | None) -> dict | None:
    """Lo que ve Vision (caras, personas, zona llamativa: `tm.focus.detect`) en `src`, el archivo del que sale lo que
    se dibuja: el original exportado (la versión editada si se editó en Fotos) en el render; la vista previa de Fotos
    en la vista previa en vivo. Se guarda en cache/focus por elemento y por archivo (ruta, fecha y tamaño): otra
    exportación se vuelve a mirar, y la vista previa no espera a Vision en cada cambio. Solo se guarda lo que Vision
    ha dicho («nada» incluido), no un fallo suyo: None."""
    import tm.focus

    try:
        st = src.stat() if src else None
    except OSError:
        st = None
    if st is None:
        return None
    ident = hashlib.md5(f"{src}|{st.st_mtime_ns}|{st.st_size}".encode()).hexdigest()[:10]
    path = config.project_dir(project.slug) / "cache" / "focus" / f"{asset.uuid}-{ident}.json"
    if path.exists():
        return json.loads(path.read_text())
    try:
        got = tm.focus.detect(Path(src))
    except Exception:  # sin Vision o foto ilegible: centrada esta vez, se vuelve a intentar la próxima
        return None
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.stem}.{os.getpid()}.json")  # otra vista previa puede estar leyéndolo
    tmp.write_text(json.dumps(got))
    os.replace(tmp, path)
    return got


def preview_props(project: Project) -> dict:
    """Props de la vista previa en vivo, sin ffmpeg y sin exportar nada: rutas absolutas a los originales ya
    exportados (vídeos sin exportar: su copia ligera de análisis; fotos: una copia sRGB de su original, o sin él, su vista previa de Fotos) y la canción
    entera. Lo que el render deja hecho en sus intermedios lo hace el Player con campos que el render no manda:
    `audioTrimBefore` (fotograma de la canción donde empieza el vídeo); en vídeos y pares, `crop` (y `pair_crop`: qué
    parte del original se ve, 0–1 por eje, como object-position; las fotos sueltas van enteras, como en el render) y,
    por vídeo, `trimBefore` (fotogramas del montaje desde el
    inicio del clip hasta donde empieza el plano), `playbackRate` (su velocidad; una rampa, su velocidad media),
    `hold` (fotogramas de último fotograma quieto al final) y, con rampa, `speedCurve` (de qué fotograma del clip sale
    cada uno del plano, con la curva del render)."""
    tl = project.timeline
    if tl is None:
        raise ValueError("el proyecto no tiene línea de tiempo: ejecuta antes `tm timeline`")
    assets = {a.uuid: a for a in project.assets}
    proxies = config.project_dir(project.slug) / "cache" / "proxy"

    from tm.photos_source import edit_stamps

    edits = edit_stamps([a.uuid for a in project.assets if a.kind == "photo"])

    def media(m: Media) -> dict:
        a = assets[m.uuid]
        if m.kind == "photo":
            file = _preview_photo(project, a, edits) or (a.previews[0] if a.previews else a.original)
            seen = _cached_look(project, a, Path(file) if file else None)
            got = {"file": file, "look": seen, "size": image_size(Path(file)) if file else None}
            if m.half:  # recortada sobre el archivo que se dibuja, como en el render
                pw, ph = got["size"] or (a.width, a.height)
                crop, _ = frame_on(pw, ph, m.size[0] * PHOTO_MARGIN, m.size[1] * PHOTO_MARGIN,
                                   face_center(seen) if seen else None)
                got["crop"] = [round(crop[0], 4), round(crop[1], 4)]
            return got
        proxy = proxies / f"{a.uuid}.mp4"
        file = a.original if a.original and Path(a.original).exists() else (str(proxy) if proxy.exists() else None)
        rate, curve = m.speed, None
        if m.ramp and m.src_in is not None and m.src_out is not None and m.src_out > m.src_in:
            screen = screen_seconds(m.src_in, m.src_out, m.speed, m.ramp)
            rate = round((m.src_out - m.src_in) / screen, 4)
            # de qué fotograma del clip sale cada uno del plano, y el siguiente al último: el Player frena con esto
            curve = [round(source_end(m.src_in, k / tl.fps, m.speed, m.ramp) * tl.fps, 3)
                     for k in range(round(screen * tl.fps) + 1)]
        return {"file": file, "crop": list(m.frame) if m.frame else [0.5, 0.5],
                "trimBefore": round((m.src_in or 0.0) * tl.fps), "playbackRate": rate, "hold": round(m.hold * tl.fps),
                **({"speedCurve": curve} if curve else {})}

    music = next((m for m in project.music if m.id == tl.music_id), None)
    if getattr(tl, "mix", None):  # otros audios: cada tramo con su canción entera, sus fundidos y su volumen
        props = montage_props(project, "draft", media, None)
        props["tracks"] = _preview_tracks(project, tl)
        props["soundFade"] = CLIP_FADE_S
        return props
    props = montage_props(project, "draft", media, music.path if music else None)
    props["audioTrimBefore"] = round(tl.music_offset * tl.fps)
    props["soundFade"] = CLIP_FADE_S
    return props


def output_path(project: Project, quality: Quality, variant: str | None = None) -> Path:
    """El vídeo de un render. El borrador de un montaje nuevo (`flow` 2, sin variante) es su última versión (la 1 si
    aún no hay ninguna); el de un proyecto de antes, como siempre, un solo archivo."""
    name = project.slug + (f"-{variant}" if variant else "")
    if quality == "draft" and variant is None and project.flow >= 2:
        from tm.draft import draft_path, versions

        vs = versions(project)
        return Path(vs[-1]["path"]) if vs else draft_path(project, 1)
    return config.renders_dir(project.slug) / (f"{name}-borrador.mp4" if quality == "draft" else f"{name}.mp4")


def _new_version(project: Project, quality: Quality, variant: str | None) -> int | None:
    """El número de versión que tendrá este render: solo el borrador sin variante de un montaje nuevo."""
    if quality == "draft" and variant is None and project.flow >= 2:
        from tm.draft import next_version

        return next_version(project)
    return None


def target_path(project: Project, quality: Quality, variant: str | None = None) -> Path:
    """Adónde va el render que empieza ahora: con versiones, la siguiente; si no, `output_path`."""
    n = _new_version(project, quality, variant)
    if n is not None:
        from tm.draft import draft_path

        return draft_path(project, n)
    return output_path(project, quality, variant)


# Estado del render en disco (<proyecto>/render-<quality>.json), para que la app lo lea aunque se haya cerrado durante
# el render: {state, phase, frame, frames, pid, pgid, started, ended, error, path, at}. `pid` es el proceso de tm que
# renderiza (y `started`, cuándo empezó: un pid reutilizado no cuenta como vivo); `pgid`, el grupo de procesos de
# Remotion; `at`, la hora del render en `renders` cuando termina bien. Solo los renders sin variante lo escriben.
REMOTION = ["npx", "remotion", "render"]  # TM_REMOTION lo cambia por otro ejecutable (los tests, por uno falso)
# pestañas a la vez del navegador de Remotion (chrome-headless-shell, que baja la primera vez). Medido en el M6 con 600
# fotogramas: 7 s el borrador y 12 s el final con 6 (con 8, 6 s y 19 s); con el Google Chrome instalado eran 44 s los
# dos con 2 pestañas, y más pestañas iban más lentas. Lo que cuesta es sacar cada fotograma del navegador, no lo que
# se pinta: un montaje vacío tardaba lo mismo
CONCURRENCY = 6
POLL_S = 2.0  # `tm render-status --wait` mira cada tanto
WRITE_EVERY_S = 1.0  # el avance se escribe como mucho una vez por segundo
_RENDERED = re.compile(r"Rendered (\d+)/(\d+)")  # salida de Remotion sin terminal: «Rendered 12/120, time remaining…»
_ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")


def _remotion() -> list[str]:
    fake = os.environ.get("TM_REMOTION")
    return [fake] if fake else list(REMOTION)


def _native() -> list[str]:
    """El render nativo (`tm.native`): `<props> <salida> <draft|final>`. TM_NATIVE lo cambia por otro ejecutable (los
    tests)."""
    fake = os.environ.get("TM_NATIVE")
    return [fake] if fake else [sys.executable, "-m", "tm.native"]


def status_path(slug: str, quality: Quality) -> Path:
    return config.project_dir(slug) / f"render-{quality}.json"


def log_path(slug: str, quality: Quality) -> Path:
    return config.project_dir(slug) / f"render-{quality}.log"


def new_status(**fields) -> dict:
    return {"state": "running", "phase": "preparing", "frame": None, "frames": None, "pid": None, "pgid": None,
            "started": None, "ended": None, "error": None, "path": None, "at": None, "engine": None, "fallback": None,
            **fields}


def write_status(slug: str, quality: Quality, st: dict) -> None:
    """Temporal y renombrado: quien lo lee nunca ve un archivo a medias. Si la carpeta del proyecto ya no existe (se
    borró mientras renderizaba), no se vuelve a crear."""
    path = status_path(slug, quality)
    if not path.parent.is_dir():
        return
    tmp = path.with_name(f".{path.stem}.{os.getpid()}.{threading.get_ident()}.json")
    tmp.write_text(json.dumps(st, ensure_ascii=False))
    os.replace(tmp, path)


def read_status(slug: str, quality: Quality) -> dict | None:
    """El estado tal como está en disco, sin comprobar nada; None si no hay o no se entiende."""
    try:
        st = json.loads(status_path(slug, quality).read_text())
    except (OSError, ValueError):
        return None
    return st if isinstance(st, dict) else None


_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]


def _process_start(pid: int) -> float | None:
    """Cuándo arrancó el proceso `pid` (segundos desde 1970, al segundo), o None si no existe o es un zombi."""
    r = subprocess.run(["ps", "-o", "stat=,lstart=", "-p", str(pid)], capture_output=True, text=True,
                       env={**os.environ, "LC_ALL": "C"})  # lstart en inglés: «Tue Dec  8 06:44:06 2026»
    stat, _, lstart = r.stdout.strip().partition(" ")
    if r.returncode != 0 or not stat or stat.startswith("Z"):
        return None
    # a mano y no con strptime, que lee los nombres en el idioma del proceso (osxphotos lo cambia al importarse)
    try:
        _, mon, day, hms, year = lstart.split()
        h, m, s = (int(x) for x in hms.split(":"))
        return datetime(int(year), _MONTHS.index(mon) + 1, int(day), h, m, s).timestamp()  # hora local
    except ValueError:
        return None


def alive(st: dict) -> bool:
    """El proceso del render sigue vivo: existe y arrancó antes de que empezara el render (uno que arrancó después es
    otro proceso con el mismo pid). Un segundo de margen por el redondeo de `ps`."""
    pid, started = st.get("pid"), parse_at(st.get("started"))
    if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0 or started is None:
        return False
    t = _process_start(pid)
    return t is not None and t <= started.timestamp() + 1


def _log_tail(slug: str, quality: Quality, limit: int = 1500) -> str:
    try:
        with open(log_path(slug, quality), "rb") as fh:
            fh.seek(0, os.SEEK_END)
            fh.seek(max(0, fh.tell() - 8000))
            data = fh.read().decode("utf-8", "replace")
    except OSError:
        return ""
    lines = [x.strip() for x in re.split(r"[\r\n]+", _ANSI.sub("", data)) if x.strip()]
    return "\n".join(lines[-20:])[-limit:]


def status(slug: str, quality: Quality) -> dict | None:
    """El estado del render, comprobando que sigue vivo: uno `running` cuyo proceso ya no vive se guarda como `failed`
    con «El render se cortó.» y la cola del registro. None si nunca hubo ninguno."""
    st = read_status(slug, quality)
    if not st or st.get("state") != "running" or alive(st):
        return st
    with locked(slug):  # relee: el padre de --background puede haber escrito ya el render nuevo
        st = read_status(slug, quality)
        if not st or st.get("state") != "running" or alive(st):
            return st
        tail = _log_tail(slug, quality)
        st = {**st, "state": "failed", "ended": now_at(), "error": "El render se cortó." + (f"\n{tail}" if tail else "")}
        write_status(slug, quality, st)
        return st


def kill_orphan(st: dict | None) -> None:
    """Mata el grupo de procesos de Remotion de un render anterior que haya quedado huérfano (su tm murió y Remotion
    siguió): solo de uno fallido o de uno `running` cuyo proceso ya no vive, nunca de uno terminado. Y solo si alguno
    de sus procesos es de Remotion: un pgid reutilizado por otra cosa no se toca."""
    if not st or st.get("state") not in ("failed", "running") or (st.get("state") == "running" and alive(st)):
        return
    pgid = st.get("pgid")
    if not isinstance(pgid, int) or isinstance(pgid, bool) or pgid <= 1 or pgid == os.getpgrp():
        return
    r = subprocess.run(["ps", "-A", "-o", "pgid=,command="], capture_output=True, text=True)
    members = [line.split(None, 1) for line in r.stdout.splitlines() if line.strip()]
    if any(len(m) == 2 and m[0] == str(pgid) and "remotion" in m[1] for m in members):
        try:
            os.killpg(pgid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError):
            pass


def refuse_final_over_draft(slug: str, quality: Quality) -> None:
    """Un final no arranca mientras un borrador de este montaje se renderiza (vivo): se pisarían los dos."""
    st = read_status(slug, "draft")
    if quality == "final" and st and st.get("state") == "running" and alive(st):
        raise Refused("Claude está renderizando un borrador: espera a que termine.")


def _claim(project: Project, quality: Quality) -> tuple[dict, bool, int | None, Path]:
    """Bajo el cerrojo: rechaza si otro render de esta calidad vive y apunta este como `running`, en `preparing`.
    Devuelve el estado, si ya lo había escrito el padre de `--background` (con el pid de este proceso), y el número de
    versión y el destino, contados sobre el proyecto recién cargado."""
    slug = project.slug
    with locked(slug):
        try:
            fresh = load(slug)
        except FileNotFoundError:
            fresh = project
        version, path = _new_version(fresh, quality, None), target_path(fresh, quality)
        st = read_status(slug, quality)
        mine = bool(st) and st.get("state") == "running" and st.get("pid") == os.getpid()
        if not mine:
            if st and st.get("state") == "running" and alive(st):
                raise Refused("Ya se está renderizando.")
            refuse_final_over_draft(slug, quality)
            kill_orphan(st)
            st = new_status(pid=os.getpid(), started=now_at())
        st = {**st, "state": "running", "phase": "preparing", "frame": None, "frames": None, "pgid": None,
              "ended": None, "error": None, "path": str(path), "at": None, "engine": None, "fallback": None}
        write_status(slug, quality, st)
        return st, mine, version, path


class _Stopped(BaseException):
    """SIGTERM durante el render: sale por el `finally`, que para Remotion y apunta el fallo."""


def _stop(signum, frame):
    raise _Stopped()


def _lanes(project: Project, version: int) -> dict | None:
    from tm.draft import lanes

    try:
        return lanes(project, version)
    except Exception as e:  # sin franjas la versión se ve igual; no se pierde el render por ellas
        print(f"aviso: sin franjas para la versión {version}: {e}", file=sys.stderr)
        return None


def run(project: Project, quality: Quality, variant: str | None = None) -> Path:
    """Renderiza. Una variante (prueba de estilo) va a su propio archivo, no se anota en el proyecto y no escribe
    estado. Remotion escribe en `<destino>.part.mp4`, que se renombra al terminar bien: si falla, el archivo bueno
    anterior sigue como estaba. Sin variante, el estado (render-<quality>.json) y la salida de Remotion
    (render-<quality>.log) quedan en disco; `failed` se escribe pase lo que pase (error de `prepare`, de Remotion o
    SIGTERM)."""
    t0 = time.time()
    slug = project.slug
    track = variant is None
    if track:
        st, launched, version, out = _claim(project, quality)
    else:
        st, launched, version, out = None, False, None, target_path(project, quality, variant)
    part = out.with_name(out.stem + ".part.mp4")
    log = None
    if track:
        lp = log_path(slug, quality)
        if not launched:  # el padre de --background ya lo vació y su salida va a él
            lp.write_text("")
        log = open(lp, "ab")  # en modo añadir, como la salida del hijo: nadie pisa a nadie
    proc, ok, committed, noted, blocked, deferred = None, False, False, False, False, []
    handles = threading.current_thread() is threading.main_thread()  # solo el hilo principal recibe señales
    previous = signal.signal(signal.SIGTERM, _stop) if handles else None

    def save_status(**fields):
        st.update(fields)
        write_status(slug, quality, st)

    try:
        before = {a.uuid: a.original for a in project.assets}
        props = prepare(project, quality)
        exported = {a.uuid: a.original for a in project.assets if a.original and a.original != before.get(a.uuid)}
        if exported:  # prepare exportó a una copia: se guarda por uuid en el proyecto recién cargado
            def keep(p):
                for a in p.assets:
                    if a.uuid in exported:
                        a.original = exported[a.uuid]
            try:
                update(slug, keep)
            except FileNotFoundError:
                pass
        frames = json.loads(props.read_text()).get("durationInFrames")
        lanes = _lanes(project, version) if version is not None else None  # de la línea de tiempo de este render
        out.parent.mkdir(parents=True, exist_ok=True)
        engines = ["nativo", "remotion"] if config.render_engine() == "nativo" else ["remotion"]
        for engine in engines:
            part.unlink(missing_ok=True)
            if engine == "nativo":
                cmd, cwd = [*_native(), str(props), str(part), quality], None
            else:
                cmd, cwd = [*_remotion(), "src/index.ts", "Montage", str(part), f"--props={props}",
                            f"--public-dir={props.parent}", "--codec=h264", "--crf=" + ("23" if quality == "draft" else "16"),
                            f"--concurrency={CONCURRENCY}"], RENDER_DIR
            proc = subprocess.Popen(cmd, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                    start_new_session=True)  # su propio grupo: se puede parar entero
            if track:
                save_status(phase="rendering", frames=frames, pgid=proc.pid, engine=engine, frame=None)
            tail = collections.deque(maxlen=40)
            decoder = codecs.getincrementaldecoder("utf-8")("replace")
            pending, written, dirty = "", time.monotonic(), False
            while chunk := proc.stdout.read1(65536):
                if log:
                    log.write(chunk)
                    log.flush()
                *lines, pending = re.split(r"[\r\n]", pending + decoder.decode(chunk))
                for line in lines:
                    line = _ANSI.sub("", line).strip()
                    if not line:
                        continue
                    tail.append(line)
                    m = _RENDERED.match(line)
                    if m and track and int(m.group(1)) > (st["frame"] if st["frame"] is not None else -1):
                        st["frame"], dirty = int(m.group(1)), True  # nunca hacia atrás
                if dirty and time.monotonic() - written >= WRITE_EVERY_S:
                    write_status(slug, quality, st)
                    written, dirty = time.monotonic(), False
            if pending.strip():
                tail.append(_ANSI.sub("", pending).strip())
            if proc.wait() < 0 and engine == "nativo":  # parado con una señal desde fuera: no se rehace
                raise RuntimeError("El render nativo se paró.")
            failed = proc.returncode != 0 or not part.is_file()
            if failed and engine == "nativo":  # el SIGTERM de parar a tm no llega aquí: sale por `_Stopped`
                why = next((t for t in reversed(tail) if not _RENDERED.match(t)), "sin vídeo")
                said = f"El render nativo falló ({why}); se rehace con Remotion."
                print(f"aviso: {said}", file=sys.stderr)
                if track:
                    st["fallback"] = said  # la app lo enseña mientras renderiza: Remotion tarda más
                if log:
                    log.write(f"\n{said}\n".encode())
                    log.flush()
                continue
            if proc.returncode != 0:
                raise RuntimeError(f"Remotion falló: {chr(10).join(tail)[-1500:]}")
            if not part.is_file():
                raise RuntimeError("Remotion terminó sin dejar el vídeo.")
            break
        if handles:  # del renombrado al estado `done`, un SIGTERM espera: no deja un vídeo nuevo sin anotar
            # bloqueada en este hilo; y si la recibe otro hilo, el manejador solo la apunta para después
            signal.signal(signal.SIGTERM, lambda *_: deferred.append(True))
            signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGTERM})
            blocked = True
        os.replace(part, out)
        committed = True
        at = now_at()
        if track:
            entry = {"quality": quality, "path": str(out), "seconds": round(time.time() - t0, 1), "at": at}
            if project.flow >= 2:
                entry["rev"] = project.edit_rev  # la del montaje que se acaba de renderizar
                entry["engine"] = engine  # nativo o remotion (`config.render_engine`)
                if version is not None:
                    entry.update(version=version, lanes=lanes)
            try:
                update(slug, lambda p: p.renders.append(entry))  # relee: no pisa lo editado mientras renderizaba
                project.renders.append(entry)
            except FileNotFoundError:  # el proyecto se borró mientras renderizaba: el vídeo ya existe, no se pierde
                print(f"aviso: el proyecto «{slug}» ya no existe; el render no se anota ({out})", file=sys.stderr)
            noted = True
            save_status(state="done", ended=at, at=at, path=str(out))  # lo último: la app reacciona a este archivo
        ok = True
        return out
    except BaseException as e:
        if track:
            st["error"] = ("El render se paró." if isinstance(e, (_Stopped, KeyboardInterrupt)) else
                           str(e) or type(e).__name__)
        if isinstance(e, _Stopped):
            raise SystemExit("el render se paró (SIGTERM)") from None
        raise
    finally:
        try:
            try:
                if proc is not None and proc.poll() is None:
                    try:
                        os.killpg(proc.pid, signal.SIGTERM)
                        proc.wait(timeout=10)
                    except (ProcessLookupError, PermissionError):
                        pass
                    except subprocess.TimeoutExpired:
                        try:
                            os.killpg(proc.pid, signal.SIGKILL)
                        except (ProcessLookupError, PermissionError):
                            pass
                if not ok and not committed:
                    part.unlink(missing_ok=True)
                    if track:
                        save_status(state="failed", ended=now_at(), error=st.get("error") or "El render falló.")
                elif not ok and track and not noted:  # el vídeo está en su sitio, pero no en `renders`: tal cual
                    save_status(state="failed", ended=now_at(), path=str(out),
                                error=f"El vídeo quedó en {out}, pero no se pudo anotar en el proyecto: "
                                      f"{st.get('error') or 'error desconocido'}")
                elif not ok and track:  # anotado en `renders`, pero `done` no se pudo escribir: otro intento
                    save_status(state="done", ended=at, at=at, path=str(out), error=None)
            finally:
                if log:
                    log.close()
        finally:
            if handles:  # siempre y lo último: un SIGTERM que esperaba llega ya con el manejador de antes
                signal.signal(signal.SIGTERM, previous if previous is not None else signal.SIG_DFL)
                if blocked:
                    signal.pthread_sigmask(signal.SIG_UNBLOCK, {signal.SIGTERM})
                if deferred:
                    signal.raise_signal(signal.SIGTERM)
