"""tm migrate: de `proyectos/<slug>/` a colecciones.

Agrupa los proyectos cuyos originales apuntan (resueltos los enlaces simbólicos) a la caché de otro proyecto; la
colección toma el id y el título del proyecto dueño de esos originales. Mueve (renombra, en el mismo disco: nunca copia
ni borra un archivo) los originales a `material/`, cada proyecto a `montajes/` y los renders sueltos de TM_HOME que
anota cada proyecto a su carpeta; reescribe las rutas de sus JSON y los enlaces simbólicos que apuntaban a proyectos/.
Lo que no conoce se queda donde está y se lista. Una segunda vez no mueve nada.
"""
import json
import os
from collections import Counter
from pathlib import Path

from tm import config
from tm.collection import INFO, _write_json, create, remap, running
from tm.errors import Refused

KNOWN = {"colecciones", "proyectos", "musica", "gustos.md", ".app", ".DS_Store"}


def _real(p) -> str:
    return os.path.realpath(p)


def _files(root: Path) -> list[Path]:
    """Los archivos de verdad de una carpeta, en orden (no los enlaces simbólicos)."""
    out = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames.sort()
        for name in sorted(filenames):
            f = Path(dirpath) / name
            if not f.is_symlink():
                out.append(f)
    return out


def _links(folder: Path) -> list[Path]:
    out = []
    for dirpath, dirnames, filenames in os.walk(folder):
        for name in sorted(dirnames + filenames):
            if (Path(dirpath) / name).is_symlink():
                out.append(Path(dirpath) / name)
    return out


def _groups(slugs: list[str], raws: dict, owner_of) -> list[tuple[str, list[str]]]:
    """[(dueño, miembros)]: unión de los proyectos que usan originales de otro; dueño, el más usado por los demás."""
    parent = {s: s for s in slugs}

    def root(s):
        while parent[s] != s:
            s = parent[s]
        return s

    used = Counter()
    for s in slugs:
        targets = [owner_of(a.get("original")) for a in raws[s].get("assets", []) if a.get("original")]
        link = config.legacy_dir(s) / "cache" / "originals"
        if link.is_symlink():
            targets.append(owner_of(str(link / "x")))
        for t in targets:
            if t and t != s:
                used[t] += 1
                parent[root(s)] = root(t)
    groups: dict[str, list[str]] = {}
    for s in slugs:
        groups.setdefault(root(s), []).append(s)
    out = []
    for members in groups.values():
        owner = max(members, key=lambda m: (used[m], -members.index(m)))
        out.append((owner, [owner] + [m for m in members if m != owner]))
    return sorted(out)


def migrate(dry_run: bool = False) -> dict:
    """El plan, y si no es `dry_run`, hecho: {dry_run, running (renders en marcha: sin `dry_run`, se rechaza),
    collections: [{id, title, montajes, material}], moves:
    [{from, to}], links: [{path, from, to}], rewrites: {slug: n}, left: [{path, why}]}."""
    home = config.tm_home()
    legacy = home / "proyectos"
    dirs = sorted(d for d in legacy.iterdir() if (d / "project.json").exists()) if legacy.is_dir() else []
    busy = [d.name for d in dirs if running(d)]
    if busy and not dry_run:
        raise Refused(f"Se está renderizando «{busy[0]}»: espera a que termine antes de migrar.")
    left: list[dict] = [{"path": str(d), "why": "sin project.json: no es un proyecto"}
                        for d in (sorted(legacy.iterdir()) if legacy.is_dir() else [])
                        if d.is_dir() and not (d / "project.json").exists()]
    root = config.collections_dir()
    slugs = []
    for d in dirs:
        if list(root.glob(f"*/montajes/{d.name}")):
            left.append({"path": str(d), "why": "ya hay un montaje con ese nombre en colecciones/"})
        else:
            slugs.append(d.name)
    raws = {s: json.loads((config.legacy_dir(s) / "project.json").read_text()) for s in slugs}
    caches = {_real(config.legacy_dir(s) / "cache" / "originals"): s for s in slugs
              if (config.legacy_dir(s) / "cache" / "originals").is_dir()
              and not (config.legacy_dir(s) / "cache" / "originals").is_symlink()}

    def owner_of(path) -> str | None:
        r = _real(path) if path else ""
        return next((s for c, s in caches.items() if r.startswith(c + os.sep)), None)

    collections, file_moves, dir_moves, render_moves, stays, links = [], [], [], [], [], []
    dest: dict[str, Path] = {}  # slug -> carpeta nueva
    home_real = _real(home)
    for owner, members in _groups(slugs, raws, owner_of):
        title = ((raws[owner].get("edit") or {}).get("title") or owner)
        cdir = root / owner
        if (cdir / INFO).exists():
            title = json.loads((cdir / INFO).read_text()).get("title") or title
        material = cdir / "material"
        taken: set[str] = set()
        count = 0
        for m in members:
            dest[m] = cdir / "montajes" / m
            cache = config.legacy_dir(m) / "cache" / "originals"
            if not cache.is_dir() or cache.is_symlink():
                continue
            for f in _files(cache):
                to = material / f.relative_to(cache)
                if to.exists() or str(to) in taken:
                    stays.append((_real(f), str(dest[m] / "cache" / "originals" / f.relative_to(cache))))
                    left.append({"path": str(f), "why": f"ya hay otro {to.name} en material/: se queda en su montaje"})
                    continue
                taken.add(str(to))
                file_moves.append((f, to))
                count += 1
            dir_moves.append((_real(cache), str(material)))
        for m in members:
            seen = {str(t[0]) for t in render_moves}
            for r in raws[m].get("renders", []):
                p = r.get("path")
                if not (p and Path(p).is_file() and _real(Path(p).parent) == home_real) or _real(p) in seen:
                    continue
                seen.add(_real(p))
                if (config.legacy_dir(m) / Path(p).name).exists() or (dest[m] / Path(p).name).exists():
                    left.append({"path": p, "why": f"ya hay otro {Path(p).name} en la carpeta de {m}: no se pisa"})
                    continue
                render_moves.append((Path(_real(p)), dest[m] / Path(p).name))
        collections.append({"id": owner, "title": title, "montajes": members, "material": count})

    project_moves = [(config.legacy_dir(s), dest[s]) for s in slugs]
    rules = (stays + [(str(_real(a)), str(b)) for a, b in file_moves] + dir_moves
             + [(str(_real(a)), str(b)) for a, b in project_moves] + [(str(a), str(b)) for a, b in render_moves])
    rules += [(str(a), str(b)) for a, b in project_moves if str(a) != _real(a)]  # también la ruta tal cual

    rewrites, contents = {}, {}
    for s in slugs:
        n, contents[s] = 0, {}
        for f in sorted(config.legacy_dir(s).glob("*.json")):
            try:
                data = json.loads(f.read_text())
            except (OSError, ValueError):
                continue
            new = remap(data, rules, real_first=True)
            if new != data:
                contents[s][f.name] = new
                n += _changed(data, new)
        rewrites[s] = n
        for link in _links(config.legacy_dir(s)):
            target = os.readlink(link)
            if not os.path.isabs(target):
                continue
            new = remap(target, rules, real_first=True)
            if new != target:
                links.append({"path": str(dest[s] / link.relative_to(config.legacy_dir(s))), "from": target, "to": new})
            elif _real(target).startswith(str(_real(legacy)) + os.sep):
                left.append({"path": str(link), "why": "enlace simbólico a proyectos/ que no sé adónde llevar"})

    planned = {str(a) for a, _ in render_moves}
    for e in sorted(home.iterdir()) if home.is_dir() else []:
        if e.name not in KNOWN and _real(e) not in planned:
            left.append({"path": str(e), "why": "ningún proyecto lo anota"})

    moves = [*file_moves, *project_moves, *render_moves]
    plan = {"dry_run": dry_run, "running": busy, "collections": collections,
            "moves": [{"from": str(a), "to": str(b)} for a, b in moves], "links": links, "rewrites": rewrites,
            "left": left}
    if dry_run or not slugs:
        return plan

    for c in collections:
        create(c["id"], c["title"])
    for src, dst in [*file_moves, *project_moves, *render_moves]:
        dst.parent.mkdir(parents=True, exist_ok=True)
        os.rename(src, dst)
    for link in links:
        path = Path(link["path"])
        tmp = path.with_name(f".{path.name}.migrate")
        tmp.unlink(missing_ok=True)
        os.symlink(link["to"], tmp)
        os.replace(tmp, path)
    for s in slugs:
        for name, data in contents[s].items():
            _write_json(dest[s] / name, data)
        _prune(dest[s] / "cache" / "originals")
    try:
        legacy.rmdir()  # solo si quedó vacía
    except OSError:
        pass
    return plan


def _changed(a, b) -> int:
    if isinstance(a, dict):
        return sum(_changed(a[k], b.get(k)) for k in a)
    if isinstance(a, list):
        return sum(_changed(x, y) for x, y in zip(a, b))
    return int(a != b)


def _prune(folder: Path) -> None:
    """Quita las carpetas que el traslado dejó vacías (nunca un archivo)."""
    if not folder.is_dir() or folder.is_symlink():
        return
    for dirpath, _, _ in sorted(os.walk(folder), key=lambda t: -len(t[0])):
        try:
            os.rmdir(dirpath)
        except OSError:
            pass
