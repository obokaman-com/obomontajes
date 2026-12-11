"""«Volver a abrir» un paso por el que ya se pasó, y «Listo» para cerrarlo.

Como en un stepper editable (Material Design: un paso completado se puede volver a abrir y los de después avisan de
que piden atención): nada se borra. El paso vuelve a editarse como antes de aprobarlo, los de después que dependen de
él pierden su aprobación y quedan «a revisar» (`Project.review`), con su contenido, y los que no dependen de él se
quedan como están. «Listo» es la aprobación de siempre del paso abierto (`tm approve`): lo cierra, cuenta qué cambió
desde que se abrió y deja el montaje en el primer paso «a revisar».
"""
from tm.errors import Refused
from tm.project import APPROVALS, Project, now_at, reached
from tm.timeline import sides

ORDER = ("material", "must", "listen", "music", "guion", "board", "style", "draft")
LABELS = {"material": "Material", "must": "Imprescindibles", "listen": "Qué escuchar", "music": "Música",
          "guion": "Guion", "board": "Storyboard", "style": "Estilo", "draft": "Borrador"}

# De qué pasos depende cada uno: reabrir un paso manda «a revisar» a los que dependen de él, y a los que dependen de
# esos. Los imprescindibles, lo que se escucha y la canción no dependen del material: los decidió la persona y se
# quedan.
DEPENDS = {
    "material": (), "must": (), "listen": (), "music": (),
    "guion": ("material", "must", "listen", "music"),
    "board": ("guion", "music"),
    "style": ("board",),  # como siempre: reabrir el guion o el storyboard quita también el estilo
    "draft": ("style", "board"),
}


def dependents(step: str) -> list[str]:
    """Los pasos que dependen de `step`, directa o indirectamente, en su orden."""
    out: set[str] = set()
    for s in ORDER:  # en orden: lo que depende de algo ya está antes en ORDER
        if any(d == step or d in out for d in DEPENDS[s]):
            out.add(s)
    return [s for s in ORDER if s in out]


def _chosen(p: Project):
    return next((m for m in p.music if m.status == "chosen"), None)


def _versions(p: Project) -> int:
    from tm.draft import versions

    return len(versions(p))


def has_work(p: Project, step: str) -> bool:
    """El paso tiene algo hecho que se puede conservar o revisar. Uno que ya está «a revisar», también: aunque haya
    perdido su aprobación, su trabajo sigue ahí."""
    if step in p.review:
        return True
    if step == "must":
        return bool(p.must_haves)
    if step == "listen":
        return bool(p.listen)
    if step == "music":
        return _chosen(p) is not None
    if step == "guion":
        return p.edit is not None
    if step == "board":  # el storyboard empieza con el guion aprobado
        return p.edit is not None and bool({"guion", "board"} & set(p.approved))
    if step == "style":
        return "board" in p.approved
    if step == "draft":
        return _versions(p) > 0
    return False


def _style_title(p: Project) -> str | None:
    from tm.guion import STYLES

    name = p.edit.style if p.edit else None
    return STYLES.get(name, (name, ""))[0] if name else None


def facts(p: Project, step: str) -> dict:
    """Lo que la app cuenta de un paso de después en «¿Volver a abrir…?»: «Los 55 planos se quedan»."""
    if step == "must":
        return {"musts": len(p.must_haves)}
    if step == "listen":
        by_uuid = {a.uuid: a for a in p.assets}
        return {"videos": len(p.listen or []),
                "sounds": sum(bool(by_uuid.get(e.get("uuid")) and by_uuid[e["uuid"]].use_sound) for e in p.listen or [])}
    if step == "music":
        return {"title": _chosen(p).title}
    if step == "guion":
        return {"parts": len(p.edit.spine or []) if p.edit else 0}
    if step == "board":
        return {"shots": len(p.edit.items)}
    if step == "style":
        return {"title": _style_title(p)}
    if step == "draft":
        return {"version": _versions(p)}
    return {}


def passed(p: Project, step: str) -> bool:
    """Ya se pasó por ese paso o se aprobó: se puede volver a abrir."""
    if p.flow < 2 or step not in ORDER:
        return False
    if step in APPROVALS:
        return step in p.approved
    now = reached(p)
    return now in ("final", "done") or (now in ORDER and ORDER.index(now) > ORDER.index(step))


def rows(p: Project, step: str) -> list[dict]:
    """Los pasos de después de `step` que tienen algo hecho: si se mantienen o quedan «a revisar», y sus datos."""
    later = dependents(step)
    return [{"step": s, "keep": s not in later, "facts": facts(p, s)}
            for s in ORDER[ORDER.index(step) + 1:] if has_work(p, s)]


def plan(p: Project) -> dict:
    """Para la app: cada paso que se puede volver a abrir ahora, con lo que pasaría con los de después. Vacío con uno
    ya abierto."""
    if p.reopened:
        return {}
    return {s: rows(p, s) for s in ORDER if passed(p, s)}


def _rendering(slug: str) -> bool:
    from tm.render import status

    return any((status(slug, q) or {}).get("state") == "running" for q in ("draft", "final"))


def _inside(p: Project) -> set[str]:
    from tm.board import _inside

    return _inside(p)


def _sounds(p: Project) -> dict:
    from tm.listen import _use

    by_uuid = {a.uuid: a for a in p.assets}
    return {e["uuid"]: _use(by_uuid[e["uuid"]]) for e in p.listen or [] if e.get("uuid") in by_uuid}


def _snapshot(p: Project, step: str) -> dict:
    """Lo que hay al abrirlo, para contar a Claude qué cambió al pulsar «Listo»."""
    if step == "material":
        return {"pantry": sorted(_inside(p))}
    if step == "must":
        return {"musts": [m.get("text") for m in p.must_haves]}
    if step == "listen":
        return {"sounds": _sounds(p)}
    if step == "music":
        m = _chosen(p)
        return {"song": m.id if m else None, "title": m.title if m else None,
                "window": list(m.window) if m and m.window else None}
    if step in ("guion", "board"):
        return {"rev": p.edit_rev, "shots": len(p.edit.items) if p.edit else 0}
    if step == "style":
        return {"style": _style_title(p)}
    return {"versions": _versions(p)}


def reopen(p: Project, step: str) -> list[str]:
    """Vuelve a abrir `step`: editable como antes de aprobarlo. Quita su aprobación y las de los que dependen de él;
    los que tienen algo hecho quedan «a revisar». Devuelve todos los «a revisar», en orden."""
    if p.flow < 2:
        raise Refused("Este montaje es de antes: no tiene aprobaciones.")
    if step not in ORDER:
        raise Refused("Ese paso no se puede volver a abrir.")
    if not passed(p, step):
        raise Refused("Ese paso no está aprobado." if step in APPROVALS else "Todavía no has llegado a ese paso.")
    was = p.reopened.get("step") if p.reopened else None
    # con uno abierto, solo uno de antes y solo si el abierto es de los que se aprueban (como siempre: reabrir el
    # guion con el storyboard reabierto); el abierto, con su trabajo, queda «a revisar»
    if was and (was not in APPROVALS or ORDER.index(step) >= ORDER.index(was)):
        raise Refused(f"Ya tienes abierto {LABELS.get(was, 'otro paso')}: pulsa «Listo» antes de abrir otro paso.")
    if _rendering(p.slug):
        raise Refused("Se está renderizando: espera a que termine para volver a abrir un paso.")
    review = [r["step"] for r in rows(p, step) if not r["keep"]]
    p.reopened = {"step": step, "at": now_at(), "was": _snapshot(p, step)}
    p.review = [s for s in ORDER if s != step and (s in p.review or s in review)]
    gone = {step, *dependents(step)}
    p.approved = {k: v for k, v in p.approved.items() if k not in gone}
    if step == "material":
        p.pantry_ok = False
    elif step == "must":
        p.musts_ok = False
    elif step == "listen":
        p.listen_ok = False
    return p.review


def _what(a) -> str:
    from tm.board import _what

    return _what(a) or a.filename


def _material(p: Project, was: dict) -> dict:
    """Lo que entró y salió de la selección, y lo que eso hace en el storyboard ahora, en «Listo» (no antes):
    - un plano cuyo material salió entero sale del montaje (como «Quitar» del storyboard), todos los que lo usan;
    - un par que pierde una de sus fotos se queda con la otra, en su sitio, con su duración y su línea;
    - uno que no puede cambiar (una ★, el único plano) se queda y se cuenta por qué.
    Los planos van con su número de antes de quitar nada y lo que eran. Los imprescindibles encontrados en algo que
    salió, también."""
    from tm.board import _musts, _refit, keep_notices, remove, timeline_for
    from tm.project import export_montaje
    from tm.render import style_for

    before, now = set(was.get("pantry") or []), _inside(p)
    by_uuid = {a.uuid: a for a in p.assets}

    def what(u):
        return _what(by_uuid[u]) if u in by_uuid else u

    items = p.edit.items if p.edit else []
    shots: dict[str, list[int]] = {}
    for n, i in enumerate(items, 1):
        for u in (i.uuid, i.pair_with):
            if u:
                shots.setdefault(u, []).append(n)
    added = [{"uuid": u, "kind": by_uuid[u].kind, "what": what(u)}
             for u in sorted(now - before, key=lambda u: by_uuid[u].created) if u in by_uuid]
    gone = {u for u in before - now if u in by_uuid}
    removed = [{"uuid": u, "kind": by_uuid[u].kind, "what": what(u), "shots": shots.get(u, [])}
               for u in sorted(gone, key=lambda u: ((shots.get(u) or [10**6])[0], by_uuid[u].created))]
    out, single, stayed, notices = [], [], [], []
    style, changed = style_for(p), False
    for n in range(len(items), 0, -1):  # del último al primero: los números de antes siguen valiendo
        item = items[n - 1]
        uses = [u for u in (item.uuid, item.pair_with) if u]
        lost = [u for u in uses if u in gone]
        if not lost:
            continue
        shown = " y ".join(what(u) for u in uses)
        if len(lost) == len(uses):
            try:
                _, lines = remove(p, n, style)
            except Refused as e:
                stayed.append({"n": n, "what": shown, "why": str(e)})
                continue
            out.append({"n": n, "what": shown})
            notices += lines
            changed = True
            continue
        if set(lost) & _musts(p):  # la foto que sale es imprescindible (★): el plano no cambia
            stayed.append({"n": n, "what": shown, "why": f"El plano {n} no puede faltar (★): no se puede quitar."})
            continue
        # lo que queda, como era en el par: un vídeo, con su tramo, su velocidad, su encuadre y su sonido si sonaba él
        side = sides(item)[1 if item.uuid in gone else 0]
        left = side.uuid
        e = p.edit
        for field in ("motif_from", "motif_to"):  # el motivo sigue en el plano, con la foto que queda
            if getattr(e, field) in lost:
                setattr(e, field, left)
        item.uuid, item.window, item.speed, item.frame, item.natural_audio = (side.uuid, side.window, side.speed,
                                                                              side.frame, side.natural_audio)
        item.pair_with, item.pair_was = None, None
        item.pair_window, item.pair_speed, item.pair_frame, item.pair_sound = None, 1.0, None, False
        single.append({"n": n, "gone": what(lost[0]), "left": what(left)})
        changed = True
    if single:
        notices += _refit(p, "move")
        p.timeline = timeline_for(p, style)
    if changed:
        p.edit_rev += 1
        export_montaje(p)
        keep_notices(p.slug, notices)
    musts = [m.get("text") for m in p.must_haves if m.get("uuid") in gone]
    by_n = lambda x: x["n"]  # noqa: E731
    return {"added": added, "removed": removed, "out": sorted(out, key=by_n), "single": sorted(single, key=by_n),
            "stayed": sorted(stayed, key=by_n), "musts": musts}


def _changes(p: Project, step: str, was: dict) -> dict:
    if step == "material":
        return _material(p, was)
    if step == "must":
        old, new = was.get("musts") or [], [m.get("text") for m in p.must_haves]
        return {"added": [t for t in new if t not in old], "removed": [t for t in old if t not in new]}
    if step == "listen":
        old, new = was.get("sounds") or {}, _sounds(p)
        why = {e["uuid"]: e.get("why", "") for e in p.listen or []}
        return {"sounds": [{"what": why[u], "on": on} for u, on in new.items() if old.get(u, False) != on]}
    if step == "music":
        m = _chosen(p)
        if m and m.id != was.get("song"):
            return {"song": {"from": was.get("title"), "to": m.title}}
        if m and (list(m.window) if m.window else None) != was.get("window"):
            return {"window": {"from": was.get("window"), "to": list(m.window) if m.window else None}}
        return {}
    if step in ("guion", "board"):
        shots = len(p.edit.items) if p.edit else 0
        return {"edited": p.edit_rev != was.get("rev"), "shots": {"from": was.get("shots"), "to": shots}}
    if step == "style":
        now = _style_title(p)
        return {"style": {"from": was.get("style"), "to": now}} if now != was.get("style") else {}
    n = _versions(p)
    return {"versions": {"from": was.get("versions"), "to": n}} if n != was.get("versions") else {}


def close(p: Project) -> dict:
    """«Listo»: el paso abierto ya está aprobado otra vez (quien llama lo ha hecho). Cuenta qué cambió y lo cierra;
    el montaje sigue en el primer paso «a revisar»."""
    step, was = p.reopened["step"], p.reopened.get("was") or {}
    changes = _changes(p, step, was)
    p.reopened = None
    return {"step": step, "changes": changes, "review": list(p.review)}
