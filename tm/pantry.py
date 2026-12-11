"""La despensa: el material que la persona y Claude dejan a mano para montar, y la marca «sí o sí».
No es el montaje (`edit.items`): es lo que cabe en él. «Sí o sí» siempre implica estar en la despensa."""
import json
from pathlib import Path

from tm.errors import Refused
from tm.project import Asset, Project

SECONDS_PER_SHOT = 4  # un plano medio: cuántos caben en el tiempo del montaje


def _resolve(p: Project, key: str) -> Asset:
    found = [x for x in p.assets if x.uuid == key] or [x for x in p.assets if x.uuid.startswith(key)]
    if len(found) != 1:
        raise Refused(f"No encuentro {key} en este montaje.")
    return found[0]


def _in_edit(p: Project) -> set[str]:
    if not p.edit:
        return set()
    return {i.uuid for i in p.edit.items} | {i.pair_with for i in p.edit.items if i.pair_with}


def _legacy(p: Project) -> bool:
    """Proyecto de antes: ningún elemento tiene la despensa decidida."""
    return all(a.pantry is None for a in p.assets)


def _settle(p: Project) -> None:
    """Antes del primer cambio de un proyecto de antes, lo que ya está en el montaje pasa a estar en la despensa de
    verdad, para que lo guardado y la lectura de antes coincidan."""
    if _legacy(p):
        edit = _in_edit(p)
        for a in p.assets:
            if a.uuid in edit:
                a.pantry = True


def _verdict(count: int, fit: int) -> str:
    return "short" if count < 2 * fit else "just" if count < 3 * fit else "plenty"


def counts(p: Project) -> dict:
    """Los números de la despensa sin construir la vista por días."""
    edit = _in_edit(p)
    legacy = _legacy(p)
    count = sum((a.uuid in edit) if legacy else a.pantry is True for a in p.assets)
    return {"count": count, "sure": sum(a.sure for a in p.assets), "ok": p.pantry_ok}


def view(p: Project, day: str | None = None, limit: int | None = None, only: str | None = None) -> dict:
    """La despensa por días. `only` («in» o «out») deja pasar solo lo de dentro o lo de fuera, del día entero; de lo que
    pasa, los primeros `limit` por hora. Cada día dice su `total` y su `count` enteros y cuántos pasan (`matching`); un
    día del que no pasa nada no sale."""
    # Un proyecto de antes no ha decidido nada: su despensa es lo que ya está en el montaje.
    if limit is not None and limit < 0:
        raise Refused("El límite no puede ser negativo.")
    if only not in (None, "in", "out"):
        raise Refused("El filtro es «in» o «out».")
    legacy = _legacy(p)
    edit = _in_edit(p)

    def inside(a: Asset) -> bool:
        return a.uuid in edit if legacy else a.pantry is True

    fit = round(p.target_seconds / SECONDS_PER_SHOT)
    by_day: dict[str, list[Asset]] = {}
    for a in sorted(p.assets, key=lambda x: x.created):
        by_day.setdefault(a.created.date().isoformat(), []).append(a)
    count = sum(inside(a) for a in p.assets)
    days = []
    for d, items in by_day.items():
        if day and d != day:
            continue
        passing = [a for a in items if only is None or inside(a) == (only == "in")]
        if only and not passing:
            continue
        shown = passing if limit is None else passing[:limit]
        days.append({"day": d, "total": len(items), "count": sum(inside(a) for a in items), "matching": len(passing), "items": [
            {"uuid": a.uuid, "kind": a.kind, "thumb": a.previews[0] if a.previews else None, "pantry": True if legacy and inside(a) else a.pantry,
             "sure": a.sure, "group": a.group, "best": a.status == "suggested", "duration": a.duration, **a.look()}
            for a in shown]})
    return {"kind": p.kind, "target_s": p.target_seconds, "fit": fit, "total": len(p.assets),
            "photos": sum(a.kind == "photo" for a in p.assets), "videos": sum(a.kind == "video" for a in p.assets),
            "count": count, "sure": sum(a.sure for a in p.assets), "verdict": _verdict(count, fit),
            "ok": p.pantry_ok, "days": days}


def change(p: Project, action: str, keys: list[str]) -> None:
    """add | remove | sure | unsure. Si algún uuid no existe no se toca nada."""
    targets = [_resolve(p, k) for k in keys]
    _settle(p)
    for a in targets:
        if action in ("add", "sure"):
            a.pantry = True
        if action == "sure":
            a.sure = True
        if action == "remove":
            a.pantry, a.sure = False, False
        if action == "unsure":
            a.sure = False


def load_proposal(path: str) -> dict:
    """Lee el fichero de la propuesta de Claude: {"in": [uuids], "sure": [uuids]}."""
    try:
        data = json.loads(Path(path).read_text())
    except (OSError, ValueError) as e:
        raise Refused(f"La propuesta no se puede leer: {e}.")
    _check(data)
    return data


def _check(data) -> None:
    if not isinstance(data, dict):
        raise Refused("La propuesta no se puede leer: tiene que ser un objeto con «in» y «sure».")
    for k in ("in", "sure"):
        v = data.get(k, [])
        if not isinstance(v, list) or not all(isinstance(x, str) for x in v):
            raise Refused(f"La propuesta no se puede leer: «{k}» tiene que ser una lista de uuid.")


def propose(p: Project, data: dict) -> None:
    """La propuesta de Claude: {"in": [uuids], "sure": [uuids]}. Lo que no está en `in` queda fuera; los «sí o sí» que
    ya había se conservan (y se quedan dentro). La despensa deja de estar aprobada."""
    _check(data)
    _settle(p)
    inside = {_resolve(p, k).uuid for k in data.get("in", [])}
    sure = {_resolve(p, k).uuid for k in data.get("sure", [])}
    for a in p.assets:
        a.sure = a.sure or a.uuid in sure
        a.pantry = a.uuid in inside or a.sure
    p.pantry_ok = False
