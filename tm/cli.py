"""Línea de órdenes del motor de montajes. La usa el director (Claude) siguiendo skill/obomontajes/SKILL.md.

Todas las órdenes salen con código 0 si todo va bien y con 1 y un mensaje en castellano si no. Las de la app
(board, shot) salen con 2 cuando un cambio no se puede aplicar: no guardan nada y dejan la frase sola en stderr.
"""
import argparse
import contextlib
import functools
import json
import math
import os
import subprocess
import sys
from datetime import date
from pathlib import Path

from tm.settings import who
from tm import config
from tm.errors import Refused
from tm.project import (APPROVALS, EditSpec, MusicCandidate, Project, Source, _step, export_montaje, load, locked,
                        now_at, save, update)

KINDS = {"trailer": "tráiler", "summary": "resumen"}


def _project(slug: str) -> Project:
    try:
        return load(slug)
    except FileNotFoundError:
        raise SystemExit(f"el proyecto «{slug}» no existe (créalo con tm new)")


def _writes(fn):
    """Las órdenes que cargan, cambian y guardan el proyecto lo hacen bajo su cerrojo (la app y el render
    en segundo plano también escriben)."""
    @functools.wraps(fn)
    def wrapper(a):
        with locked(a.slug):
            return fn(a)
    return wrapper


def cmd_new(a):
    """Un montaje nuevo: en una colección nueva con su nombre o, con --in, en una que ya existe, partiendo del material
    de un hermano (sin --from ni --to: la fuente es la suya)."""
    from tm import collection

    if (config.project_dir(a.slug) / "project.json").exists():
        raise SystemExit(f"el proyecto «{a.slug}» ya existe")
    if a.format == "vertical" and a.resolution == "4k":
        raise Refused("un montaje vertical no va en 4K: Instagram no pasa de 1080×1920")
    title = None
    if a.title is not None:
        title = collection.clean_title(a.title)
        if collection.taken(title):
            raise Refused(collection.TAKEN)

    def make(source, assets):
        return Project(slug=a.slug, title=title, kind=a.kind, target_seconds=a.seconds, resolution=a.resolution,
                       format=a.format, notes=a.notes or "", source=source, assets=assets, music=[], edit=None, timeline=None,
                       renders=[], flow=2)

    if a.into:
        if a.date_from or a.date_to or a.days or a.bbox or a.album:
            raise Refused("Con --in el material es el de la colección: sin --from, --to, --days, --bbox ni --album.")
        print(collection.new_in(a.into, make))
        return
    bbox = tuple(float(x) for x in a.bbox.split(",")) if a.bbox else None
    if a.days:
        if a.date_from or a.date_to:
            raise Refused("O días sueltos (--days) o un tramo (--from y --to), no los dos.")
        source = Source(kind="photos", ranges=_days(a.days), bbox=bbox, album=a.album)
    elif not (a.date_from and a.date_to):
        raise SystemExit("faltan --from y --to, o --days (o --in con una colección)")
    else:
        source = Source(kind="photos", date_from=date.fromisoformat(a.date_from),
                        date_to=date.fromisoformat(a.date_to), bbox=bbox, album=a.album)
    print(collection.new_alone(make(source, [])))


@_writes
def cmd_ingest(a):
    from tm.photos_source import adopt_own, query, shot_key

    p = _project(a.slug)
    found = query(p.source)
    swapped = adopt_own(p, found)
    by_uuid = {x.uuid: x for x in found}
    by_shot = {shot_key(x.filename, x.created): x for x in found}
    known = {x.uuid for x in p.assets}
    shots = {shot_key(x.filename, x.created) for x in p.assets}  # la copia compartida que ya está cuenta por su gemela
    filled = 0
    for x in p.assets:
        if not x.previews:
            twin = by_uuid.get(x.uuid) or by_shot.get(shot_key(x.filename, x.created))
            if twin and twin.previews:
                x.previews = list(twin.previews)
                filled += 1
    new = [x for x in found if x.uuid not in known and shot_key(x.filename, x.created) not in shots]
    p.assets += new
    save(p)
    print(f"{len(new)} elementos nuevos ({sum(x.kind == 'photo' for x in new)} fotos, "
          f"{sum(x.kind == 'video' for x in new)} vídeos); total {len(p.assets)}")
    if filled:
        print(f"{filled} miniaturas recuperadas")
    if swapped:
        print(f"{swapped} copias de álbumes compartidos cambiadas por su original")


def _days(text: str) -> list:
    from tm.project import parse_days

    try:
        return parse_days(text)
    except ValueError:
        raise Refused("Los días no se entienden: «AAAA-MM-DD,AAAA-MM-DD» (y «desde..hasta» para un tramo).")


def cmd_source(a):
    """Cambia fechas, zona o álbum y vuelve a ingerir: lo de fuera se quita (salvo lo que ya está en el montaje) y lo
    que sigue dentro conserva todos sus campos. La consulta a Fotos es lenta: va sin cerrojo y se aplica sobre el
    proyecto recién cargado."""
    from tm.photos_source import adopt_own, query, shot_key

    p = _project(a.slug)
    try:
        bbox = tuple(float(x) for x in a.bbox.split(",")) if a.bbox else None if a.bbox == "" else p.source.bbox
        if bbox is not None and (len(bbox) != 4 or not all(math.isfinite(x) for x in bbox)):
            raise ValueError
        date_from = date.fromisoformat(a.date_from) if a.date_from else p.source.date_from
        date_to = date.fromisoformat(a.date_to) if a.date_to else p.source.date_to
    except ValueError:
        raise Refused("Las fechas o la zona no se entienden: usa AAAA-MM-DD y «lat_min,lon_min,lat_max,lon_max».")
    if a.days and (a.date_from or a.date_to):
        raise Refused("O días sueltos (--days) o un tramo (--from y --to), no los dos.")
    if date_from > date_to:
        raise Refused("Las fechas no pueden ser al revés: «desde» tiene que ser anterior a «hasta».")
    album = (a.album or None) if a.album is not None else p.source.album
    # un tramo nuevo quita los días sueltos; sin fechas, se quedan los de antes
    ranges = _days(a.days) if a.days else [] if (a.date_from or a.date_to) else p.source.ranges
    source = Source(kind="photos", date_from=date_from, date_to=date_to, ranges=ranges, bbox=bbox, album=album)
    found = {x.uuid: x for x in query(source)}
    found_shots = {shot_key(x.filename, x.created) for x in found.values()}
    lines = []

    def inside(x):  # por su uuid o por su gemela (la copia compartida sigue dentro si la consulta trae la propia)
        return x.uuid in found or shot_key(x.filename, x.created) in found_shots

    def apply(q):
        swapped = adopt_own(q, list(found.values()))
        if swapped:
            lines.append(f"{swapped} copias de álbumes compartidos cambiadas por su original.")
        current = {x.uuid for x in q.assets}
        current_shots = {shot_key(x.filename, x.created) for x in q.assets}
        owner = {}  # uuid del montaje → número de plano que lo usa
        for n, i in enumerate(q.edit.items if q.edit else [], 1):
            owner.setdefault(i.uuid, n)
            if i.pair_with:
                owner.setdefault(i.pair_with, n)
        kept = [x for x in q.assets if inside(x) or x.uuid in owner]
        gone = {x.uuid for x in q.assets} - {x.uuid for x in kept}
        for x in q.assets:
            if not inside(x) and x.uuid in owner:
                lines.append(f"El plano {owner[x.uuid]} se queda aunque es de fuera de las fechas.")
        for m in q.must_haves:
            if m.get("uuid") in gone:
                m.pop("uuid", None)
                m.pop("window", None)
                lines.append(f"El imprescindible «{m.get('text', '')}» ya no está en las fechas nuevas: "
                             f"hay que buscarlo otra vez.")
        added = [x for u, x in found.items()
                 if u not in current and shot_key(x.filename, x.created) not in current_shots]
        q.source = source
        q.assets = kept + added
        lines.append(f"Ahora hay {sum(x.kind == 'photo' for x in q.assets)} fotos y "
                     f"{sum(x.kind == 'video' for x in q.assets)} vídeos (+{len(added)}, −{len(gone)}).")

    update(a.slug, apply)
    print("\n".join(lines))


@_writes
def cmd_set(a):
    """Cambia el tipo y la duración objetivo del montaje y, mientras no hay nada hecho (en la app, con «Empezar»), su
    forma: luego no cambia."""
    if a.kind is None and a.seconds is None and a.format is None:
        raise Refused("No hay nada que cambiar: indica --kind, --seconds o --format.")
    if a.seconds is not None and not (math.isfinite(a.seconds) and a.seconds > 0):
        raise Refused("La duración tiene que ser un número de segundos mayor que 0.")
    p = _project(a.slug)
    if a.format and a.format != p.format:
        if p.edit or p.timeline or p.renders:
            raise Refused("La forma del montaje se elige al empezar y no cambia: ya tiene montaje.")
        if a.format == "vertical" and p.resolution == "4k":
            raise Refused("un montaje vertical no va en 4K: Instagram no pasa de 1080×1920")
        p.format = a.format
    if a.kind:
        p.kind = a.kind
    if a.seconds is not None:
        from tm.board import forget_fit

        p.target_seconds = a.seconds
        forget_fit(p)  # un objetivo a mano: ya no está «ajustado a la canción»
    save(p)
    print(f"{KINDS.get(p.kind, p.kind)} de {p.target_seconds:g} s" + (", vertical (9:16)" if p.format == "vertical" else ""))


def _set_asset(slug: str, uuid: str, **fields) -> None:
    """Guarda en el proyecto recién cargado solo lo que produjo una orden lenta, por uuid."""
    def apply(p):
        for x in p.assets:
            if x.uuid == uuid:
                for k, v in fields.items():
                    setattr(x, k, v)
    update(slug, apply)


# Órdenes lentas (ffmpeg, transcripción, descargas): trabajan sin cerrojo sobre una copia y al final
# vuelcan en el proyecto recién cargado solo sus campos, para no bloquear la app ni pisar sus ediciones.
def cmd_analyze_photos(a):
    from tm.photo_analysis import analyze_photos

    p = analyze_photos(_project(a.slug))
    done = {x.uuid: x for x in p.assets if x.kind == "photo" and x.previews}

    def apply(q):
        for x in q.assets:
            if x.uuid in done:
                r = done[x.uuid]
                x.scores.update(r.scores)
                x.group, x.status, x.reason = r.group, r.status, r.reason
    update(a.slug, apply)
    groups = {x.group for x in p.assets if x.kind == "photo" and x.group}
    print(f"{len(groups)} grupos; sugeridas {sum(x.status == 'suggested' for x in p.assets)}")


SHEET_PAGE = 30


def cmd_sheet(a):
    from tm.sheets import contact_sheet

    p = _project(a.slug)
    sel = [x for x in p.assets if (not a.group or x.group == a.group) and (not a.status or x.status == a.status)
           and (not a.kind or x.kind == a.kind) and x.previews]
    if not sel:
        raise SystemExit("ningún elemento cumple el filtro")
    base = config.project_dir(a.slug) / "cache" / "sheets" / f"{a.group or a.status or a.kind or 'todo'}"
    idx = {x.uuid: i for i, x in enumerate(p.assets)}
    names = {str(Path(x.previews[0])): f"{idx[x.uuid]} {x.uuid[:8]} {x.group or ''}" for x in sel}
    paths = [Path(x.previews[0]) for x in sel]
    # en hojas de 6×5 que se leen de un vistazo: una sola de cientos de fotos mide metros
    pages = [paths[i:i + SHEET_PAGE] for i in range(0, len(paths), SHEET_PAGE)]
    for old in base.parent.glob(f"{base.name}-*.jpg"):
        old.unlink()
    for n, page in enumerate(pages, 1):
        out = base.with_name(f"{base.name}-{n}.jpg" if len(pages) > 1 else f"{base.name}.jpg")
        print(contact_sheet(page, out, cols=6, label=lambda f: names[str(f)]))


def cmd_fetch_videos(a):
    """Los originales de los vídeos que faltan o no están al día (`render.ensure_originals`: el de otro montaje de la
    colección si ya lo bajó; la versión editada en Fotos si su edición no cambia sus tiempos)."""
    from tm.render import ensure_originals

    p = _project(a.slug)
    uuids = [x.uuid for x in p.assets if x.kind == "video" and (a.all or any(x.uuid.startswith(u) for u in a.uuids))]
    changed = ensure_originals(p, uuids)
    for x in p.assets:
        if x.uuid in changed:
            _set_asset(a.slug, x.uuid, original=x.original, fps=x.fps)
    print(f"{len(changed)} vídeos al día" + (f", {len(uuids) - len(changed)} ya lo estaban" if len(changed) < len(uuids) else ""))


def cmd_analyze_videos(a):
    """Señales automáticas (cambios de plano, movimiento, volumen) y tramos candidatos de cada vídeo descargado."""
    from tm.prep import clip_fps, to_sdr_proxy
    from tm.video_analysis import signals, windows

    p = _project(a.slug)
    proxies = config.project_dir(a.slug) / "cache" / "proxy"
    for x in p.assets:
        if x.kind != "video" or not x.original:
            continue
        proxy = proxies / f"{x.uuid}.mp4"
        if not proxy.exists():
            to_sdr_proxy(Path(x.original), proxy)
        x.windows = windows(signals(proxy), x.duration or 0)
        _set_asset(a.slug, x.uuid, windows=x.windows, fps=clip_fps(Path(x.original)))
        print(f"{x.uuid[:8]} {x.filename}: " + ", ".join(f"{w.start:.0f}-{w.end:.0f}s" for w in x.windows))


def cmd_story(a):
    """Sin archivo: genera las hojas de guion. Con --listen: transcribe esos vídeos (es lento; solo los que puedan
    tener voz). Con archivo JSON: guarda el guion escrito."""
    import tm.story
    from tm.story import set_story, story_sheets

    if a.notes:
        with locked(a.slug):
            p = _project(a.slug)
            set_story(p, json.loads(Path(a.notes).read_text()))
            save(p)
        print("guion guardado")
        return
    p = _project(a.slug)
    if a.listen:
        return _listen(a, p, tm.story)
    out = config.project_dir(a.slug) / "cache" / "story"
    for x in p.assets:
        if x.kind != "video" or not x.original:
            continue
        sheets = story_sheets(x, out)
        said = " / ".join(f"{s['start']:.0f}s {s['text']}" for s in x.transcript)[:160]
        print(f"{x.uuid[:8]} {x.filename} {x.duration or 0:.0f}s hojas={','.join(s.name for s in sheets)}"
              + (f" audio: {said}" if said else ""))


def _listen(a, p: Project, story) -> None:
    """Transcribe los vídeos pedidos, uno a uno: cada uno se guarda al terminarlo y un fallo no para a los demás."""
    failed = []
    for key in a.listen:
        full = _resolve(p, key)
        x = next((y for y in p.assets if y.uuid == full), None)
        name = key[:8] if x is None else x.uuid[:8]
        if x is None:
            reason = "no está entre los elementos del montaje"
        elif x.kind != "video":
            reason = "es una foto"
        elif x.heard and not a.again:
            print(f"{name} ya escuchado")
            continue
        elif not x.original or not Path(x.original).exists():
            reason = "falta el original (descárgalo con tm fetch-videos)"
        else:
            try:
                transcript = story.transcribe(Path(x.original))
            except story.CannotListen as e:
                reason, transcript = str(e), None
            except Exception as e:  # Whisper o ffprobe: lo que falle no debe parar a los demás vídeos
                reason, transcript = " ".join(f"{type(e).__name__}: {e}".split())[:120], None
            else:
                _set_asset(a.slug, x.uuid, transcript=transcript, heard=True)
                said = " ".join(" / ".join(f"{s['start']:.0f}s {s['text']}" for s in transcript).split())[:160]
                print(f"{name} escuchado: {said or 'sin voz'}")
                continue
        print(f"{name} no se pudo escuchar: {reason}")
        failed.append(name)
    if failed:
        raise Refused(f"No se pudo escuchar {', '.join(failed)}.")


def cmd_listen(a):
    from tm import listen

    changes = [bool(x) for x in (a.propose, a.hint, a.sound, a.mute, a.ok)]
    if sum(changes) > 1:
        raise Refused("--propose, --hint, --sound, --mute y --ok no se combinan.")
    if any(changes):
        with locked(a.slug):
            p = _project(a.slug)
            if a.propose:
                listen.propose(p, listen.load_proposal(a.propose))
            elif a.hint:
                listen.hint(p, listen.load_hints(a.hint))
            elif a.sound or a.mute:
                listen.set_sound(p, a.sound or a.mute, bool(a.sound))
            else:
                listen.ok(p)
            save(p)
    else:
        p = _project(a.slug)
    v = listen.view(p)
    if a.json:
        print(json.dumps(v, ensure_ascii=False))
    else:
        print(f"para escuchar: {len(v['items'])} vídeos" if v["proposed"] else "Claude aún no ha propuesto qué escuchar")
    if a.propose:
        # heredados de un hermano de la colección: no habrá escucha para esos, ni el aviso de que acabó
        heard, n = sum(it["heard"] for it in v["items"]), len(v["items"])
        if heard:
            told = f"Los {n} ya están escuchados" if heard == n else \
                f"{heard} de los {n} ya {'está escuchado' if heard == 1 else 'están escuchados'}"
            print(f"{told}: lee lo que se dice con `tm listen {a.slug} --json` y sugiere ya con "
                  f"`tm listen {a.slug} --hint archivo`.", file=sys.stderr if a.json else sys.stdout)


def cmd_music(a):
    from tm import music

    if a.action == "list":
        listing = music.listing(_project(a.args[0]))
        if a.json:
            print(json.dumps(listing, ensure_ascii=False))
        else:
            for m in listing["items"]:
                print(f"{m['id']}  {m['status']:8}  {m['title']}")
        return
    if a.action == "search":
        for r in music.search(" ".join(a.args), 5):
            print(f"{r['id']}  {r['duration']:>4}s  {r['channel'][:24]:24}  {r['title']}")
        return
    if a.action == "add":
        p = _project(a.args[0])
        window = _window(a.window) if a.window else None
        cand = music_add(a.args[0], a.args[1], title=a.title, reason=a.reason or "", window=window)
        w, an = cand.window, cand.analysis
        print(f"{cand.id}: {an.bpm:.0f} bpm, tramo {w}" if w else f"{cand.id}: sin tramo de {p.target_seconds} s utilizable")
    elif a.action == "choose":
        with locked(a.args[0]):
            _music_choose(a)
    elif a.action == "fit":
        _music_fit(a)


def _window(text: str) -> tuple[float, float]:
    try:
        start, end = (float(x) for x in text.split(","))
    except ValueError:
        raise Refused("El tramo no se entiende: usa «inicio,fin» en segundos.")
    return start, end


def music_add(slug: str, url: str, title: str | None = None, reason: str = "", window=None,
              mid: str | None = None) -> MusicCandidate:
    """`tm music add`: descarga y analiza la canción (sin cerrojo) y la apunta en el proyecto (con él). Sin `window`,
    el mejor tramo para la duración del montaje. La misma canción otra vez se queda en su sitio y con su estado (la
    elegida sigue elegida). `mid`: el id con el que se apunta (sin él, el nombre del archivo)."""
    from tm import music

    p = _project(slug)
    path = music.fetch(url)
    an = music.analyze(path)
    w = tuple(window) if window else music.best_window(an, p.target_seconds)
    mid = mid or Path(path).stem
    cand = MusicCandidate(id=mid, title=title or mid, url=url, path=str(path), reason=reason or "",
                          analysis=an, window=w, status="proposed" if w else "rejected")

    def put(q):
        old = next((m for m in q.music if m.id == mid), None)
        if old is None:
            q.music = [*q.music, cand]
            return
        cand.status = old.status
        q.music = [cand if m.id == mid else m for m in q.music]

    update(slug, put)
    return cand


def _music_fit(a):
    """«Que dure lo que la canción» (o `--undo`): como un cambio del storyboard, bajo el cerrojo y con edit_rev."""
    from tm.board import board, fit_song, keep_notices, take_notices
    from tm.render import style_for

    slug = a.args[0]
    with locked(slug):
        p = _project(slug)
        said, notices = fit_song(p, style_for(p), undo=a.undo)
        p.edit_rev += 1
        save(p)
        export_montaje(p)
        keep_notices(slug, notices)
    if a.json:
        print(json.dumps({"said": said, "board": board(p, style_for(p), take_notices(slug))}, ensure_ascii=False))
    else:
        print("\n".join([said] + notices))


def _music_choose(a):
    p = _project(a.args[0])
    found = [m for m in p.music if m.id == a.args[1]]
    if not found:
        raise Refused(f"La canción «{a.args[1]}» no está entre las propuestas.")
    if found[0].status == "chosen" and not a.window:
        print(f"{found[0].title} ya estaba elegida")  # no se toca nada: la línea de tiempo sigue siendo buena
        return
    from tm.board import forget_fit, keep_xxs, song_unit

    was = song_unit(p)  # un XXS de la canción de antes se lee con su unidad (`keep_xxs`)
    for m in p.music:
        m.status = "chosen" if m.id == a.args[1] else ("rejected" if m.status == "chosen" else m.status)
    forget_fit(p)  # otra canción u otro tramo: el ajuste a la canción de antes ya no vale (el objetivo se queda)
    if a.window:
        found[0].window = tuple(float(x) for x in a.window.split(","))
    notices, changes = [], []
    if found[0].analysis and p.edit:  # con la canción nueva, un plano cuyo vídeo ya no llena su paso baja
        from tm.board import keep_notices, lowered
        from tm.timeline import fit_footage, unit

        rescaled, notices = keep_xxs(p, was)
        changes = fit_footage(p)
        notices += lowered(changes, "song", unit(p) if changes else 1)
        changes = changes or rescaled
        if changes:
            p.edit_rev += 1
    p.timeline = None  # la guardada es de la canción de antes: tm timeline la rehace antes de renderizar
    save(p)
    if changes:
        export_montaje(p)
        keep_notices(p.slug, notices)  # para la próxima lectura del storyboard de la app
    print(f"elegida {found[0].title} {found[0].window}")
    for line in notices:
        print(line)


def cmd_audio(a):
    """Otros audios además de la canción (`tm.audio`): add, rm, set y ls. Los cambios, bajo el cerrojo y como un cambio
    del montaje (sube `edit_rev` y se reescribe montaje.json); los planos que ya no llena su vídeo bajan solos."""
    from tm import audio
    from tm.board import keep_notices, lowered, timeline_for
    from tm.render import style_for
    from tm.timeline import fit_footage

    need = {"add": 2, "rm": 2, "set": 2, "ls": 1}[a.action]
    if len(a.args) != need:
        raise SystemExit({"add": "tm audio add <slug> <id> --at N[:C]", "rm": "tm audio rm <slug> <n>",
                          "set": "tm audio set <slug> <n> [--at] [--window] [--mode] [--transition] [--fade] [--gain]",
                          "ls": "tm audio ls <slug> [--json]"}[a.action])
    slug = a.args[0]
    if a.action == "ls":
        v = audio.view(_project(slug))
        if a.json:
            print(json.dumps(v, ensure_ascii=False))
            return
        p = _project(slug)
        for k in range(len(p.audio)):
            item = v["items"][k]
            print(audio.describe(p, k) + (f" — {item['problem']}" if item["problem"] else ""))
        if not p.audio:
            print("sin otros audios")
        return
    window = tuple(float(x) for x in a.window.split(",")) if a.window else None
    if window is not None and len(window) != 2:
        raise SystemExit("--window a,b")
    with locked(slug):
        p = _project(slug)
        _refuse_approved_draft(p)
        if a.expect is not None:  # la app: lo que ve en ese plano (add, --at) o en ese audio (set, rm: su canción)
            audio.expect(p, a.action, a.args[1], a.at, a.expect)
        if a.action == "add":
            if a.at is None:
                raise SystemExit("falta --at N (el plano donde empieza)")
            mode = a.mode or "replace"
            k = audio.add(p, a.args[1], audio.parse_at(a.at), window, mode,
                          a.transition or audio.default_transition(mode), a.gain or 0.0, a.fade)
            said = audio.describe(p, k)
        else:
            try:
                k = int(a.args[1]) - 1
            except ValueError:
                raise SystemExit(f"«{a.args[1]}» no es un número de audio") from None
            if a.action == "rm":
                gone = audio.remove(p, k)
                title = next((m.title for m in p.music if m.id == gone.id), gone.id)
                said = f"audio {k + 1} («{title}») quitado"
            else:
                audio.change(p, k, at=audio.parse_at(a.at) if a.at else None, window=window, mode=a.mode,
                             transition=a.transition, gain=a.gain, fade_bars=a.fade)
                said = audio.describe(p, k)
        notices = lowered(fit_footage(p), "song") if p.edit and p.edit.items else []
        p.edit_rev += 1
        if p.edit and p.edit.items and p.timeline is not None:
            p.timeline = timeline_for(p, style_for(p))
        save(p)
        export_montaje(p)
        keep_notices(slug, notices)
    print(said if a.action != "add" else f"{k + 1}\n{said}")
    for line in notices:
        print(line)


def _resolve(p: Project, key: str) -> str | None:
    """Uuid completo a partir del uuid o su principio (8 caracteres bastan)."""
    found = [x.uuid for x in p.assets if x.uuid.startswith(key)]
    return found[0] if len(found) == 1 else None


MAX_MUSTS = 12
MUST_TEXT = 200


def _musts_view(p: Project) -> dict:
    by_uuid = {x.uuid: x for x in p.assets}
    items = []
    for m in p.must_haves:
        x = by_uuid.get(m.get("uuid") or "")
        items.append({"text": m.get("text"), "note": m.get("note"), "uuid": m.get("uuid"),
                      "kind": x.kind if x else None, "thumb": x.previews[0] if x and x.previews else None,
                      "duration": x.duration if x else None, "window": m.get("window"), "found": x is not None,
                      "rejected": m.get("rejected") or [],
                      **(x.look() if x else {"created": None, "place": None, "original": None})})
    return {"searched": p.musts_searched, "ok": p.musts_ok, "items": items}


def cmd_must(a):
    """Lo que la persona quiere sí o sí. Con fichero: lista JSON de {"text", "uuid"?, "window"?, "note"?}; uuid
    abreviado vale. Sin fichero: --json lo lee, --ok lo da por bueno, --add "texto" apunta uno de la persona, --remove N
    lo quita y --reject N [--hint "pista"] descarta lo que Claude encontró para el N (desde 0, como en --json); con
    --expect "texto", solo si el N sigue siendo ese."""
    modes = [bool(x) for x in (a.file, a.json, a.ok, a.add)] + [x is not None for x in (a.remove, a.reject)]
    if sum(modes) > 1 or (a.searched and not a.file) or (a.hint is not None and a.reject is None) \
            or (a.expect is not None and a.remove is None and a.reject is None):
        raise Refused("El fichero, --json, --ok, --add, --remove y --reject no se combinan; --searched va con el fichero "
                      "y --hint con --reject; --expect, con --remove o --reject.")
    if a.json:  # solo lee: sin cerrojo
        print(json.dumps(_musts_view(_project(a.slug)), ensure_ascii=False))
        return
    with locked(a.slug):
        _must_write(a)


def _must_write(a):
    p = _project(a.slug)
    if a.ok:
        p.musts_ok = True
        save(p)
        print("imprescindibles dados por buenos")
        return
    if a.add:
        text = " ".join(a.add.split())[:MUST_TEXT]
        if not text:
            raise Refused("El imprescindible está vacío.")
        if len(p.must_haves) >= MAX_MUSTS:
            raise Refused(f"Ya hay {MAX_MUSTS} imprescindibles: quita alguno antes de añadir otro.")
        p.must_haves = [*p.must_haves, {"text": text}]
        p.musts_removed = [t for t in p.musts_removed if t != text]  # la persona lo vuelve a querer
        p.musts_ok, p.musts_searched = False, False
        save(p)
        print(f"{len(p.must_haves)} imprescindibles guardados")
        return
    if a.remove is not None or a.reject is not None:
        n = a.remove if a.remove is not None else a.reject
        # la app dice qué texto ve en esa fila: si Claude guardó otra lista entretanto, no se toca otro
        if a.expect is not None and (not 0 <= n < len(p.must_haves) or p.must_haves[n].get("text") != a.expect):
            raise Refused("La lista ha cambiado: vuelve a mirarla.")
        if not 0 <= n < len(p.must_haves):
            raise Refused(f"No hay imprescindible {n}: la lista va del 0 al {len(p.must_haves) - 1}."
                          if p.must_haves else "No hay imprescindibles.")
        if a.remove is not None:  # solo se va el imprescindible: la despensa sigue como esté
            gone = p.must_haves[n]
            p.must_haves = [m for i, m in enumerate(p.must_haves) if i != n]
            p.musts_removed = list(dict.fromkeys([*p.musts_removed, gone.get("text")]))
            p.musts_ok = False
            save(p)
            print(f"quitado «{gone.get('text')}»: quedan {len(p.must_haves)}")
            return
        m = dict(p.must_haves[n])
        if not m.get("uuid"):
            raise Refused(f"«{m.get('text')}» no tiene nada encontrado que descartar.")
        m["rejected"] = [*(r for r in m.get("rejected") or [] if r != m["uuid"]), m["uuid"]]
        for k in ("uuid", "window", "note"):
            m.pop(k, None)
        hint = " ".join((a.hint or "").split())[:MUST_TEXT]
        if hint:
            m["note"] = hint  # la pista de la persona, para Claude
        p.must_haves = [m if i == n else x for i, x in enumerate(p.must_haves)]
        p.musts_ok, p.musts_searched = False, False
        save(p)
        print(f"descartado lo encontrado para «{m.get('text')}»")
        return
    if not a.file:
        raise Refused("Falta el fichero de imprescindibles, o --json, --ok, --add, --remove o --reject.")
    try:
        musts = json.loads(Path(a.file).read_text())
    except (OSError, ValueError) as e:
        raise Refused(f"Los imprescindibles no se pueden leer: {e}.")
    if not isinstance(musts, list) or not all(isinstance(m, dict) for m in musts):
        raise Refused("Los imprescindibles tienen que ser una lista de objetos.")
    for m in musts:
        if m.get("uuid"):
            full = _resolve(p, m["uuid"])
            if full is None:
                raise Refused(f"«{m['uuid']}» no corresponde a un único elemento del montaje.")
            m["uuid"] = full
    back = [m.get("text") for m in musts if m.get("text") in p.musts_removed]
    if back:
        raise Refused(f"{who()} quitó «{back[0]}»: no lo vuelvas a poner. Relee la lista con `tm must {p.slug} --json` y "
                      f"guárdala sin él.")
    _keep_rejected(p.must_haves, musts)
    key = lambda ms: [(m.get("text"), m.get("uuid") or None) for m in ms]
    p.musts_ok = p.musts_ok and key(musts) == key(p.must_haves)  # la misma lista: lo ya confirmado sigue valiendo
    p.must_haves = musts
    if a.searched:
        p.musts_searched = True
    save(p)
    print(f"{len(musts)} imprescindibles guardados")


def _keep_rejected(old: list[dict], new: list[dict]) -> None:
    """Lo que la persona descartó sigue descartado aunque el fichero no lo traiga (por el texto, que no cambia); y
    elegirlo otra vez se rechaza."""
    left = [m for m in old if m.get("rejected")]
    for m in new:
        same = next((o for o in left if o.get("text") == m.get("text")), None)
        if same is not None:
            left.remove(same)
        rejected = list(dict.fromkeys([*(same or {}).get("rejected", []), *(m.get("rejected") or [])]))
        if not rejected:
            m.pop("rejected", None)
            continue
        m["rejected"] = rejected
        if m.get("uuid") in rejected:
            raise Refused(f"{who()} ya dijo que {m['uuid'][:8]} no es «{m.get('text')}»: busca otro, o déjalo sin "
                          f"encontrar con una nota.")


def _refuse_approved_draft(p: Project) -> None:
    """Con el borrador aprobado (montaje de ahora), el montaje ya no cambia: ni `tm edit` ni otro borrador."""
    if p.flow >= 2 and "draft" in p.approved:
        raise Refused(f"El borrador ya está aprobado: el montaje ya no cambia. Si {who()} quiere volver a él, "
                      f"`tm reopen {p.slug} draft`.")


def _slow_new_clips(p: Project, raw: list, items: list) -> None:
    """Un vídeo de cámara lenta que entra nuevo en el montaje sin `speed`, `ramp` ni su sonido va frenado
    (`tm.speed.slowmo_speed`), y se dice; los que ya estaban, como estaban (el interruptor de la persona se queda). En
    un par, cada lado de vídeo igual, con lo suyo: `speed` la izquierda, `pair_speed` la derecha (y el sonido, el del
    lado que suena)."""
    from tm.speed import known_fps, slowmo_speed

    # lo que ya estaba en el montaje, en un plano o en un lado de un par, se queda como estaba
    before = ({i.uuid for i in p.edit.items} | {i.pair_with for i in p.edit.items if i.pair_with}) if p.edit else set()
    assets = {x.uuid: x for x in p.assets}
    for k, (r, i) in enumerate(zip(raw, items), 1):
        if not isinstance(r, dict) or r.get("ramp"):
            continue
        sound = (r.get("natural_audio") or 0) > 0
        right = bool(r.get("pair_sound"))
        for uuid, field, sounds, where in ((i.uuid, "speed", sound and not right, ""),
                                           (i.pair_with, "pair_speed", sound and right,
                                            ", abajo" if p.format == "vertical" else ", a la derecha")):
            a = assets.get(uuid) if uuid else None
            if a is None or a.kind != "video" or uuid in before or field in r or sounds or known_fps(a) is None:
                continue
            speed = slowmo_speed(a)
            if speed:
                setattr(i, field, speed)
                print(f"plano {k} ({uuid[:8]}{where}): vídeo a {a.fps:g} fps, a cámara lenta (×{speed:g})"
                      .replace(".", ","))


@_writes
def cmd_edit(a):
    p = _project(a.slug)
    _refuse_approved_draft(p)
    raw = json.loads(Path(a.spec).read_text())
    rev = raw.pop("rev", None)  # no es del montaje: es la revisión de montaje.json sobre la que Claude trabajó
    if rev is not None and (not isinstance(rev, int) or isinstance(rev, bool)):
        raise Refused('"rev" tiene que ser un número entero.')
    if rev is not None and rev > p.edit_rev:
        raise Refused(f'Ese "rev" no existe todavía (la actual es la {p.edit_rev}).')
    if rev is None and p.edit_rev > 0:
        if not a.force:
            raise Refused(f'Falta "rev" en el montaje: vuelve a leer {config.project_dir(a.slug) / "montaje.json"}, '
                          f'que lleva los cambios de {who()}.')
        print("--force: acepto el montaje sin rev")
    elif rev is not None and rev < p.edit_rev:
        if not a.force:
            raise Refused(f"{who()} ha cambiado el storyboard desde tu versión (la tuya es la {rev}, la actual la "
                          f"{p.edit_rev}). Vuelve a leer "
                          f"{config.project_dir(a.slug) / 'montaje.json'} y aplica tus cambios sobre ella.")
        print(f"--force: acepto tu versión {rev} aunque la actual es la {p.edit_rev}")
    spec = EditSpec(**raw)
    missing = []
    for i in spec.items:
        for field in ("uuid", "pair_with"):
            key = getattr(i, field)
            if key:
                full = _resolve(p, key)
                if full is None:
                    missing.append(key)
                else:
                    setattr(i, field, full)
    if missing:
        raise SystemExit(f"material que no está en el proyecto (o uuid ambiguo): {', '.join(missing)}")
    for k, i in enumerate(spec.items, 1):
        if i.pair_with and i.ramp:
            raise Refused(f"El plano {k} es un par: sin rampa (cada lado va a su velocidad: `speed` y `pair_speed`).")
    _slow_new_clips(p, raw.get("items") or [], spec.items)
    shots = {i.uuid for i in spec.items} | {i.pair_with for i in spec.items if i.pair_with}
    for field in ("motif_from", "motif_to"):  # el motivo se siembra y se recoge en planos del montaje
        key = getattr(spec, field)
        if key:
            found = [u for u in shots if u.startswith(key)]
            if len(found) > 1:
                raise Refused(f"«{key}» es el principio de más de un plano.")
            if not found:
                raise Refused(f"«{key}» ({field}) no es ninguno de los planos del montaje.")
            setattr(spec, field, found[0])
    kept_style = "style" in p.approved and p.edit and spec.style != p.edit.style
    if kept_style:  # la persona eligió el tema: Claude no lo cambia
        print(f"El estilo está aprobado: se queda «{p.edit.style}» (el montaje traía «{spec.style}»).")
        spec.style = p.edit.style
    same = p.edit and spec.model_dump(mode="json", exclude_defaults=True) == \
        p.edit.model_dump(mode="json", exclude_defaults=True)
    if same and kept_style:  # solo cambiaba el tema, que se queda: no hay nada que guardar, y no es un error
        return
    if same and p.edit_rev > 0:
        raise Refused(f"Este montaje.json es la versión actual (el motor lo reescribió tras un cambio de {who()}): "
                      "no hay nada que guardar. Si tenías cambios, vuelve a aplicarlos sobre él.")
    moved = []
    if p.audio and p.edit:  # los otros audios, a su frontera de la historia en el montaje nuevo (por uuid)
        from tm.audio import lost, reanchor, same_shot

        old = list(p.edit.items)
        gone = lost(p, old, spec.items)
        if gone:
            raise Refused("\n".join(gone))
        p.edit = spec
        moved = reanchor(p, old, key=same_shot)
    p.edit = spec
    from tm.board import outside_the_silence

    quiet = outside_the_silence(p)
    if quiet:  # una tarjeta o un negro sobre la música: no se guarda
        raise Refused(quiet)
    p.edit_rev += 1
    p.timeline = None  # la anterior ya no corresponde: tm timeline la rehace
    for k, was, now in moved:
        print(f"audio {k + 1}: ahora desde el plano {now} (antes el {was}), en el mismo sitio de la historia; "
              f"compruébalo con tm audio ls {p.slug}")
    for x in p.assets:
        if x.uuid in shots and x.status != "chosen":
            if x.status == "rejected":
                print(f"nota: {x.uuid[:8]} la había descartado el análisis automático ({x.reason}); "
                      f"queda elegida por el director")
            x.status, x.reason = "chosen", "elegida para el montaje"
        if x.uuid in shots:
            x.pantry = True  # lo que está en el montaje está en la despensa
    save(p)
    export_montaje(p)
    print(f"montaje guardado: {len(spec.items)} planos, estilo {spec.style}")


def cmd_pantry(a):
    from tm import pantry

    changes = [bool(x) for x in (a.add, a.remove, a.sure, a.unsure, a.propose, a.ok)]
    if sum(changes) > 1:
        raise SystemExit("--add, --remove, --sure, --unsure, --propose y --ok no se combinan")
    if any(changes):
        with locked(a.slug):
            p = _project(a.slug)
            if a.propose:
                pantry.propose(p, pantry.load_proposal(a.propose))
            elif a.ok:
                p.pantry_ok = True
            else:
                action = "add" if a.add else "remove" if a.remove else "sure" if a.sure else "unsure"
                pantry.change(p, action, a.add or a.remove or a.sure or a.unsure)
            save(p)
    else:
        p = _project(a.slug)
    v = pantry.view(p, a.day, a.limit, a.only)
    if a.json:
        print(json.dumps(v, ensure_ascii=False))
    else:
        print(f"despensa: {v['count']} de {v['total']} ({v['sure']} sí o sí), caben {v['fit']}: {v['verdict']}")


@_writes
def cmd_timeline(a):
    from tm.render import style_for
    from tm.timeline import budget, build

    p = _project(a.slug)
    for line in budget(p, style_for(p)):
        print(line)
    p.timeline = build(p, style_for(p))
    save(p)
    for k, it in enumerate(p.timeline.items, 1):
        print(f"{k:2d} {it.t_in:6.2f}-{it.t_out:6.2f} {it.kind:5} {it.uuid[:8]} {it.transition_in:9} {it.accent}")


def cmd_storyboard(a):
    from tm.render import style_for
    from tm.storyboard import storyboard
    from tm.timeline import _chosen_music, _high_mask

    p = _project(a.slug)
    if p.timeline is None:
        raise SystemExit("no hay línea de tiempo: ejecuta antes tm timeline")
    import numpy as np

    from tm.storyboard import storyboard_page

    m = _chosen_music(p)
    s0 = p.timeline.music_offset
    high = _high_mask(m.analysis, s0, s0 + p.timeline.duration)
    from tm.storyboard import story_gaps

    sheet, issues = storyboard(p, style_for(p), high)
    issues += [f"historia: {g}" for g in story_gaps(p)]
    page = storyboard_page(p, style_for(p), high, beat=float(np.median(np.diff(m.analysis.beats))),
                           issues=issues)
    print(sheet)
    print(page)
    for i in issues:
        print("AVISO:", i)
    if not issues:
        print("sin avisos")


def cmd_look(a):
    """Ver a buen tamaño: una foto entera, o los fotogramas de un tramo de vídeo (para juzgar expresiones o encuadres)."""
    import subprocess

    import cv2

    p = _project(a.slug)
    uuid = _resolve(p, a.uuid)
    if uuid is None:
        raise SystemExit(f"«{a.uuid}» no corresponde a un único elemento del proyecto")
    x = next(i for i in p.assets if i.uuid == uuid)
    out_dir = config.project_dir(a.slug) / "cache" / "look"
    out_dir.mkdir(parents=True, exist_ok=True)
    if x.kind == "photo":
        img = cv2.imread(x.previews[0]) if x.previews else None
        if img is None:
            raise SystemExit(f"no hay vista previa de {x.filename}")
        h, w = img.shape[:2]
        if max(h, w) > 1400:
            f = 1400 / max(h, w)
            img = cv2.resize(img, (int(w * f), int(h * f)), interpolation=cv2.INTER_AREA)
        out = out_dir / f"{uuid[:8]}.jpg"
        cv2.imwrite(str(out), img, [cv2.IMWRITE_JPEG_QUALITY, 88])
    else:
        if not x.original:
            raise SystemExit(f"falta el original de {x.filename}: tm fetch-videos")
        t0 = a.start if a.start is not None else 0.0
        t1 = a.end if a.end is not None else min(x.duration or 6, t0 + 6)
        if x.duration:
            t1 = min(t1, x.duration - 0.1)  # en el último instante ya no hay fotograma que sacar
        step = max(0.25, (t1 - t0) / 8)
        frames = []
        tmp = out_dir / f"{uuid[:8]}_f"
        tmp.mkdir(exist_ok=True)
        t = t0
        while t <= t1 + 1e-6 and len(frames) < 12:
            f = tmp / f"{t:07.2f}.jpg"
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{t:.2f}", "-i", x.original, "-frames:v", "1",
                            "-vf", "scale=640:-2", str(f)], check=True)
            frames.append(f)
            t += step
        from tm.sheets import contact_sheet

        out = contact_sheet(frames, out_dir / f"{uuid[:8]}_{t0:.1f}-{t1:.1f}.jpg", cols=3, cell=560,
                            label=lambda f: f"{float(f.stem):.2f}s")
    print(out)


def cmd_selection(a):
    from tm.sheets import selection_sheet

    p = _project(a.slug)
    if not p.edit:
        raise SystemExit("no hay montaje: guarda antes uno con tm edit")
    sheet, codes = selection_sheet(p, config.project_dir(a.slug) / "cache" / "selection.jpg")
    print(sheet)
    print(json.dumps(codes, ensure_ascii=False))


def cmd_review(a):
    """Revisión en movimiento del borrador: cortes vistos desde los dos lados y avisos de cámara."""
    from tm.render import current_timeline, output_path
    from tm.storyboard import cut_sheet, motion_issues

    p = _project(a.slug)
    video = output_path(p, "draft")
    if not video.exists():
        raise SystemExit(f"no hay borrador renderizado ({video}): tm render {a.slug} draft")
    p.timeline = current_timeline(p)  # la del render (en duración fija, rehecha); no se guarda
    sheet, n = cut_sheet(p, video)
    print(sheet)
    print(f"{n} cortes")
    for i in motion_issues(p):
        print("AVISO:", i)


RENDER_CHILD = [sys.executable, "-m", "tm.cli"]  # el proceso que renderiza con --background (los tests lo cambian)


def cmd_render(a):
    from tm.render import run

    p = _project(a.slug)
    if a.quality == "final" and p.flow >= 2 and "draft" not in p.approved:
        raise Refused("Antes hay que aprobar el borrador.")
    if a.quality == "draft":
        _refuse_approved_draft(p)
    if a.background:
        return _render_background(a)
    print(run(p, a.quality, variant=a.variant))


def _render_background(a):
    """Lanza el render en un proceso aparte que sigue aunque se cierre quien lo lanzó. Sin variante, bajo el cerrojo:
    rechaza si ya hay uno vivo, para el Remotion huérfano de uno anterior y apunta `running` con el pid del hijo (la
    app ve el render desde ya)."""
    from tm import render

    args = [*RENDER_CHILD, "render", a.slug, a.quality] + (["--variant", a.variant] if a.variant else [])
    if a.variant:  # una prueba de estilo: ni estado ni el registro del render de verdad
        log = config.project_dir(a.slug) / f"render-{a.quality}-{a.variant}.log"
        with open(log, "w") as fh:
            subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=fh, stderr=fh, start_new_session=True)
        print(f"renderizando en segundo plano → {render.target_path(_project(a.slug), a.quality, a.variant)} "
              f"(registro: {log})")
        return
    with locked(a.slug):
        st = render.status(a.slug, a.quality)
        if st and st.get("state") == "running":
            raise Refused("Ya se está renderizando.")
        render.refuse_final_over_draft(a.slug, a.quality)
        render.kill_orphan(st)
        target = render.target_path(_project(a.slug), a.quality)
        log = render.log_path(a.slug, a.quality)
        log.write_text("")
        with open(log, "a") as fh:  # en modo añadir: el hijo copia ahí también la salida de Remotion
            child = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=fh, stderr=fh, start_new_session=True)
        render.write_status(a.slug, a.quality, render.new_status(pid=child.pid, started=now_at(), path=str(target)))
    print(f"renderizando en segundo plano → {target} (registro: {log})")


def _status_line(st: dict | None) -> str:
    if not st:
        return "sin render"
    if st.get("state") == "running":
        frames = f" {st.get('frame') or 0}/{st['frames']}" if st.get("frames") else ""
        return f"renderizando ({'preparando' if st.get('phase') == 'preparing' else 'renderizando'}{frames})"
    if st.get("state") == "done":
        return f"listo: {st.get('path')}"
    return f"falló: {st.get('error')}"


def cmd_render_status(a):
    """El estado del render en disco, comprobando que su proceso sigue vivo. Con --wait, espera a que acabe."""
    import time

    from tm import render

    _project(a.slug)
    st = render.status(a.slug, a.quality)
    while a.wait and st and st.get("state") == "running":
        time.sleep(render.POLL_S)
        st = render.status(a.slug, a.quality)
    if a.json:
        print(json.dumps(st, ensure_ascii=False))
        return
    if a.wait and st and st.get("state") == "failed":
        raise SystemExit(f"el render falló: {st.get('error')}")
    print(_status_line(st))


@_writes
def cmd_comment(a):
    """Comentarios del borrador. add: uno de la persona (imprime su id). reply: la respuesta de Claude. sent: enviados a
    Claude. note: una nota de Claude."""
    from tm import draft

    p = _project(a.slug)
    if a.action == "add":
        c = draft.add(p, a.version, a.t, a.text)
    elif a.action == "note":
        c = draft.note(p, a.version, a.t, a.text, a.resolved_in)
    elif a.action == "reply":
        c = draft.reply(p, a.id, a.text, a.resolved_in)
    else:
        draft.sent(p, a.ids)
        save(p)
        print(f"{len(a.ids)} enviados")
        return
    save(p)
    print(c["id"])


def cmd_draft(a):
    from tm import draft

    v = draft.view(_project(a.slug))
    if a.json:
        print(json.dumps(v, ensure_ascii=False))
        return
    if not v["versions"]:
        print("sin borrador")
        return
    last = v["versions"][-1]
    print(f"versión {v['current']}: {last['path']}" + ("" if last["exists"] else " (no está)")
          + f"; {len(v['comments'])} comentarios" + ("; esperando a Claude" if v["waiting"] else "")
          + ("; aprobado" if v["approved"] else ""))


def cmd_final(a):
    from tm import draft

    if a.saved:
        if not a.at:
            raise Refused("--saved va con --at <hora del render>.")
        with locked(a.slug):
            p = _project(a.slug)
            if draft.mark_saved(p, a.at):
                save(p)
                print("guardado en Fotos")
            else:
                print("ya estaba guardado en Fotos")
        return
    v = draft.final_view(_project(a.slug))
    if a.json:
        print(json.dumps(v, ensure_ascii=False))
        return
    print(f"final: {v['path']}" + ("" if v["exists"] else " (no está)") if v["path"] else "sin final")


def cmd_list(a):
    from tm.collection import all_slugs
    from tm.summary import summary

    rows = []
    for slug in all_slugs():
        try:
            rows.append(summary(load(slug)))
        except Exception as e:  # un proyecto roto no debe tapar a los demás
            rows.append({"slug": slug, "error": str(e)})
    rows.sort(key=lambda r: r.get("updated") or "", reverse=True)
    if a.json:
        print(json.dumps(rows, ensure_ascii=False))
        return
    for r in rows:
        print(f"{r['slug']}: error: {r['error']}" if "error" in r else
              f"{r['slug']}: {KINDS.get(r['kind'], r['kind'])} de {r['target_seconds']} s, paso {r['step']}")


def _gb(n: int) -> str:
    return f"{n / 1e9:.1f} GB" if n >= 1e8 else f"{n / 1e6:.0f} MB"


def cmd_collections(a):
    """Las colecciones con sus montajes y lo que ocupa cada cosa en disco."""
    from tm.collection import listing

    rows = listing()
    if a.json:
        print(json.dumps(rows, ensure_ascii=False))
        return
    for c in rows:
        print(f"{c['id']} ({c['title']}): {_gb(c['bytes'])}")
        for m in c["montajes"]:
            print(f"  {m['slug']}: {_gb(m['bytes'])}" + (f", paso {m['step']}" if "step" in m else ""))


def cmd_overlap(a):
    """Tras tm ingest: las colecciones que ya tienen la mayor parte del material de este montaje."""
    from tm.collection import overlap

    _project(a.slug)
    rows = overlap(a.slug)
    if a.json:
        print(json.dumps(rows, ensure_ascii=False))
        return
    for c in rows:
        print(f"{c['id']}: {c['share']:.0%} del material ({', '.join(c['montajes'])})")
    if not rows:
        print("ninguna colección tiene este material")


def cmd_join(a):
    from tm.collection import join

    print(join(a.slug, a.collection))


def cmd_delete(a):
    from tm.collection import delete

    gone = delete(a.slug)
    print(json.dumps({"deleted": gone}, ensure_ascii=False) if a.json else "\n".join(f"borrado {g}" for g in gone))


def cmd_delete_collection(a):
    from tm.collection import delete_collection

    gone = delete_collection(a.collection)
    print(json.dumps({"deleted": [gone]}, ensure_ascii=False) if a.json else f"borrado {gone}")


def cmd_free(a):
    """Borra los originales de vídeo descargados que ya no se van a usar (fuera de la despensa de todos)."""
    from tm.collection import free

    got = free(a.slug, a.dry_run)
    if a.json:
        print(json.dumps(got, ensure_ascii=False))
        return
    verb = "se liberarían" if a.dry_run else "liberados"
    print(f"{len(got['files'])} vídeos, {_gb(got['bytes'])} {verb}")


def cmd_migrate(a):
    from tm.migrate import migrate

    plan = migrate(dry_run=a.dry_run)
    if a.json:
        print(json.dumps(plan, ensure_ascii=False))
        return
    for c in plan["collections"]:
        print(f"{c['id']}: {', '.join(c['montajes'])}")
    print(f"{len(plan['moves'])} movimientos; {len(plan['left'])} cosas se quedan donde están")


def cmd_status(a):
    p = _project(a.slug)
    if a.json:
        from tm.summary import summary

        print(json.dumps(summary(p), ensure_ascii=False))
        return
    photos = [x for x in p.assets if x.kind == "photo"]
    videos = [x for x in p.assets if x.kind == "video"]
    chosen = next((m for m in p.music if m.status == "chosen"), None)
    print(f"{p.slug}: {KINDS.get(p.kind, p.kind)} de {p.target_seconds} s, {p.resolution}"
          + (", vertical (9:16)" if p.format == "vertical" else ""))
    print(f"  material: {len(photos)} fotos ({sum(x.status == 'suggested' for x in photos)} sugeridas), "
          f"{len(videos)} vídeos ({sum(bool(x.original) for x in videos)} descargados, "
          f"{sum(bool(x.story) for x in videos)} con guion)")
    print(f"  música: {chosen.title + ' ' + str(chosen.window) if chosen else 'sin elegir'} "
          f"({len(p.music)} propuestas)")
    print(f"  montaje: {len(p.edit.items) if p.edit else 0} planos; línea de tiempo: "
          f"{p.timeline.duration if p.timeline else 'no'}; renders: {len(p.renders)}")


# Órdenes de la app (storyboard). Un cambio que no se puede aplicar sale con código 2, sin guardar nada, y la frase
# en stderr (la app la enseña tal cual).
def cmd_board(a):
    from tm.board import LABELS, board, normalize, take_notices
    from tm.render import style_for
    from tm.timeline import fixed

    if a.action == "normalize":
        def apply(p):
            was = fixed(p)
            changes = normalize(p, style_for(p))
            bumped = not was  # redondear sin cambiar ningún plano también marca `lengths`: Claude tiene que releerlo
            if bumped:
                p.edit_rev += 1
            return changes, p, bumped
        with locked(a.slug):
            changed, p, bumped = update(a.slug, apply)
            if bumped:
                export_montaje(p)
    else:
        p = _project(a.slug)
    b = board(p, style_for(p), take_notices(a.slug) if a.json else [])  # los avisos pendientes, a la app y una vez
    out = {"changed": changed, "board": b} if a.action == "normalize" else b
    if a.json:
        print(json.dumps(out, ensure_ascii=False))
        return
    b = out.get("board", out)
    if not b["ready"]:
        print(b["missing"])
        return
    for s in b["shots"]:
        cap = s.get("max_bars")
        limit = f"  como mucho {LABELS[cap]}" if cap and cap < 3 else ""
        print(f"{s['n']:2d} {LABELS.get(s['bars'], s['bars'])!s:6} {s['seconds']:5.1f} s  {s['uuid'][:8]}{limit}")
    diff = b["total_s"] - b["target_s"]
    fit = ("justo en el objetivo" if abs(diff) < 0.05 else
           f"te pasas {diff:.1f} s del objetivo" if diff > 0 else f"te faltan {-diff:.1f} s para el objetivo")
    print(f"total {b['total_s']:.1f} s de {b['target_s']:g}: {fit}")
    for w in b["warnings"]:
        print(f"aviso: {w}")


def cmd_shot(a):
    from tm.board import (add, expect_shot, group, group_expect, keep_notices, move, remove, replace, set_bars,
                          set_end, set_intro, set_whole_bars, slide, slow, sound, undo_room, ungroup, unmust)
    from tm.render import style_for

    if a.undo_room:
        if a.n is not None:
            raise SystemExit("--undo-room no lleva número de plano: deshace el último cambio que hizo sitio")
    elif a.add is None:
        if a.n is None:
            raise SystemExit("falta el número del plano")
        if sum([a.bars is not None, a.bars_exact is not None, a.intro, a.to_end, a.to is not None, a.remove,
                a.replace is not None, a.window_start is not None, a.sound is not None, a.group is not None,
                a.ungroup, a.unmust, a.slow is not None]) != 1:
            raise SystemExit("un cambio cada vez: --bars, --bars-exact, --intro, --to-end, --to, --remove, --replace, "
                             "--window-start, --sound, --slow, --group, --ungroup, --unmust o --add")
        if a.part is not None and a.to is None:
            raise SystemExit("--part va con --to o con --add")
    elif a.n is not None:
        raise SystemExit("--add no lleva número de plano: dónde entra lo dicen --part y --to")

    def change(p):
        style = style_for(p)
        if a.expect is not None and a.group is not None:  # el plano N, o las dos fotos que la app ve juntas
            if not group_expect(p, a.n, a.group, a.expect):
                raise Refused("El storyboard ha cambiado: vuelve a mirarlo.")
        elif a.expect is not None:
            expect_shot(p, a.to, a.n, a.expect, adding=a.add is not None)
        if a.undo_room:
            return undo_room(p, style)
        if a.add is not None:
            return add(p, a.add, style, a.part, a.to)
        if a.remove:
            return remove(p, a.n, style)
        if a.replace is not None:
            return replace(p, a.n, a.replace, style)
        if a.window_start is not None:
            return slide(p, a.n, a.window_start, style)
        if a.sound is not None:
            return sound(p, a.n, a.sound == "on", style, a.side)
        if a.slow is not None:
            return slow(p, a.n, a.slow == "on", style, a.side)
        if a.bars_exact is not None:
            return set_whole_bars(p, a.n, a.bars_exact, style)
        if a.intro:
            return set_intro(p, a.n, style)
        if a.to_end:
            return set_end(p, a.n, style)
        if a.group is not None:
            return group(p, a.n, a.group, style)
        if a.ungroup:
            return ungroup(p, a.n, style)
        if a.unmust:
            return unmust(p, a.n, style)
        return set_bars(p, a.n, a.bars, style) if a.bars else move(p, a.n, a.to, style, a.part)

    with locked(a.slug):
        p = _project(a.slug)
        said, notices = change(p)  # los otros audios pasan a su frontera dentro del cambio (`tm.board._reanchor`)
        if said:  # "": mover un plano a donde ya está no cambia nada y no se guarda
            p.edit_rev += 1
            save(p)
            export_montaje(p)
            keep_notices(a.slug, notices)
    if a.json:
        from tm.board import board, take_notices

        print(json.dumps({"said": said, "board": board(p, style_for(p), take_notices(a.slug))}, ensure_ascii=False))
    else:  # Claude, en texto: la frase y los avisos (que siguen esperando a la app)
        print("\n".join([said] + notices))


@_writes
def cmd_approve(a):
    """La persona aprueba el paso de ahora (guion, board, style o draft; o material, must, listen o music, los que se
    dan por buenos de otro modo). Aprobar lo ya aprobado no hace nada. Aprobar el paso vuelto a abrir es su «Listo»
    (`tm.reopen.close`): con --json, `listo` dice qué cambió desde que se abrió."""
    from tm import reopen

    p = _project(a.slug)
    if a.step in p.approved:
        print(json.dumps({"step": p.step, "listo": None}) if a.json else f"{a.step} ya estaba aprobado")
        return
    if p.flow < 2:
        raise Refused("Este montaje es de antes: no tiene aprobaciones.")
    if a.step != _step(p):
        raise Refused("Ese paso no es el de ahora.")
    if a.step == "guion" and not p.edit:
        raise Refused("Falta el guion del montaje.")
    if a.step == "board":
        from tm.board import _check

        _check(p)  # el storyboard en Corto/Normal/Largo
    if a.step == "draft":
        _check_draft(p)
    if a.step == "music" and not any(m.status == "chosen" for m in p.music):
        raise Refused("Falta elegir la canción.")
    if a.step == "material":
        p.pantry_ok = True
    elif a.step == "must":
        p.musts_ok = True
    elif a.step == "listen":
        from tm import listen

        listen.ok(p)
    elif a.step in APPROVALS:
        p.approved[a.step] = now_at()  # UTC como `toISOString()` de la app, para compararla con las horas del feed
    p.review = [s for s in p.review if s != a.step]
    listo = reopen.close(p) if p.reopened and p.reopened.get("step") == a.step else None
    save(p)
    if a.json:
        print(json.dumps({"step": p.step, "listo": listo}, ensure_ascii=False))
    else:
        print(f"{a.step} aprobado; ahora: {p.step}")


def _check_draft(p: Project) -> None:
    """La persona aprueba lo que se va a renderizar en final: la última versión, ya terminada, sin cambios pedidos que
    aún no han llegado y hecha con el montaje de ahora."""
    from tm import draft, render

    vs = draft.versions(p)
    if not vs:
        raise Refused("Todavía no hay ningún borrador que aprobar.")
    st = render.status(p.slug, "draft")
    if st and st.get("state") == "running":
        raise Refused("Se está renderizando un borrador: espera a que termine.")
    if draft.waiting(p):
        raise Refused("Claude aún no ha traído los cambios que pediste.")
    if p.timeline is None or vs[-1]["rev"] != p.edit_rev:
        raise Refused("El borrador no es el del montaje de ahora: falta renderizarlo.")


@_writes
def cmd_reopen(a):
    """Vuelve a abrir un paso por el que ya se pasó (`tm.reopen`): quita su aprobación y las de los pasos que
    dependen de él, que quedan «a revisar» si tienen algo hecho. Nada se borra."""
    from tm import reopen

    p = _project(a.slug)
    review = reopen.reopen(p, a.step)
    save(p)
    if a.json:
        print(json.dumps({"step": p.step, "review": review}, ensure_ascii=False))
    else:
        print(f"{a.step} reabierto; ahora: {p.step}" + (f"; a revisar: {', '.join(review)}" if review else ""))


@_writes
def cmd_guion(a):
    from tm.guion import guion

    g = guion(_project(a.slug))
    if a.json:
        print(json.dumps(g, ensure_ascii=False))
    else:
        print(f"{g['idea'] or 'sin idea'}; {len(g['parts'])} partes, {g['shots']} planos"
              + ("; aprobado" if g["approved"] else ""))


@_writes
def cmd_style(a):
    """Sin nombre: el estilo y los que hay. Con nombre: cambia el tema y rehace la línea de tiempo."""
    from tm.board import _check, board, take_notices, timeline_for
    from tm.guion import style, style_names
    from tm.render import style_for

    p = _project(a.slug)
    if a.name is None:
        v = style(p)
        print(json.dumps(v, ensure_ascii=False) if a.json else f"estilo: {v['style']}")
        return
    if a.name not in style_names():
        raise Refused(f"No hay ningún estilo «{a.name}».")
    if "style" in p.approved:
        raise Refused("El estilo ya está aprobado.")
    _check(p)
    if p.edit.style == a.name:  # el mismo tema: no cambia nada y no se guarda
        said = f"El estilo ya es «{a.name}»."
    else:
        p.edit.style = a.name
        p.timeline = timeline_for(p, style_for(p))
        p.edit_rev += 1
        save(p)
        export_montaje(p)  # el próximo tm edit de Claude parte del tema nuevo
        said = f"Estilo «{a.name}»."
    if a.json:
        print(json.dumps({"said": said, "board": board(p, style_for(p), take_notices(a.slug))}, ensure_ascii=False))
    else:
        print(said)


def cmd_props(a):
    from tm.board import timeline_for
    from tm.render import preview_props, style_for

    p = _project(a.slug)
    p.timeline = timeline_for(p, style_for(p))  # la de ahora, como el storyboard (la guardada puede ser de antes)
    print(json.dumps(preview_props(p), ensure_ascii=False))


def cmd_title(a):
    """El nombre del montaje en la app: corto, único entre los de la persona (su colección, si solo lo tiene a él, se
    llama igual)."""
    from tm.collection import set_title

    title = set_title(a.slug, " ".join(a.text))
    print(json.dumps({"slug": a.slug, "title": title}, ensure_ascii=False) if a.json else title)


def cmd_export(a):
    from tm.transfer import export

    path = export(a.slug, Path(a.to).expanduser() if a.to else None)
    print(json.dumps({"path": str(path), "bytes": path.stat().st_size}, ensure_ascii=False) if a.json else path)


@contextlib.contextmanager
def _stdout_to_stderr():
    """Lo que escriben las descargas y el análisis de las canciones (yt-dlp, allin1) va a stderr: en stdout solo
    queda el JSON para la app. Al nivel del descriptor, también lo de los procesos hijos."""
    sys.stdout.flush()
    saved = os.dup(1)
    os.dup2(2, 1)
    try:
        with contextlib.redirect_stdout(sys.stderr):
            yield
    finally:
        sys.stdout.flush()
        os.dup2(saved, 1)
        os.close(saved)


def cmd_import(a):
    from tm.transfer import import_file

    with _stdout_to_stderr():
        got = import_file(Path(a.file).expanduser(), music=not a.no_music)
    if a.json:
        print(json.dumps(got, ensure_ascii=False))
        return
    print(f"importado {got['slug']} («{got['title']}»): {got['found']} de {got['total']} fotos y vídeos encontrados")
    for m in got["missing_items"]:
        print(f"  falta {m['filename']} ({m['created']})")
    for m in got["missing_songs"]:
        print(f"  falta la canción «{m['title']}»")


def cmd_doctor(a):
    """Qué necesita OboMontajes en este Mac, qué falta y cómo arreglarlo. Sale con 1 si algo falta."""
    from tm import doctor

    text, code = doctor.report(doctor.checks(), a.json)
    print(text, end="")
    raise SystemExit(code)


def cmd_rules(a):
    """Dónde se escriben las reglas aprendidas (paso 8 y Repaso de la skill)."""
    from tm import settings

    print(settings.rules_file())


def cmd_setup(a):
    """La parte de la instalación que no hace Homebrew: el nombre (una vez), los conversores nativos y el permiso de
    Fotos. `setup.sh` la llama; se puede repetir."""
    from tm import doctor, settings

    name = settings.user_name()
    while not name:
        name = input("¿Cómo te llamas? Es como te llamará Claude: ").strip()
    settings.update(name=name)
    print(f"Hola, {name}. Tus ajustes están en {settings.config_dir()}.")
    print("Compilando los conversores nativos (la primera vez, un minuto)…")
    doctor.build_native()
    if doctor.photos_status() in (None, 0):
        print("macOS te va a pedir acceso a Fotos: elige «Acceso completo».")
    print(f"Permiso de Fotos: {doctor.ask_photos_access()}.")


def cmd_app(a):
    from tm.app_launcher import launch

    print(launch(open_browser=not a.no_open))


def parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(prog="tm", description="Montajes de viaje dirigidos por Claude")
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("new")
    s.add_argument("slug"); s.add_argument("--kind", choices=list(KINDS), default="trailer")
    s.add_argument("--seconds", type=int, default=30); s.add_argument("--resolution", choices=["1080p", "4k"], default="1080p")
    s.add_argument("--format", choices=["horizontal", "vertical"], default="horizontal",
                   help="vertical: 9:16, para historias de Instagram (1080×1920); se elige aquí y no cambia")
    s.add_argument("--from", dest="date_from"); s.add_argument("--to", dest="date_to")
    s.add_argument("--days", help="días sueltos en vez de un tramo: 2016-04-02,2017-04-01 (o 2016-04-02..2016-04-03)")
    s.add_argument("--bbox"); s.add_argument("--album"); s.add_argument("--notes")
    s.add_argument("--in", dest="into", metavar="COLECCIÓN", help="en esa colección (o la de ese montaje), con su material")
    s.add_argument("--title", help="el nombre del montaje en la app: 2–4 palabras, único (como tm title)")
    s.set_defaults(fn=cmd_new)
    for name, fn in (("ingest", cmd_ingest), ("analyze-photos", cmd_analyze_photos), ("analyze-videos", cmd_analyze_videos),
                     ("timeline", cmd_timeline),
                     ("storyboard", cmd_storyboard), ("selection", cmd_selection), ("review", cmd_review)):
        s = sub.add_parser(name); s.add_argument("slug"); s.set_defaults(fn=fn)
    s = sub.add_parser("source", help="cambia fechas, zona o álbum del material y vuelve a ingerir")
    s.add_argument("slug"); s.add_argument("--from", dest="date_from"); s.add_argument("--to", dest="date_to")
    s.add_argument("--days", help="días sueltos en vez de un tramo (--from/--to los quita)")
    s.add_argument("--bbox", help="lat_min,lon_min,lat_max,lon_max; vacío la quita"); s.add_argument("--album")
    s.set_defaults(fn=cmd_source)
    s = sub.add_parser("set", help="cambia el tipo y la duración objetivo")
    s.add_argument("slug"); s.add_argument("--kind", choices=list(KINDS)); s.add_argument("--seconds", type=float)
    s.add_argument("--format", choices=["horizontal", "vertical"],
                   help="solo antes de que haya montaje (la app, con «Empezar»): luego no cambia")
    s.set_defaults(fn=cmd_set)
    s = sub.add_parser("status")
    s.add_argument("slug"); s.add_argument("--json", action="store_true"); s.set_defaults(fn=cmd_status)
    s = sub.add_parser("list")
    s.add_argument("--json", action="store_true"); s.set_defaults(fn=cmd_list)
    s = sub.add_parser("sheet")
    s.add_argument("slug"); s.add_argument("--group"); s.add_argument("--status"); s.add_argument("--kind")
    s.set_defaults(fn=cmd_sheet)
    s = sub.add_parser("fetch-videos")
    s.add_argument("slug"); s.add_argument("uuids", nargs="*"); s.add_argument("--all", action="store_true")
    s.set_defaults(fn=cmd_fetch_videos)
    s = sub.add_parser("story")
    s.add_argument("slug"); s.add_argument("notes", nargs="?", help="guiones.json para guardar el guion escrito")
    s.add_argument("--listen", nargs="+", metavar="UUID8", help="transcribe estos vídeos (lento)")
    s.add_argument("--again", action="store_true", help="con --listen: vuelve a transcribir los ya escuchados")
    s.set_defaults(fn=cmd_story)
    s = sub.add_parser("music")
    s.add_argument("action", choices=["search", "add", "choose", "list", "fit"]); s.add_argument("args", nargs="+")
    s.add_argument("--undo", action="store_true", help="con fit: vuelve al objetivo y al tramo de antes")
    s.add_argument("--reason"); s.add_argument("--title"); s.add_argument("--window")
    s.add_argument("--json", action="store_true", help="con list: la lista para la app")
    s.set_defaults(fn=cmd_music)
    s = sub.add_parser("audio", help="otros audios además de la canción: un final con otro tema, un efecto")
    s.add_argument("action", choices=["add", "rm", "set", "ls"]); s.add_argument("args", nargs="+")
    s.add_argument("--at", metavar="N[:C]", help="el plano donde empieza (desde 1); :C, C compases después (over)")
    s.add_argument("--window", metavar="A,B", help="el tramo de la canción (s); sin él, uno de unos 8 compases")
    s.add_argument("--mode", choices=["replace", "over"]); s.add_argument("--transition", choices=["cut", "crossfade"])
    s.add_argument("--gain", type=float, metavar="DB"); s.add_argument("--json", action="store_true")
    s.add_argument("--fade", type=float, metavar="COMPASES", help="replace con fundido: compases de la que sale que "
                                                                    "dura el fundido (sin él, medio)")
    s.add_argument("--expect", metavar="CLAVE", help="la app: el plano que ve en --at (add: uuid[+uuid]) o la canción del "
                                                    "audio n (set, rm); si ya no es, no se toca nada")
    s.set_defaults(fn=cmd_audio)
    s = sub.add_parser("must")
    s.add_argument("slug"); s.add_argument("file", nargs="?")
    s.add_argument("--searched", action="store_true", help="con fichero: Claude ya ha buscado los imprescindibles")
    s.add_argument("--json", action="store_true"); s.add_argument("--ok", action="store_true")
    s.add_argument("--add", metavar="TEXTO")
    s.add_argument("--remove", type=int, metavar="N", help="quita el imprescindible N (desde 0)")
    s.add_argument("--reject", type=int, metavar="N", help="lo encontrado para el N no es: Claude busca otro")
    s.add_argument("--hint", metavar="PISTA", help="con --reject: la pista de la persona")
    s.add_argument("--expect", metavar="TEXTO", help="con --remove o --reject: el texto que la app ve en esa fila")
    s.set_defaults(fn=cmd_must)
    s = sub.add_parser("listen", help="qué vídeos se transcriben y de cuáles se queda el sonido")
    s.add_argument("slug"); s.add_argument("--json", action="store_true")
    s.add_argument("--propose", metavar="FICHERO"); s.add_argument("--hint", metavar="FICHERO")
    s.add_argument("--sound", nargs="+", metavar="UUID"); s.add_argument("--mute", nargs="+", metavar="UUID")
    s.add_argument("--ok", action="store_true")
    s.set_defaults(fn=cmd_listen)
    s = sub.add_parser("look")
    s.add_argument("slug"); s.add_argument("uuid")
    s.add_argument("--from", dest="start", type=float); s.add_argument("--to", dest="end", type=float)
    s.set_defaults(fn=cmd_look)
    s = sub.add_parser("edit")
    s.add_argument("slug"); s.add_argument("spec")
    s.add_argument("--force", action="store_true", help="guarda aunque falte rev o sea de antes de los cambios de la persona")
    s.set_defaults(fn=cmd_edit)
    s = sub.add_parser("pantry", help="la despensa y la marca «sí o sí»")
    s.add_argument("slug"); s.add_argument("--json", action="store_true")
    s.add_argument("--day"); s.add_argument("--limit", type=int)
    s.add_argument("--only", choices=["in", "out"], help="solo lo de dentro o lo de fuera de la despensa")
    for flag in ("add", "remove", "sure", "unsure"):
        s.add_argument(f"--{flag}", nargs="+", metavar="UUID")
    s.add_argument("--propose", metavar="FICHERO"); s.add_argument("--ok", action="store_true")
    s.set_defaults(fn=cmd_pantry)
    s = sub.add_parser("render")
    s.add_argument("slug"); s.add_argument("quality", choices=["draft", "final"])
    s.add_argument("--background", action="store_true"); s.add_argument("--variant")
    s.set_defaults(fn=cmd_render)
    s = sub.add_parser("render-status", help="estado del render en disco; --wait espera a que acabe")
    s.add_argument("slug"); s.add_argument("quality", choices=["draft", "final"])
    s.add_argument("--json", action="store_true"); s.add_argument("--wait", action="store_true")
    s.set_defaults(fn=cmd_render_status)
    s = sub.add_parser("comment", help="comentarios del borrador (el texto va detrás de --)")
    s.add_argument("slug")
    cs = s.add_subparsers(dest="action", required=True)
    for name in ("add", "note"):
        c = cs.add_parser(name)
        c.add_argument("--version", type=int, required=True); c.add_argument("--t", type=float)
        if name == "note":
            c.add_argument("--resolved-in", type=int)
        c.add_argument("text", nargs="+")
    c = cs.add_parser("reply")
    c.add_argument("id", type=int); c.add_argument("--resolved-in", type=int); c.add_argument("text", nargs="+")
    c = cs.add_parser("sent")
    c.add_argument("ids", type=int, nargs="+")
    s.set_defaults(fn=cmd_comment)
    s = sub.add_parser("draft", help="las versiones del borrador y sus comentarios, para la app")
    s.add_argument("slug"); s.add_argument("--json", action="store_true"); s.set_defaults(fn=cmd_draft)
    s = sub.add_parser("final", help="el render final, para la app; --saved --at lo apunta como guardado en Fotos")
    s.add_argument("slug"); s.add_argument("--json", action="store_true")
    s.add_argument("--saved", action="store_true"); s.add_argument("--at")
    s.set_defaults(fn=cmd_final)
    s = sub.add_parser("board", help="storyboard en JSON para la app; normalize redondea a Corto/Normal/Largo")
    s.add_argument("slug"); s.add_argument("action", nargs="?", choices=["normalize"])
    s.add_argument("--json", action="store_true"); s.set_defaults(fn=cmd_board)
    s = sub.add_parser("shot", help="cambia un plano: su duración (--bars), su posición (--to), lo quita (--remove) o "
                                    "lo cambia por algo de la despensa (--replace); --add mete algo de la despensa")
    s.add_argument("slug"); s.add_argument("n", type=int, nargs="?")
    g = s.add_mutually_exclusive_group()
    g.add_argument("--bars", type=float, choices=[0.25, 0.5, 1, 2, 3],
                   help="en pasos de Corto: 0.5 Muy corto, 1 Corto, 2 Normal, 3 Largo; Muy muy corto (medio compás) "
                        "es 0.25 si Corto son dos compases y 0.5 si es uno")
    g.add_argument("--bars-exact", type=int, metavar="K", help="«Otro»: K compases enteros")
    g.add_argument("--intro", action="store_true",
                   help="el plano 1 dura hasta que entra el ritmo (los compases de la intro sin pulso de la canción)")
    g.add_argument("--to-end", action="store_true",
                   help="el último plano dura hasta el final de la canción: desde su corte hasta donde deja de sonar "
                        "(su cola), encaje o no en compases, y la música acaba sola, sin fundido")
    g.add_argument("--sound", choices=["on", "off"], help="un vídeo: con o sin su sonido (vuelve al volumen de antes)")
    g.add_argument("--slow", choices=["on", "off"],
                   help="un vídeo de cámara lenta (100 fps o más): a cámara lenta (fps del montaje / fps del vídeo) o "
                        "a velocidad normal")
    g.add_argument("--group", choices=["left", "right"],
                   help="una foto o un vídeo sueltos y el plano de al lado (de su parte), en un plano con los dos "
                        "(pantalla partida)")
    g.add_argument("--ungroup", action="store_true", help="un par, en dos planos seguidos")
    s.add_argument("--side", choices=["left", "right"],
                   help="con --sound o --slow en un par: el vídeo de ese lado (sin él, el único vídeo del par)")
    s.add_argument("--expect", metavar="UUID[+UUID]",
                   help="el plano que la app ve en ese número (con --add, en --to, o el último si va al final o sin "
                        "--to): si ya no es él, no se toca nada")
    g.add_argument("--remove", action="store_true", help="lo saca del montaje (una ★ no)")
    g.add_argument("--unmust", action="store_true",
                   help="le quita la ★: sus imprescindibles salen de la lista (como `tm must --remove`)")
    g.add_argument("--replace", metavar="UUID", help="lo cambia por esto de la despensa: su sitio, parte y duración")
    g.add_argument("--add", metavar="UUID", help="mete esto de la despensa, en Corto: en --to, al final de --part o, "
                                                 "sin ninguno, donde le toca por su hora de captura")
    g.add_argument("--undo-room", action="store_true",
                   help="deshace el último --add, alargar o --ungroup que acortó otros planos para caber en la "
                        "canción: lo deshace y devuelve las duraciones")
    g.add_argument("--window-start", type=float, metavar="S",
                   help="un vídeo: su tramo empieza en el segundo S del clip (misma duración y velocidad)")
    s.add_argument("--to", type=int, help="posición (desde 1) a la que va el plano, o donde entra lo de --add")
    s.add_argument("--part", help="con --to, en la frontera entre dos partes: a cuál va; con --add sin --to, al final "
                                  "de qué parte")
    s.add_argument("--json", action="store_true"); s.set_defaults(fn=cmd_shot)
    for name, fn, help in (("approve", cmd_approve, "la persona aprueba el paso de ahora (el vuelto a abrir: «Listo»)"),
                           ("reopen", cmd_reopen, "vuelve a abrir un paso por el que la persona ya pasó; los que "
                                                  "dependen de él quedan a revisar")):
        s = sub.add_parser(name, help=help)
        s.add_argument("slug"); s.add_argument("step", choices=("material", "must", "listen", "music", *APPROVALS))
        s.add_argument("--json", action="store_true"); s.set_defaults(fn=fn)
    s = sub.add_parser("guion", help="el guion para la app: idea, partes y motivo")
    s.add_argument("slug"); s.add_argument("--json", action="store_true"); s.set_defaults(fn=cmd_guion)
    s = sub.add_parser("style", help="el estilo del montaje; con nombre, lo cambia (tm style <slug> -- <nombre>)")
    s.add_argument("slug"); s.add_argument("name", nargs="?"); s.add_argument("--json", action="store_true")
    s.set_defaults(fn=cmd_style)
    s = sub.add_parser("props", help="props de la vista previa en vivo, sin renderizar")
    s.add_argument("slug"); s.add_argument("--preview", action="store_true", required=True)
    s.add_argument("--json", action="store_true"); s.set_defaults(fn=cmd_props)
    s = sub.add_parser("collections", help="las colecciones, sus montajes y lo que ocupan")
    s.add_argument("--json", action="store_true"); s.set_defaults(fn=cmd_collections)
    s = sub.add_parser("overlap", help="colecciones que ya tienen la mayor parte del material de este montaje")
    s.add_argument("slug"); s.add_argument("--json", action="store_true"); s.set_defaults(fn=cmd_overlap)
    s = sub.add_parser("join", help="mueve el montaje (solo en su colección) a otra colección")
    s.add_argument("slug"); s.add_argument("collection"); s.set_defaults(fn=cmd_join)
    s = sub.add_parser("delete", help="borra el montaje (y su colección si era el último)")
    s.add_argument("slug"); s.add_argument("--json", action="store_true"); s.set_defaults(fn=cmd_delete)
    s = sub.add_parser("delete-collection", help="borra la colección entera: material y montajes")
    s.add_argument("collection"); s.add_argument("--json", action="store_true")
    s.set_defaults(fn=cmd_delete_collection)
    s = sub.add_parser("free", help="borra los originales de vídeo que ya no se van a usar")
    s.add_argument("slug"); s.add_argument("--dry-run", action="store_true"); s.add_argument("--json", action="store_true")
    s.set_defaults(fn=cmd_free)
    s = sub.add_parser("migrate", help="pasa proyectos/ a colecciones (--dry-run: solo el plan)")
    s.add_argument("--dry-run", action="store_true"); s.add_argument("--json", action="store_true")
    s.set_defaults(fn=cmd_migrate)
    s = sub.add_parser("title", help="el nombre del montaje en la app (el texto va detrás de --)")
    s.add_argument("slug"); s.add_argument("text", nargs="+"); s.add_argument("--json", action="store_true")
    s.set_defaults(fn=cmd_title)
    s = sub.add_parser("export", help="guarda el estado del montaje en un .montaje (sin material ni conversación)")
    s.add_argument("slug"); s.add_argument("--to", metavar="CARPETA", help="dónde (sin ella, Descargas)")
    s.add_argument("--json", action="store_true"); s.set_defaults(fn=cmd_export)
    s = sub.add_parser("import", help="crea un montaje desde un .montaje exportado en otro Mac")
    s.add_argument("file"); s.add_argument("--no-music", action="store_true", help="sin bajar las canciones")
    s.add_argument("--json", action="store_true"); s.set_defaults(fn=cmd_import)
    s = sub.add_parser("doctor", help="qué necesita OboMontajes en este Mac y qué falta")
    s.add_argument("--json", action="store_true")
    s.set_defaults(fn=cmd_doctor)
    s = sub.add_parser("rules", help="dónde se escriben las reglas que aprende de ti (la skill las lee y escribe ahí)")
    s.set_defaults(fn=cmd_rules)
    s = sub.add_parser("setup", help="tu nombre, los conversores nativos y el permiso de Fotos (lo llama setup.sh)")
    s.set_defaults(fn=cmd_setup)
    s = sub.add_parser("app", help="abre la app de montajes en el navegador")
    s.add_argument("--no-open", action="store_true", help="solo imprime la URL")
    s.set_defaults(fn=cmd_app)
    return ap


def main(argv: list[str] | None = None) -> int:
    from tm.errors import Refused

    args = parser().parse_args(argv)
    try:
        args.fn(args)
    except Refused as e:
        print(e, file=sys.stderr)
        return 2
    except SystemExit as e:
        if isinstance(e.code, str):
            print(f"error: {e.code}", file=sys.stderr)
            return 1
        return e.code or 0
    except (ValueError, FileNotFoundError, RuntimeError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
