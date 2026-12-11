"""Lectura de la fototeca de Fotos (solo lectura) y descarga de originales desde iCloud vía PhotoKit."""
from datetime import timedelta
from pathlib import Path
from typing import Callable

from tm.project import Asset, Source


class ExportError(Exception):
    def __init__(self, missing: list[str], hint: str):
        self.missing = missing
        self.hint = hint
        super().__init__(f"no se pudieron descargar {len(missing)} originales: {', '.join(missing)}. {hint}")


EXPORT_HINT = (
    "Comprueba que Fotos tiene acceso a iCloud y que la Terminal tiene permiso de acceso a Fotos "
    "(Ajustes del Sistema › Privacidad y seguridad › Fotos). Fotos no necesita estar abierto."
)


def _db(db=None):
    if db is not None:
        return db
    import osxphotos

    # PhotosDB() sin ruta solo mira la última fototeca abierta, que macOS 27 no deja leer
    found = library_path()
    return osxphotos.PhotosDB(dbfile=str(found) if found else None)


def _in_bbox(location, bbox) -> bool:
    lat, lon = location if location else (None, None)
    if lat is None or lon is None:
        return True  # sin ubicación (p. ej. el dron): decide la fecha
    lat_min, lon_min, lat_max, lon_max = bbox
    return lat_min <= lat <= lat_max and lon_min <= lon <= lon_max


def _cvt_frames(db, uuid: str) -> list[str]:
    """Fotogramas sueltos que Fotos guarda en local para los vídeos (no hay copia reproducible)."""
    root = Path(getattr(db, "library_path", "") or "/nonexistent") / "resources" / "derivatives" / "cvt" / uuid[0] / uuid
    return [str(p) for p in sorted(root.glob("*_cvt_t*.jpeg"))]


def _largest(paths: list[str]) -> list[str]:
    existing = [p for p in paths if Path(p).exists()]
    return sorted(existing, key=lambda p: Path(p).stat().st_size, reverse=True)


def _db_durations(db, uuids: list[str]) -> dict[str, float]:
    """Duración de vídeos desde la base de datos de Fotos (solo lectura): osxphotos no la da para los del dron."""
    import sqlite3

    path = Path(getattr(db, "library_path", "") or "/nonexistent") / "database" / "Photos.sqlite"
    if not uuids or not path.exists():
        return {}
    con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    try:
        q = f"select ZUUID, ZDURATION from ZASSET where ZUUID in ({','.join('?' * len(uuids))})"
        return {u: float(d) for u, d in con.execute(q, uuids) if d}
    finally:
        con.close()


def _place(p) -> str | None:
    """Sitio de la foto según Fotos (geolocalización inversa guardada en la fototeca; solo lectura)."""
    try:
        place = getattr(p, "place", None)
        if not place:
            return None
        cities = list(getattr(place.names, "city", None) or [])
        return cities[0] if cities else (place.name or None)
    except Exception:  # datos de geolocalización corruptos: sin sitio, no se cae
        return None


def _collectionshare_masters(db, uuid: str) -> list[str]:
    """Miniaturas de lo que vive en un álbum compartido (macOS 26: CollectionShare); osxphotos no las da."""
    root = Path(getattr(db, "library_path", "") or "/nonexistent")
    folder = root / "scopes" / "collectionshare" / "resources" / "derivatives" / "masters" / uuid[0]
    return [str(p) for p in folder.glob(f"{uuid}_*.jpeg")]


def _collectionshare_uuids(db, uuids: list[str]) -> set[str]:
    """Las que son copia de un álbum compartido según la base de datos de Fotos (solo lectura): desde macOS 26 apuntan
    a un CollectionShare y osxphotos ya no las marca como compartidas."""
    import sqlite3

    path = Path(getattr(db, "library_path", "") or "/nonexistent") / "database" / "Photos.sqlite"
    if not uuids or not path.exists():
        return set()
    try:
        con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        try:
            q = (f"select ZUUID from ZASSET where ZCOLLECTIONSHARE is not null "
                 f"and ZUUID in ({','.join('?' * len(uuids))})")
            return {u for (u,) in con.execute(q, uuids)}
        finally:
            con.close()
    except sqlite3.Error:
        return set()


def _to_asset(db, p) -> Asset:
    scores = {k: float(v) for k, v in (p.score.asdict() if p.score else {}).items() if v is not None}
    kind = "video" if p.ismovie else "photo"
    previews = _largest(list(p.path_derivatives or []))[:1]
    if not previews:
        previews = _largest(_collectionshare_masters(db, p.uuid))[:1]
    if kind == "video":
        previews += _cvt_frames(db, p.uuid)
    duration = p.exif_info.duration if (kind == "video" and p.exif_info) else None
    return Asset(
        uuid=p.uuid, kind=kind, filename=p.original_filename, created=p.date, favorite=bool(p.favorite),
        width=int(p.width or 0), height=int(p.height or 0), duration=duration, scores=scores, previews=previews,
        place=_place(p),
    )


def _same_shot(p) -> tuple:
    """La misma toma, venga de donde venga: nombre sin extensión (el vídeo de un álbum compartido es .mp4 aunque el
    propio sea .MOV) y el instante al segundo (la copia lleva la hora en UTC)."""
    return shot_key(p.original_filename, p.date)


def shot_key(filename: str | None, created) -> tuple:
    """La clave de _same_shot a partir de un Asset (nombre y fecha de captura)."""
    return Path(filename or "").stem.lower(), int(created.timestamp())


# lo que se trabaja sobre una foto o un vídeo (no lo que dice su archivo): pasa de la copia a su original
_WORK = ("status", "reason", "group", "windows", "description", "story", "transcript", "pantry", "sure", "heard",
         "use_sound", "sound_hint")


def adopt_own(project, found: list[Asset]) -> int:
    """Cambia en `project` (en el sitio) cada copia de un álbum compartido cambiada por su original cuando la consulta lo trae
    (`found`, ya sin copias: `_without_shared_copies`). El original tiene toda la resolución y se exporta entero; se
    queda con lo trabajado en la copia (lo que él no tenga) y con su sitio, y todo lo que nombraba a la copia (planos,
    parejas, motivo, línea de tiempo, imprescindibles, «qué escuchar», comentarios…) pasa a nombrarlo a él. Si ya
    estaban los dos (un montaje de antes), se funden en el original. Devuelve cuántas copias cambió."""
    in_found = {x.uuid for x in found}
    own_of = {shot_key(x.filename, x.created): x for x in found}
    present = {a.uuid: a for a in project.assets}
    swaps: dict[str, str] = {}
    merged: dict[str, Asset] = {}
    for a in project.assets:
        own = own_of.get(shot_key(a.filename, a.created))
        if a.uuid in in_found or own is None or own.uuid == a.uuid:
            continue  # la consulta la trae tal cual, o no trae nada de esa toma
        base = merged.get(own.uuid) or present.get(own.uuid) or own
        fields = Asset.model_fields
        carried = {f: getattr(a, f) for f in _WORK
                   if getattr(base, f) == fields[f].get_default(call_default_factory=True)
                   and getattr(a, f) != fields[f].get_default(call_default_factory=True)}
        merged[own.uuid] = base.model_copy(update=carried)
        swaps[a.uuid] = own.uuid
    if not swaps:
        return 0
    assets, placed = [], set()
    for a in project.assets:
        u = swaps.get(a.uuid, a.uuid)
        if u in placed:
            continue  # el original ya está en su sitio (el primero de los dos)
        placed.add(u)
        assets.append(merged.get(u, a))

    def rename(v):
        if isinstance(v, str):
            return swaps.get(v, v)
        if isinstance(v, list):
            return [rename(x) for x in v]
        if isinstance(v, dict):
            return {swaps.get(k, k): rename(x) for k, x in v.items()}
        return v

    data = rename(project.model_copy(update={"assets": []}).model_dump(mode="json"))
    data["assets"] = [a.model_dump(mode="json") for a in assets]
    fresh = type(project).model_validate(data)
    for f in type(project).model_fields:
        setattr(project, f, getattr(fresh, f))
    return len(swaps)


def _without_shared_copies(found: list, db=None) -> list:
    """Las copias que guarda Fotos de lo que está en álbumes compartidos: si la toma está en la fototeca propia, se
    queda la propia (tiene el original y toda la resolución); si solo está compartida, una copia aunque esté en
    varios álbumes."""
    in_share = _collectionshare_uuids(db, [p.uuid for p, _ in found])
    shared = lambda p: getattr(p, "shared", False) or p.uuid in in_share  # noqa: E731
    own = {_same_shot(p) for p, _ in found if not shared(p)}
    seen: set = set()
    out = []
    for p, a in found:
        if shared(p):
            key = _same_shot(p)
            if key in own or key in seen:
                continue
            seen.add(key)
        out.append(a)
    return out


def query(source: Source, db=None) -> list[Asset]:
    db = _db(db)
    # Margen de un día por las zonas horarias; el filtro fino es por fecha local de la captura.
    from datetime import datetime

    out, seen = [], set()
    for first, last in source.spans():  # días sueltos: una consulta por tramo, no los años de en medio
        lo = datetime.combine(first - timedelta(days=1), datetime.min.time())
        hi = datetime.combine(last + timedelta(days=2), datetime.min.time())
        for p in db.photos(from_date=lo, to_date=hi):
            if p.uuid in seen or not (first <= p.date.date() <= last):
                continue
            if source.bbox and not _in_bbox(p.location, source.bbox):
                continue
            if source.album and source.album not in (getattr(p, "albums", None) or []):
                continue
            seen.add(p.uuid)
            out.append((p, _to_asset(db, p)))
    out = _without_shared_copies(out, db)
    durations = _db_durations(db, [a.uuid for a in out if a.kind == "video" and a.duration is None])
    for a in out:
        if a.uuid in durations:
            a.duration = durations[a.uuid]
    return sorted(out, key=lambda a: a.created)


def library_path() -> Path | None:
    """La fototeca que abre osxphotos por defecto (la última abierta o la del sistema); `TM_PHOTOS_LIBRARY`, otra."""
    import os

    from osxphotos.utils import get_last_library_path, get_system_library_path

    if os.environ.get("TM_PHOTOS_LIBRARY"):
        return Path(os.environ["TM_PHOTOS_LIBRARY"]).expanduser()
    found = get_last_library_path() or get_system_library_path()
    return Path(found) if found else None


def edit_stamps(uuids: list[str], library: Path | str | None = None) -> dict[str, int]:
    """Fotos con ajustes hechos en Fotos (retrato, recorte, giro, filtros, exposición…): uuid → marca de su última
    edición. Lee la base de datos de Fotos en solo lectura; sin fototeca, o si no se puede leer (bloqueada, otra
    versión de Fotos), nada: el render no se cae, sigue con los originales."""
    import sqlite3

    if library is None:
        library = library_path()
    path = Path(library or "/nonexistent") / "database" / "Photos.sqlite"
    if not uuids or not path.exists():
        return {}
    try:
        con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        try:
            q = (f"select ZUUID, ZADJUSTMENTTIMESTAMP from ZASSET where ZUUID in ({','.join('?' * len(uuids))}) "
                 f"and ZADJUSTMENTSSTATE > 0")
            return {u: int(t or 0) for u, t in con.execute(q, list(uuids))}
        finally:
            con.close()
    except sqlite3.Error:
        return {}


SAME_TIMING_S = 0.1  # un vídeo editado que dura lo mismo que su original (±0,1 s) no ha cambiado sus tiempos


def same_timing(uuids: list[str], library: Path | str | None = None) -> set[str]:
    """Los vídeos editados en Fotos cuya edición no cambia sus tiempos (girados, recortados en el encuadre, con
    color…): se dibujan editados, como las fotos. Fotos guarda lo que dura editado (`ZASSET.ZDURATION`) y lo que dura
    el original (`ZEXTENDEDATTRIBUTES.ZDURATION`): una cámara lenta (subtipo 101) o un recorte de tiempo los separan,
    y sus tramos se miden sobre el original, así que esos siguen con él. Sin fototeca, o una que no tenga esos campos,
    ninguno: el original, como siempre."""
    import sqlite3

    if library is None:
        library = library_path()
    path = Path(library or "/nonexistent") / "database" / "Photos.sqlite"
    if not uuids or not path.exists():
        return set()
    try:
        con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        try:
            q = ("select a.ZUUID from ZASSET a join ZEXTENDEDATTRIBUTES e on e.ZASSET = a.Z_PK "
                 f"where a.ZUUID in ({','.join('?' * len(uuids))}) and a.ZADJUSTMENTSSTATE > 0 and a.ZKIND = 1 "
                 "and coalesce(a.ZKINDSUBTYPE, 0) != 101 and e.ZDURATION > 0 and abs(a.ZDURATION - e.ZDURATION) <= ?")
            return {u for (u,) in con.execute(q, [*uuids, SAME_TIMING_S])}
        finally:
            con.close()
    except sqlite3.Error:
        return set()


def edited_dir(own: Path, stamp: int) -> Path:
    """Carpeta de la versión editada de una foto: con la marca de la edición, para que ni el original ni una edición
    anterior se confundan con ella."""
    return own / f"edited-{stamp}"


def _photokit_export(photo, dest: Path, edited: bool = False) -> list[str]:
    from osxphotos import ExportOptions, PhotoExporter

    opts = ExportOptions(use_photokit=True, download_missing=True, edited=edited, overwrite=True, live_photo=False)
    return list(PhotoExporter(photo).export(str(dest), options=opts).exported)


def export_originals(uuids: list[str], dest: Path, db=None,
                     export_one: Callable[[object, Path, bool], list[str]] = _photokit_export) -> dict[str, Path]:
    """Descarga los originales; de una foto editada en Fotos, la versión editada a tamaño completo (lo que se ve en
    Fotos: el desenfoque del retrato, el recorte…). Un vídeo editado, también, si su edición no cambia sus tiempos
    (`same_timing`: girado, con color…); una cámara lenta o un recorte de tiempo, el original, porque sus tramos se
    miden sobre él. osxphotos puede terminar "bien" sin archivo: se comprueba cada uno."""
    db = _db(db)
    dest.mkdir(parents=True, exist_ok=True)
    photos = {p.uuid: p for p in db.photos(uuid=list(uuids))}
    library = getattr(db, "library_path", None) or "/nonexistent"
    stamps = edit_stamps(list(uuids), library)
    timing = same_timing([u for u in uuids if photos.get(u) is not None and photos[u].ismovie], library)
    got, missing = {}, []
    for uuid in uuids:
        photo = photos.get(uuid)
        own = dest / uuid[:8]  # una carpeta por elemento: IMG_9725.mov e IMG_9725.MOV no se pisan
        edited = bool(photo and getattr(photo, "hasadjustments", False) and (not photo.ismovie or uuid in timing))
        if edited:
            own = edited_dir(own, stamps.get(uuid, 0))
        own.mkdir(parents=True, exist_ok=True)
        files = [Path(f) for f in (export_one(photo, own, edited) if photo else []) if Path(f).exists()]
        if files:
            got[uuid] = files[0]
        else:
            missing.append(uuid)
    if missing:
        raise ExportError(missing, EXPORT_HINT)
    return got
