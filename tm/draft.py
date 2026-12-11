"""El borrador y el final para la app: las versiones del borrador (`flow` 2), los comentarios anclados a un instante y
las lecturas de `tm draft --json` y `tm final --json`.

Cada borrador de un montaje nuevo va a su archivo, `<slug>-borrador-v<N>.mp4` en la carpeta del montaje, con sus franjas (`lanes`: planos y
canción de la línea de tiempo con la que se hizo) y sus miniaturas copiadas en cache/drafts/v<N>, para que una versión
antigua se vea como era. En un proyecto de antes todos los borradores van al mismo archivo: las entradas que lo
comparten cuentan como una sola versión, sin franjas.
"""
import json
import math
import shutil
import subprocess
from pathlib import Path

from tm import config
from tm.errors import Refused
from tm.project import Project, now_at


def draft_path(project: Project, n: int) -> Path:
    return config.renders_dir(project.slug) / f"{project.slug}-borrador-v{n}.mp4"


def versions(project: Project) -> list[dict]:
    """Las versiones del borrador, en orden y numeradas desde 1: [{version, path, at, rev, lanes, exists}]. Una
    entrada de `renders` con `version` es una versión; las de antes (sin `version`) que comparten archivo cuentan como
    una sola. De cada versión vale su última entrada."""
    order, last = [], {}
    for r in project.renders:
        if r.get("quality") != "draft":
            continue
        key = ("v", r["version"]) if isinstance(r.get("version"), int) else ("path", r.get("path"))
        if key not in last:
            order.append(key)
        last[key] = r
    out = []
    for n, key in enumerate(order, 1):
        r = last[key]
        path = r.get("path")
        out.append({"version": n, "path": path, "at": r.get("at"), "rev": r.get("rev"), "lanes": r.get("lanes"),
                    "exists": bool(path) and Path(path).is_file()})
    return out


def next_version(project: Project) -> int:
    """El número del próximo borrador: las versiones anotadas más uno."""
    return len(versions(project)) + 1


def lanes(project: Project, n: int) -> dict:
    """Las franjas de la versión `n`, de la línea de tiempo guardada que usa el render (no de `board()`: sin rehacerla,
    sin avisos y sin borrar miniaturas): {duration, shots: [{n, t_in, t_out, thumb}], song}. `song` es la de
    `board._song`, tal cual, o None si la canción no está analizada. Las miniaturas se copian a cache/drafts/v<n>."""
    from tm.board import _song, _steps, thumb
    from tm.timeline import fixed

    tl = project.timeline
    folder = config.project_dir(project.slug) / "cache" / "drafts" / f"v{n}"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir(parents=True)
    shots = []
    for k, it in enumerate(tl.items, 1):
        src = thumb(project, it)
        kept = None
        if src and Path(src).is_file():
            dst = folder / f"{k:03d}{Path(src).suffix.lower() or '.jpg'}"
            shutil.copyfile(src, dst)
            kept = str(dst)
        shots.append({"n": k, "t_in": it.t_in, "t_out": it.t_out, "thumb": kept})
    music = next((m for m in project.music if m.id == tl.music_id), None)
    song = None
    if music and music.analysis:
        try:
            bpb = _steps(project)[1] if fixed(project) else None
        except ValueError:  # sin canción elegida y analizada: el compás sale de los tiempos, como en uno de antes
            bpb = None
        song = _song(project, tl, bpb)
    return {"duration": tl.duration, "shots": shots, "song": song}


# Comentarios: [{id, version, t, text, by, at, sent, reply, resolved_in}] y, al enviarlo, `sent_in`. `by`: "albert"
# (desde la app) o "claude" (una nota suya, ya «enviada»); `t`: segundo del vídeo redondeado a 0,1, o None si no va a
# un instante; `sent_in`: la versión que era la última cuando se envió (uno que quedó sin enviar en una versión
# anterior va con la petición de la siguiente).
def _text(words: list[str]) -> str:
    text = " ".join(" ".join(words or []).split())
    if not text:
        raise Refused("El comentario está vacío.")
    return text


def _instant(t: float | None) -> float | None:
    if t is None:
        return None
    if not math.isfinite(t) or t < 0:
        raise Refused("El instante tiene que ser un número de segundos desde 0.")
    return round(t, 1)


def _version(project: Project, n: int) -> int:
    if n not in [v["version"] for v in versions(project)]:
        raise Refused(f"No hay versión {n} del borrador.")
    return n


def _resolved_in(project: Project, comment: dict, n: int | None) -> int | None:
    """La versión que resuelve el comentario: posterior a la suya y, como mucho, la siguiente a la última (aún puede no
    existir: Claude la va a renderizar)."""
    if n is None:
        return None
    top = next_version(project)
    if not comment["version"] < n <= top:
        raise Refused(f"La versión {n} no puede resolver un comentario de la {comment['version']}: tiene que ser "
                      f"posterior, como mucho la {top}.")
    return n


def _new(project: Project, version: int, t: float | None, words: list[str], by: str) -> dict:
    c = {"id": max((c.get("id", 0) for c in project.comments), default=0) + 1, "version": _version(project, version),
         "t": _instant(t), "text": _text(words), "by": by, "at": now_at(), "sent": by == "claude", "reply": None,
         "resolved_in": None}
    return c


def add(project: Project, version: int, t: float | None, words: list[str]) -> dict:
    """Un comentario de la persona sobre la versión `version`, sin enviar. Cambia `project`; quien llama guarda."""
    c = _new(project, version, t, words, "albert")
    project.comments = [*project.comments, c]
    return c


def note(project: Project, version: int, t: float | None, words: list[str], resolved_in: int | None) -> dict:
    """Una nota de Claude (lo que vio en `tm review` y corrigió, por ejemplo)."""
    c = _new(project, version, t, words, "claude")
    c["resolved_in"] = _resolved_in(project, c, resolved_in)
    project.comments = [*project.comments, c]
    return c


def _find(project: Project, cid: int) -> dict:
    found = next((c for c in project.comments if c.get("id") == cid), None)
    if found is None:
        raise Refused(f"No hay ningún comentario {cid}.")
    return found


def reply(project: Project, cid: int, words: list[str], resolved_in: int | None) -> dict:
    """La respuesta de Claude a un comentario; con `resolved_in`, la versión que lo resuelve."""
    c = _find(project, cid)
    text, n = _text(words), _resolved_in(project, c, resolved_in)
    c["reply"], c["resolved_in"] = text, n
    return c


def sent(project: Project, ids: list[int]) -> list[dict]:
    """Marca como enviados a Claude esos comentarios (todos o ninguno), con la versión que es la última."""
    found = [_find(project, cid) for cid in ids]
    vs = versions(project)
    for c in found:
        c["sent"] = True
        c["sent_in"] = vs[-1]["version"] if vs else c["version"]
    return found


def sent_in(c: dict) -> int | None:
    """La versión con la que se pidió el comentario: `sent_in`, o la suya en uno enviado antes de que hubiera."""
    return c.get("sent_in", c.get("version"))


def waiting(project: Project) -> bool:
    """La persona espera a Claude: hay comentarios suyos enviados con la versión actual (la última; no hay otra
    posterior), salvo que todos estén contestados sin `resolved_in` (Claude no los aplica y no va a haber versión
    nueva)."""
    vs = versions(project)
    if not vs:
        return False
    current = vs[-1]["version"]
    asked = [c for c in project.comments
             if c.get("by") == "albert" and c.get("sent") and sent_in(c) == current]
    if not asked:
        return False
    return not all(c.get("reply") is not None and c.get("resolved_in") is None for c in asked)


def view(project: Project) -> dict:
    """`tm draft --json`: {versions, comments, current, approved, status, waiting}. `approved` es la hora de la
    aprobación del borrador (o None) y `status`, render-draft.json leído como en `tm render-status`, o None."""
    from tm.render import status

    vs = versions(project)
    return {"versions": vs, "comments": project.comments, "current": vs[-1]["version"] if vs else None,
            "approved": project.approved.get("draft"), "status": status(project.slug, "draft"),
            "waiting": waiting(project)}


def final_render(project: Project) -> dict | None:
    """La entrada del último render final, o None."""
    return next((r for r in reversed(project.renders) if r.get("quality") == "final"), None)


def _probe(path: str) -> dict:
    """Ancho, alto y segundos del vídeo (ffprobe); None en lo que no se pueda leer."""
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                        "stream=width,height:format=duration", "-of", "json", path], capture_output=True, text=True)
    try:
        data = json.loads(r.stdout or "{}")
    except ValueError:
        data = {}
    stream = (data.get("streams") or [{}])[0]
    try:
        seconds = round(float(data.get("format", {}).get("duration")), 3)
    except (TypeError, ValueError):
        seconds = None
    return {"width": stream.get("width"), "height": stream.get("height"), "seconds": seconds}


def final_view(project: Project) -> dict:
    """`tm final --json`: {path, exists, bytes, width, height, seconds, at, saved, status, approved_at}. Todo del último
    render final anotado (`at` tal cual, la marca de «Guardar en Fotos»); `saved` es {at: la hora de ese render,
    saved: cuándo se guardó} si ya está en Fotos; `status`, render-final.json como en `tm render-status`."""
    from tm.render import status

    r = final_render(project)
    path = r.get("path") if r else None
    at = r.get("at") if r else None
    exists = bool(path) and Path(path).is_file()
    info = _probe(path) if exists else {"width": None, "height": None, "seconds": None}
    saved = next((s for s in project.saved_photos if at and s.get("at") == at), None)
    return {"path": path, "exists": exists, "bytes": Path(path).stat().st_size if exists else None, **info,
            "at": at, "saved": {"at": saved["at"], "saved": saved.get("saved")} if saved else None,
            "status": status(project.slug, "final"), "approved_at": project.approved.get("draft")}


def mark_saved(project: Project, at: str) -> bool:
    """Apunta que el render final de la hora `at` ya está en Fotos. Si ya estaba, no hace nada (False)."""
    r = next((x for x in project.renders if x.get("quality") == "final" and x.get("at") == at), None)
    if r is None:
        raise Refused("No hay ningún render final de esa hora.")
    if any(s.get("at") == at for s in project.saved_photos):
        return False
    project.saved_photos = [*project.saved_photos, {"at": at, "path": r.get("path"), "saved": now_at()}]
    return True
