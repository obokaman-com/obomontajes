"""Llevar un montaje a otro Mac (`tm export`, `tm import`): un `.montaje` con su estado, sin el material, sin la
conversación con Claude y sin nada que tm pueda rehacer.

El `.montaje` es un zip con:
- `manifest.json`: `format` (FORMAT), `exported_at`, `commit`, `title` y `slug`;
- `state.json`: el proyecto sin la línea de tiempo, los renders, `saved_photos` (el álbum de Fotos de este Mac) ni el
  paso (se calcula); de cada elemento, lo que costó hacer o decidió la persona (ASSET_KEEP); de cada canción, solo la
  referencia (MUSIC_KEEP); más `collection_title` y, de app.json, `app.started`;
- `montaje.json`: el de ahora, tal cual;
- `ids.json`: de cada uuid que sale en el estado, su id de iCloud (`cloud_guid` de osxphotos), su nombre original y
  su fecha. Con la misma fototeca de iCloud, el otro Mac lo encuentra aunque su uuid local sea otro.

Al importar, la fototeca se abre solo para leer: cada id de iCloud da el uuid local (si no, el nombre original y la
fecha al segundo, `photos_source._same_shot`); la ingesta de siempre (con la misma fuente) rehace rutas y miniaturas;
encima va el estado exportado con cada uuid cambiado por el local; y las canciones se vuelven a bajar por el camino de
`tm music add`, con su tramo.
"""
import json
import re
import subprocess
import zipfile
from datetime import datetime, timedelta
from pathlib import Path

from tm import collection, config
from tm.errors import Refused
from tm.project import Asset, MusicCandidate, Project, _step, load, now_at

FORMAT = 1
SUFFIX = ".montaje"
SLUG = re.compile(r"^[a-z0-9][a-z0-9-]*$")
UUID = re.compile(r"[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}")
KEY = re.compile(rf"{UUID.pattern}(?:\+{UUID.pattern})*")  # un uuid, o dos con «+» (un par, como lo nombra la app)
# Lo que viaja de cada elemento. `width`, `height` y `fps` también: de un elemento que el otro Mac no encuentra nada
# los rehace (y el montaje los necesita para medir sus planos), y `fps` solo lo rehace bajar el vídeo
ASSET_KEEP = ("uuid", "kind", "filename", "created", "duration", "place", "group", "description", "story",
              "transcript", "windows", "pantry", "reason", "sure", "status", "favorite", "heard", "use_sound",
              "sound_hint", "width", "height", "fps")
MUSIC_KEEP = ("id", "title", "url", "window", "reason", "status")
# Lo que no viaja: se rehace (`step`, la línea de tiempo), es de este Mac (renders, `saved_photos`) o va aparte
DROP = ("slug", "step", "timeline", "renders", "saved_photos", "assets", "music")
MEMBERS = ("manifest.json", "state.json", "montaje.json", "ids.json")

NOT_MONTAJE = "Ese archivo no es un montaje: tiene que acabar en .montaje."
CORRUPT = "El archivo .montaje está dañado: no se puede abrir."
NEWER = "Este montaje viene de una versión más nueva de Montajes: actualiza la app en este Mac para importarlo."


# Exportar


def _commit() -> str | None:
    try:
        out = subprocess.run(["git", "rev-parse", "HEAD"], cwd=config.REPO, capture_output=True, text=True, timeout=10)
    except (OSError, subprocess.SubprocessError):
        return None
    return out.stdout.strip() or None


def _app(slug: str) -> dict:
    try:
        data = json.loads((config.project_dir(slug) / "app.json").read_text())
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def display_title(p: Project) -> str:
    """Como lo llama la app: su nombre; si no tiene (uno de antes), lo que escribió la persona; si no, el slug
    legible."""
    if p.title and p.title.strip():
        return p.title.strip()
    draft = _app(p.slug).get("draft")
    text = " ".join(str(draft.get("text") or "").split()) if isinstance(draft, dict) else ""
    if text:
        return text
    words = re.sub(r"[-_]+", " ", p.slug).strip()
    return words[:1].upper() + words[1:]


def _asset(a: Asset) -> dict:
    out = a.model_dump(mode="json", include=set(ASSET_KEEP), exclude_defaults=True)
    out["heard"] = a.heard  # sin él, al leerlo se deduciría de la transcripción
    return out


def _music(m: MusicCandidate) -> dict:
    out = {k: v for k, v in m.model_dump(mode="json", include=set(MUSIC_KEEP)).items()}
    out["chosen"] = m.status == "chosen"
    return out


def state_of(p: Project) -> dict:
    """El estado que viaja (sin `ids`): lo que costó hacer o decidió la persona."""
    data = p.model_dump(mode="json", exclude_defaults=True, exclude=set(DROP))
    data["assets"] = [_asset(a) for a in p.assets]
    data["music"] = [_music(m) for m in p.music]
    cdir = config.collection_dir(p.slug)
    data["collection_title"] = collection.info(cdir)["title"] if cdir else None
    started = _app(p.slug).get("started")
    data["app"] = {"started": started} if isinstance(started, str) else {}
    return data


def referenced(state: dict) -> list[str]:
    """Cada uuid del estado: los de los elementos y los que salen en cualquier otro sitio (planos, pares, motivo,
    imprescindibles, qué escuchar, lo guardado al volver a abrir…), en orden y una vez. Cuenta un valor que es un
    uuid (o dos con «+»), no uno dentro de un texto ni el nombre original de un archivo (puede llevar un uuid que no
    es de Fotos)."""
    seen: dict[str, None] = {a["uuid"]: None for a in state.get("assets", [])}

    def walk(x, key=None):
        if isinstance(x, dict):
            for k, v in x.items():
                walk(v, k)
        elif isinstance(x, list):
            for v in x:
                walk(v, key)
        elif isinstance(x, str) and key != "filename" and KEY.fullmatch(x):
            for u in UUID.findall(x):
                seen.setdefault(u, None)

    walk(state)
    return list(seen)


def _ids(state: dict, db=None) -> dict:
    """uuid → {cloud_guid, filename, created}. El id de iCloud se lee de Fotos (solo lectura); sin fototeca, None (el
    otro Mac usará el nombre y la fecha)."""
    from tm.photos_source import _db

    uuids = referenced(state)
    by_asset = {a["uuid"]: a for a in state.get("assets", [])}
    try:
        photos = {ph.uuid: ph for ph in _db(db).photos(uuid=uuids)} if uuids else {}
    except Exception:  # sin acceso a Fotos: se exporta igual
        photos = {}
    out = {}
    for u in uuids:
        a, ph = by_asset.get(u), photos.get(u)
        created = a["created"] if a else (ph.date.isoformat() if ph and ph.date else None)
        out[u] = {"cloud_guid": getattr(ph, "cloud_guid", None) or None,
                  "filename": a["filename"] if a else getattr(ph, "original_filename", None),
                  "created": created}
    return out


def _file_name(title: str) -> str:
    name = re.sub(r'[/:\\\x00-\x1f]+', "-", title).strip().lstrip(".").strip()
    return name or "montaje"


def free_path(folder: Path, title: str) -> Path:
    """`<title>.montaje` en la carpeta; «<title> 2.montaje», «<title> 3.montaje»… si ya existe."""
    base, n = _file_name(title), 2
    path = folder / f"{base}{SUFFIX}"
    while path.exists():
        path, n = folder / f"{base} {n}{SUFFIX}", n + 1
    return path


def _dumps(data) -> bytes:
    return json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()


def export(slug: str, folder: Path | None = None, db=None) -> Path:
    """Escribe el `.montaje` del montaje en `folder` (Descargas sin ella) y devuelve su ruta."""
    p = load(slug)
    state = state_of(p)
    title = display_title(p)
    manifest = {"format": FORMAT, "exported_at": now_at(), "commit": _commit(), "title": title, "slug": p.slug}
    montaje = config.project_dir(slug) / "montaje.json"
    folder = folder or config.downloads_dir()
    folder.mkdir(parents=True, exist_ok=True)
    ids = _ids(state, db)  # abrir Fotos tarda: antes de escribir nada
    path = free_path(folder, title)
    tmp = path.with_name(f".{path.name}.tmp")
    try:
        with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
            z.writestr("manifest.json", _dumps(manifest))
            z.writestr("state.json", _dumps(state))
            if montaje.exists():
                z.writestr("montaje.json", montaje.read_bytes())
            z.writestr("ids.json", _dumps(ids))
        tmp.replace(path)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
    return path


# Importar


def read(path: Path) -> dict:
    """Las partes del `.montaje` ya leídas, o una negativa en castellano. Solo se leen sus partes por su nombre: nada
    se descomprime en disco."""
    if path.suffix.lower() != SUFFIX:
        raise Refused(NOT_MONTAJE)
    try:
        with zipfile.ZipFile(path) as z:
            names = set(z.namelist())
            if not {"manifest.json", "state.json", "ids.json"} <= names:
                raise Refused(CORRUPT)
            got = {m: json.loads(z.read(m)) for m in MEMBERS if m in names}
    except (zipfile.BadZipFile, OSError, ValueError, KeyError, EOFError):
        raise Refused(CORRUPT)
    manifest = got["manifest.json"]
    if not isinstance(manifest, dict) or not isinstance(manifest.get("format"), int):
        raise Refused(CORRUPT)
    if manifest["format"] > FORMAT:
        raise Refused(NEWER)
    if not isinstance(got["state.json"], dict) or not isinstance(got["ids.json"], dict):
        raise Refused(CORRUPT)
    return got


def _when(text) -> datetime | None:
    try:
        return datetime.fromisoformat(str(text))
    except ValueError:
        return None


def _shot(filename, created) -> tuple | None:
    when = _when(created)
    return (Path(filename or "").stem.lower(), int(when.timestamp())) if filename and when else None


def match(ids: dict, db) -> dict:
    """uuid exportado → la foto o el vídeo de esta fototeca (solo lectura), cada uno de aquí para uno solo de allí:
    1. el mismo uuid con el mismo nombre (la misma fototeca: otra vez en el mismo Mac);
    2. su id de iCloud;
    3. su nombre original y su fecha al segundo (las copias de un álbum compartido no tienen id de iCloud). Dos
       copias de la misma toma, cada una para una; lo propio antes que una copia compartida."""
    from tm.photos_source import _same_shot

    days = [w.date() for w in (_when(v.get("created")) for v in ids.values()) if w]
    if not days:
        return {}
    lo = datetime.combine(min(days) - timedelta(days=1), datetime.min.time())
    hi = datetime.combine(max(days) + timedelta(days=2), datetime.min.time())
    by_uuid, by_guid, by_shot = {}, {}, {}
    for ph in db.photos(from_date=lo, to_date=hi):
        own = not getattr(ph, "shared", False)
        by_uuid[ph.uuid] = ph
        guid = getattr(ph, "cloud_guid", None)
        if guid and (own or guid not in by_guid):
            by_guid[guid] = ph
        by_shot.setdefault(_same_shot(ph), []).append(ph)
    for same in by_shot.values():
        same.sort(key=lambda ph: bool(getattr(ph, "shared", False)))
    out, used = {}, set()

    def take(u, ph):
        if ph is not None and ph.uuid not in used and u not in out:
            out[u] = ph
            used.add(ph.uuid)

    for u, v in ids.items():
        ph = by_uuid.get(u)
        if ph is not None and (ph.original_filename or "").lower() == (v.get("filename") or "").lower():
            take(u, ph)
    for u, v in ids.items():
        if v.get("cloud_guid"):
            take(u, by_guid.get(v["cloud_guid"]))
    for u, v in ids.items():
        if u not in out:
            take(u, next((ph for ph in by_shot.get(_shot(v.get("filename"), v.get("created")), [])
                          if ph.uuid not in used), None))
    return out


def rewrite(data, moves: dict[str, str]):
    """El mismo JSON con cada uuid de `moves` cambiado por el suyo, esté donde esté (también dentro de un texto); el
    nombre original de un archivo no se toca."""
    if not moves:
        return data
    pattern = re.compile("|".join(re.escape(u) for u in sorted(moves, key=len, reverse=True)))

    def walk(x, key=None):
        if isinstance(x, dict):
            return {k: walk(v, k) for k, v in x.items()}
        if isinstance(x, list):
            return [walk(v, key) for v in x]
        if isinstance(x, str) and key != "filename":
            return pattern.sub(lambda m: moves[m.group(0)], x)
        return x

    return walk(data)


def free_slug(base: str) -> str:
    """El slug de antes si está libre; si no, `-2`, `-3`… (como la app: como mucho 40 caracteres)."""
    base = base if SLUG.match(base or "") else "montaje"
    base = base[:40].rstrip("-") or "montaje"
    slug, n = base, 2
    while config.project_dir(slug).exists() or config.legacy_dir(slug).exists():
        tail = f"-{n}"
        slug, n = base[:40 - len(tail)].rstrip("-") + tail, n + 1
    return slug


def _rebuilt(e: dict, base: Asset | None) -> Asset:
    """El elemento exportado sobre el que la ingesta rehízo en este Mac: rutas, miniaturas y puntuaciones de aquí."""
    data = dict(e)
    if base is not None:
        data.update(scores=base.scores, previews=base.previews, width=base.width, height=base.height)
        data.setdefault("duration", base.duration)
        data.setdefault("fps", base.fps)
        if data.get("place") is None:
            data["place"] = base.place
    return Asset.model_validate(data)


def _fit(text: str) -> str:
    """Un nombre de antes de los nombres (lo que escribió la persona, sin límite) cortado en una palabra para caber en
    TITLE_MAX; una sola palabra más larga, por el carácter."""
    text = " ".join(text.split())
    if len(text) <= collection.TITLE_MAX:
        return text
    cut = text[:collection.TITLE_MAX + 1].rsplit(" ", 1)[0]
    return cut if cut and len(cut) <= collection.TITLE_MAX else text[:collection.TITLE_MAX].rstrip()


def import_file(path: Path, db=None, music: bool = True) -> dict:
    """Crea una colección y un montaje con el estado del `.montaje`. Devuelve lo que pasó, para la app y para Claude:
    {slug, title, collection, step, total, found, missing_items: [{uuid, filename, created}], missing_songs:
    [{id, title, url, window, chosen, why}], started}."""
    from tm.photos_source import _db, _to_asset, query

    got = read(path)
    manifest, state, ids = got["manifest.json"], got["state.json"], got["ids.json"]
    db = _db(db)
    found = match(ids, db)
    moves = {u: ph.uuid for u, ph in found.items()}
    state = rewrite(state, moves)
    montaje = rewrite(got["montaje.json"], moves) if "montaje.json" in got else None
    photos = {ph.uuid: ph for ph in found.values()}

    try:
        project = Project.model_validate({**{k: v for k, v in state.items() if k not in ("collection_title", "app")},
                                          "slug": "montaje", "assets": [], "music": []})
        source = project.source
    except Exception:
        raise Refused(CORRUPT)
    ingested = {a.uuid: a for a in query(source, db)}  # la ingesta de siempre, con la misma fuente
    assets, missing = [], []
    for e in state.get("assets", []):
        ph = photos.get(e["uuid"])
        if ph is None:
            missing.append({"uuid": e["uuid"], "filename": e.get("filename"), "created": e.get("created")})
            assets.append(_rebuilt(e, None))  # sin él, los planos que lo usan no se podrían leer
            continue
        assets.append(_rebuilt(e, ingested.get(ph.uuid) or _to_asset(db, ph)))
    total = len(state.get("assets", []))

    slug = free_slug(str(manifest.get("slug") or ""))
    title = collection.free_title(collection.clean_title(_fit(str(manifest.get("title") or slug))))
    project.slug, project.title, project.assets = slug, title, assets
    project.music = [MusicCandidate(id=m["id"], title=m.get("title") or m["id"], url=m["url"],
                                    reason=m.get("reason") or "", window=m.get("window"),
                                    status="chosen" if m.get("chosen") else m.get("status") or "proposed")
                     for m in state.get("music", [])]
    old_title = state.get("collection_title")
    ctitle = title if not old_title or old_title in (manifest.get("title"), manifest.get("slug")) else old_title
    cdir = collection.create(collection.fresh_id(slug), ctitle)
    collection._place(cdir, project)
    if montaje is not None:
        collection._write_json(config.project_dir(slug) / "montaje.json", montaje)

    missing_songs = []
    for m in project.music:
        why = None
        if music:
            try:
                from tm.cli import music_add

                music_add(slug, m.url, title=m.title, reason=m.reason, window=m.window, mid=m.id)
                continue
            except Exception as e:  # sin red, o la canción ya no está: el montaje se importa igual
                why = str(e).splitlines()[0] if str(e) else type(e).__name__
        missing_songs.append({"id": m.id, "title": m.title, "url": m.url, "window": list(m.window) if m.window else None,
                              "chosen": m.status == "chosen", "why": why})
    p = load(slug)
    started = (state.get("app") or {}).get("started")
    return {"slug": slug, "title": title, "collection": cdir.name, "step": _step(p), "total": total,
            "found": total - len(missing), "missing_items": missing, "missing_songs": missing_songs,
            "started": started if isinstance(started, str) else None,
            "from": {"slug": manifest.get("slug"), "title": manifest.get("title"),
                     "exported_at": manifest.get("exported_at")}}
