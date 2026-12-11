"""Storyboard: el montaje «sobre el papel» antes de renderizar.

Una hoja con un fotograma por plano (del material original, sin renderizar nada) con su duración, la parte de la
música en la que cae, la transición y el acento; y una lista de problemas que se revisan antes de gastar un render.
"""
import shutil
import subprocess
from pathlib import Path

import numpy as np

from tm.settings import who
from tm import config
from tm.project import Project
from tm.sheets import contact_sheet
from tm.timeline import (FPS, _secs, _section, audio_notes, bar_shifts, bed_end, fixed, footage_s, timeline_silent,
                         xxs_issues)




def _fmt(s: float) -> str:
    return f"{s:.1f}".replace(".", ",")


def lint(project: Project, style: dict) -> list[str]:
    """Problemas del montaje que se ven sin renderizar. Lista vacía: nada que objetar."""
    tl = project.timeline
    if tl is None:
        return ["no hay línea de tiempo: ejecuta antes tm timeline"]
    assets = {a.uuid: a for a in project.assets}
    issues = []
    items = [(k, it) for k, it in enumerate(tl.items, 1) if it.uuid in assets]  # lo demás mira el material
    for k, it in items:
        a = assets[it.uuid]
        d = it.t_out - it.t_in
        mn = style["photo_min_s"] if it.kind in ("photo", "pair") else min(style["video_min_s"], a.duration or 99)
        if d < mn - 1e-6:
            issues.append(f"plano {k} ({it.uuid[:8]}, {'foto' if it.kind != 'video' else 'vídeo'}) dura {_fmt(d)} s: "
                          f"menos que el mínimo del estilo ({_fmt(mn)} s); parecerá un fogonazo")
        for u in filter(None, (it.uuid, it.pair_uuid)):
            if assets[u].status == "rejected":
                issues.append(f"plano {k} usa {u[:8]}, que está descartada ({assets[u].reason or 'sin motivo'})")
    # Lo que la persona pidió sí o sí.
    for m in project.must_haves:
        if not m.get("uuid"):
            issues.append(f"imprescindible sin localizar: «{m['text']}» (asígnale uuid y tramo con tm must)")
            continue
        w = m.get("window")
        used = any(u == m["uuid"] and (w is None or it.kind != "video" or (it.src_in < w[1] and it.src_out > w[0]))
                   for it in tl.items for u in (it.uuid, it.pair_uuid))
        if not used:
            issues.append(f"falta un imprescindible de {who()}: «{m['text']}» ({m['uuid'][:8]}"
                          + (f", {_fmt(w[0])}–{_fmt(w[1])} s)" if w else ")"))
    # Lo que dice el guion del vídeo: tramos a evitar y el momento estrella.
    for k, it in items:
        a = assets[it.uuid]
        if it.kind != "video" or not a.story:
            continue
        for b in a.story:
            if b.get("avoid") and b["start"] < it.src_out - 0.1 and b["end"] > it.src_in + 0.1:
                issues.append(f"plano {k} ({it.uuid[:8]}) pisa un tramo a evitar del guion: «{b['text']}» "
                              f"({_fmt(b['start'])}–{_fmt(b['end'])} s)")
        stars = [b for b in a.story if b.get("star")]
        same = [x for x in tl.items if x.uuid == it.uuid]  # basta con que algún plano del clip llegue a la estrella
        if stars and not any(b["start"] < x.src_out and b["end"] > x.src_in for b in stars for x in same):
            issues.append(f"plano {k} ({it.uuid[:8]}) no llega al momento estrella del guion: «{stars[0]['text']}» "
                          f"({_fmt(stars[0]['start'])}–{_fmt(stars[0]['end'])} s)")
    # Lo que no tiene la forma del montaje (en horizontal, lo vertical; en vertical, lo horizontal): un vídeo solo se
    # recorta (a 16:9 o a 9:16) y suele cortar caras; una foto sola va entera, con lo que le falta desenfocado
    # (PhotoShot «contain»): no corta nada, pero emparejada con otra como ella llena mejor la pantalla.
    tall = project.format == "vertical"
    other, shape, gaps = ("horizontal", "9:16", "arriba y abajo") if tall else ("vertical", "16:9", "los lados")
    for k, it in items:
        a = assets[it.uuid]
        if (a.width > a.height) != tall:
            continue
        if it.kind == "video":
            issues.append(f"plano {k} ({it.uuid[:8]}) es un vídeo {other} solo: se recortará a {shape} (puede cortar "
                          f"caras); mira el recorte (frame) o emparéjalo con otra {other} (pair_with)")
        elif it.kind == "photo":
            issues.append(f"plano {k} ({it.uuid[:8]}) es una foto {other} sola: va entera con {gaps} "
                          f"desenfocados; si hay otra {other} que case, emparejadas (pair_with) llenan la pantalla")
    # Rachas del mismo tipo de plano.
    if project.edit:
        kinds = [(i.shot or "").strip().lower() for i in project.edit.items]
        for k in range(2, len(kinds)):
            if kinds[k] and kinds[k] == kinds[k - 1] == kinds[k - 2]:
                issues.append(f"planos {k - 1}, {k} y {k + 1}: tres {kinds[k]} seguidos; cambia el tamaño o el ángulo")
    # El mismo momento de un clip, dos veces.
    clips = [(k, it) for k, it in enumerate(tl.items, 1) if it.kind == "video"]
    for i, (k1, a1) in enumerate(clips):
        for k2, a2 in clips[i + 1:]:
            if a1.uuid == a2.uuid and a1.src_in < a2.src_out and a2.src_in < a1.src_out:
                issues.append(f"los planos {k1} y {k2} repiten el mismo momento de {a1.uuid[:8]}")
    # Dos fotos casi iguales (mismo grupo de duplicados) en el montaje.
    seen: dict[str, tuple[int, str]] = {}
    for k, it in items:
        for u in filter(None, (it.uuid, it.pair_uuid)):
            g = assets[u].group
            if assets[u].kind != "photo" or not g:
                continue
            if g in seen and seen[g][1] != u:
                issues.append(f"los planos {seen[g][0]} y {k} usan fotos del mismo grupo ({g}): casi iguales")
            seen.setdefault(g, (k, u))
    # Duración fija: cada plano dura lo que dicen sus compases; lo que no encaje se avisa, no se mueve.
    edit = project.edit.items if project.edit else []
    if fixed(project) and [i.uuid for i in edit] == [it.uuid for it in tl.items]:
        for k, (item, it) in enumerate(zip(edit, tl.items), 1):
            d, fs = it.t_out - it.t_in, footage_s(project, item)
            if fs is not None and fs < d - 1e-3:  # solo vídeos: en fotos footage_s es None
                issues.append(f"El plano {k} dura {_secs(d)} s y el vídeo da para {_secs(fs)} s")
        h = next((k for k, i in enumerate(edit) if i.emphasis == "hero"), None)
        music = next((m for m in project.music if m.id == tl.music_id and m.analysis), None)
        if h is not None and music:
            drop = _section(music.analysis, tl.music_offset, tl.music_offset + bed_end(tl))[3]
            off = tl.items[h].t_in - drop if drop is not None else 0.0
            if abs(off) >= 1 / FPS:
                issues.append(f"El plano estrella (nº {h + 1}) empieza {_secs(abs(off))} s "
                              f"{'antes' if off < 0 else 'después'} del golpe")
        quiet = timeline_silent(project)
        for k, (item, q) in enumerate(zip(edit, quiet), 1):
            if item.bars is None and not q:
                issues.append(f"plano {k}: suena sobre música y dura {_fmt(item.seconds)} s; sobre música los planos "
                              f"cuentan compases (bars): cuenta como {_fmt(tl.items[k - 1].t_out - tl.items[k - 1].t_in)} s")
        issues += bar_shifts(project, bed_end(tl)) + xxs_issues(project)
    issues += audio_notes(project)
    return issues


LOOKALIKE_DISTANCE = 0.45  # Sant Pau: dos vuelos del mismo sitio dan 0,30; planos distintos, de 0,66 en adelante


def lookalikes(frames: list[Path | None], window: int = 2) -> list[str]:
    """Planos que se ven casi iguales a una o dos posiciones de distancia (el espectador cree que se repite). None: un
    plano sin foto (una tarjeta, un negro), que no se compara."""
    from tm.photo_analysis import feature_print

    prints = [None if f is None else feature_print(f) for f in frames]
    issues = []
    for i in range(len(prints)):
        for j in range(i + 1, min(i + 1 + window, len(prints))):
            if prints[i] is None or prints[j] is None:
                continue
            if float(np.linalg.norm(prints[i] - prints[j])) < LOOKALIKE_DISTANCE:
                issues.append(f"los planos {i + 1} y {j + 1} se ven casi iguales: separa uno o cambia el encuadre")
    return issues


# PROVISIONAL, calibrado con pocos casos de Sant Pau. Lo que molesta en la tele son los golpes (tirones, sacudidas), no los giros: un FPV que gira
# 23 °/s fluido da jolt <1, los vuelos rápidos que gustaron 6–7, la cámara en mano pegada a la cara 14.
MAX_JOLT = 10.0  # % del ancho, cambio brusco de movimiento entre muestras (percentil 95)
FAST, STILL = 30.0, 3.0  # % del ancho por segundo: cámara muy rápida / casi quieta


def _source(project: Project, uuid: str) -> Path | None:
    proxy = config.project_dir(project.slug) / "cache" / "proxy" / f"{uuid}.mp4"
    if proxy.exists():
        return proxy
    a = next(x for x in project.assets if x.uuid == uuid)
    return Path(a.original) if a.original and Path(a.original).exists() else None


def motion_issues(project: Project) -> list[str]:
    """Planos que en movimiento se ven mal aunque en foto fija no: golpes y saltos de velocidad de cámara."""
    from tm.stability import motion_profile

    tl = project.timeline
    issues, speeds = [], []
    for k, it in enumerate(tl.items, 1):
        src = _source(project, it.uuid) if it.kind == "video" else None
        if src is None:
            speeds.append(None)  # fotos (llevan su propio movimiento) o vídeo sin fuente: no se comparan
            continue
        m = motion_profile(src, it.src_in, it.src_out)
        speeds.append(m["speed"])
        if m["jolt"] > MAX_JOLT:
            issues.append(f"plano {k} ({it.uuid[:8]}) da golpes ({m['jolt']:.0f}): tirones o sacudidas que en la tele "
                          f"molestan; busca un tramo más suave")
    for k in range(1, len(speeds)):
        a, b = speeds[k - 1], speeds[k]
        if a is not None and b is not None and max(a, b) > FAST and min(a, b) < STILL:
            issues.append(f"planos {k} y {k + 1}: salto de ritmo de cámara (de {a:.0f} a {b:.0f} %/s): mira si el "
                          f"corte salta; pon entre ellos un plano de movimiento intermedio o cambia el orden")
    return issues


def story_gaps(project: Project) -> list[str]:
    """Huecos del guion del montaje: lo que hay que decidir antes de elegir planos y que el storyboard enseña."""
    e = project.edit
    gaps = []
    if not e.idea:
        gaps.append("falta la idea del montaje (idea): una línea con la emoción que deja")
    if not e.motif:
        gaps.append("falta el motivo (motif): qué se siembra al principio y dónde se recoge al final")
    if e.items and not e.items[0].act:
        gaps.append("el plano 1 no abre ninguna parte (act): reparte la historia en partes de la música")
    for k, i in enumerate(e.items, 1):
        if not i.media:  # una tarjeta o un negro: ni para qué ni tipo de plano
            continue
        if not i.why:
            gaps.append(f"plano {k} sin para qué (why)")
        if not i.shot:
            gaps.append(f"plano {k} sin tipo de plano (shot)")
    return gaps


def _frame(project: Project, it, out: Path) -> Path:
    if it.kind in ("card", "black"):  # sin material: un cuadro negro (el texto de la tarjeta va en la página)
        import cv2

        cv2.imwrite(str(out), np.zeros((480, 270, 3) if project.format == "vertical" else (270, 480, 3), np.uint8))
        return out
    a = next(x for x in project.assets if x.uuid == it.uuid)
    if it.kind != "video":
        shutil.copyfile(a.previews[0], out)  # copia propia: la misma foto puede salir en dos planos
        return out
    proxy = config.project_dir(project.slug) / "cache" / "proxy" / f"{a.uuid}.mp4"
    src = proxy if proxy.exists() else (Path(a.original) if a.original else None)
    if src is None or not src.exists():
        return Path(a.previews[0])
    t = ((it.src_in or 0) + (it.src_out or 0)) / 2
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{t:.2f}", "-i", str(src), "-frames:v", "1",
                    "-vf", "scale=480:-2", str(out)], check=True)
    return out


def storyboard(project: Project, style: dict, high=None) -> tuple[Path, list[str]]:
    """Hoja del storyboard y problemas encontrados. `high(t)` dice si un instante cae en la parte intensa."""
    tl = project.timeline
    out_dir = config.project_dir(project.slug) / "cache" / "storyboard"
    out_dir.mkdir(parents=True, exist_ok=True)
    frames, labels = [], {}
    for k, it in enumerate(tl.items, 1):
        f = _frame(project, it, out_dir / f"{k:02d}.jpg")
        frames.append(f)
        # Etiqueta en ASCII: la tipografía de las hojas no tiene acentos ni símbolos.
        zone = "" if high is None else (" | intensa" if high(it.t_in + 0.05) else " | tranquila")
        extra = "".join([f" | {it.transition_in}" if it.transition_in != "cut" else "",
                         f" | {it.accent}" if it.accent != "none" else "",
                         " | sonido" if it.natural_audio else ""])
        labels[str(f)] = f"{k}  {it.t_in:.1f}-{it.t_out:.1f}s ({it.t_out - it.t_in:.1f}){zone}{extra}"
    sheet = out_dir / "storyboard.jpg"
    contact_sheet(frames, sheet, cols=5, cell=360, label=lambda f: labels[str(f)])
    media = [f if it.kind not in ("card", "black") else None for f, it in zip(frames, tl.items)]
    return sheet, lint(project, style) + lookalikes(media) + motion_issues(project)


def _video_frames(project: Project, it, out_dir: Path, k: int) -> list[Path]:
    """Inicio, medio y final del tramo: con uno solo no se ve el movimiento (un dron que sube, se aleja…)."""
    a = next(x for x in project.assets if x.uuid == it.uuid)
    proxy = config.project_dir(project.slug) / "cache" / "proxy" / f"{a.uuid}.mp4"
    src = proxy if proxy.exists() else (Path(a.original) if a.original else None)
    if src is None or not src.exists():
        return [Path(a.previews[0])] * 3
    out = []
    for n, t in enumerate((it.src_in + 0.15, (it.src_in + it.src_out) / 2, it.src_out - 0.15)):
        f = out_dir / f"{k:02d}_{n}.jpg"
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{t:.2f}", "-i", str(src), "-frames:v", "1",
                        "-vf", "scale=480:-2", str(f)], check=True)
        out.append(f)
    return out


def _img(path: Path) -> str:
    import base64

    import cv2

    img = cv2.imread(str(path))
    if img is None:
        return '<div class="noimg"></div>'
    h, w = img.shape[:2]
    if w > 360:
        img = cv2.resize(img, (360, int(h * 360 / w)), interpolation=cv2.INTER_AREA)
    ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 80])
    return f'<img src="data:image/jpeg;base64,{base64.b64encode(buf.tobytes()).decode()}">'


def _spans(it) -> dict[str, tuple[float | None, float | None]]:
    """El tramo de clip de cada lado del plano (uno, o los dos de un par): uuid → (src_in, src_out); None en una foto."""
    out = {it.uuid: (it.src_in, it.src_out)}
    if it.pair_uuid:
        out[it.pair_uuid] = (getattr(it, "pair_src_in", None), getattr(it, "pair_src_out", None))
    return out


def _what(a, span: tuple[float | None, float | None]) -> list[str]:
    if a.kind == "photo":
        return [a.description or "(foto sin describir)"]
    start, end = span
    if start is None or end is None:
        return ["(vídeo sin guion en este tramo)"]
    lines = []
    for b in a.story:
        if b["start"] < end and b["end"] > start:
            mark = "★ " if b.get("star") else ("⚠ " if b.get("avoid") else "")
            lines.append(f"{mark}{b['text']} ({_fmt(b['start'])}–{_fmt(b['end'])} s)")
    return lines or ["(vídeo sin guion en este tramo)"]


PAGE_CSS = """body{background:#111;color:#eee;font:15px/1.45 -apple-system,system-ui,sans-serif;margin:0;padding:24px;max-width:1180px}
h1{font-size:22px;margin:0 0 4px}.meta{color:#aaa;margin-bottom:6px}.idea{font-size:17px;margin:10px 0 18px}
.warn{color:#ffb454}.act{border-top:1px solid #444;margin:26px 0 10px;padding-top:10px;font-weight:600;
font-size:17px;color:#9fd3ff}.shot{display:grid;grid-template-columns:minmax(0,560px) 1fr;gap:16px;
margin:12px 0;padding:10px;background:#1b1b1b;border-radius:8px}.imgs{display:flex;gap:4px}
.imgs img{width:100%;min-width:0;flex:1;object-fit:contain;background:#000;border-radius:4px;max-height:220px}
.n{font-weight:600}.tag{display:inline-block;background:#2c2c2c;border-radius:4px;padding:0 6px;margin:0 4px 4px 0;
font-size:13px}.lbl{color:#888}ul{margin:4px 0 6px 18px;padding:0}
@media(max-width:760px){.shot{grid-template-columns:1fr}}"""


def storyboard_page(project: Project, style: dict, high=None, beat: float | None = None,
                    issues: list[str] | None = None) -> Path:
    """El storyboard para leer: por plano, fotogramas, tiempo, parte de la canción, qué se ve y para qué está."""
    import html
    import re

    tl, edit = project.timeline, project.edit
    assets = {a.uuid: a for a in project.assets}
    out_dir = config.project_dir(project.slug) / "cache" / "storyboard"
    out_dir.mkdir(parents=True, exist_ok=True)
    issues = lint(project, style) if issues is None else issues
    per_shot: dict[int, list[str]] = {}
    for i in issues:
        for n in re.findall(r"\b(\d+)\b", i.split(":")[0].split("(")[0]):
            per_shot.setdefault(int(n), []).append(i)
    music = next((m for m in project.music if m.status == "chosen"), None)
    e = html.escape
    parts = [f"<!DOCTYPE html><html lang='es'><head><meta charset='utf-8'><meta name='viewport' "
             f"content='width=device-width,initial-scale=1'><title>Storyboard · {e(edit.title or project.slug)}</title>"
             f"<style>{PAGE_CSS}</style></head><body>",
             f"<h1>{e(edit.title or project.slug)}</h1><div class='meta'>{_fmt(tl.duration)} s · "
             f"{e(music.title if music else 'sin música')} · estilo {e(edit.style)} · {len(tl.items)} planos</div>"]
    if edit.idea:
        parts.append(f"<div class='idea'>{e(edit.idea)}</div>")
    if edit.motif:
        parts.append(f"<div><span class='lbl'>Motivo:</span> {e(edit.motif)}</div>")
    parts.append(f"<div class='warn'>{len(issues)} avisos</div>" if issues else "<div class='lbl'>Sin avisos</div>")
    for k, it in enumerate(tl.items, 1):
        spec = edit.items[k - 1] if k - 1 < len(edit.items) else None
        if spec is not None and spec.act:
            parts.append(f"<div class='act'>{e(spec.act)}</div>")
        uuids = [u for u in (it.uuid, it.pair_uuid) if u]
        if it.kind == "video":
            imgs = _video_frames(project, it, out_dir, k)
        else:
            imgs = [Path(assets[u].previews[0]) for u in uuids]
        d = it.t_out - it.t_in
        tags = [f"{_fmt(it.t_in)}–{_fmt(it.t_out)} s", f"{_fmt(d)} s"]
        if spec is not None and spec.shot:
            tags.append(spec.shot)
        titles = tl.titles or ([{"text": edit.title, "t_in": 0.0}] if edit.title and edit.opening == "title" else [])
        tags += [f"título: {x['text']}" for x in titles if it.t_in <= x["t_in"] < it.t_out]
        if beat:
            tags.append(f"{round(d / beat)} tiempos")
        if high is not None:
            tags.append("parte intensa" if high(it.t_in + 0.05) else "parte tranquila")
        if getattr(it, "card", None):
            tags.append(f"tarjeta: «{it.card['text']}»")
        elif it.kind == "black":
            tags.append("negro")
        if getattr(it, "silent", False):
            tags.append("en silencio")
        tags += [x for x in (it.transition_in if it.transition_in != "cut" else "",
                             it.accent if it.accent != "none" else "",
                             "sonido real" if it.natural_audio else "") if x]
        spans = _spans(it)
        what = [line for u in uuids for line in _what(assets[u], spans[u])]
        src = "".join(f" · {u[:8]}" + (f" {_fmt(a)}–{_fmt(b)} s" if u in assets and assets[u].kind == "video" and a is not None and
                                       b is not None else "") for u, (a, b) in spans.items())
        parts.append(
            "<div class='shot'><div class='imgs'>" + "".join(_img(f) for f in imgs) + "</div><div>"
            f"<div><span class='n'>{k}</span> <span class='lbl'>{e(src)}</span></div>"
            + "".join(f"<span class='tag'>{e(t)}</span>" for t in tags)
            + "<div class='lbl'>Se ve</div><ul>" + "".join(f"<li>{e(w)}</li>" for w in what) + "</ul>"
            + (f"<div><span class='lbl'>Para qué:</span> {e(spec.why)}</div>" if spec is not None and spec.why else "")
            + "".join(f"<div class='warn'>⚠ {e(w)}</div>" for w in per_shot.get(k, []))
            + "</div></div>")
    parts.append("</body></html>")
    page = out_dir / "storyboard.html"
    page.write_text("".join(parts))
    return page


def cut_sheet(project: Project, video: Path) -> tuple[Path, int]:
    """Cada corte del vídeo renderizado visto desde los dos lados (−0,5 s, −0,1 s | +0,1 s, +0,5 s), una fila por
    corte: así se ve si salta (posición del sujeto, dirección, velocidad, luz) sin depender de un fotograma suelto."""
    from tm.render import current_timeline

    tl = current_timeline(project)  # la del render (en duración fija, rehecha), no la guardada
    out_dir = config.project_dir(project.slug) / "cache" / "review"
    out_dir.mkdir(parents=True, exist_ok=True)
    frames = []
    cuts = [it.t_in for it in tl.items[1:]]
    for k, t in enumerate(cuts, 1):
        for d in (-0.5, -0.1, 0.1, 0.5):
            f = out_dir / f"c{k:02d}_{d:+.1f}.jpg"
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{max(0.0, t + d):.2f}", "-i", str(video),
                            "-frames:v", "1", "-vf", "scale=480:-2", str(f)], check=True)
            frames.append(f)
    sheet = out_dir / "cortes.jpg"
    contact_sheet(frames, sheet, cols=4, cell=320,
                  label=lambda f: f"corte {int(f.stem[1:3])} ({int(f.stem[1:3])}>{int(f.stem[1:3]) + 1}) {f.stem[4:]}s")
    return sheet, len(cuts)
