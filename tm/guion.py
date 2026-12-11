"""Lo que la app enseña del guion (`tm guion --json`) y del estilo (`tm style --json`). Solo lee: las miniaturas son
las vistas previas de Fotos que ya hay (nada de ffmpeg ni de caché)."""
from tm.project import EditItem, Project
from tm.render import RENDER_DIR

# Títulos y líneas de la maqueta (ui-mockups/flujo.html, panel `style`), en su orden.
STYLES = {
    "epic-trailer": ("Épico", "Cortes al ritmo y golpes de zoom en el estallido"),
    "ritmo": ("Ritmo", "Rápido, planos cortos, rótulos grandes"),
    "calido": ("Cálido", "Sereno, fundidos largos"),
}


def style_names() -> list[str]:
    """Los estilos que existen en render/styles: primero los de la maqueta, en su orden; luego el resto."""
    found = {f.stem for f in (RENDER_DIR / "styles").glob("*.json")}
    return [n for n in STYLES if n in found] + sorted(found - set(STYLES))


def _preview(p: Project, uuid: str | None) -> str | None:
    a = next((x for x in p.assets if x.uuid == uuid), None)
    return a.previews[0] if a and a.previews else None


def _shot(p: Project, uuid: str | None) -> dict | None:
    """El plano del motivo: {uuid, n (su número en el montaje), thumb, caption}, con el `why` del plano como pie; None
    si no hay."""
    if not uuid:
        return None
    n, item = next(((n, i) for n, i in enumerate(p.edit.items, 1) if uuid in (i.uuid, i.pair_with)), (None, None))
    return {"uuid": uuid, "n": n, "thumb": _preview(p, uuid), "caption": item.why if item else None}


def _times(p: Project, titles: list[str | None]) -> tuple[list[tuple[float | None, float | None]], float | None]:
    """Dónde empieza y cuánto dura cada parte en la línea de tiempo del storyboard (`board.timeline_for`): desde su
    primer plano hasta el del `act` siguiente; el último, hasta el final. Y lo que dura el montaje. Una parte que no
    abre ningún plano (una errata, o su plano quitado o movido en el storyboard) se queda sin tiempo, ella sola; dos
    partes con el mismo título toman sus planos por orden. Sin línea de tiempo (falta la canción o los planos, o
    falla), ninguna tiene tiempo y el total es None: el guion se enseña igual."""
    from tm.board import timeline_for
    from tm.render import style_for

    none = [(None, None)] * len(titles)
    try:
        tl = timeline_for(p, style_for(p))
    except Exception:  # Refused, o un proyecto raro: mejor el guion sin tiempos que sin guion
        return none, None
    acts = [i.act.casefold() for i in p.edit.items if i.act]
    starts = [it.t_in for i, it in zip(p.edit.items, tl.items) if i.act]
    ends = starts[1:] + [tl.duration]
    used: set[int] = set()
    out: list[tuple[float | None, float | None]] = []
    for title in titles:
        key = (title or "").casefold()
        k = next((k for k, a in enumerate(acts) if a == key and k not in used), None)
        if k is None:
            out.append((None, None))
            continue
        used.add(k)
        out.append((round(starts[k], 3), round(ends[k] - starts[k], 3)))
    return out, round(tl.duration, 3)


def guion(p: Project) -> dict:
    approved = "guion" in p.approved
    if not p.edit:
        return {"idea": None, "parts": [], "motif": None, "shots": 0, "total_s": None, "approved": approved}
    e = p.edit
    heads = [i for i in e.items if i.act]  # el primer plano de cada parte lleva su título

    def thumb(title: str | None) -> str | None:
        key = (title or "").casefold()
        head = next((i for i in heads if i.act.casefold() == key), None)
        return _preview(p, head.uuid) if head else None

    if e.spine:
        parts = [{"title": s.get("title"), "music": s.get("music"), "what": s.get("what"), "link": s.get("link"),
                  "thumb": thumb(s.get("title"))} for s in e.spine]
    else:  # un montaje de antes: las partes, de los `act` de los planos
        parts = [{"title": i.act, "music": None, "what": None, "link": None, "thumb": _preview(p, i.uuid)}
                 for i in heads]
    times, total = _times(p, [x["title"] for x in parts]) if parts else ([], None)
    for x, (start, seconds) in zip(parts, times):  # sin tiempos, la app no enseña la canción
        x["start"], x["seconds"] = start, seconds
    return {"idea": e.idea, "parts": parts,
            "motif": {"text": e.motif, "from": _shot(p, e.motif_from), "to": _shot(p, e.motif_to)},
            "shots": len(e.items), "total_s": total, "approved": approved}


def style(p: Project) -> dict:
    styles = []
    for n in style_names():
        title, line = STYLES.get(n, (n, ""))
        styles.append({"name": n, "title": title, "line": line})
    return {"style": p.edit.style if p.edit else None, "styles": styles, "approved": "style" in p.approved}
