"""Qué escuchar: los vídeos que Claude propone transcribir y de los que la persona decide si se queda el sonido.
Cada rechazo es un `Refused` con una frase y no se guarda nada."""
import json
from pathlib import Path

from tm.errors import Refused
from tm.project import Asset, Project


def _read(path: str, what: str) -> list:
    try:
        data = json.loads(Path(path).read_text())
    except (OSError, ValueError) as e:
        raise Refused(f"{what} no se puede leer: {e}.")
    if not isinstance(data, list):
        raise Refused(f"{what} no se puede leer: tiene que ser una lista.")
    return data


def _find(p: Project, key) -> Asset:
    if not isinstance(key, str) or not key:
        raise Refused("Falta el uuid de un vídeo.")
    found = [x for x in p.assets if x.uuid == key] or [x for x in p.assets if x.uuid.startswith(key)]
    if len(found) != 1:
        raise Refused(f"No encuentro {key} en este montaje.")
    if found[0].kind != "video":
        raise Refused(f"{key} es una foto: solo los vídeos tienen sonido.")
    return found[0]


def load_proposal(path: str) -> list[dict]:
    """Lee la propuesta de Claude: [{uuid, why}]."""
    data = _read(path, "La propuesta")
    for e in data:
        if not isinstance(e, dict) or not isinstance(e.get("why"), str) or not e["why"].strip():
            raise Refused("Cada vídeo de la propuesta necesita un «why» que diga por qué escucharlo.")
    return data


def propose(p: Project, data: list[dict]) -> None:
    """Sustituye la lista para escuchar. Lo ya decidido (`use_sound`) se conserva."""
    out, seen = [], set()
    for e in data:
        a = _find(p, e.get("uuid"))
        if a.uuid not in seen:
            seen.add(a.uuid)
            out.append({"uuid": a.uuid, "why": e["why"].strip()})
    p.listen = out
    p.listen_ok = False


def load_hints(path: str) -> list[dict]:
    data = _read(path, "Las sugerencias")
    for e in data:
        if not isinstance(e, dict) or not isinstance(e.get("use"), bool):
            raise Refused("Cada sugerencia necesita «uuid» y «use» (true o false).")
    return data


def hint(p: Project, data: list[dict]) -> None:
    """Solo escribe `sound_hint`: lo ya decidido no se toca."""
    targets = [(_find(p, e.get("uuid")), e["use"]) for e in data]
    for a, use in targets:
        a.sound_hint = use


def set_sound(p: Project, keys: list[str], use: bool) -> None:
    targets = [_find(p, k) for k in keys]
    if use and not all(a.heard for a in targets):
        raise Refused("No se puede usar el sonido de un vídeo sin escuchar.")
    for a in targets:
        a.use_sound = use


def _use(a: Asset) -> bool:
    if a.use_sound is not None:
        return a.use_sound
    return bool(a.sound_hint)


def ok(p: Project) -> None:
    """Lo que la persona ve al pulsar «Seguir» (`use`) es lo que vale: se guarda como su decisión. Un vídeo sin escuchar
    (o que falló) no tiene frase que oír: se queda sin sonido, sin heredar la sugerencia."""
    by_uuid = {a.uuid: a for a in p.assets}
    for e in p.listen or []:
        a = by_uuid.get(e["uuid"])
        if a:
            a.use_sound = _use(a) if a.heard else False
    p.listen_ok = True


def view(p: Project) -> dict:
    by_uuid = {a.uuid: a for a in p.assets}
    items = []
    for e in p.listen or []:
        a = by_uuid.get(e["uuid"])
        if not a:
            continue
        items.append({
            "uuid": a.uuid, "why": e.get("why", ""), "thumb": a.previews[0] if a.previews else None,
            "duration": a.duration, "heard": a.heard,
            "said": [{"start": s["start"], "end": s["end"], "text": s["text"]} for s in a.transcript],
            "use": _use(a), "use_sound": a.use_sound, "hint": a.sound_hint, **a.look()})
    return {"proposed": p.listen is not None, "ok": p.listen_ok, "items": items}
