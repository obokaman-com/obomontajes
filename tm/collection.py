"""Colecciones: un tema cualquiera (un viaje, un día, una persona, un álbum…) con su material descargado una sola vez
(`material/`) y sus montajes dentro (`montajes/<slug>/`). Ver `config` para las rutas.

`coleccion.json` lleva {id, title, created} y nada que sea de un montaje.
"""
import json
import os
import shutil
import tempfile
from pathlib import Path
from typing import Callable

from tm.settings import who
from tm import config
from tm.errors import Refused

INFO = "coleccion.json"
QUALITIES = ("draft", "final")


# Lectura


def info(cdir: Path) -> dict:
    try:
        data = json.loads((cdir / INFO).read_text())
    except (OSError, ValueError):
        data = {}
    return {"id": cdir.name, "title": data.get("title") or cdir.name, "created": data.get("created")}


def _write_json(path: Path, data) -> None:
    """Temporal y renombrado: o el archivo nuevo entero, o el de antes intacto."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.stem}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w") as fh:
            json.dump(data, fh, ensure_ascii=False, indent=2)
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def create(cid: str, title: str) -> Path:
    from tm.project import now_at

    cdir = config.collections_dir() / cid
    (cdir / "montajes").mkdir(parents=True, exist_ok=True)
    if not (cdir / INFO).exists():
        _write_json(cdir / INFO, {"id": cid, "title": title, "created": now_at()})
    return cdir


def fresh_id(base: str) -> str:
    """`base`, o `base-2`, `base-3`… si ya hay una carpeta con ese nombre."""
    root, n, cid = config.collections_dir(), 2, base
    while (root / cid).exists():
        cid, n = f"{base}-{n}", n + 1
    return cid


def all_collections() -> list[Path]:
    root = config.collections_dir()
    return sorted(d for d in root.iterdir() if (d / INFO).exists()) if root.is_dir() else []


def montaje_dirs(cdir: Path) -> list[Path]:
    """Los montajes de la colección (una carpeta sin project.json, como la que deja un cerrojo, no cuenta)."""
    root = cdir / "montajes"
    return sorted(d for d in root.iterdir() if (d / "project.json").exists()) if root.is_dir() else []


def all_slugs() -> list[str]:
    """Todos los montajes: los de las colecciones y los que aún están en proyectos/ (sin migrar)."""
    slugs = [d.name for c in all_collections() for d in montaje_dirs(c)]
    legacy = config.tm_home() / "proyectos"
    if legacy.is_dir():
        slugs += [d.name for d in sorted(legacy.iterdir()) if (d / "project.json").exists() and d.name not in slugs]
    return slugs


def find(key: str) -> Path:
    """La colección por su id, o la del montaje con ese slug."""
    cdir = config.collections_dir() / key
    if key and "/" not in key and (cdir / INFO).exists():
        return cdir
    if (config.project_dir(key) / "project.json").exists():
        c = config.collection_dir(key)
        if c is not None:
            return c
        raise Refused(f"«{key}» es de antes de las colecciones: ejecuta antes tm migrate.")
    raise Refused(f"No hay ninguna colección ni montaje «{key}».")


def _raw(mdir: Path) -> dict:
    return json.loads((mdir / "project.json").read_text())


def _safe_raw(mdir: Path) -> dict:
    try:
        return _raw(mdir)
    except (OSError, ValueError):
        return {}


def _modern(slug: str) -> Path:
    """La colección del montaje; un proyecto sin migrar no tiene."""
    if not (config.project_dir(slug) / "project.json").exists():
        raise Refused(f"El montaje «{slug}» no existe.")
    c = config.collection_dir(slug)
    if c is None:
        raise Refused(f"«{slug}» es de antes de las colecciones: ejecuta antes tm migrate.")
    return c


# El nombre del montaje (tm title)


TITLE_MAX = 40
TAKEN = "Ya tienes un montaje con ese nombre"


def clean_title(text: str) -> str:
    """El nombre tal como se guarda: sin espacios de sobra, nunca vacío, como mucho TITLE_MAX caracteres."""
    title = " ".join((text or "").split())
    if not title:
        raise Refused("El nombre no puede quedar vacío.")
    if len(title) > TITLE_MAX:
        raise Refused(f"El nombre puede tener como mucho {TITLE_MAX} caracteres.")
    return title


def titles(but: str | None = None) -> dict[str, str]:
    """slug → nombre de cada montaje que tiene uno (menos `but`)."""
    out = {}
    for slug in all_slugs():
        if slug == but:
            continue
        title = _safe_raw(config.project_dir(slug)).get("title")
        if isinstance(title, str) and title.strip():
            out[slug] = title
    return out


def taken(title: str, but: str | None = None) -> bool:
    key = title.casefold()
    return any(t.casefold() == key for t in titles(but).values())


def free_title(title: str) -> str:
    """`title`, o «title 2», «title 3»… si ya hay un montaje que se llama así (cabe en TITLE_MAX)."""
    title, n, out = title[:TITLE_MAX].strip(), 2, title[:TITLE_MAX].strip()
    while taken(out):
        tail = f" {n}"
        out, n = title[:TITLE_MAX - len(tail)].rstrip() + tail, n + 1
    return out


def follow_title(slug: str, title: str) -> None:
    """Una colección con un solo montaje se llama como él."""
    cdir = config.collection_dir(slug)
    if cdir is None or not (cdir / INFO).exists() or [d.name for d in montaje_dirs(cdir)] != [slug]:
        return
    data = json.loads((cdir / INFO).read_text())
    if data.get("title") != title:
        _write_json(cdir / INFO, {**data, "title": title})


def set_title(slug: str, text: str) -> str:
    """Le pone nombre al montaje: limpio, único entre los de la persona. Su colección, si solo lo tiene a él, se llama
    igual. Devuelve el nombre guardado."""
    from tm.project import update

    if not (config.project_dir(slug) / "project.json").exists():
        raise Refused(f"El montaje «{slug}» no existe.")
    title = clean_title(text)
    if taken(title, but=slug):
        raise Refused(TAKEN)
    update(slug, lambda p: setattr(p, "title", title))
    follow_title(slug, title)
    return title


# Renders en marcha


def running(folder: Path) -> bool:
    """Algún render de esta carpeta de montaje está en marcha: su estado dice `running` y su proceso vive. Solo lee
    (no apunta como fallido uno que se cortó, como hace `render.status`)."""
    from tm.render import alive

    for q in QUALITIES:
        try:
            st = json.loads((folder / f"render-{q}.json").read_text())
        except (OSError, ValueError):
            continue
        if isinstance(st, dict) and st.get("state") == "running" and alive(st):
            return True
    return False


def _refuse_running(folders: list[Path]) -> None:
    busy = [d.name for d in folders if running(d)]
    if busy:
        raise Refused(f"Se está renderizando «{busy[0]}»: espera a que termine el render.")


# Tamaños


def folder_bytes(path: Path) -> int:
    """Lo que ocupa en disco (bloques asignados, como Finder), sin seguir enlaces simbólicos y contando una sola vez
    cada archivo con varios enlaces duros."""
    seen: set[tuple[int, int]] = set()

    def walk(p: str) -> int:
        total = 0
        try:
            it = os.scandir(p)
        except OSError:
            return 0
        with it:
            for e in it:
                try:
                    st = e.stat(follow_symlinks=False)
                except OSError:
                    continue
                if e.is_dir(follow_symlinks=False):
                    total += st.st_blocks * 512 + walk(e.path)
                    continue
                if st.st_nlink > 1:
                    key = (st.st_dev, st.st_ino)
                    if key in seen:
                        continue
                    seen.add(key)
                total += st.st_blocks * 512
        return total

    return walk(str(path)) if path.exists() else 0


def _alloc(path: Path) -> int:
    try:
        return path.stat().st_blocks * 512
    except OSError:
        return 0


# tm collections


def listing() -> list[dict]:
    """Cada colección con su carpeta, su portada, lo que ocupa entera y sus montajes (el `summary` de siempre más su
    carpeta y lo que ocupa, sin el material compartido). Un montaje de antes (proyectos/<slug>, sin migrar) sale como
    una colección suya, con `legacy: true`: su carpeta y sus renders sueltos. Lo más reciente primero."""
    from tm.project import load
    from tm.summary import summary

    def entry(d: Path) -> dict:
        try:
            s = summary(load(d.name))
        except Exception as e:  # un montaje roto no tapa a los demás
            s = {"slug": d.name, "error": str(e)}
        return {**s, "folder": str(d), "bytes": folder_bytes(d)}

    out = []
    for c in all_collections():
        ms = [entry(d) for d in montaje_dirs(c)]
        ms.sort(key=lambda m: m.get("updated") or "", reverse=True)
        out.append({**info(c), "legacy": False, "folder": str(c),
                    "cover": next((m["cover"] for m in ms if m.get("cover")), None), "bytes": folder_bytes(c),
                    "updated": max((m.get("updated") or "" for m in ms), default="") or None, "montajes": ms})
    for d in _legacy_dirs():
        m = entry(d)
        raw = _safe_raw(d)
        m["bytes"] += sum(_alloc(r) for r in _loose_renders(raw))
        title = (raw.get("edit") or {}).get("title") or d.name
        out.append({"id": d.name, "title": title, "created": None, "legacy": True, "folder": str(d),
                    "cover": m.get("cover"), "bytes": m["bytes"], "updated": m.get("updated"), "montajes": [m]})
    out.sort(key=lambda c: c["updated"] or "", reverse=True)
    return out


# tm overlap


MIN_SHARE = 0.5


def overlap(slug: str) -> list[dict]:
    """Las otras colecciones que ya tienen la mayor parte del material de este montaje (la parte de sus uuids que está
    en algún montaje de la colección, desde MIN_SHARE), la que más primero: [{id, title, share, montajes}]."""
    from tm.project import load

    mine = {a.uuid for a in load(slug).assets}
    own = config.collection_dir(slug)
    out = []
    for c in all_collections():
        if c == own or not mine:
            continue
        slugs, uuids = [], set()
        for d in montaje_dirs(c):
            slugs.append(d.name)
            uuids |= {a["uuid"] for a in _raw(d).get("assets", [])}
        share = len(mine & uuids) / len(mine)
        if share >= MIN_SHARE:
            i = info(c)
            out.append({"id": i["id"], "title": i["title"], "share": share, "montajes": slugs})
    out.sort(key=lambda c: -c["share"])
    return out


# Originales ya descargados


def known_originals(cdir: Path | None) -> dict[str, str]:
    """uuid → original descargado que existe, de los montajes de la colección."""
    known: dict[str, str] = {}
    for d in montaje_dirs(cdir) if cdir else []:
        for a in _raw(d).get("assets", []):
            o = a.get("original")
            if o and a["uuid"] not in known and Path(o).exists():
                known[a["uuid"]] = o
    return known


def reuse_originals(project, uuids, ok: Callable | None = None) -> set[str]:
    """Apunta en `project` los originales que otro montaje de su colección ya descargó (y que `ok(asset)` acepta, si
    se da): no se vuelven a bajar. Devuelve los uuids apuntados."""
    known = known_originals(config.collection_dir(project.slug))
    wanted, reused = set(uuids), set()
    for a in project.assets:
        if a.uuid in wanted and a.uuid in known:
            old, a.original = a.original, known[a.uuid]
            if ok is None or ok(a):
                reused.add(a.uuid)
            else:
                a.original = old
    return reused


# tm new --in


def _reset(asset):
    """El material sin las decisiones del montaje del que sale: despensa, «sí o sí», sonido y «elegida»."""
    a = asset.model_copy(deep=True)
    a.pantry, a.sure, a.use_sound, a.sound_hint = None, False, None, None
    if a.status == "chosen":
        a.status, a.reason = "candidate", None
    return a


def new_in(key: str, make: Callable) -> Path:
    """Un montaje nuevo en la colección `key` que parte del material del hermano con más material descrito: sus
    elementos (con descripciones, guiones, grupos, tramos y originales) y su fuente; nada de su montaje, música,
    renders, aprobaciones ni imprescindibles. `make(source, assets)` crea el Project."""
    from tm.project import load

    cdir = find(key)
    sibs = [load(d.name) for d in montaje_dirs(cdir)]
    if not sibs:
        raise Refused(f"La colección «{cdir.name}» no tiene ningún montaje del que partir.")
    best = max(sibs, key=lambda p: sum(bool(a.description or a.story) for a in p.assets))
    p = make(best.source.model_copy(deep=True), [_reset(a) for a in best.assets])
    return _place(cdir, p)


def _premade(slug: str) -> Path | None:
    """La carpeta del montaje que la app ya creó (con su app.json) antes de que exista el proyecto, o None."""
    d = config.project_dir(slug)
    return d if d.is_dir() and d.parent.name == "montajes" and not (d / "project.json").exists() else None


def new_alone(p) -> Path:
    """Un montaje nuevo en una colección nueva con su nombre (otro si ya hay una colección así: nunca se une solo). Si
    la app ya creó su carpeta en una colección sin más montajes, esa es la suya."""
    pre = _premade(p.slug)
    home = pre.parent.parent if pre else None
    name = getattr(p, "title", None) or p.slug
    if home is not None and not montaje_dirs(home) and not (home / INFO).exists():
        return _place(create(home.name, name), p)
    return _place(create(fresh_id(p.slug), name), p)


def _place(cdir: Path, p) -> Path:
    """Guarda el proyecto en la colección; la carpeta que la app hubiera creado en otro sitio se mueve allí (y la
    colección que la contenía, si queda vacía y sin coleccion.json, se quita)."""
    from tm.project import locked, save

    target = cdir / "montajes" / p.slug
    pre = _premade(p.slug)
    if pre is not None and pre != target and not target.exists():
        target.parent.mkdir(parents=True, exist_ok=True)
        os.rename(pre, target)
        old = pre.parent.parent
        if not (old / INFO).exists() and not any((old / "montajes").iterdir()):
            shutil.rmtree(old)
    target.mkdir(parents=True, exist_ok=True)  # antes del cerrojo: el cerrojo crea la carpeta que resuelve el slug
    with locked(p.slug):
        return save(p)


# Reescribir rutas


def remap(data, moves: list[tuple[str, str]], real_first: bool = False):
    """Cambia en todo el JSON cada ruta que empieza por un origen de `moves` (el primero que valga) por su destino.
    Una ruta se prueba tal cual y resuelta (a través de enlaces simbólicos); con `real_first`, resuelta primero."""
    if isinstance(data, dict):
        return {k: remap(v, moves, real_first) for k, v in data.items()}
    if isinstance(data, list):
        return [remap(v, moves, real_first) for v in data]
    if isinstance(data, str) and data.startswith("/"):
        real = os.path.realpath(data)
        for s in ((real, data) if real_first else (data, real)):
            got = _swap(s, moves)
            if got != s:
                return got
    return data


def _swap(s: str, moves: list[tuple[str, str]]) -> str:
    for old, new in moves:
        if s == old or s.startswith(old + os.sep):
            return new + s[len(old):]
    return s


def _inside(path: str, folder: Path) -> str | None:
    """La ruta relativa de `path` (resuelto) dentro de `folder` (resuelta), o None si está fuera."""
    real, root = os.path.realpath(path), os.path.realpath(folder)
    return os.path.relpath(real, root) if real.startswith(root + os.sep) else None


# tm join


def join(slug: str, key: str) -> Path:
    """Mueve el montaje a la colección `key`: sus originales apuntan al material de la colección (los que ella no
    tiene se mueven allí) y su colección, ya vacía, se quita. Solo un montaje que está solo en su colección."""
    from tm.project import locked

    old = _modern(slug)
    target = find(key)
    if target == old:
        raise Refused(f"«{slug}» ya está en la colección «{target.name}».")
    src = config.project_dir(slug)
    others = [d.name for d in montaje_dirs(old) if d.name != slug]
    if others:
        raise Refused(f"La colección de «{slug}» tiene más montajes ({', '.join(others)}): solo se une un montaje que "
                      f"está solo.")
    _refuse_running([src])
    with locked(slug):
        _refuse_running([src])
        raw = _raw(src)
        known = known_originals(target)
        material = target / "material"
        moves = []
        for a in raw.get("assets", []):
            o = a.get("original")
            if a["uuid"] in known:
                a["original"] = known[a["uuid"]]
                continue
            rel = _inside(o, old / "material") if o and Path(o).exists() else None
            if rel is None:
                continue
            dst = material / rel
            if not dst.exists():
                dst.parent.mkdir(parents=True, exist_ok=True)
                os.rename(os.path.realpath(o), dst)
            a["original"] = str(dst)
        dst_dir = target / "montajes" / slug
        os.rename(src, dst_dir)
        moves.append((str(src), str(dst_dir)))
        _rewrite_folder(dst_dir, moves, raw)
    shutil.rmtree(old)
    return dst_dir


def _rewrite_folder(folder: Path, moves: list[tuple[str, str]], project: dict | None = None) -> None:
    """Reescribe las rutas de project.json (o `project`, ya leído) y de los demás JSON de la carpeta del montaje."""
    for f in sorted(folder.glob("*.json")):
        if f.name == "project.json" and project is not None:
            data = project
        else:
            try:
                data = json.loads(f.read_text())
            except (OSError, ValueError):
                continue
        new = remap(data, moves)
        if new != data or f.name == "project.json" and project is not None:
            _write_json(f, new)


# tm delete / delete-collection


def _legacy_dirs() -> list[Path]:
    root = config.tm_home() / "proyectos"
    return sorted(d for d in root.iterdir() if (d / "project.json").exists()) if root.is_dir() else []


def _loose_renders(raw: dict) -> list[Path]:
    """Los renders que el proyecto anota sueltos en TM_HOME (los de un proyecto de antes)."""
    home, out = os.path.realpath(config.tm_home()), []
    for r in raw.get("renders", []):
        p = r.get("path")
        if p and Path(p).is_file() and os.path.realpath(Path(p).parent) == home and Path(p) not in out:
            out.append(Path(p))
    return out


def _used_by_legacy() -> list[str]:
    """Lo que los proyectos de antes que quedan usan de otras carpetas: sus originales y lo que enlazan."""
    used = []
    for d in _legacy_dirs():
        raw = _safe_raw(d)
        used += [os.path.realpath(a["original"]) for a in raw.get("assets", []) if a.get("original")]
        for dirpath, dirnames, filenames in os.walk(d):
            used += [os.path.realpath(Path(dirpath) / n) for n in dirnames + filenames if (Path(dirpath) / n).is_symlink()]
    return used


def _sweep(folder: Path, used: list[str]) -> None:
    """Borra de la carpeta de un proyecto de antes ya borrado todo lo que ningún otro usa; después, las carpetas vacías."""
    def needed(path: str) -> bool:
        return any(u == path or u.startswith(path + os.sep) or path.startswith(u + os.sep) for u in used)

    for dirpath, dirnames, filenames in os.walk(folder, topdown=False):
        for n in filenames + [x for x in dirnames if (Path(dirpath) / x).is_symlink()]:
            f = Path(dirpath) / n
            if f.is_symlink() or not needed(os.path.realpath(f)):
                f.unlink()
        try:
            os.rmdir(dirpath)
        except OSError:
            pass


def _delete_legacy(slug: str) -> list[str]:
    """Un montaje de antes: su project.json, su app.json y sus renders sueltos se van; de su carpeta, todo lo que otro
    proyecto de antes no use (sus originales compartidos se quedan hasta que nadie apunte a ellos)."""
    from tm.project import locked

    folder = config.legacy_dir(slug)
    _refuse_running([folder])
    gone = []
    with locked(slug):
        _refuse_running([folder])
        renders = _loose_renders(_raw(folder))
        listed = {os.path.realpath(r) for d in _legacy_dirs() if d.name != slug for r in _loose_renders(_safe_raw(d))}
        (folder / "project.json").unlink()
        (folder / "app.json").unlink(missing_ok=True)
        for r in renders:
            if os.path.realpath(r) not in listed:
                r.unlink()
                gone.append(str(r))
    used = _used_by_legacy()
    root = config.tm_home() / "proyectos"
    for d in sorted(root.iterdir()):  # esta y las que se quedaron solo con lo que usaba otro
        if d.is_dir() and not d.is_symlink() and not (d / "project.json").exists() and not (d / "app.json").exists():
            _sweep(d, used)
            if not d.exists():
                gone.append(str(d))
    return gone


def delete(slug: str) -> list[str]:
    """Borra la carpeta del montaje (sus renders van dentro); si era el último de su colección, la colección entera.
    Un montaje de antes, ver `_delete_legacy`. Nunca toca musica/ ni Fotos. Devuelve lo borrado."""
    from tm.project import locked

    if not (config.project_dir(slug) / "project.json").exists():
        raise Refused(f"El montaje «{slug}» no existe.")
    if config.collection_dir(slug) is None:
        return _delete_legacy(slug)
    cdir = config.collection_dir(slug)
    folder = config.project_dir(slug)
    _refuse_running([folder])
    with locked(slug):
        _refuse_running([folder])
        shutil.rmtree(folder)
    gone = [str(folder)]
    if not montaje_dirs(cdir):
        shutil.rmtree(cdir)
        gone.append(str(cdir))
    return gone


def delete_collection(cid: str) -> str:
    cdir = config.collections_dir() / cid
    if not cid or "/" in cid or not (cdir / INFO).exists():
        raise Refused(f"No hay ninguna colección «{cid}».")
    _refuse_running(montaje_dirs(cdir))
    shutil.rmtree(cdir)
    return str(cdir)


# tm free


def _needs(p, decided: bool = False) -> set[str]:
    """Lo que un montaje puede necesitar: su despensa («sí o sí» incluido), su montaje, sus imprescindibles y los vídeos propuestos para
    escuchar que aún no se han escuchado (la propuesta no sale solo de la despensa: `listen.propose` acepta cualquier
    vídeo del montaje). Si aún no ha aprobado la despensa (y no se pide `decided`), todo."""
    from tm.pantry import _in_edit

    if not p.pantry_ok and not decided:
        return {a.uuid for a in p.assets}
    heard = {a.uuid for a in p.assets if a.heard}
    listen = {e.get("uuid") for e in p.listen or []} - heard
    musts = {m.get("uuid") for m in p.must_haves if m.get("uuid")}
    return {a.uuid for a in p.assets if a.pantry is True or a.sure} | _in_edit(p) | listen | musts


def free(slug: str, dry_run: bool = False) -> dict:
    """Borra los originales de vídeo descargados de este montaje que están fuera de su despensa y que ningún otro
    montaje de la colección necesita (`_needs`). Lo que Claude hizo con ellos se queda (fotogramas, transcripciones,
    copias ligeras, descripciones); el `original` de quien apuntaba a ellos pasa a None, para bajarlo otra vez si un
    día hace falta. Nunca fotos (no se descargan antes del render), ni musica/, ni Fotos. {files, bytes}."""
    from tm.project import load, update

    cdir = _modern(slug)
    p = load(slug)
    if not p.pantry_ok:
        raise Refused(f"{who()} aún no ha aprobado la despensa: no se libera nada.")
    dirs = montaje_dirs(cdir)
    _refuse_running(dirs)
    keep = _needs(p, decided=True) | {u for d in dirs if d.name != slug for u in _needs(load(d.name))}
    material = cdir / "material"
    files: list[str] = []
    for a in p.assets:
        if a.kind != "video" or not a.original or a.uuid in keep:
            continue
        if Path(a.original).is_file() and _inside(a.original, material) and a.original not in files:
            files.append(a.original)
    size = sum(_alloc(Path(f)) for f in files)
    if dry_run or not files:
        return {"files": files, "bytes": size, "dry_run": dry_run}
    gone = set(files)

    def forget(q):
        for a in q.assets:
            if a.original in gone:
                a.original = None

    for d in dirs:  # primero nadie apunta a ellos; después se borran
        if any(a.get("original") in gone for a in _raw(d).get("assets", [])):
            update(d.name, forget)
    for f in files:
        Path(f).unlink(missing_ok=True)
        parent = Path(f).parent
        if parent != material and _inside(str(parent), material) and not any(parent.iterdir()):
            parent.rmdir()
    return {"files": files, "bytes": size, "dry_run": False}
