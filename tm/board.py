"""El storyboard para la app: el montaje plano a plano en JSON (`tm board`) y los cambios de quien la usa (`tm shot`).

La app nunca escribe el proyecto: cada cambio es una de estas órdenes, bajo el cerrojo del proyecto, y si no se puede
aplicar (falta algo, haría que el montaje se pasara más de la canción) no se guarda nada y la orden sale con código 2 y
una frase para la app. Un montaje que ya se pasa de la canción se enseña entero (con `overflow_s` y un aviso) y se deja
acortar: si no, no se podría arreglar desde la app. Un plano no dura más de lo que llena su vídeo
(`timeline.max_bars`); si al cambiar de canción o de orden deja de llenarlo, baja solo y la próxima lectura del
storyboard lo avisa una vez (`take_notices`).
"""
import json
import os
import subprocess
import time
from pathlib import Path

from tm.settings import who
from tm import config, timeline
from tm.errors import Refused
from tm.project import Asset, EditItem, Project, Timeline, locked
from tm.storyboard import lint
from tm.speed import known_fps, slowmo_speed
from tm.timeline import SHOT_BARS, STEPS, VERY_SHORT, XXS_FAST, _secs, fixed, footage_s

LABELS = {VERY_SHORT: "Muy corto", 1: "Corto", 2: "Normal", 3: "Largo"}


def _step(bars: float) -> float | int:
    """Un paso como lo enseña el tablero: entero si lo es (los montajes de antes se leen igual), si no 0,5, 1,5…"""
    return int(bars) if float(bars).is_integer() else bars


def _pair_bars(item: EditItem, steps) -> float | int | None:
    """Un par hecho en la app: la duración que recupera su segunda foto al desagrupar (`pair_was`); None si no la tiene
    (un par del guion: las dos se quedan la del par)."""
    second = _remembered(item)
    bars = second.bars if second else None
    return None if bars is None else _step(bars) if steps else bars


def _remembered(pair: EditItem) -> EditItem | None:
    """El plano de la segunda foto como era al agrupar (`pair_was`), o None si el par no lo recuerda o el recuerdo no
    es de su segunda foto (Claude la cambió en el guion) o no se entiende."""
    try:
        item = EditItem.model_validate((pair.pair_was or {})["item"])
    except (KeyError, TypeError, ValueError):
        return None
    return item if pair.pair_with and item.uuid == pair.pair_with else None


XXS_NAME = "Muy muy corto"


def _name(bars: float, unit: int) -> str:
    """«Corto», o «7 compases» si no es un paso con nombre (`bars` en pasos de `unit` compases). Medio compás es Muy
    muy corto, sea 0,25 o 0,5 pasos."""
    if bars * unit == 0.5:
        return XXS_NAME
    return LABELS.get(bars) or f"{round(bars * unit)} compases"


def _whole(bars: float, unit: int) -> int | None:
    """Los compases enteros de `bars` pasos, o None si no lo son (Muy corto con una canción lenta: medio compás)."""
    k = bars * unit
    return round(k) if abs(k - round(k)) < 1e-9 else None


def _sentence(msg: str) -> str:
    msg = msg.strip()
    return msg[:1].upper() + msg[1:] + ("" if msg.endswith(".") else ".")


def missing(project: Project) -> str | None:
    """Lo que falta para tener storyboard, o None."""
    if not any(m.status == "chosen" and m.analysis for m in project.music):
        return "Falta elegir la canción."
    if not project.edit or not project.edit.items:
        return "Falta el guion del montaje."
    return None


_CAUSES = {"song": "con la canción nueva", "move": "donde cae ahora", "length": "tras el cambio de duración de otro plano",
           "window": "con el tramo nuevo", "sound": "con su sonido no se frena"}


def lowered(changes: list[tuple[int, float, float]], cause: str, unit: int = 1) -> list[str]:
    """Avisos de los planos que `timeline.fit_footage` ha bajado (siempre a un paso con nombre). `cause`: "song",
    "move", "length" o "window"; `unit`, para nombrar un largo de «Otro». Empiezan como los reconoce la app (`NOTICE`
    en app/server/board.ts)."""
    return [f"El plano {k + 1} pasa a {_name(after, unit)}: {_CAUSES[cause]}, el vídeo no da para "
            f"{_name(before, unit)}." for k, before, after in changes]


def song_unit(project: Project) -> int | None:
    """Compases por paso con la canción elegida ahora (`timeline.unit`), o None si no hay montaje de pasos o canción
    analizada: lo que `keep_xxs` necesita saber de la canción de antes, antes de cambiarla."""
    if not timeline.fixed(project):
        return None
    try:
        return timeline.unit(project)
    except (Refused, ValueError, StopIteration, AttributeError):
        return None


def _named_as(item, unit: int) -> str | None:
    """Qué largo con nombre que depende de la canción eligió la persona para `item` con la canción de `unit`: «xxs»
    (medio compás), «xs» (Muy corto: un compás si Corto son dos) o None. Sale de los pasos y de `unit`; solo lo que
    quedó en su sustituto (un XXS en Muy corto o Corto, un Muy corto en Corto) lo dice `named`, y solo si los pasos
    siguen siendo los de ese sustituto (si algo los cambió después, manda lo de ahora)."""
    if item.bars is None:
        return None
    if item.named == "xs" and unit == 1 and item.bars == 1:
        return "xs"
    if item.named == "xxs" and item.bars == (VERY_SHORT if unit == 2 else 1):
        return "xxs"
    if abs(item.bars * unit - 0.5) < 1e-9:
        return "xxs"
    return "xs" if unit == 2 and item.bars == VERY_SHORT else None


def keep_xxs(project: Project, old_unit: int | None) -> tuple[bool, list[str]]:
    """Tras cambiar de canción (o de tramo): lo que era XXS (medio compás) o Muy corto (un compás en una rápida) con la
    canción de antes (`old_unit`) sigue siéndolo con la nueva, que puede contarlo en otros pasos (`timeline.half_bar`,
    `timeline.unit`). Si la nueva no lo tiene, pasa a lo más parecido que tenga y se dice: un XXS a Muy corto (Corto de
    dos compases) o a Corto; un Muy corto a Corto, que en una lenta es su mismo compás. Lo que eligió se guarda en
    `named` y vuelve en cuanto vuelva una canción que lo tenga: ir y volver no cambia nada. Los planos sobre un
    «replace» no se tocan: cuentan los compases de ese tema, que no ha cambiado (y en ellos no hay XXS: al menos un
    compás del tema). Devuelve si ha cambiado algo y los avisos."""
    from tm.audio import theme_at

    if old_unit is None or not timeline.fixed(project):
        return False, []
    changed, notices = False, []
    for k, item in enumerate(project.edit.items):
        if theme_at(project, k + 1):
            continue
        moved, notice = _keep_named(project, item, k + 1, old_unit)
        changed |= moved
        notices += [notice] if notice else []
    return changed, notices


def _keep_named(project: Project, item: EditItem, n: int, old_unit: int) -> tuple[bool, str | None]:
    """`keep_xxs` para un plano (el `n`): su XXS o Muy corto de la canción de `old_unit`, en la de ahora. Devuelve si ha
    cambiado y el aviso, si pasa a un sustituto. También lo usa `ungroup` para la foto que vuelve de un par, que se
    agrupó con otra canción."""
    xxs, _, why = timeline.half_bar(project)
    u = timeline.unit(project)
    name = _named_as(item, old_unit)
    bars, named, notice = item.bars, None, None
    if name == "xxs":
        bars, named = (VERY_SHORT if u == 2 else 1, "xxs") if why else (xxs, None)
        lost = "Muy muy corto"
    elif name == "xs":
        bars, named = (VERY_SHORT, None) if u == 2 else (1, "xs")
        lost = "Muy corto"
    # se dice cuando el sustituto entra ahora: también si los pasos no cambian (un XXS de una lenta, 0,5, que pasa
    # a Muy corto, 0,5 en una rápida, es medio compás más); no si ya lo era (un Muy corto de lenta a lenta)
    if named and (bars, named) != (item.bars, item.named):
        notice = f"El plano {n} pasa a {_name(bars, u)}: con la canción nueva no hay {lost}."
    if (bars, named) == (item.bars, item.named):
        return False, notice
    item.bars, item.named = bars, named
    return True, notice


def _refit(project: Project, cause: str, keep: int | None = None) -> list[str]:
    """`timeline.fit_footage` y sus avisos (`lowered`)."""
    changes = timeline.fit_footage(project, keep=keep)
    return lowered(changes, cause, timeline.unit(project) if changes else 1)


def _notices(slug: str) -> Path:
    return config.project_dir(slug) / "notices.json"


def keep_notices(slug: str, lines: list[str]) -> None:
    """Guarda avisos para la próxima lectura del storyboard, fuera de project.json (leerlos no lo cambia). Quien llama
    tiene el cerrojo y ya ha guardado el proyecto."""
    if not lines:
        return
    path = _notices(slug)
    tmp = path.with_name(f".notices.{os.getpid()}.json")
    tmp.write_text(json.dumps(_read_notices(path) + lines, ensure_ascii=False))
    os.replace(tmp, path)


def _read_notices(path: Path) -> list[str]:
    """Los avisos guardados; si no hay o el archivo está roto, ninguno (un aviso perdido no tumba ninguna orden)."""
    try:
        lines = json.loads(path.read_text())
    except (OSError, ValueError):
        return []
    return [x for x in lines if isinstance(x, str)] if isinstance(lines, list) else []


def take_notices(slug: str) -> list[str]:
    """Los avisos pendientes, una sola vez: se borran al leerlos."""
    path = _notices(slug)
    if not path.exists():
        return []
    with locked(slug):
        lines = _read_notices(path)
        path.unlink(missing_ok=True)
    return lines


def timeline_for(project: Project, style: dict) -> Timeline:
    """La línea de tiempo del montaje tal como está ahora (la guardada puede ser de antes: tm edit la borra y tm music
    choose no la rehace). Si se pasa de la canción, igual (la música se acaba antes). Refused si falta algo o si un
    montaje de antes no cabe en la canción."""
    why = missing(project)
    if why:
        raise Refused(why)
    try:
        return timeline.build(project, style, overflow=True)
    except ValueError as e:
        raise Refused(_sentence(str(e))) from e


def _steps(project: Project) -> tuple[int, int]:
    """(compases por paso, tiempos por compás) de Corto/Normal/Largo con la canción elegida, como en timeline.build."""
    music = timeline._chosen_music(project)
    _, _, bpb, unit = timeline._fixed_grid(music.analysis, timeline._window(project, music)[0])
    return unit, bpb


def thumb(project: Project, it) -> str | None:
    """Miniatura del plano. Fotos y pares: la vista previa de Fotos. Vídeos: el fotograma del principio del tramo (un
    poco después, para no coger un primer fotograma negro o borroso), 480 px de ancho, en cache/board por uuid y
    segundo (reordenar o cambiar la duración no la invalida si el principio es el mismo); de la copia ligera si la hay."""
    a = next((x for x in project.assets if x.uuid == it.uuid), None)
    if a is None:  # una tarjeta o un negro: sin miniatura
        return None
    preview = a.previews[0] if a.previews else None
    if it.kind != "video" or it.src_in is None or it.src_out is None:
        return preview
    at = it.src_in + min(0.3, (it.src_out - it.src_in) / 4)
    out = config.project_dir(project.slug) / "cache" / "board" / f"{a.uuid}_{at:.2f}.jpg"
    if out.exists():
        try:
            os.utime(out)  # en uso: que otro `tm board` no la borre por vieja
        except OSError:
            pass
        return str(out)
    proxy = config.project_dir(project.slug) / "cache" / "proxy" / f"{a.uuid}.mp4"
    src = proxy if proxy.exists() else (Path(a.original) if a.original and Path(a.original).exists() else None)
    if src is None:
        return preview
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(f".{out.stem}.{os.getpid()}.jpg")  # otra petición puede estar leyéndola a la vez
    r = subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{at:.3f}", "-i", str(src),
                        "-frames:v", "1", "-vf", "scale=480:-2", str(tmp)], capture_output=True)
    if r.returncode != 0 or not tmp.exists():
        tmp.unlink(missing_ok=True)
        return preview
    os.replace(tmp, out)
    return str(out)


def _preview(a) -> str | None:
    return a.previews[0] if a and a.previews else None


THUMB_GRACE_S = 60  # una miniatura más reciente puede ser de otro proceso que aún la va a devolver


def _prune_thumbs(project: Project, shots: list[dict]) -> None:
    """Borra de cache/board las miniaturas que ningún plano usa ya (las de antes de cambiar el tramo, o con el nombre
    de antes). `tm board` corre fuera del cerrojo, también el de Claude: solo se borran las de más de un minuto, y
    los temporales de otra petición (empiezan por punto) no se tocan. Una carpeta que es un enlace no se recorre."""
    folder = config.project_dir(project.slug) / "cache" / "board"
    if folder.is_symlink() or not folder.is_dir():
        return
    keep = {Path(s[k]).name for s in shots for k in ("thumb", "pair_thumb") if s[k]}
    old = time.time() - THUMB_GRACE_S
    for f in folder.glob("*.jpg"):
        try:
            if not f.name.startswith(".") and f.name not in keep and not f.is_symlink() and f.stat().st_mtime < old:
                f.unlink()
        except OSError:
            continue


def _song(project: Project, tl: Timeline, fixed_bpb: int | None) -> dict:
    """La canción en el tramo del vídeo, con los tiempos relativos al inicio del vídeo."""
    music = next(m for m in project.music if m.id == tl.music_id)
    a, s0, d = music.analysis, tl.music_offset, tl.duration
    mix = getattr(tl, "mix", None)
    beats, downs, high, drop = timeline._section(a, s0, s0 + (mix["pieces"][0]["span"][1] if mix else d))
    if mix:  # con otros audios: lo que suena debajo de cada tramo, y un tramo más por audio
        return {"title": music.title, "bpm": a.bpm, "bpb": fixed_bpb or timeline._bpb(beats, downs), "offset": s0,
                "duration": d, "sections": _mixed_sections(project, mix), "drop": round(drop, 3) if drop is not None
                else None}
    sections = []
    for s in a.sections:
        start, end = max(s.start, s0) - s0, min(s.end, s0 + d) - s0
        if end - start <= 1e-6:
            continue
        samples = [start + (end - start) * (j + 0.5) / 20 for j in range(20)]
        kind = "high" if 2 * sum(high(t) for t in samples) >= len(samples) else "calm"
        sections.append({"label": s.label, "start": round(start, 3), "end": round(end, 3), "kind": kind})
    return {"title": music.title, "bpm": a.bpm, "bpb": fixed_bpb or timeline._bpb(beats, downs), "offset": s0,
            "duration": d, "sections": sections, "drop": round(drop, 3) if drop is not None else None}


def _mixed_sections(project: Project, mix: dict) -> list[dict]:
    """Las partes tranquilas e intensas de lo que suena debajo de los planos (la canción y cada «replace», cada uno en
    su tramo del montaje, sin solaparse) y, detrás, un tramo por cada otro audio: `kind` «replace» u «over», con su
    `id` y su `title`."""
    music = {m.id: m for m in project.music}
    out, extra = [], []
    for p in mix["pieces"]:
        m = music[p["id"]]
        a0, a1 = p["span"]
        if p["kind"] != "over":
            src0 = p["src_in"] + (a0 - p["t_in"])  # segundo de su canción en el compás donde entra
            high = timeline._high_mask(m.analysis, src0, src0 + max(a1 - a0, 0.1))
            for s in m.analysis.sections:
                start, end = max(s.start - src0 + a0, a0), min(s.end - src0 + a0, a1)
                if end - start <= 1e-6:
                    continue
                samples = [start - a0 + (end - start) * (j + 0.5) / 20 for j in range(20)]
                kind = "high" if 2 * sum(high(t) for t in samples) >= len(samples) else "calm"
                out.append({"label": s.label, "start": round(start, 3), "end": round(end, 3), "kind": kind})
        if p["kind"] != "song":
            extra.append({"kind": p["kind"], "id": m.id, "title": m.title, "label": m.title, "start": round(a0, 3),
                          "end": round(a1, 3)})
    quiet = [{"kind": "silence", "label": "Silencio", "start": round(a, 3), "end": round(b, 3)}
             for a, b in mix.get("gaps", [])]  # donde no suena nada (`music_out`)
    return out + quiet + extra


def _too_long(seconds: float, project: Project | None = None) -> str:
    """El montaje se pasa de lo que suena debajo: la canción, o el «replace» que se queda sin golpes (con `project`)."""
    title = timeline.overrun_title(project) if project is not None else None
    if title:
        return (f"«{title}» se queda sin golpes {_secs(seconds)} s antes que sus planos: empieza su tramo antes o acorta "
                f"algún plano.")
    return f"La canción se acaba {_secs(seconds)} s antes que el montaje: acorta algún plano."


def _holds(project: Project, tl: Timeline) -> list[float]:
    """Segundos de último fotograma quieto de cada plano, con la misma cuenta que el render (incluido lo que el plano
    sigue debajo de la transición siguiente)."""
    from tm.render import montage_props

    props = montage_props(project.model_copy(update={"timeline": tl}), "draft",
                          lambda m: {"file": "", "look": None, "hold_s": m.hold}, None)
    return [i.get("hold_s", 0.0) for i in props["items"]]


def _inside(project: Project) -> set[str]:
    """Lo que está en la despensa («in»), como la lee `tm pantry`: en un proyecto de antes, lo que ya está en el montaje."""
    from tm.pantry import _in_edit, _legacy

    if _legacy(project):
        return _in_edit(project)
    return {a.uuid for a in project.assets if a.pantry is True or a.sure}


def unused(project: Project) -> list[dict]:
    """«Fuera del montaje»: lo de la despensa que ningún plano usa (ni como `uuid` ni como `pair_with`), por hora. Lo
    que Claude dejó fuera entre el material y el storyboard; la persona puede volver a meterlo."""
    from tm.pantry import _in_edit

    inside, used = _inside(project), _in_edit(project)
    out = []
    for a in sorted(project.assets, key=lambda x: x.created):
        if a.uuid not in inside or a.uuid in used:
            continue
        w = _story_window(a)  # la vista en grande de la app enseña el tramo que usaría «Añadir»
        out.append({"uuid": a.uuid, "kind": a.kind, "thumb": _preview(a), "created": a.created.isoformat(),
                    "duration": a.duration, "what": _what(a), "window": list(w) if w else None,
                    "original": a.original if a.kind == "video" else None})
    return out


def _what(a: Asset) -> str | None:
    """Qué es, en una línea del guion del director: su descripción, o en un vídeo el texto de su tramo estrella (o del
    primero que no es `avoid`, el mismo que `_story_window`)."""
    if a.description:
        return a.description
    beat = next((b for b in a.story if b.get("star")), None) or next((b for b in a.story if not b.get("avoid")), None)
    return beat.get("text") if beat else None


def _learn_fps(project: Project) -> None:
    """Los fps de los vídeos del montaje que aún no se saben (un montaje de antes: los guardaba tm analyze-videos), en
    `project` y sin guardarlo (leer el storyboard no escribe el proyecto): del original una sola vez, y luego de
    `cache/fps.json`. El interruptor de cámara lenta de cada plano depende de ellos."""
    used = {i.uuid for i in project.edit.items} if project.edit else set()
    todo = [x for x in project.assets if x.uuid in used and x.kind == "video" and x.fps is None and x.original]
    if not todo:
        return
    cache = config.project_dir(project.slug) / "cache" / "fps.json"
    try:
        seen = json.loads(cache.read_text())
    except (OSError, ValueError):
        seen = {}
    fresh = False
    for x in todo:
        if isinstance(seen.get(x.uuid), (int, float)):
            x.fps = seen[x.uuid]
        elif known_fps(x) is not None:
            seen[x.uuid], fresh = x.fps, True
    if fresh:
        cache.parent.mkdir(parents=True, exist_ok=True)
        tmp = cache.with_name(f"{cache.name}.{os.getpid()}.tmp")
        tmp.write_text(json.dumps(seen))
        tmp.replace(cache)


def board(project: Project, style: dict, notices: list[str] = ()) -> dict:
    """El storyboard en JSON para la app. No guarda nada en el proyecto (la app vigila project.json); solo hace las
    miniaturas y borra las viejas de cache/board. `notices` (de
    `take_notices`) van a `warnings`."""
    _learn_fps(project)
    needs = bool(project.edit and project.edit.items) and not fixed(project)
    # Sin storyboard no hay nada que redondear: la app enseña `missing` (normalize fallaría por lo mismo).
    out = {"ready": False, "missing": None, "needs_normalize": False, "shots": [], "parts": [], "song": None,
           "total_s": None, "target_s": project.target_seconds, "overflow_s": 0.0, "warnings": [], "look": None,
           "unused": unused(project), "intro": None, "end": None, "song_fit": None, "unit": None,
           "by": who()}  # quien usa la app: la app escribe con él el «por qué» de lo que cambia (como `replace`)
    try:
        tl = timeline_for(project, style)
    except Refused as e:
        return {**out, "missing": str(e)}
    steps = _steps(project) if not needs else None
    spare = timeline.spare_beats(project) if steps else 0
    room = _room_beats(project, steps) if steps else {}  # lo que se puede sacar haciendo sitio (`_make_room`)
    free = sum(room.values())
    musts = {m["uuid"] for m in project.must_haves if m.get("uuid")}
    holds = _holds(project, tl)
    assets = {a.uuid: a for a in project.assets}
    # con un «replace», los planos de encima cuentan en su rejilla: sus tiempos, su unidad, su compás
    W = timeline._walk(project, [i.bars for i in project.edit.items], overflow=True) \
        if steps and getattr(tl, "mix", None) else None
    walked = W["beats"] if W else None
    runs = timeline.shot_runs(project, W) if W else None
    quiet = W["silent"] if W else [False] * len(project.edit.items)
    bar = timeline.song_left(project)[2] if steps else None
    from tm.audio import xxs_refusal

    shots = []
    intro = timeline.beatless_intro(project) if steps else None
    for n, (item, it, hold) in enumerate(zip(project.edit.items, tl.items, holds), 1):
        if quiet[n - 1] or not item.media or item.bars is None:  # en silencio, o una tarjeta o un negro
            shots.append(_plain_shot(project, n, item, it, quiet[n - 1], runs[n - 1] if runs else None, steps, bar,
                                     walked[n - 1] if walked else None))
            continue
        fs = footage_s(project, item)
        video = it.kind == "video"
        # «Hasta que entra el ritmo» si la persona lo eligió y sigue siéndolo (no un largo que coincide)
        chosen = (n == 1 and item.named == "intro" and intro is not None and _whole(item.bars, steps[0]) == intro[0])
        r = runs[n - 1] if runs else None
        theme = r.music.title if r is not None and r.track is not None else None
        here = (r.unit, r.bpb) if theme else steps  # (compases por paso, tiempos por compás) donde suena el plano
        shots.append({
            "n": n, "uuid": it.uuid, "kind": it.kind,
            # sobre un «replace», lo que suena: compases enteros del tema (menos de uno suena uno, `timeline._walk`)
            "bars": _step(walked[n - 1] / r.bpb / r.unit) if theme else _step(item.bars) if steps else item.bars,
            "beats": walked[n - 1] if walked else round(item.bars * steps[0] * steps[1]) if steps else None,
            "seconds": round(it.t_out - it.t_in, 3), "t_in": it.t_in, "t_out": it.t_out,
            "act": item.act, "hero": item.emphasis == "hero", "must": item.uuid in musts or item.pair_with in musts,
            "thumb": thumb(project, it), "why": item.why, "shot": item.shot,
            # un par: la miniatura de la segunda foto, para enseñar las dos
            "pair_uuid": it.pair_uuid, "pair_thumb": _preview(assets.get(it.pair_uuid)) if it.pair_uuid else None,
            # la duración que recupera la segunda foto al desagrupar (null: la del par)
            "pair_bars": _pair_bars(item, steps),
            "footage_s": round(fs, 3) if fs is not None else None,
            "speed": it.speed if video else None, "hold_s": hold if video else None,
            "slowmo": _slowmo(item, assets.get(it.uuid)),
            # tramo del vídeo que usa el plano (el mismo cálculo que el render, `timeline._fit_clip`; el congelado acaba en
            # su último fotograma) y lo que dura el vídeo entero
            "clip_s": round(assets[it.uuid].duration, 3) if video and assets[it.uuid].duration else None,
            "src_in": round(it.src_in, 3) if video and it.src_in is not None else None,
            "src_out": round(it.src_out, 3) if video and it.src_out is not None else None,
            "max_bars": timeline.max_bars(project, item, n - 1) if steps else None,
            # «Otro»: sus compases enteros (None si no lo son: Muy corto con una canción lenta), y hasta cuántos puede
            # llegar: lo que llena su vídeo y lo que queda de canción (nunca menos de lo que dura ya)
            "bars_exact": walked[n - 1] // r.bpb if theme else _whole(item.bars, here[0]) if steps else None,
            "max_exact": _max_exact(project, item, n, here,
                                    timeline.run_beats_left(W, r) if W else spare + free - room.get(n - 1, 0),
                                    walked[n - 1] if theme else None) if steps else None,
            # el tope del vídeo solo, en compases enteros (None en fotos): la regla de la app lo marca discontinuo
            "clip_bars": timeline.max_whole_bars(project, item, n - 1) if steps else None,
            "transition": it.transition_in,
            # el sonido del propio clip (0 sin él); None en fotos
            "natural_audio": item.natural_audio if video else None,
            "intro": chosen,
            # «Hasta el final de la canción» (el último plano, `set_end`): sus segundos van en `seconds`
            "end": n == len(project.edit.items) and item.named == "end",
            # lo que suena debajo: compases por paso, lo que dura un compás y, sobre un «replace», su título y por qué
            # no hay XXS (el XXS es medio compás de la canción del montaje): la app no lo adivina
            "unit": here[0] if steps else None,
            "bar_s": round(r.bar_s if theme else bar, 4) if steps else None,
            "theme": theme,
            "xxs_block": xxs_refusal(n, theme) if theme else None,
            "silent": False, "card": None,
            **({"sides": sides} if (sides := _sides(item, it, assets)) else {}),
        })
    _prune_thumbs(project, shots)
    over = timeline.overrun(project)[1]
    warnings = lint(project.model_copy(update={"timeline": tl}), style)
    e = project.edit  # `look`: lo que, además de los planos, cambia la vista previa
    look = {"style": e.style, "title": e.title, "subtitle": e.subtitle, "opening": e.opening}
    xxs = timeline.half_bar(project) if steps else None
    s0, end, bar = timeline.song_left(project)
    end += timeline.after_song(tl)  # con un silencio, la canción entera y lo que la sigue (silencio y tema)
    return {**out, "ready": True, "needs_normalize": needs, "shots": shots, "look": look,
            # compases por paso (Corto = `unit` compases): la app no lo adivina por los tiempos de un plano
            "unit": steps[0] if steps else None,
            "intro": {"bars": intro[0], "seconds": intro[1]} if intro else None,
            # «Hasta el final de la canción» para el último plano: lo que duraría y, si no se puede, por qué (None si
            # empieza en el último golpe o después, o en silencio)
            "end": _end_offer(project) if steps else None,
            # Muy muy corto: sus pasos con esta canción, cuánto dura y, si no se ofrece, por qué
            "xxs": {"bars": xxs[0], "seconds": xxs[1], "block": xxs[2]} if xxs else None,
            # «Que dure lo que la canción»: lo que dura entera desde donde empieza el montaje, un compás (lo que hace
            # falta para ofrecer ajustarse) y el objetivo de antes del ajuste (None sin ajuste)
            "song_fit": {"song_s": round(end - s0, 2), "bar_s": round(bar, 2),
                         "was": (fitted(project) or {}).get("target_was")},
            "parts": [{"title": i.act, "first": n} for n, i in enumerate(project.edit.items, 1) if i.act],
            "song": _song(project, tl, steps[1] if steps else None), "total_s": tl.duration, "overflow_s": over,
            "warnings": ([_too_long(over, project)] if over else []) + list(notices) + warnings}


def _plain_shot(project: Project, n: int, item: EditItem, it, quiet: bool, r, steps, bar, beats) -> dict:
    """Un plano en silencio (dura sus segundos: su regla va en segundos), o una tarjeta o un negro sobre música (cuenta
    compases, pero no tiene material que lo limite). La tarjeta lleva su texto: la página lo enseña, no lo cambia (lo
    escribe Claude)."""
    media = item.media
    theme = r.music.title if r is not None and r.track is not None else None
    here = (r.unit, r.bpb) if theme else steps
    video = it.kind == "video"
    asset = next((a for a in project.assets if a.uuid == item.uuid), None) if media else None
    return {
        "n": n, "uuid": it.uuid if media else item.key, "kind": it.kind,  # una tarjeta o un negro: su `key`
        "bars": None if quiet or item.bars is None else _step(beats / r.bpb / r.unit) if theme else _step(item.bars),
        "beats": None if quiet else beats if beats is not None else None,
        "seconds": round(it.t_out - it.t_in, 3), "t_in": it.t_in, "t_out": it.t_out,
        "act": item.act, "hero": item.emphasis == "hero", "must": False,
        "thumb": thumb(project, it) if media else None, "why": item.why, "shot": item.shot,
        "pair_uuid": it.pair_uuid, "pair_thumb": _preview(next((a for a in project.assets if a.uuid == it.pair_uuid),
                                                               None)) if it.pair_uuid else None,
        "pair_bars": None, "footage_s": None, "speed": it.speed if video else None, "hold_s": 0.0 if video else None,
        "slowmo": _slowmo(item, asset) if video else None,
        "clip_s": round(asset.duration, 3) if video and asset and asset.duration else None,
        "src_in": round(it.src_in, 3) if video and it.src_in is not None else None,
        "src_out": round(it.src_out, 3) if video and it.src_out is not None else None,
        "max_bars": None, "bars_exact": None if quiet or not steps or item.bars is None else
        _whole(item.bars, here[0]), "max_exact": None, "clip_bars": None,
        "transition": it.transition_in, "natural_audio": item.natural_audio if video else None, "intro": False, "end": False,
        "unit": None if quiet or not steps else here[0],
        "bar_s": None if quiet or not steps else round(r.bar_s if theme else bar, 4),
        "theme": theme, "xxs_block": None,
        "silent": quiet, "card": getattr(it, "card", None),
    }


def _max_exact(project: Project, item: EditItem, n: int, steps: tuple[int, int], spare: int,
               played: int | None = None) -> int:
    """«Otro»: hasta cuántos compases enteros llega el plano. `played`, los tiempos que suena sobre un «replace»
    (`timeline._walk`: al menos un compás del tema, aunque `bars` diga menos)."""
    unit, bpb = steps
    beats = played if played is not None else round(item.bars * unit * bpb)
    now = beats // bpb if played is not None else _whole(item.bars, unit) or 1
    song = (beats + spare) // bpb
    clip = timeline.max_whole_bars(project, item, n - 1)
    return max(now, min(song, clip) if clip is not None else song)


def normalize(project: Project, style: dict) -> list[dict]:
    """Redondea el montaje a Corto/Normal/Largo y rehace su línea de tiempo. Cambia `project`; quien llama guarda."""
    why = missing(project)
    if why:
        raise Refused(why)
    try:
        changes = timeline.normalize(project, style)
    except ValueError as e:
        raise Refused(_sentence(str(e))) from e
    project.timeline = timeline_for(project, style)
    return [{"n": k + 1, "from": before, "to": after} for k, before, after in changes]


def _check(project: Project, *ns: int) -> None:
    why = missing(project)
    if why:
        raise Refused(why)
    if not fixed(project):
        raise Refused(f"Primero hay que redondear las duraciones: tm board {project.slug} normalize.")
    count = len(project.edit.items)
    for n in ns:
        if not 1 <= n <= count:
            raise Refused(f"No hay plano {n}: el montaje tiene {count}.")


def _not_in_the_silence(project: Project, n: int, what: str) -> None:
    """Una tarjeta, un negro o un plano en el silencio después de un `music_out` duran sus `seconds`, que pone Claude:
    la app y tm no les cambian el largo, ni los cambian por otro ni los agrupan."""
    item = project.edit.items[n - 1]
    if not item.media:
        raise Refused(f"El plano {n} es {'una tarjeta' if item.card is not None else 'un negro'}: no se puede {what}.")
    if n - 1 in _silent(project):
        raise Refused(f"El plano {n} va en silencio, después de que acabe la música: dura sus segundos; no se puede "
                      f"{what}.")


def _silent(project: Project) -> set[int]:
    tl = timeline.timeline_silent(project)
    return {k for k, q in enumerate(tl) if q}


def set_bars(project: Project, n: int, bars: float, style: dict) -> tuple[str, list[str]]:
    """Plano `n` (desde 1) a Muy muy corto, Muy corto, Corto, Normal o Largo; rehace la línea de tiempo. Devuelve la frase para
    Claude y los avisos de los planos de después que bajan porque, movidos, su vídeo ya no los llena
    (`timeline.fit_footage`). Nunca más de lo que llena su vídeo (`timeline.max_bars`), salvo para acortar uno que ya
    se pasaba (de antes de la regla). Un montaje que se pasa de la canción se deja acortar, aunque siga pasándose;
    alargarlo no. Muy corto es medio Corto: solo cuando Corto son dos compases, para que siga cortando en compás. Muy
    muy corto es medio compás (`timeline.half_bar`: 0,25 pasos si Corto son dos compases, 0,5 si es uno), solo si el
    compás tiene mitad y medio compás se ve en una tele; uno que ya lo era se puede dejar igual."""
    if bars not in (XXS_FAST, *STEPS):
        raise Refused("La duración, en pasos de Corto, es 0.25 o 0.5 (Muy muy corto: medio compás), 0.5 (Muy corto), "
                      "1 (Corto), 2 (Normal) o 3 (Largo).")
    _check(project, n)
    _not_in_the_silence(project, n, "cambiar su duración")
    item = project.edit.items[n - 1]
    xxs, _, why = timeline.half_bar(project)
    r = _run(project, n)
    if r is not None:  # sobre un «replace», los pasos son del tema: al menos un compás suyo (no hay XXS)
        from tm.audio import xxs_refusal

        if bars * r.unit < 1 - 1e-9:
            raise Refused(xxs_refusal(n, r.music.title))
    elif bars == xxs:
        if why and item.bars != bars:
            raise Refused(why)
    elif bars == XXS_FAST:
        raise Refused("Con esta canción Corto es un solo compás: 0.25 sería un cuarto de compás. Muy muy corto es 0.5.")
    top = timeline.max_bars(project, item, n - 1)
    if bars > top and bars >= item.bars:
        secs = f"{footage_s(project, item):.1f}".replace(".", ",")
        raise Refused(f"El vídeo del plano {n} solo da para {secs} s: como mucho {LABELS[top]}.")
    return _set_length(project, n, bars, style)


def set_whole_bars(project: Project, n: int, k: int, style: dict) -> tuple[str, list[str]]:
    """«Otro»: plano `n` (desde 1) a `k` compases enteros (`bars` = k ÷ unidad: los pasos con nombre son k × unidad, y
    medio para Muy corto, así que 2 compases en una canción rápida es Corto). Mismas reglas que `set_bars`: nunca más
    de lo que llena su vídeo (`timeline.max_whole_bars`) salvo para acortar, y alargar no puede pasarse de la
    canción."""
    _check(project, n)
    _not_in_the_silence(project, n, "cambiar su duración")
    if k < 1:
        raise Refused("Un plano dura al menos un compás.")
    r = _run(project, n)
    bars = k / (r.unit if r is not None else timeline.unit(project))  # sobre un «replace», pasos del tema
    if bars in STEPS:
        return set_bars(project, n, bars, style)
    item = project.edit.items[n - 1]
    top = timeline.max_whole_bars(project, item, n - 1)
    if top is not None and k > top and bars >= item.bars:
        secs = f"{footage_s(project, item):.1f}".replace(".", ",")
        raise Refused(f"El vídeo del plano {n} solo da para {secs} s: como mucho {top} compases.")
    return _set_length(project, n, int(bars) if float(bars).is_integer() else bars, style)


def set_intro(project: Project, n: int, style: dict) -> tuple[str, list[str]]:
    """«Hasta que entra el ritmo»: el plano 1 dura los compases de la intro sin pulso de la canción
    (`timeline.beatless_intro`), y se apunta que es eso (`named`), no un largo que coincide. Se pierde al cambiar el
    largo, la canción o el tramo."""
    if n != 1:
        raise Refused("Solo el plano 1 puede durar hasta que entra el ritmo.")
    _check(project, n)
    intro = timeline.beatless_intro(project)
    if not intro:
        raise Refused("Esta canción no tiene una intro sin ritmo.")
    _, notices = set_whole_bars(project, 1, intro[0], style)
    project.edit.items[0].named = "intro"
    return f"Plano 1 dura hasta que entra el ritmo ({intro[0]} compases).", notices


def _end_offer(project: Project) -> dict | None:
    """Lo que la app ofrece como «Hasta el final de la canción» en el último plano (`set_end`): {"seconds", "block"}."""
    n = len(project.edit.items)
    item = project.edit.items[-1]
    if not item.media or n - 1 in _silent(project):
        return None
    secs = timeline.end_seconds(project)
    if secs is None:
        return None
    have = footage_s(project, item)
    block = (f"El vídeo solo da para {_secs(have)} s; hasta el final de la canción hacen falta {_secs(secs)} s."
             if have is not None and have < secs - 1 / timeline.FPS else None)
    return {"seconds": secs, "block": block}


def set_end(project: Project, n: int, style: dict) -> tuple[str, list[str]]:
    """«Hasta el final de la canción»: el último plano dura desde su corte hasta el final natural de lo que suena debajo
    (`timeline.end_seconds`), encaje o no en compases, y la música acaba sola, sin fundido. Se apunta como `named`; sus
    pasos se quedan como estaban (no cuentan) y vuelven al elegir otro largo. Un vídeo, solo si su material da para
    tanto."""
    _check(project, n)
    if n != len(project.edit.items):
        raise Refused("Solo el último plano puede durar hasta el final de la canción.")
    _not_in_the_silence(project, n, "hacerlo durar hasta el final de la canción")
    offer = _end_offer(project)
    if offer is None:
        raise Refused(f"El plano {n} empieza en el último golpe de la canción o después: no le queda canción.")
    if offer["block"]:
        raise Refused(f"Plano {n}: {offer['block']}")
    secs, item = offer["seconds"], project.edit.items[n - 1]
    for i in project.edit.items[:-1]:  # solo cuenta en el último
        if i.named == "end":
            i.named = None
    item.named = "end"
    item.touched = max((i.touched or 0 for i in project.edit.items), default=0) + 1
    project.timeline = timeline_for(project, style)
    return f"Plano {n} dura hasta el final de la canción ({_secs(secs)} s).", []


def _set_length(project: Project, n: int, bars: float, style: dict) -> tuple[str, list[str]]:
    """El plano `n` a `bars` pasos, y apunta que lo eligió la persona (`touched`). Si con eso el montaje se pasa más de
    la canción, acorta otros (`_make_room`) o, si ni así cabe, no se hace. Avisos de los que bajan."""
    before = timeline.overrun(project)[0]
    was = _lengths(project)
    item = project.edit.items[n - 1]
    item.bars = bars
    item.named = None  # lo que elige ahora es lo que vale, también al cambiar de canción
    item.touched = max((i.touched or 0 for i in project.edit.items), default=0) + 1
    room = _fit(project, before, {n - 1})
    notices = _refit(project, "length", keep=n - 1)
    project.timeline = timeline_for(project, style)
    r = _run(project, n)
    unit, bpb = (r.unit, r.bpb) if r is not None else _steps(project)
    said = f"Plano {n} pasa a {_name(bars, unit)} ({round(bars * unit * bpb)} tiempos)."
    return said + _room(project, room, "length", n, was), notices


def _run(project: Project, n: int):
    """El «replace» (`timeline._Run`) que suena bajo el plano `n` (desde 1), o None si suena la canción."""
    runs = timeline.shot_runs(project)
    r = runs[n - 1] if runs and 1 <= n <= len(runs) else None
    return r if r is not None and r.track is not None else None


def _parts(items) -> list[str | None]:
    """Parte de la historia de cada plano: la del último `act` hasta él (None antes del primero)."""
    current, out = None, []
    for i in items:
        current = i.act or current
        out.append(current)
    return out


def _reanchor(project: Project, was: list, acts: list, key=id) -> None:
    """Los otros audios, a su frontera de la historia en cuanto cambia la lista (`tm.audio.reanchor`), antes de que
    nada mida la canción con ellos (`overrun`, `_refit`). `key` dice qué es el mismo plano."""
    from tm.audio import reanchor, reanchor_endings

    reanchor_endings(project, was, key=key, acts=acts)
    reanchor(project, was, key=key, acts=acts)
    why = outside_the_silence(project)
    if why:  # quien llama no guarda: el montaje se queda como estaba
        raise Refused(why)


QUIET_ONLY = "Un cartel o un negro solo puede ir en el silencio entre la canción y el tema."


def outside_the_silence(project: Project) -> str | None:
    """Una tarjeta o un negro fuera del silencio (sobre la canción o sobre un tema): la frase para la persona; None si
    no hay ninguno. Lo comprueban los cambios de la lista de planos (`_reanchor`) y `tm edit`."""
    items = project.edit.items if project.edit else []
    if all(i.media for i in items):
        return None
    try:
        quiet = timeline.timeline_silent(project) if timeline.fixed(project) else [False] * len(items)
    except ValueError:
        return None
    return QUIET_ONLY if any(not i.media and not q for i, q in zip(items, quiet)) else None


def _take(items: list, k: int):
    """Saca el plano `k` (desde 0). Si era cabeza de una parte, su `act` pasa al siguiente plano de su parte (si no
    queda ninguno, la parte desaparece)."""
    moved = items.pop(k)
    if moved.act:
        if k < len(items) and not items[k].act:  # el siguiente de su parte hereda la cabecera
            items[k].act = moved.act
        moved.act = None
    return moved


def _insert(items: list, item, t: int, part: str | None, to: int) -> None:
    """Mete `item` (sin `act`) en el hueco `t` (desde 0): entra en la parte del hueco donde cae (si cae en el primer
    hueco de una parte, pasa a ser su cabeza y la de antes queda segunda). En la frontera entre dos partes, `part` dice
    a cuál va; `to` es la posición para el mensaje si no está en esa parte."""
    head = items[t].act if t < len(items) else None  # cae en el primer hueco de esa parte
    prev = _parts(items)[t - 1] if t > 0 else None  # o al final de la parte anterior
    if part is not None and part not in (head, prev):
        known = {x for x in _parts(items) if x}
        raise Refused(f"No hay ninguna parte «{part}»." if part not in known else
                      f"La posición {to} no está en «{part}».")
    if head and (part is None or part == head):
        item.act, items[t].act = head, None
    items.insert(t, item)


def move(project: Project, n: int, to: int, style: dict, part: str | None = None) -> tuple[str, list[str]]:
    """Lleva el plano `n` a la posición `to` (desde 1) y rehace la línea de tiempo. Devuelve la frase para Claude, o
    "" si no cambia nada (quien llama no guarda), y los avisos de los planos que bajan porque donde caen ahora su
    vídeo no los llena (`timeline.fit_footage`). La frase es solo el cambio; los avisos van aparte (`warnings`).

    Las cabeceras de las partes se quedan con sus partes (`_take`, `_insert`). En la frontera entre dos partes (justo
    antes de la cabeza de B, que también es justo después del último de A), `part` dice a cuál va."""
    _check(project, n, to)
    if n == to and part is None:  # sin sacarlo de su sitio: el último de una parte no pasa a cabeza de la siguiente
        return "", []
    items = project.edit.items
    before = [(id(i), i.act) for i in items]
    old = _parts(items)[n - 1]
    was, acts = list(items), [i.act for i in items]  # `_take` y `_insert` mueven las cabeceras
    moved = _take(items, n - 1)
    t = to - 1
    _insert(items, moved, t, part, to)
    _reanchor(project, was, acts)
    if [(id(i), i.act) for i in items] == before:
        return "", []
    notices = _refit(project, "move")
    project.timeline = timeline_for(project, style)
    new = _parts(items)[t]
    return f"Plano {n} pasa a ser el {to}" + (f", en «{new}»." if new and new != old else "."), notices


# ---- «Fuera del montaje»: quitar un plano, cambiarlo por otra cosa de la despensa, o añadir una ----

def _musts(project: Project) -> set[str]:
    return {m["uuid"] for m in project.must_haves if m.get("uuid")}


def _ids(item: EditItem) -> str:
    """«p0», o «p0 y p4» en un par: los ocho primeros caracteres de cada uuid (Claude los busca así); «tarjeta» o
    «negro» en un plano sin material."""
    if not item.media:
        return "tarjeta" if item.card is not None else "negro"
    return " y ".join(u[:8] for u in (item.uuid, item.pair_with) if u)


def _not_a_must(project: Project, n: int, what: str) -> None:
    item = project.edit.items[n - 1]
    if {item.uuid, item.pair_with} & _musts(project):
        raise Refused(f"El plano {n} no puede faltar (★): no se puede {what}.")


def unmust(project: Project, n: int, style: dict) -> tuple[str, list[str]]:
    """La ★ fuera del plano `n` (de cualquiera de sus fotos): sus imprescindibles salen de la lista como con «Quitar»
    en Imprescindibles (`tm must --remove`), y un guardado de Claude no los devuelve. El plano sigue donde está; ahora
    se puede quitar o cambiar. `musts_ok` no cambia: los demás siguen como la persona los dejó."""
    _check(project, n)
    item = project.edit.items[n - 1]
    gone = [m for m in project.must_haves if m.get("uuid") and m["uuid"] in {item.uuid, item.pair_with}]
    if not gone:
        raise Refused(f"El plano {n} no es imprescindible.")
    project.must_haves = [m for m in project.must_haves if m not in gone]
    texts = [m.get("text") for m in gone]
    project.musts_removed = list(dict.fromkeys([*project.musts_removed, *texts]))
    named = " y ".join(f"«{t}»" for t in texts)
    return f"Plano {n} ({_ids(item)}) ya no es imprescindible: {named}.", []


def _from_pantry(project: Project, key: str) -> Asset:
    """El elemento de la despensa que la persona elige en «Fuera» (uuid o su principio); Refused si no está dentro."""
    from tm.pantry import _resolve

    a = _resolve(project, key)
    if a.uuid not in _inside(project):
        raise Refused(f"{key} no está en el material del montaje.")
    return a


def _story_window(a: Asset) -> tuple[float, float] | None:
    """El tramo de un vídeo que entra en el montaje: el estrella del guion, o el primero que no es `avoid`. El
    storyboard lo amplía o lo recorta a lo que pide su duración (`timeline._material`, `_fit_clip`). Fotos y vídeos
    sin guion, None (el clip entero)."""
    if a.kind != "video":
        return None
    beat = next((b for b in a.story if b.get("star")), None) or next((b for b in a.story if not b.get("avoid")), None)
    return (float(beat["start"]), float(beat["end"])) if beat else None


def _motif(project: Project, gone: set[str], to: str | None) -> str:
    """Si el plano que se va llevaba el motivo, pasa a `to` (el plano nuevo) o se queda sin plano. La frase para Claude."""
    e, said = project.edit, ""
    for field in ("motif_from", "motif_to"):
        if getattr(e, field) in gone:
            setattr(e, field, to)
            said = " El motivo pasa al plano nuevo." if to else " Llevaba el motivo: ya no lo lleva ningún plano."
    return said


def _settle(project: Project) -> None:
    """Un montaje de antes (despensa sin decidir, `pantry._legacy`) lee «en el material» como «en el montaje»: antes de
    quitar, cambiar o añadir, lo que usa pasa a la despensa de verdad (`pantry._settle`, como hace `tm pantry`), para
    que lo que sale quede en «Fuera» y pueda volver."""
    from tm.pantry import _settle as settle

    settle(project)


def shot_key(item: EditItem) -> str:
    """Cómo la app nombra un plano: su uuid, y el de la segunda foto de un par («a+b»); una tarjeta o un negro, su
    `key` («card-…», «black-…»)."""
    if not item.media:
        return item.key or ""
    return item.uuid + (f"+{item.pair_with}" if item.pair_with else "")


def expect_shot(project: Project, to: int | None, n: int | None, expect: str, adding: bool = False) -> None:
    """La app manda qué plano ve en el número que toca (`shot_key`), como `tm must --expect`: si Claude ha guardado
    otro storyboard entretanto, no se cambia otro plano. Para añadir, el plano que está en `to`, o el último si va al
    final o sin `to` (donde le toca por la hora, `by_date`: la app no sabe dónde caerá, pero sí cuál es el último)."""
    items = project.edit.items if project.edit else []
    k = (len(items) if to is None or to > len(items) else to) if adding else n
    if k is None or not 1 <= k <= len(items) or shot_key(items[k - 1]) != expect:
        raise Refused("El storyboard ha cambiado: vuelve a mirarlo.")


def remove(project: Project, n: int, style: dict) -> tuple[str, list[str]]:
    """Quita el plano `n` del montaje: lo que usaba (las dos fotos de un par) vuelve a «Fuera». Una ★ no se quita, y el
    último plano tampoco (el montaje se quedaría sin storyboard)."""
    _check(project, n)
    _settle(project)
    items = project.edit.items
    if len(items) == 1:
        raise Refused("Es el único plano del montaje: no se puede quitar.")
    _not_a_must(project, n, "quitar")
    was, acts = list(items), [i.act for i in items]  # `_take` y `_insert` mueven las cabeceras
    gone = _take(items, n - 1)
    _reanchor(project, was, acts)
    said = f"Plano {n} ({_ids(gone)}) fuera del montaje." + _motif(project, {gone.uuid, gone.pair_with} - {None}, None)
    notices = _refit(project, "move")
    project.timeline = timeline_for(project, style)
    return said, notices


def replace(project: Project, n: int, key: str, style: dict) -> tuple[str, list[str]]:
    """Cambia el plano `n` por `key`, de la despensa: el nuevo se queda su sitio, su parte, su duración y si era el
    plano estrella; nada más del de antes (ni su tramo, velocidad, encuadre, par o sonido, que eran de otro material).
    Un vídeo entra con su tramo del guion (`_story_window`). Una ★ no se cambia."""
    _check(project, n)
    _not_in_the_silence(project, n, "cambiar por otro")
    _settle(project)
    _not_a_must(project, n, "cambiar")
    a = _from_pantry(project, key)
    items = project.edit.items
    old = items[n - 1]
    items[n - 1] = EditItem(uuid=a.uuid, bars=old.bars, named=old.named, act=old.act, emphasis=old.emphasis,
                            window=_story_window(a), why=f"Cambiado por {who()}")
    said = (f"Plano {n} cambiado: ahora es {a.uuid[:8]} (antes {_ids(old)})."
            + _motif(project, {old.uuid, old.pair_with} - {None}, a.uuid))
    notices = _refit(project, "move")
    project.timeline = timeline_for(project, style)
    return said, notices


# ---- Dos fotos en un plano (un par, `pair_with`) y al revés: lo hace la persona desde el «…» del storyboard ----

SIDES = {"left": -1, "right": 1}
JOIN = " · "  # las líneas de las dos fotos en la del par; desagrupar las separa



def _kinds(project: Project, item: EditItem) -> list[str]:
    """Qué es cada lado de un par, izquierda y derecha: "photo" o "video"."""
    kinds = {a.uuid: a.kind for a in project.assets}
    return [kinds.get(u, "photo") for u in (item.uuid, item.pair_with)]


def _two(kinds: list[str]) -> str:
    """«dos fotos», «una foto y un vídeo» o «dos vídeos»."""
    return ("dos fotos", "una foto y un vídeo", "dos vídeos")[kinds.count("video")]


def _single(project: Project, n: int) -> str | None:
    """Por qué el plano `n` no puede entrar en un par (None si puede, foto o vídeo): una tarjeta, un negro o un plano
    que ya es un par."""
    item = project.edit.items[n - 1]
    if not item.media:
        return f"El plano {n} es {'una tarjeta' if item.card is not None else 'un negro'}."
    if item.pair_with:
        return f"El plano {n} ya tiene {_two(_kinds(project, item))}."
    return None


def group_refusal(project: Project, n: int, side: str) -> str | None:
    """Por qué el plano `n` no se puede agrupar con su vecino de `side` (None si se puede): los dos, fotos o vídeos
    sueltos de la misma parte. La app dice lo mismo sin preguntar (app/web/board.ts, `groupOptions`)."""
    items = project.edit.items
    m = n + SIDES[side]
    if not 1 <= m <= len(items):
        return f"El plano {n} no tiene ningún plano a la {'izquierda' if side == 'left' else 'derecha'}."
    why = _single(project, m) or _single(project, n)
    if why:
        return why
    parts = _parts(items)
    return f"El plano {m} es de otra parte." if parts[m - 1] != parts[n - 1] else None


def group_expect(project: Project, n: int, side: str, expect: str) -> bool:
    """`--expect` de un agrupar: el plano `n` (como en todo) o las dos fotos que la app ve juntas, la de la izquierda
    primero («a+b», la clave del par que saldrá)."""
    items = project.edit.items
    if 1 <= n <= len(items) and shot_key(items[n - 1]) == expect:
        return True
    m = n + SIDES[side]
    lo, hi = sorted((n, m))
    return 1 <= lo and hi <= len(items) and f"{shot_key(items[lo - 1])}+{shot_key(items[hi - 1])}" == expect


def group(project: Project, n: int, side: str, style: dict) -> tuple[str, list[str]]:
    """El plano `n` y su vecino de `side` pasan a ser un plano con las dos fotos, en el sitio del de la izquierda y con
    su duración (y lo que es: `named`), su parte y su `why` seguido del de la otra (` · `; una vez si es el mismo, como
    tras desagrupar un par de una línea). La otra foto no va a «Fuera»: sigue en el montaje, dentro del par. El montaje
    se acorta lo que duraba la otra. El par recuerda las dos fotos como eran (`pair_was`: el plano de la otra entero,
    y la línea y la estrella de la primera) para devolverlas así al desagrupar. El plano de la izquierda es el mismo
    objeto, y los audios siguen en su sitio de la historia (`_reanchor`, como al quitar)."""
    _check(project, n)
    why = group_refusal(project, n, side)
    if why:
        raise Refused(why)
    items = project.edit.items
    lo, hi = sorted((n, n + SIDES[side]))
    before = timeline_for(project, style).duration
    was, acts = list(items), [i.act for i in items]
    left, right = items[lo - 1], items.pop(hi - 1)  # de la misma parte: nunca es la cabeza de una
    _reanchor(project, was, acts)
    left.pair_with = right.uuid
    # la derecha, con su tramo, su velocidad y su encuadre; sin rampas (un par no las lleva) y mudo, de entrada
    left.pair_window, left.pair_speed, left.pair_frame, left.pair_sound = right.window, right.speed, right.frame, False
    ramp = bool(left.ramp or right.ramp)
    # volver a juntar los dos de un par que se acaba de separar («Deshacer»): con el sonido que tenía
    undo = getattr(left, "pair_undo", None)
    if undo is not None:
        delattr(left, "pair_undo")
    left.pair_was = {"item": right.model_dump(mode="json", exclude_defaults=True, exclude={"pair_was"}),
                     "why": left.why, "emphasis": left.emphasis, "unit": timeline.unit(project),
                     "natural_audio": left.natural_audio, "ramp": left.ramp}
    left.ramp, left.natural_audio = None, 0.0
    if undo and undo.get("with") == right.uuid:
        left.natural_audio, left.pair_sound = undo["natural_audio"], undo["pair_sound"]
    left.why = JOIN.join(dict.fromkeys(x for x in (left.why, right.why) if x)) or None  # una línea igual, una vez
    if right.emphasis == "hero":
        left.emphasis = "hero"
    notices = _refit(project, "move")
    project.timeline = timeline_for(project, style)
    return (f"Plano {lo} con {_two(_kinds(project, left))}{', sin su rampa' if ramp else ''}; el montaje dura "
            f"{_secs(before - project.timeline.duration)} s menos."), notices


def ungroup(project: Project, n: int, style: dict) -> tuple[str, list[str]]:
    """El par del plano `n` vuelve a ser dos planos seguidos de su parte. Un par hecho en la app (`pair_was`): la
    primera, con la duración del par y su propia línea y estrella; la segunda, como era al agrupar (todo su plano; su
    duración, la de entonces pasada a la canción de ahora como cualquier plano al cambiar de canción, `_keep_named`).
    Un par del guion: las dos con la duración del par (y lo que es, salvo «Hasta que entra el ritmo», que es del plano
    1); si su `why` es la unión de dos (` · `), cada una la suya, y si no, las dos la del par. Como añadir: si la
    canción no da para el nuevo, no se hace. Los audios siguen en su sitio de la historia (`_reanchor`): la segunda
    queda del lado del par en cada frontera, así que un audio que empezaba justo después del par sigue después de las
    dos."""
    _check(project, n)
    items = project.edit.items
    pair = items[n - 1]
    if not pair.pair_with:
        raise Refused(f"El plano {n} no tiene dos fotos.")
    before = timeline_for(project, style).duration
    over = timeline.overrun(project)[0]
    lengths = _lengths(project)
    new, memory = _remembered(pair), pair.pair_was or {}
    if new:
        pair.why, pair.emphasis = memory.get("why"), memory.get("emphasis", pair.emphasis)
    else:  # del guion: no se sabe cómo eran (la estrella se queda en la primera)
        lines = pair.why.split(JOIN) if pair.why else []
        first, second = lines if len(lines) == 2 else (pair.why, pair.why)
        new = EditItem(uuid=pair.pair_with, bars=pair.bars, named=pair.named if pair.named != "intro" else None,
                       why=second)
        pair.why = first
    # cada vídeo, como está ahora en el par (su tramo, su velocidad, su encuadre) y con su sonido: el del par si sonaba
    # él, o el que tenía al agrupar; el de la izquierda, también su rampa
    new.window, new.speed, new.frame = pair.pair_window, pair.pair_speed, pair.pair_frame
    sounds = pair.natural_audio if pair.natural_audio > 0 else 0.0
    sounding_right = pair.pair_sound
    if pair.pair_sound and sounds:
        new.natural_audio = sounds
    pair.natural_audio = sounds if sounds and not pair.pair_sound else memory.get("natural_audio") or 0.0
    pair.ramp = memory.get("ramp") or None
    was, acts = list(items), [i.act for i in items]
    pair.pair_with, pair.pair_was = None, None
    pair.pair_window, pair.pair_speed, pair.pair_frame, pair.pair_sound = None, 1.0, None, False
    if sounds:  # para «Deshacer» (volver a juntarlos): el lado que sonaba
        pair.pair_undo = {"with": new.uuid, "natural_audio": sounds, "pair_sound": sounding_right}
    items.insert(n, new)
    _reanchor(project, was, acts, key=lambda x: id(pair) if x is new else id(x))
    from tm.audio import theme_at

    renamed = None
    if memory.get("unit") and timeline.fixed(project) and not theme_at(project, n + 1):
        renamed = _keep_named(project, new, n + 1, memory["unit"])[1]
    room = _fit(project, over, {n - 1, n})
    notices = ([renamed] if renamed else []) + _refit(project, "move")
    project.timeline = timeline_for(project, style)
    more = _secs(project.timeline.duration - before)
    said = f"Plano {n} en dos planos ({n} y {n + 1}); el montaje dura {more} s más."
    return said + _room(project, room, "ungroup", n, lengths), notices


ADDED_BARS = 1  # lo que se añade entra en Corto: es lo que menos mueve el resto; la persona lo alarga si quiere


def by_date(project: Project, a: Asset) -> tuple[int, str | None]:
    """Dónde entra `a` por su hora de captura (`Asset.created`): justo detrás del plano de en medio (del 2 al penúltimo)
    con la hora más tardía que no pasa de la suya, y en la parte de ese vecino. El gancho (el 1) y el cierre (el
    último) no cuentan: el gancho suele ser un salto adelante y el cierre puede ser de cualquier hora. Nunca entra
    delante del 1 ni detrás del último: si nada de en medio es anterior, detrás del 1; si lo es el penúltimo, delante
    del cierre. Un par cuenta por su primera foto (`uuid`). Devuelve (posición desde 1, parte del vecino)."""
    items = project.edit.items
    when = {x.uuid: x.created for x in project.assets}
    middle = range(1, len(items) - 1)
    earlier = [k for k in middle if items[k].uuid in when and when[items[k].uuid] <= a.created]
    k = max(earlier, key=lambda j: (when[items[j].uuid], j)) if earlier else 0  # el vecino (índice desde 0)
    return k + 2, _parts(items)[k]


def add(project: Project, key: str, style: dict, part: str | None = None, to: int | None = None) -> tuple[str, list[str]]:
    """Mete `key`, de la despensa, en el montaje: en la posición `to` (desde 1; hasta una más que los planos que hay),
    con la regla de las partes de `move`; sin `to`, al final de la parte `part`; sin ninguno de los dos, donde le toca
    por la hora de captura (`by_date`). Entra en Corto; un vídeo, con su tramo del guion. Como alargar: si la canción
    no da para él, acorta otros (`_make_room`) y apunta cómo deshacerlo (`undo_room`); si ni así cabe, no entra."""
    _check(project)
    _settle(project)
    a = _from_pantry(project, key)
    items = project.edit.items
    known = _parts(items)
    if to is not None and not 1 <= to <= len(items) + 1:
        raise Refused(f"No hay plano {to}: el montaje tiene {len(items)}.")
    dated = to is None and part is None
    if dated:
        to, part = by_date(project, a)
    elif to is None:
        if part not in known:
            raise Refused(f"No hay ninguna parte «{part}».")
        to = max(k for k, x in enumerate(known) if x == part) + 2
    before = timeline.overrun(project)[0]
    lengths = _lengths(project)
    item = EditItem(uuid=a.uuid, bars=ADDED_BARS, window=_story_window(a), why=f"Añadido por {who()}")
    known_fps(a)  # un vídeo de cámara lenta entra frenado, como en iMovie (`tm.speed.slowmo_speed`)
    item.speed = slowmo_speed(a) or item.speed
    was, acts = list(items), [i.act for i in items]  # `_take` y `_insert` mueven las cabeceras
    if dated and part is None:
        items.insert(to - 1, item)  # sin parte, como su vecino: no pasa a cabeza de la parte siguiente
    else:
        _insert(items, item, to - 1, part, to)
    _reanchor(project, was, acts)
    room = _fit(project, before, {to - 1})
    notices = _refit(project, "move", keep=to - 1)
    project.timeline = timeline_for(project, style)
    new = _parts(items)[to - 1]
    said = f"{a.uuid[:8]} entra como plano {to}" + (f", en «{new}»." if new else ".")
    return said + _room(project, room, "add", to, lengths), notices


# ---- «Hacer sitio»: lo que se alarga, se añade o se desagrupa y no cabe en la canción, cabe acortando otros ----


def _fit(project: Project, before: int, keep: set[int]) -> list[tuple[int, float, float]]:
    """Si el cambio hace que el montaje se pase de la canción más que `before` tiempos, acorta otros (`_make_room`);
    si ni así cabe, no se hace (nada se guarda: probarlo no cuesta). Lo que acortó."""
    after, seconds = timeline.overrun(project)
    if after <= before:
        return []
    room = _make_room(project, before, keep)
    if room is None:
        raise Refused(_too_long(seconds, project))
    return room


def _make_room(project: Project, before: int, keep: set[int]) -> list[tuple[int, float, float]] | None:
    """Baja un paso (Largo a Normal, Normal a Corto; un «Otro», al paso con nombre de debajo) un plano cada vez, hasta
    que el montaje no se pasa de la canción más que `before` tiempos. Cuál, por este orden: lo que va detrás de lo que
    cambia (o de donde entra lo nuevo: la persona ajusta de delante hacia atrás, y lo de delante solo se toca si detrás
    ya no hay de dónde sacar); lo que la persona no ha tocado
    (como lo propuso Claude, o lo que ya acortó tm), y de lo que ha tocado, lo que tocó hace más tiempo (`touched`,
    como una caché LRU: lo que acaba de elegir es lo último que se toca); dentro de eso, el más largo; entre iguales, el
    más lejos de lo que cambia (`keep`, desde 0) y de lo ya acortado, para que los recortes se repartan. Nunca una ★, lo
    que cambia, una tarjeta o un negro, un plano en el silencio, uno sobre un «replace» o uno con nombre («Hasta que
    entra el ritmo»), ni por debajo de Corto (Muy corto y Muy muy corto los elige la persona). Lo acortado deja de
    contar como elegido por la persona. Los cambios (índice, antes, después), o None si ni así cabe."""
    items = project.edit.items
    can = _shortenable(project, keep)

    last = max(keep, default=-1)

    def order(k: int):
        t = items[k].touched
        near = min(abs(k - j) for j in [*keep, *(d for d, _, _ in done)])
        return (k > last, (1, 0) if t is None else (0, -t), items[k].bars, near, -k)

    done: list[tuple[int, float, float]] = []
    while timeline.overrun(project)[0] > before:
        ks = [k for k in range(len(items)) if can(k)]
        if not ks:
            return None
        k = max(ks, key=order)
        old = items[k].bars
        items[k].bars = max(s for s in SHOT_BARS if s < old - 1e-9)
        items[k].named, items[k].touched = None, None
        done.append((k, old, items[k].bars))
    return done


def _shortenable(project: Project, keep: set[int]):
    """Qué planos (índice desde 0) puede acortar `_make_room` sin tocar `keep`, según cómo están ahora."""
    items = project.edit.items
    musts, silent, runs = _musts(project), _silent(project), timeline.shot_runs(project)

    def can(k: int) -> bool:
        it = items[k]
        return (k not in keep and bool(it.media) and k not in silent and not ({it.uuid, it.pair_with} & musts)
                and not (runs and runs[k] is not None) and it.named is None and it.bars > SHOT_BARS[0] + 1e-9)

    return can


def _room_beats(project: Project, steps: tuple[int, int]) -> dict[int, int]:
    """Los tiempos que `_make_room` sacaría de cada plano que puede acortar, si los bajara todos a Corto: con lo que
    queda de canción, hasta dónde puede llegar un plano al alargarlo (el «…»)."""
    unit, bpb = steps
    can = _shortenable(project, set())
    return {k: round((it.bars - SHOT_BARS[0]) * unit * bpb) for k, it in enumerate(project.edit.items) if can(k)}


def _lengths(project: Project) -> list[list]:
    """Lo que `undo_room` devuelve a cada plano: su largo, su nombre y cuándo lo eligió la persona."""
    return [[i.bars, i.named, i.touched] for i in project.edit.items]


def _shape(project: Project) -> list[list]:
    """Lo que `undo_room` comprueba que no ha cambiado: cada plano y su largo."""
    return [[shot_key(i), i.bars] for i in project.edit.items]


def _room(project: Project, room: list, kind: str, n: int, was: list) -> str:
    """La frase de lo que se acortó, y lo que `undo_room` necesita para deshacerlo; nada si no hizo falta."""
    if not room:
        return ""
    project.room = {"kind": kind, "n": n, "was": was, "now": _shape(project)}
    unit = _steps(project)[0]
    return " Para hacerle sitio: " + ", ".join(f"plano {k + 1} a {_name(b, unit)}" for k, _, b in room) + "."


def undo_room(project: Project, style: dict) -> tuple[str, list[str]]:
    """Deshace el último cambio que hizo sitio (`_room`): quita lo que entró o vuelve a juntar las dos fotos, y devuelve
    a todos el largo que tenían (y quién lo eligió). Solo si el storyboard no ha cambiado desde entonces."""
    rec = getattr(project, "room", None)
    if not rec:
        raise Refused("No hay nada que deshacer.")
    if _shape(project) != rec["now"]:
        raise Refused("El storyboard ha cambiado desde entonces: ya no se puede deshacer.")
    n, kind = rec["n"], rec.get("kind", "add")
    if kind == "add":
        remove(project, n, style)
        said = f"Deshecho: fuera el plano {n}; los demás vuelven a su duración."
    elif kind == "ungroup":
        group(project, n, "right", style)
        said = (f"Deshecho: el plano {n} vuelve a tener {_two(_kinds(project, project.edit.items[n - 1]))}; los demás, "
                f"su duración.")
    else:
        said = f"Deshecho: el plano {n} y los demás vuelven a su duración."
    for it, (bars, named, touched) in zip(project.edit.items, rec["was"]):
        it.bars, it.named, it.touched = bars, named, touched
    project.timeline = timeline_for(project, style)
    del project.room
    return said, []


# ---- El tramo de un vídeo: moverlo por el clip («slip» de Premiere, Final Cut y Resolve) ----

def slide(project: Project, n: int, start: float, style: dict) -> tuple[str, list[str]]:
    """El tramo que usa el plano `n` (un vídeo) pasa a empezar en el segundo `start` del clip, con la misma duración de
    clip (lo que usa ahora: `src_out − src_in`) y la misma velocidad; una rampa se mueve con él. El plano sigue
    durando lo mismo. Refused si es una foto o si el tramo no cabe en el clip."""
    _check(project, n)
    item = project.edit.items[n - 1]
    if not item.media:  # una tarjeta o un negro: ni tramo ni sonido
        _not_in_the_silence(project, n, "mover su tramo")
    a = next(x for x in project.assets if x.uuid == item.uuid)
    if a.kind != "video" or item.pair_with:
        raise Refused(f"El plano {n} es una foto: no tiene tramo que mover.")
    it = timeline_for(project, style).items[n - 1]
    length = it.src_out - it.src_in
    if start < -1e-6 or a.duration is None or start + length > a.duration + 1e-3:
        raise Refused(f"El tramo de {_secs(length)} s no cabe si empieza en el {_secs(start)}: el vídeo dura "
                      f"{_secs(a.duration or 0)} s.")
    start = max(0.0, start)
    end = min(start + length, a.duration)
    if item.ramp:  # `until` es un segundo del clip: se mueve con el tramo
        item.ramp = {**item.ramp, "until": round(item.ramp["until"] + start - it.src_in, 3)}
    item.window = (start, end)  # sin redondear: un tramo una milésima más corto se ampliaría solo
    notices = _refit(project, "window")
    project.timeline = timeline_for(project, style)
    return f"Plano {n} ({item.uuid[:8]}) usa ahora de {_secs(start)} a {_secs(end)} s del vídeo.", notices


# ---- El sonido del propio clip ----

SOUND_ON = 0.8  # sin volumen de antes, como lo pone el guion a un vídeo con voz


def sound(project: Project, n: int, on: bool, style: dict, side: str | None = None) -> tuple[str, list[str]]:
    """Con o sin el sonido real del vídeo del plano `n`. Al quitarlo guarda el volumen (`natural_audio_was`) para
    devolverlo igual; sin uno de antes, 0,8. Con sonido el vídeo no se frena (`timeline._floor`): si así ya no llena
    su paso, baja (avisos como los de los otros cambios)."""
    _check(project, n)
    item = project.edit.items[n - 1]
    if not item.media:  # una tarjeta o un negro: ni tramo ni sonido
        _not_in_the_silence(project, n, "darle sonido")
    if item.pair_with:  # un par: el sonido de uno de sus lados
        said = _pair_sound(project, n, item, on, side)
        notices = _refit(project, "sound")
        project.timeline = timeline_for(project, style)
        return said, notices
    a = next(x for x in project.assets if x.uuid == item.uuid)
    if a.kind != "video":
        raise Refused(f"El plano {n} es una foto: no tiene sonido.")
    if on:
        item.natural_audio = item.natural_audio or getattr(item, "natural_audio_was", None) or SOUND_ON
        normal = not item.ramp and abs(item.speed - 1) > 1e-6  # con su sonido, a su velocidad: frenado sonaría raro
        if normal:
            item.speed = 1.0
        said = (f"Plano {n} ({item.uuid[:8]}) con su sonido (al {round(item.natural_audio * 100)} %)"
                f"{', a velocidad normal' if normal else ''}: la música baja por debajo.")
    else:
        if item.natural_audio:
            item.natural_audio_was = item.natural_audio
        item.natural_audio = 0.0
        said = f"Plano {n} ({item.uuid[:8]}) sin su sonido: solo la música."
    notices = _refit(project, "sound")
    project.timeline = timeline_for(project, style)
    return said, notices


# ---- La cámara lenta de un vídeo de alta frecuencia: el interruptor del plano ----

def _switch(speed: float, asset: Asset | None) -> dict | None:
    """El interruptor de cámara lenta de un vídeo a `speed`: {"on", "speed"} si es de cámara lenta; None si no."""
    slow = slowmo_speed(asset) if asset is not None else None
    return None if slow is None else {"on": speed < 0.97, "speed": slow}


def _slowmo(item: EditItem, asset: Asset | None) -> dict | None:
    """El interruptor del plano: {"on", "speed"} en un vídeo de cámara lenta sin rampa (la rampa lleva su velocidad);
    None en lo demás (un par lleva uno por lado: `_sides`)."""
    return None if item.pair_with or item.ramp else _switch(item.speed, asset)


def _sides(item: EditItem, it, assets: dict) -> list[dict] | None:
    """Un par con algún vídeo: cada lado, izquierda y derecha, con lo que la app enseña de un vídeo (velocidad,
    interruptor de cámara lenta, tramo, lo que dura el clip y si suena). None en lo demás (un par de fotos, igual
    que siempre)."""
    if not item.pair_with:
        return None
    kinds = [assets[u].kind if u in assets else "photo" for u in (item.uuid, item.pair_with)]
    if "video" not in kinds:
        return None
    out = []
    for k, (uuid, kind) in enumerate(zip((item.uuid, item.pair_with), kinds)):
        video, a = kind == "video", assets.get(uuid)
        speed, start, end = (it.speed, it.src_in, it.src_out) if k == 0 else (
            getattr(it, "pair_speed", 1.0), getattr(it, "pair_src_in", None), getattr(it, "pair_src_out", None))
        out.append({"kind": kind, "uuid": uuid, "speed": speed if video else None,
                    "slowmo": _switch(item.pair_speed if k else item.speed, a) if video else None,
                    "src_in": round(start, 3) if video and start is not None else None,
                    "src_out": round(end, 3) if video and end is not None else None,
                    "clip_s": round(a.duration, 3) if video and a and a.duration else None,
                    "sound": video and item.natural_audio > 0 and k == (1 if item.pair_sound else 0)})
    return out


def _pick_side(project: Project, n: int, item: EditItem, side: str | None, what: str) -> int:
    """El lado de vídeo del par `n` del que se habla (0 izquierda, 1 derecha): el que dice `side`, o sin él, el único
    vídeo. Refused si es una foto o si hay dos vídeos y no dice cuál."""
    kinds = _kinds(project, item)
    if side is None:
        videos = [k for k, kind in enumerate(kinds) if kind == "video"]
        if len(videos) != 1:
            raise Refused(f"El plano {n} tiene dos vídeos: di cuál (--side left|right)." if videos else
                          f"El plano {n} es de dos fotos: {what}.")
        return videos[0]
    k = 0 if side == "left" else 1
    if kinds[k] != "video":
        side_of = f"de {half_name(project, k)}" if project.format == "vertical" else ("derecho" if k else "izquierdo")
        raise Refused(f"El lado {side_of} del plano {n} es una foto: {what}.")
    return k


def half_name(project: Project, k: int) -> str:
    """El lado `k` de un par (0, el primero) como se ve: izquierda o derecha; en un montaje vertical, arriba o abajo."""
    if project.format == "vertical":
        return "abajo" if k else "arriba"
    return "derecha" if k else "izquierda"


def _where(project: Project, k: int) -> str:
    """«, a la derecha» o, en vertical, «, abajo»."""
    return f", {half_name(project, k)}" if project.format == "vertical" else f", a la {half_name(project, k)}"


def _pair_sound(project: Project, n: int, item: EditItem, on: bool, side: str | None) -> str:
    """El sonido de un lado de un par: suena como mucho uno, y solo si es un vídeo (`pair_sound`: el de la derecha)."""
    k = _pick_side(project, n, item, side, "no tiene sonido")
    uuid = (item.uuid, item.pair_with)[k]
    sounding = (1 if item.pair_sound else 0) if item.natural_audio > 0 else None
    if on:
        if sounding is not None and sounding != k:
            by = half_name(project, sounding) if project.format == "vertical" else f"la {half_name(project, sounding)}"
            raise Refused(f"El plano {n} ya suena por {by}: quítale antes ese sonido.")
        remembered = _remembered(item)
        own = (remembered.natural_audio if remembered else None) if k else (item.pair_was or {}).get("natural_audio")
        item.natural_audio = item.natural_audio or own or getattr(item, "natural_audio_was", None) or SOUND_ON
        item.pair_sound = k == 1
        field = "pair_speed" if k else "speed"
        normal = abs(getattr(item, field) - 1) > 1e-6  # con su sonido, a su velocidad
        if normal:
            setattr(item, field, 1.0)
        return (f"Plano {n} ({uuid[:8]}{_where(project, k)}) con su sonido (al {round(item.natural_audio * 100)} %)"
                f"{', a velocidad normal' if normal else ''}: la música baja por debajo.")
    if sounding == k:
        item.natural_audio_was, item.natural_audio = item.natural_audio, 0.0
    return f"Plano {n} ({uuid[:8]}{_where(project, k)}) sin su sonido: solo la música."


def _pair_slow(project: Project, n: int, item: EditItem, on: bool, side: str | None) -> str:
    """Un lado de vídeo de un par a cámara lenta o a velocidad normal, como un plano de vídeo (`slow`)."""
    k = _pick_side(project, n, item, side, "no tiene cámara lenta")
    uuid, field = (item.uuid, item.pair_with)[k], ("pair_speed" if k else "speed")
    a = next(x for x in project.assets if x.uuid == uuid)
    known_fps(a)
    switch = _switch(getattr(item, field), a)
    if switch is None:
        raise Refused(f"El lado {'derecho' if k else 'izquierdo'} del plano {n} no es un vídeo a cámara lenta.")
    if not on:
        setattr(item, field, 1.0)
        return f"Plano {n} ({uuid[:8]}{_where(project, k)}) a velocidad normal."
    setattr(item, field, switch["speed"])
    muted = item.natural_audio > 0 and k == (1 if item.pair_sound else 0)
    if muted:
        item.natural_audio_was, item.natural_audio = item.natural_audio, 0.0
    return f"Plano {n} ({uuid[:8]}{_where(project, k)}) a cámara lenta ({_x(switch['speed'])})" + (", sin su sonido." if muted else ".")


def slow(project: Project, n: int, on: bool, style: dict, side: str | None = None) -> tuple[str, list[str]]:
    """El vídeo del plano `n` a cámara lenta (`tm.speed.slowmo_speed`) o a velocidad normal. A cámara lenta va sin su
    sonido (sonaría raro): se guarda su volumen, como al quitárselo, para devolverlo con «con su sonido»."""
    _check(project, n)
    item = project.edit.items[n - 1]
    if item.media and item.pair_with:  # un par: uno de sus lados de vídeo
        said = _pair_slow(project, n, item, on, side)
        notices = _refit(project, "slow")
        project.timeline = timeline_for(project, style)
        return said, notices
    a = next((x for x in project.assets if x.uuid == item.uuid), None) if item.media else None
    if a is not None and item.ramp:
        raise Refused(f"El plano {n} lleva una rampa: su velocidad la pone la rampa.")
    if a is not None:
        known_fps(a)
    speed = _slowmo(item, a)["speed"] if a is not None and _slowmo(item, a) else None
    if speed is None:
        raise Refused(f"El plano {n} no es un vídeo a cámara lenta.")
    if on:
        item.speed = speed
        muted = item.natural_audio > 0
        if muted:
            item.natural_audio_was, item.natural_audio = item.natural_audio, 0.0
        said = (f"Plano {n} ({item.uuid[:8]}) a cámara lenta ({_x(speed)})" + (", sin su sonido." if muted else "."))
    else:
        item.speed = 1.0
        said = f"Plano {n} ({item.uuid[:8]}) a velocidad normal."
    notices = _refit(project, "slow")
    project.timeline = timeline_for(project, style)
    return said, notices


def _x(speed: float) -> str:
    """×0,25"""
    return "×" + f"{speed:g}".replace(".", ",")


# ---- «Que dure lo que la canción» ----

def _clock(seconds: float) -> str:
    m, s = divmod(int(seconds), 60)  # como `clock` en la app: sin redondear hacia arriba
    return f"{m}:{s:02d}"


def fitted(project: Project) -> dict | None:
    """El ajuste a la canción (`song_fit`: {music_id, target_was, window_was}), si es de la canción elegida ahora; si
    no, None (uno de otra canción no se enseña ni se deshace)."""
    rec = getattr(project, "song_fit", None)
    music = next((m for m in project.music if m.status == "chosen"), None)
    return rec if rec and music is not None and rec.get("music_id") == music.id else None


def forget_fit(project: Project) -> None:
    """Olvida el ajuste a la canción, con el objetivo que haya ahora: al elegir otra canción u otro tramo, o al cambiar
    el objetivo a mano, «Volver» ya no tiene a qué volver."""
    if getattr(project, "song_fit", None) is not None:
        del project.song_fit


def fit_song(project: Project, style: dict, undo: bool = False) -> tuple[str, list[str]]:
    """El objetivo pasa a lo que dura la canción entera desde donde empieza el montaje (`timeline.song_left`), y su
    tramo, a ese: empieza donde empezaba (si no había tramo elegido, uno nuevo por el objetivo lo movería) y acaba con
    la canción. Guarda con qué canción, y el objetivo y el tramo de antes (`song_fit`), para que `undo` los devuelva
    tal cual, solo mientras esa canción siga elegida (`fitted`). La frase dice a Claude el objetivo nuevo y cuánto
    falta o sobra de planos."""
    if missing(project) == "Falta elegir la canción.":
        raise Refused("Falta elegir la canción: sin ella no hay a qué ajustar.")
    music = timeline._chosen_music(project)
    rec = fitted(project)
    was_unit = song_unit(project)  # otro tramo puede cambiar la unidad: un XXS sigue siendo medio compás (`keep_xxs`)
    if undo:
        if rec is None:
            raise Refused("No hay ningún ajuste a la canción que deshacer.")
        was, w = rec["target_was"], rec.get("window_was")  # guardado en JSON: el tramo vuelve como lista
        project.target_seconds = was
        music.window = (float(w[0]), float(w[1])) if w else None
        forget_fit(project)
        said = f"El objetivo vuelve a {_clock(was)}; la canción, al tramo de antes."
    else:
        s0, end, _ = timeline.song_left(project)
        ending = timeline.after_song(timeline_for(project, style)) if project.edit and project.edit.items else 0.0
        if rec is None:  # ajustar otra vez no pierde el objetivo ni el tramo de la persona
            rec = {"music_id": music.id, "target_was": project.target_seconds,
                   "window_was": list(music.window) if music.window else None}
            project.song_fit = rec
        before = rec["target_was"]
        project.target_seconds = round(end - s0 + ending, 2)
        music.window = (s0, end)
        said = (f"El objetivo pasa a {_clock(project.target_seconds)}, lo que dura la canción entera desde donde "
                f"empieza el montaje (antes {_clock(before)})")
    notices = []
    if project.edit and project.edit.items:
        notices = keep_xxs(project, was_unit)[1] + _refit(project, "song")
        project.timeline = timeline_for(project, style)
        if not undo:
            gap = project.target_seconds - project.timeline.duration
            said += (f": faltan {_secs(round(gap))} s de planos." if gap >= 0.5 else
                     f": sobran {_secs(round(-gap))} s de planos." if gap <= -0.5 else ": el montaje ya dura eso.")
    elif not undo:
        said += "."
    return said, notices
