"""Resumen de un montaje en un dict serializable: lo que la app necesita para listarlo y mostrar en qué paso va."""
from datetime import datetime

from tm import config
from tm.project import Project, _step, reached  # _step vive en project: save() lo guarda en cada escritura


def _cover(p: Project) -> str | None:
    by_uuid = {a.uuid: a for a in p.assets}
    first = by_uuid.get(p.edit.items[0].uuid) if p.edit and p.edit.items else None
    asset = first or (p.assets[0] if p.assets else None)
    return asset.previews[0] if asset and asset.previews else None


def _covers(p: Project, limit: int = 8) -> list[str]:
    """Pictures the home page can use when another montaje of the same trip already shows the cover: the cover, the
    hero shots, the other shots and the rest of the material, each once."""
    by_uuid = {a.uuid: a for a in p.assets}
    items = p.edit.items if p.edit else []
    heroes = [i.uuid for i in items if i.emphasis == "hero"]
    order = [i.uuid for i in items[:1]] + heroes + [i.uuid for i in items] + [a.uuid for a in p.assets]
    out: list[str] = []
    for uuid in order:
        a = by_uuid.get(uuid)
        path = a.previews[0] if a and a.previews else None
        if path and path not in out:
            out.append(path)
        if len(out) == limit:
            break
    return out


def _updated(slug: str) -> str | None:
    path = config.project_dir(slug) / "project.json"
    return datetime.fromtimestamp(path.stat().st_mtime).isoformat(timespec="seconds") if path.exists() else None


def _material(p: Project) -> dict:
    from collections import Counter

    from tm import pantry

    videos = [a for a in p.assets if a.kind == "video"]
    photos = [a for a in p.assets if a.kind == "photo"]
    v = pantry.counts(p)
    musts = p.must_haves
    places = Counter(a.place for a in p.assets if a.place)
    return {
        "videos": len(videos), "downloaded": sum(bool(a.original) for a in videos),
        "described_videos": sum(bool(a.story) for a in videos),
        "photos": len(photos), "grouped": sum(bool(a.group) or a.status != "candidate" for a in photos),
        "described_photos": sum(bool(a.description) for a in photos),
        "musts": len(musts), "musts_found": sum(bool(m.get("uuid")) for m in musts),
        "pantry": v["count"], "sure": v["sure"], "ok": v["ok"],
        "places": [name for name, _ in places.most_common(3)],
        "date_from": p.source.date_from.isoformat(), "date_to": p.source.date_to.isoformat(),
        "days": [[a.isoformat(), b.isoformat()] for a, b in p.source.ranges],  # vacío: un solo tramo
    }


def summary(p: Project) -> dict:
    from tm import reopen

    chosen = next((m for m in p.music if m.status == "chosen"), None)
    return {
        "slug": p.slug,
        "title": p.title,
        "kind": p.kind,
        "target_seconds": p.target_seconds,
        "format": p.format,
        "step": _step(p),
        # «Volver a abrir»: hasta dónde llegó (el raíl marca lo de antes), el paso abierto, los «a revisar» y, sin
        # ninguno abierto, qué pasaría al reabrir cada paso que se puede
        "reached": reached(p),
        "reopened": p.reopened.get("step") if p.reopened else None,
        "review": p.review,
        "reopen": reopen.plan(p),
        "musts_ok": p.musts_ok,
        "listen_ok": p.listen_ok,
        "flow": p.flow,
        "approved": p.approved,
        "material": _material(p),
        "photos": sum(a.kind == "photo" for a in p.assets),
        "videos": sum(a.kind == "video" for a in p.assets),
        "music": chosen.title if chosen else None,
        "shots": len(p.edit.items) if p.edit else 0,
        "duration": p.timeline.duration if p.timeline else None,
        "renders": [{"quality": r.get("quality"), "path": r.get("path"), "at": r.get("at")} for r in p.renders],
        "cover": _cover(p),
        "covers": _covers(p),
        "updated": _updated(p.slug),
    }
