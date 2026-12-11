"""Otros audios del montaje (`tm audio`): un tema que sustituye a la canción desde un plano hasta el final («replace»,
p. ej. un final con otro tema) o una capa encima («over», p. ej. un efecto). Cómo suenan: `tm.timeline._walk`/`_mix`.

Las órdenes cambian el proyecto bajo su cerrojo, como `tm shot`: suben `edit_rev` (el borrador de antes ya no es el
del montaje de ahora) y reescriben montaje.json. Lo que no se puede hacer sale con Refused y una frase."""
import numpy as np

from tm import timeline
from tm.errors import Refused
from tm.music import best_window
from tm.project import AudioTrack, MusicAnalysis, Project

CLOSING_BARS = 8  # un final con otro tema: unos 8 compases
SHORT_S = 20.0  # un efecto de menos de esto va entero
MODES = {"replace": "sustituye a la canción", "over": "encima de la canción"}
TRANSITIONS = {"cut": "corte", "crossfade": "fundido"}


def _bar(a: MusicAnalysis) -> float:
    if len(a.downbeats) > 2:
        return float(np.median(np.diff(a.downbeats)))
    return 4 * float(np.median(np.diff(a.beats))) if len(a.beats) > 2 else 2.0


def default_window(a: MusicAnalysis, mode: str) -> tuple[float, float]:
    """El tramo de un audio sin `--window`. Un efecto corto («over», menos de 20 s): entero. Si no, unos 8 compases que
    acaban en el final de su canción (un final suena a final: es su propio cierre) desde el compás que toca; si la
    canción es demasiado corta para eso, el mejor tramo de 8 compases que acaba en un final de sección o de frase
    (`best_window`)."""
    if mode == "over" and a.duration <= SHORT_S:
        return 0.0, round(a.duration, 3)
    bar = _bar(a)
    want = a.duration - CLOSING_BARS * bar
    downs = [d for d in a.downbeats if d >= 0]
    if downs and want >= -bar / 2:
        start = min(downs, key=lambda d: abs(d - want))
        if a.duration - start >= (CLOSING_BARS - 1) * bar:
            return round(start, 3), round(a.duration, 3)
    w = best_window(a, CLOSING_BARS * bar, tolerance_s=bar)
    return w if w else (0.0, round(min(a.duration, CLOSING_BARS * bar), 3))


def parse_at(text: str) -> dict:
    """«31» (al empezar el plano 31) o «31:2» (dos compases después; solo «over»)."""
    shot, _, bar = text.partition(":")
    try:
        out = {"shot": int(shot)}
        if bar:
            out["bar"] = int(bar)
    except ValueError:
        raise Refused(f"«{text}» no es un plano: --at N, o N:C para C compases después de empezar el plano N.") from None
    if out["shot"] < 1 or out.get("bar", 0) < 0:
        raise Refused(f"«{text}» no es un plano: los planos se cuentan desde 1 y los compases desde 0.")
    return out


def _where(t: AudioTrack) -> str:
    bar = t.at.get("bar") or 0
    return f"desde el plano {t.at['shot']}" + (f" y {bar} {'compás' if bar == 1 else 'compases'}" if bar else "")


def describe(project: Project, k: int) -> str:
    """«audio 1: «Avengers» sustituye a la canción desde el plano 31, con corte (tramo 120,5–141,8 s)»."""
    t = project.audio[k]
    m = next((x for x in project.music if x.id == t.id), None)
    w = "–".join(timeline._secs(x) for x in t.window)
    fade = f" de {t.fade_bars:g} {'compás' if t.fade_bars == 1 else 'compases'}" if t.fade_bars is not None else ""
    return (f"audio {k + 1}: «{m.title if m else t.id}» {MODES[t.mode]} {_where(t)}, con {TRANSITIONS[t.transition]}"
            f"{fade} (tramo {w} s)" + (f", {t.gain:+g} dB" if t.gain else ""))


def _check(project: Project, k: int) -> None:
    """Refused si el audio `k` (desde 0) no puede sonar así."""
    t = project.audio[k]
    if t.fade_bars is not None:
        if not 0.25 <= t.fade_bars <= 16:
            raise Refused("El fundido va en compases de la canción que sale: entre 0,25 y 16.")
        if t.mode != "replace":
            raise Refused("Un fundido más largo es para un tema que sustituye a la canción («replace»), no para uno "
                          "encima.")
        if t.transition != "crossfade":
            raise Refused("Con corte no hay fundido que alargar: pon también --transition crossfade.")
    chosen = next((m for m in project.music if m.status == "chosen"), None)
    if chosen is None or chosen.analysis is None:
        raise Refused("Todavía no hay canción elegida: los otros audios van con ella.")
    if t.id == chosen.id:
        raise Refused(f"«{chosen.title}» es la canción del montaje: elige otra.")
    m = next((x for x in project.music if x.id == t.id), None)
    if m is None:
        raise Refused(f"«{t.id}» no está entre las canciones del proyecto: añádela antes con tm music add.")
    if m.analysis is None or not m.path:
        raise Refused(f"«{m.title}» no está descargada y analizada: vuelve a añadirla con tm music add.")
    if not project.edit or not project.edit.items:
        raise Refused("Todavía no hay montaje: los otros audios se colocan sobre sus planos.")
    if not timeline.fixed(project):
        raise Refused(f"El montaje no está en Corto/Normal/Largo: antes, tm board {project.slug} normalize.")
    n = len(project.edit.items)
    if not 1 <= t.at["shot"] <= n:
        raise Refused(f"No hay plano {t.at['shot']}: el montaje tiene {n}.")
    a, b = t.window
    if not 0 <= a < b <= m.analysis.duration + 0.05:
        raise Refused(f"El tramo {timeline._secs(a)}–{timeline._secs(b)} s no está en «{m.title}», que dura "
                      f"{timeline._secs(m.analysis.duration)} s.")
    if t.mode == "replace" and t.at.get("bar"):
        raise Refused("Un audio que sustituye a la canción entra al empezar un plano: sin compases después.")
    if t.mode == "replace" and t.at["shot"] == 1:
        raise Refused(_whole_montage(m.title))
    if t.mode == "replace":  # los planos de encima cuentan sus golpes: al menos un compás de ellos en el tramo, en la
        # rejilla de `tm timeline` (empieza en un compás: si el tramo empieza a media cola, en el de después)
        s0, grid, bpb, _ = timeline._fixed_grid(m.analysis, a)
        last = max(m.analysis.beats, default=0.0)  # los de la cola (hasta su final natural) no son golpes
        if sum(s0 + g <= min(b, last) + 0.05 for g in grid[1:]) < bpb:
            raise Refused(f"El tramo de «{m.title}» empieza en el {timeline._secs(a)} s, en la cola sin golpes (los "
                          f"últimos, hacia el {timeline._secs(last)} s): los planos de encima no tendrían compases. "
                          f"Empiézalo antes.")
    W = timeline._walk(project, [i.bars for i in project.edit.items], overflow=True)
    if t.at.get("bar"):
        shot = t.at["shot"] - 1
        bars = W["beats"][shot] // W["runs"][W["run_of"][W["starts"][shot]]].bpb
        if t.at["bar"] >= bars:
            long = "medio compás" if bars == 0 else f"{bars} {'compás' if bars == 1 else 'compases'}"
            raise Refused(f"El plano {t.at['shot']} dura {long}: el audio tiene que empezar dentro de él"
                          + (" (sin compases después)." if bars == 0 else "."))
    timeline._mix(project, W)
    mine = [p for p in W["problems"] if p.startswith(f"el audio {k + 1} ")]
    if mine:
        raise Refused(mine[0][:1].upper() + mine[0][1:] + ".")


def theme_at(project: Project, n: int) -> str | None:
    """El título del «replace» que suena bajo el plano `n` (desde 1), o None si suena la canción del montaje."""
    heads = sorted((t.at["shot"], m.title) for _, t, m in timeline._sources(project)[0] if t.mode == "replace")
    return next((title for shot, title in reversed(heads) if shot <= n), None)


def xxs_refusal(n: int, title: str) -> str:
    return (f"El plano {n} suena sobre «{title}», que sustituye a la canción: Muy muy corto es medio compás de la "
            f"canción del montaje, y ahí no hay. Dale otro largo o déjalo antes del tema.")


def _whole_montage(title: str) -> str:
    return (f"Desde el plano 1, «{title}» sonaría en todo el montaje: si es la que quieres, elígela como canción del "
            f"montaje (tm music choose).")


def default_transition(mode: str) -> str:
    """Albert: un tema que sustituye a la canción entra con fundido, salvo que arranque con un golpe; un efecto encima
    (un golpe, una ráfaga corta), con corte, para que su ataque no llegue tarde."""
    return "cut" if mode == "over" else "crossfade"


def add(project: Project, mid: str, at: dict, window: tuple[float, float] | None, mode: str, transition: str,
        gain: float = 0.0, fade_bars: float | None = None) -> int:
    """Añade un audio y devuelve su índice (desde 0). Cambia `project`; quien llama guarda."""
    m = next((x for x in project.music if x.id == mid), None)
    if m is None:
        raise Refused(f"«{mid}» no está entre las canciones del proyecto: añádela antes con tm music add.")
    if window is None and m.analysis is not None:
        window = default_window(m.analysis, mode)
    project.audio.append(AudioTrack(id=mid, window=window or (0.0, 0.0), at=at, mode=mode, transition=transition,
                                    gain=gain, fade_bars=fade_bars))
    try:
        _check(project, len(project.audio) - 1)
    except Refused:
        project.audio.pop()
        raise
    return len(project.audio) - 1


def change(project: Project, k: int, **fields) -> None:
    """Cambia campos del audio `k` (desde 0): at, window, mode, transition, gain, fade_bars. Todo o nada."""
    if not 0 <= k < len(project.audio):
        raise Refused(f"No hay audio {k + 1}: hay {len(project.audio)}.")
    old = project.audio[k]
    update = {key: v for key, v in fields.items() if v is not None}
    if update.get("mode") == "replace" and "at" not in update and old.at.get("bar"):
        update["at"] = {"shot": old.at["shot"]}  # al pasar a «replace», entra al empezar su plano
    project.audio[k] = old.model_copy(update=update)
    try:
        _check(project, k)
    except Refused:
        project.audio[k] = old
        raise


def remove(project: Project, k: int) -> AudioTrack:
    if not 0 <= k < len(project.audio):
        raise Refused(f"No hay audio {k + 1}: hay {len(project.audio)}.")
    return project.audio.pop(k)


def _boundary(old: list, at: int, new: list, key) -> int:
    """Dónde cae en `new` la frontera que en `old` estaba antes del plano `at` (desde 1): un audio se queda en su sitio
    de la historia, no pegado al plano que lo empezaba. Es el plano que queda justo después de los que estaban antes:
    el hueco de `new` que deja delante más planos de los de antes y detrás más de los de después. Si empatan varios
    huecos (un plano nuevo justo en la frontera), la cabeza de una parte, o si no el primero. `key` dice qué es el
    mismo plano."""
    before = {key(x) for x in old[:at - 1]}
    after = {key(x) for x in old[at - 1:]}
    keys = [key(x) for x in new]
    pre = [0]
    for k in keys:
        pre.append(pre[-1] + (k in before))
    post = [0] * (len(keys) + 1)
    for j in range(len(keys) - 1, -1, -1):
        post[j] = post[j + 1] + (keys[j] in after)
    score = [pre[j] + post[j] for j in range(len(keys))]
    tied = [j for j, s in enumerate(score) if s == max(score)]
    return next((j for j in tied if new[j].act), tied[0]) + 1


def _part_head(acts: list, at: int, new: list) -> int | None:
    """Si el audio empezaba en la cabeza de una parte, el plano (desde 1) que abre esa parte en `new`: el audio es de
    su parte, la abra el plano que la abra. None si no empezaba en una cabeza o la parte ya no está. `acts`, las
    cabeceras de antes."""
    act = acts[at - 1]
    return next((j + 1 for j, x in enumerate(new) if x.act == act), None) if act else None


def reanchor(project: Project, old: list, key=id, acts: list | None = None) -> list[tuple[int, int, int]]:
    """Tras cambiar la lista de planos (`old`, la de antes), cada audio sigue en su sitio de la historia: si empezaba
    en la cabeza de una parte, en la cabeza de esa parte (`_part_head`); si no, en la misma frontera (`_boundary`).
    Devuelve (índice desde 0, plano antes, plano ahora) de cada audio que cambia de número; Refused si un «replace»
    acabaría en el plano 1. Un plano de menos de un compás que queda bajo un «replace» suena un compás del tema
    (`timeline._walk`), como lo cuenta el tablero: no se rechaza. `acts`, las cabeceras de
    `old` antes del cambio (si se cambiaron en los mismos planos)."""
    new = project.edit.items if project.edit else []
    acts = acts if acts is not None else [x.act for x in old]
    moved = []
    for k, t in enumerate(project.audio):
        at = t.at.get("shot", 1)
        if not new or not 1 <= at <= len(old):
            continue
        shot = _part_head(acts, at, new) or _boundary(old, at, new, key)
        if shot != at:
            if shot == 1 and t.mode == "replace":  # como `tm audio`: no se guarda nada
                m = next((x for x in project.music if x.id == t.id), None)
                raise Refused(_whole_montage(m.title if m else t.id))
            t.at = {**t.at, "shot": shot}
            moved.append((k, at, shot))
    return moved


ENDING = ("music_out",)  # lo que acaba la canción en un plano: va con su frontera, no con el plano


def reanchor_endings(project: Project, old: list, key=id, acts: list | None = None) -> None:
    """Tras cambiar la lista de planos, el final de la canción (`music_out`) sigue en su sitio de la
    historia, como un audio (`reanchor`): la frontera de después del plano que lo llevaba (la cabeza de la parte que
    abría, o el mismo hueco) cae en `new` en un sitio, y lo lleva el plano de antes de ella. Si el plano que lo llevaba
    era el último, el último."""
    new = project.edit.items if project.edit else []
    acts = acts if acts is not None else [x.act for x in old]
    marks = [(k, {f: getattr(x, f) for f in ENDING}) for k, x in enumerate(old) if x.music_out]
    if not new or not marks:
        return
    targets = []
    for k, fields in marks:
        at = k + 2  # la frontera de antes del plano siguiente (desde 1)
        shot = len(new) + 1 if at > len(old) else _part_head(acts, at, new) or _boundary(old, at, new, key)
        targets.append((max(0, shot - 2), fields))
    for x in new:
        for f in ENDING:
            setattr(x, f, None)
    for j, fields in targets:
        for f, v in fields.items():
            setattr(new[j], f, v)


def same_shot(item) -> tuple:
    """El mismo plano en dos montajes distintos (`tm edit`): lo que se ve, la foto o el vídeo y su pareja."""
    return item.uuid, item.pair_with


def lost(project: Project, old: list, new: list) -> list[str]:
    """Los audios que `tm edit` no sabría dónde poner: ni su parte (si empiezan en su cabeza), ni el plano donde
    empiezan ni el de antes están en `new`."""
    keys = {same_shot(x) for x in new}
    out = []
    for k, t in enumerate(project.audio):
        at = t.at.get("shot", 1)
        if not 2 <= at <= len(old) or _part_head([x.act for x in old], at, new):
            continue
        if same_shot(old[at - 2]) not in keys and same_shot(old[at - 1]) not in keys:
            m = next((x for x in project.music if x.id == t.id), None)
            out.append(f"No sé dónde va el audio {k + 1} («{m.title if m else t.id}»): ya no están ni el plano donde "
                       f"empezaba ({old[at - 1].uuid[:8]}) ni el de antes ({old[at - 2].uuid[:8]}). Quítalo con "
                       f"tm audio rm {project.slug} {k + 1}, guarda el montaje y vuelve a ponerlo con tm audio add.")
    return out


def expect(project: Project, action: str, arg: str, at: str | None, key: str) -> None:
    """Como `tm shot --expect`: la app dice qué ve. Al añadir, el plano en `--at` (`tm.board.shot_key`); al cambiar o
    quitar el audio n, su canción. Si Claude ha cambiado algo entretanto, Refused y no se toca nada."""
    from tm.board import shot_key

    if action == "add":
        items = project.edit.items if project.edit else []
        n = parse_at(at)["shot"] if at else 0
        if not 1 <= n <= len(items) or shot_key(items[n - 1]) != key:
            raise Refused("El storyboard ha cambiado: vuelve a mirarlo.")
        return
    try:
        k = int(arg) - 1
    except ValueError:
        return
    if not 0 <= k < len(project.audio) or project.audio[k].id != key:
        raise Refused("Los otros audios han cambiado: vuelve a mirarlos.")


def view(project: Project) -> dict:
    """Los otros audios para la app y para Claude: cada uno con su canción, dónde empieza y acaba en el montaje
    (`span`, s; None si no suena) y por qué no suena (`problem`); `songs`, las canciones que se pueden añadir (las
    propuestas analizadas que no son la elegida); `shots` y `parts` (título y primer plano), para elegir dónde."""
    music = {m.id: m for m in project.music}
    spans, problems = {}, []
    try:
        if project.edit and project.edit.items and timeline.fixed(project) and project.audio:
            W = timeline._walk(project, [i.bars for i in project.edit.items], overflow=True)
            mix = timeline._mix(project, W)
            spans = {p["track"]: p["span"] for p in mix["pieces"] if p["track"] is not None}
            problems = W["problems"]
        else:
            problems = timeline._sources(project)[1]
    except ValueError as e:
        problems = [str(e)]
    items = []
    for k, t in enumerate(project.audio):
        m = music.get(t.id)
        why = next((p for p in problems if p.startswith(f"el audio {k + 1} ")), None)
        items.append({"n": k + 1, "id": t.id, "title": m.title if m else t.id, "window": list(t.window),
                      "at": t.at, "mode": t.mode, "transition": t.transition, "gain": t.gain, "fade_bars": t.fade_bars,
                      "span": spans.get(k), "problem": why or (None if k in spans else (problems[0] if problems
                                                                                       else None))})
    chosen = next((m.id for m in project.music if m.status == "chosen"), None)
    songs = [{"id": m.id, "title": m.title, "duration": m.analysis.duration}
             for m in project.music if m.analysis and m.path and m.id != chosen]
    edit = project.edit
    parts = [{"title": i.act, "first": n} for n, i in enumerate(edit.items, 1) if i.act] if edit else []
    from tm.board import shot_key

    return {"items": items, "songs": songs, "shots": len(edit.items) if edit else 0, "parts": parts,
            "keys": [shot_key(i) for i in edit.items] if edit else [],
            "fixed": bool(edit and edit.items and timeline.fixed(project))}
