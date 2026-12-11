"""Línea de tiempo: el director decide QUÉ entra y en qué orden (EditSpec); aquí se decide CUÁNDO, con el ritmo.

Reglas (ver skill/obomontajes/references/editing-rules.md):
- cada plano dura un número entero de tiempos (1, 2, 4, 8...): el corte nunca deriva dentro del compás;
- en las partes tranquilas los planos son largos y cortan en compás; en las intensas, más cortos;
- el plano "hero" arranca donde empieza la parte intensa (el "drop"), con acento;
- los acentos van a los golpes con mayor subida de energía, no a ciegas;
- el vocabulario de transiciones lo pone el estilo; el último plano acaba con el tramo de música.
"""
import numpy as np

from tm.music import best_window, natural_end
from tm.project import Asset, EditItem, Project, Timeline, TimelineItem

FPS = 30
SNAP = 0.26  # tolerancia para considerar que un corte coincide con un cambio de sección
FALLBACK_BEATS = (1, 2, 4, 8, 12, 16)
DEFAULT_CUT_BEATS = {"calm": [4, 8], "high": [2, 4]}
SHOT_BARS = (1, 2, 3)  # Corto, Normal, Largo, en unidades (ver `unit`): lo que el montaje elige y baja solo
VERY_SHORT = 0.5  # Muy corto: medio Corto. Solo lo elige la persona, y solo si Corto son dos compases (`unit` 2)
STEPS = (VERY_SHORT, *SHOT_BARS)  # los pasos con nombre: Muy corto, Corto, Normal, Largo
XXS_FAST = 0.25  # Muy muy corto (medio compás) cuando Corto son dos compases; si es uno, es 0,5 (ver `half_bar`)
XXS_MIN_S = 0.8  # medio compás más corto que esto no se lee en una tele: no hay Muy muy corto
CARD_FADE_S = 0.5  # una tarjeta aparece y se va en medio segundo (`fade_in`, `fade_out`)
MIN_SLOWDOWN = 0.8  # un vídeo que no llena su plano se frena hasta 0,8 × su velocidad; después, imagen quieta


def _min_slowdown(asset: Asset) -> float:
    """Cuánto se puede frenar un clip: 0,8, o más si tiene fotogramas de sobra (uno de 60 fps en un montaje de 30 se
    ve fotograma a fotograma a ×0,5, sin saltos). Sin `fps` en el asset (analizado antes de guardarlos), 0,8."""
    return min(MIN_SLOWDOWN, FPS / asset.fps) if asset.fps else MIN_SLOWDOWN


def _secs(x: float) -> str:
    """Segundos a la española, sin «,0» si son enteros: 6 → «6», 3.2 → «3,2»."""
    return f"{x:.1f}".replace(".", ",").removesuffix(",0")


def is_step(bars: float | None) -> bool:
    """Un largo válido en un montaje de pasos: un múltiplo de medio paso, o 0,25. Los nombres son 0,25 o 0,5 (Muy muy
    corto: medio compás, ver `half_bar`), 0,5 (Muy corto), 1, 2 y 3 (Corto, Normal, Largo); el resto es «Otro» de
    la persona, un número entero de compases (`bars × unit`)."""
    return bars is not None and bars > 0 and (float(bars * 2).is_integer() or bars == XXS_FAST)


def fixed(project: Project) -> bool:
    """Montaje de duración fija: marcado como de pasos (`lengths == "steps"`) y con todos los planos en pasos (`bars` en
    unidades, ver `unit` e `is_step`: Corto, Normal, Largo, Muy corto o un número entero de compases). Sin la marca,
    `bars` son compases reales de un montaje de antes."""
    if not project.edit or project.edit.lengths != "steps":
        return False
    # en silencio (o una tarjeta) un plano dura `seconds`, no pasos
    return bool(project.edit.items) and all(is_step(i.bars) or (i.seconds or 0) > 0 for i in project.edit.items)


def sides(item: EditItem) -> list[EditItem]:
    """Los lados de un plano, cada uno como un plano suelto: él mismo, o los dos de un par (el derecho con sus `pair_*`,
    sin rampa). El sonido (`natural_audio`), solo en el lado que suena."""
    if not item.pair_with:
        return [item]
    left = item.model_copy(update={"pair_with": None, "ramp": None,
                                   "natural_audio": 0.0 if item.pair_sound else item.natural_audio})
    right = item.model_copy(update={"uuid": item.pair_with, "pair_with": None, "window": item.pair_window,
                                    "speed": item.pair_speed, "ramp": None, "frame": item.pair_frame,
                                    "natural_audio": item.natural_audio if item.pair_sound else 0.0})
    return [left, right]


def footage_s(project: Project, item: EditItem) -> float | None:
    """Segundos en pantalla que da el tramo del vídeo (su window, o el clip entero) a su velocidad; None en fotos. Un
    par, lo que da su vídeo que más da (el otro lado, si no llena, se queda quieto en su último fotograma)."""
    from tm.speed import screen_seconds

    if item.pair_with:
        got = [f for s in sides(item) if (f := footage_s(project, s)) is not None]
        return max(got) if got else None

    asset = next((a for a in project.assets if a.uuid == item.uuid), None) if item.media else None
    if asset is None or asset.kind != "video":
        return None
    src_in, src_out = item.window if item.window else (0.0, asset.duration)
    if fixed(project):  # lo que da con todo el material limpio de alrededor (`_material`)
        src_in, src_out = _material(item, asset, None)
    if src_out is None:
        return None
    return max(0.0, screen_seconds(src_in, src_out, item.speed, item.ramp))


GAP_S = 0.5  # huecos sin describir más cortos que esto entre dos tramos limpios del guion no los separan
EPS = 1e-3  # tolerancia al decir si un punto está dentro de un tramo


def _clean(asset: Asset) -> list[tuple[float, float]]:
    """Tramos del clip por los que se puede ampliar un plano: los del guion (`story`) que no son `avoid`, juntando los
    que se tocan o quedan a menos de GAP_S, y quitando después todos los `avoid` (ningún hueco puentea uno). Sin
    guion, el clip entero."""
    if not asset.story:
        return [(0.0, asset.duration)] if asset.duration else []
    spans = sorted((float(b["start"]), float(b["end"])) for b in asset.story if not b.get("avoid"))
    merged: list[tuple[float, float]] = []
    for a, b in spans:
        if merged and a <= merged[-1][1] + GAP_S:
            merged[-1] = (merged[-1][0], max(merged[-1][1], b))
        else:
            merged.append((a, b))
    bad = sorted((float(b["start"]), float(b["end"])) for b in asset.story if b.get("avoid"))
    out: list[tuple[float, float]] = []
    for a, b in merged:
        for x, y in bad:
            if y <= a or x >= b:
                continue
            if x > a:
                out.append((a, x))
            a = max(a, y)
            if a >= b:
                break
        if a < b:
            out.append((a, b))
    return out


def _material(item: EditItem, asset: Asset, need_s: float | None) -> tuple[float, float | None]:
    """(inicio, fin) del material del clip que puede usar un plano de vídeo que necesita `need_s` segundos en pantalla
    a su velocidad (None: todo lo que puede dar). En montajes de duración fija `window` es el núcleo: si no llena el
    plano, se amplía primero hacia delante por el material limpio (`_clean`) hasta el final del clip, después hacia
    atrás, y solo coge lo que hace falta. Nunca entra en un tramo `avoid`. Lo usan `_longest`/`max_bars` y `_fit_clip`,
    para que el límite del storyboard, la vista previa y el render coincidan. Solo después de esto se frena y se
    congela."""
    from tm.speed import screen_seconds, source_end

    c0, c1 = item.window if item.window else (0.0, asset.duration)
    if c1 is None:
        return c0, None
    speed, ramp = item.speed, item.ramp
    if need_s is not None and screen_seconds(c0, c1, speed, ramp) >= need_s - 1e-6:
        return c0, c1
    spans = _clean(asset)
    ahead = next((b for a, b in spans if a - EPS <= c1 <= b + EPS), c1)
    behind = next((a for a, b in spans if a - EPS <= c0 <= b + EPS), c0)
    hi = max(c1, min(ahead, asset.duration if asset.duration is not None else ahead))
    lo = min(c0, max(behind, 0.0))
    if need_s is not None and screen_seconds(c0, hi, speed, ramp) >= need_s:
        return c0, min(hi, source_end(c0, need_s, speed, ramp))
    if need_s is not None and screen_seconds(lo, hi, speed, ramp) > need_s:
        a, b = lo, c0  # el `src_in` más tardío que, con todo `hi`, aún llena el plano
        for _ in range(40):
            mid = (a + b) / 2
            a, b = (mid, b) if screen_seconds(mid, hi, speed, ramp) > need_s else (a, mid)
        lo = b
    return lo, hi


def _floor(item: EditItem, asset: Asset) -> float:
    """Factor de velocidad más lento al que se puede poner un clip para llenar su plano: 1 si lleva sonido real (sonaría
    a cámara lenta), si no `_min_slowdown`."""
    return 1.0 if item.natural_audio > 0 else _min_slowdown(asset)


def _slowed(speed: float, ramp: dict | None, f: float) -> tuple[float, dict | None]:
    """(velocidad, rampa) de un clip frenado a f × su velocidad."""
    return round(speed * f, 4), ({**ramp, "speed": round(ramp["speed"] * f, 4),
                                  "to": round(ramp.get("to", 1.0) * f, 4)} if ramp else None)


def _fit_clip(item: EditItem, asset: Asset, src_in: float, d: float,
              end: float | None = None) -> tuple[float, dict | None, float]:
    """(velocidad, rampa, src_out) de un vídeo que debe llenar `d` s de pantalla sin leer más allá de su material
    (su window, o el clip entero). Si no da, se frena hasta `_min_slowdown` × su velocidad (nunca si lleva sonido
    real, que sonaría a cámara lenta); lo que aún falte lo cubre el último fotograma congelado, que añade la
    preparación del render. `end`: hasta dónde llega el material (`_material`); sin él, el final de su window."""
    from tm.speed import screen_seconds, source_end

    speed, ramp = item.speed, item.ramp
    if end is None:
        end = item.window[1] if item.window else asset.duration
    src_out = source_end(src_in, d, speed, ramp)
    if end is None or src_out <= end + 1e-6:
        return speed, ramp, src_out

    def at(f: float) -> tuple[float, dict | None]:
        return _slowed(speed, ramp, f)

    floor = _floor(item, asset)
    if screen_seconds(src_in, end, *at(floor)) <= d:
        f = floor
    elif not ramp:
        f = (end - src_in) / (speed * d)
    else:  # con rampa, la duración no es proporcional a la velocidad: se busca el factor
        lo, hi = floor, 1.0
        for _ in range(40):
            mid = (lo + hi) / 2
            lo, hi = (mid, hi) if screen_seconds(src_in, end, *at(mid)) > d else (lo, mid)
        f = hi
    return *at(f), end


def _chosen_music(project: Project):
    for m in project.music:
        if m.status == "chosen" and m.analysis:
            return m
    raise ValueError("no hay ninguna canción elegida y analizada en el proyecto")


def _energy(analysis, s0: float):
    en = np.asarray(analysis.energy)
    hz = analysis.energy_hz

    def mean(t0: float, t1: float) -> float:
        i0 = min(len(en) - 1, max(0, int((s0 + t0) * hz)))
        i1 = min(len(en), max(i0 + 1, int((s0 + t1) * hz)))
        return float(en[i0:i1].mean())

    return mean


def _high_mask(analysis, s0: float, e0: float):
    en = np.asarray(analysis.energy)
    hz = analysis.energy_hz
    win = en[int(s0 * hz):max(int(s0 * hz) + 1, int(e0 * hz))]
    lo, hi = float(win.min()), float(win.max())
    thr = lo + 0.5 * (hi - lo) if hi - lo >= 0.15 else 0.6

    def high(t: float) -> bool:
        i = min(len(en) - 1, max(0, int((s0 + t) * hz)))
        return bool(en[i] >= thr)

    return high


def _limits(item: EditItem, asset: Asset, style: dict) -> tuple[float, float, float, float]:
    """(min, max, src_in, src_disponible) de un plano."""
    if asset.kind == "video":
        from tm.speed import screen_seconds

        src_in, src_out = item.window if item.window else (0.0, asset.duration or style["video_max_s"])
        avail = max(0.0, screen_seconds(src_in, src_out, item.speed, item.ramp))  # segundos en pantalla
        mn = min(style["video_min_s"], avail)
        return mn, min(style["video_max_s"], avail), src_in, avail
    return style["photo_min_s"], style["photo_max_s"], 0.0, float("inf")


def _plan_segment(g, j0, j1, items, lims, weights, bar_line, high, style, bpb, strict=True):
    """Reparte los planos en la rejilla de tiempos g[j0..j1] con programación dinámica.

    Cada plano ocupa un número entero de tiempos. Coste: alejarse de la duración ideal, salirse de los
    límites del estilo, longitudes fuera del vocabulario del estilo y cortes fuera de compás en lo tranquilo.
    Duraciones fijas (compases explícitos) y material disponible de los clips son obligatorios.
    """
    n = len(items)
    span = g[j1] - g[j0]
    ideal = [span * w / sum(weights) for w in weights]
    cut_beats = style.get("cut_beats", DEFAULT_CUT_BEATS)
    INF = float("inf")
    cost = [[INF] * (j1 + 1) for _ in range(n + 1)]
    back = [[None] * (j1 + 1) for _ in range(n + 1)]
    cost[0][j0] = 0.0
    for k in range(n):
        mn, mx, _, avail = lims[k]
        fixed = round(items[k].bars * bpb) if items[k].bars else None
        for j in range(j0, j1 + 1):
            if cost[k][j] == INF:
                continue
            preferred = cut_beats["high" if high(g[j] + 0.05) else "calm"]
            # Duraciones redondas (1, 2, 4, 8...) y, con penalización, cualquier otra: un tramo con un número impar
            # de tiempos necesita que algún plano absorba el sobrante (si no, acaba en un fogonazo de un tiempo).
            options = [fixed] if fixed else list(range(1, 17))
            # Un vídeo necesita tiempo para leerse (movimiento de cámara, gesto): mínimo de tiempos por estilo,
            # salvo que el clip no dé para tanto.
            vmin = style.get("video_min_beats", 0) if lims[k][3] != INF and not fixed else 0
            if vmin and g[min(j1, j + vmin)] - g[j] <= avail + 1e-6:
                options = [L for L in options if L >= vmin] or options
            for L in options:
                e = j + L
                if e > j1:
                    break
                d = g[e] - g[j]
                if d > avail + 1e-6:
                    break
                if strict and not fixed and d < mn - 1e-6:
                    continue  # nada de fogonazos: el mínimo del estilo es obligatorio mientras quepa
                c = (d - ideal[k]) ** 2 / max(ideal[k], 0.5)
                if not fixed:
                    c += 4 * max(0.0, mn - d) ** 2 + 4 * max(0.0, d - mx) ** 2 + (0 if L in preferred else 0.6 if L in FALLBACK_BEATS else 2.0)
                if e < j1 and not high(g[e] + 0.05) and not bar_line(e):
                    c += 1.5
                if cost[k][j] + c < cost[k + 1][e]:
                    cost[k + 1][e] = cost[k][j] + c
                    back[k + 1][e] = j
    if cost[n][j1] == INF:
        raise ValueError("los planos no encajan en el tramo de música: o sobran planos (quítalos o acorta los "
                         "compases fijos) o faltan (a algún plano le tocaría más de lo que permite su material o el "
                         "máximo del estilo: alarga su window, fíjale bars o añade planos); mira tm timeline")
    cuts, e = [], j1
    for k in range(n, 0, -1):
        e = back[k][e]
        cuts.append(e)
    return sorted(cuts)[1:]  # sin el inicio del tramo


def _title(spec, D, downs):
    if not spec.title:
        return []
    if spec.opening == "title":
        t_out = next((d for d in downs if d >= 2.9), min(3.0, D))
        return [{"text": spec.title, "sub": spec.subtitle, "t_in": 0.0, "t_out": round(min(t_out, D), 4)}]
    t_in = max([d for d in downs if d <= D - 2.9] or [max(0.0, D - 3.0)])
    return [{"text": spec.title, "sub": spec.subtitle, "t_in": round(t_in, 4), "t_out": round(D, 4)}]


def _bpb(beats: list[float], downs: list[float]) -> int:
    """Tiempos por compás (4 si no hay bastantes datos)."""
    if len(downs) > 2 and len(beats) > 2:
        return max(2, int(round(np.median(np.diff(downs)) / np.median(np.diff(beats)))))
    return 4


def _section(a, s0: float, e0: float):
    """Tiempos y compases del tramo [s0, e0] (relativos a s0), su máscara de intensidad y el golpe (el primer compás
    de la parte intensa, o None)."""
    beats = [b - s0 for b in a.beats if s0 + 1e-6 < b < e0 - 1e-6]
    downs = [b - s0 for b in a.downbeats if s0 + 1e-6 < b < e0 - 1e-6]
    high = _high_mask(a, s0, e0)
    return beats, downs, high, next((d for d in downs if high(d + 0.05)), None)


def _window(project: Project, music) -> tuple[float, float]:
    """Tramo de la canción: el elegido, el mejor para el objetivo o el principio."""
    a = music.analysis
    return music.window or best_window(a, project.target_seconds) or (0.0, min(a.duration, project.target_seconds))


RUN = 4  # tiempos regulares seguidos (±25 %) que hacen falta para fiarse del pulso
GAP = 1.5  # un intervalo de más de 1,5 tiempos es un hueco: faltan golpes
EXTRA = 0.6  # un golpe a menos de 0,6 tiempos del anterior sobra (doble detección, ráfaga a doble tempo)
VOTE = 16  # compases detectados que votan la fase del compás al principio del montaje (unos 30 s)


def _repaired(beats: list[float]) -> tuple[list[float], bool]:
    """Los tiempos de Beat This! (sin DBN) hechos un pulso regular, y si ha hecho falta tocarlos. Beat This! solo marca
    los golpes que oye: en una intro sin batería o en un parón faltan tiempos, a veces marca uno dos veces o una ráfaga
    a doble tempo, y contar de cuatro en cuatro sobre esa lista pone los cortes fuera de compás. Como el DBN de madmom
    (un pulso que cambia poco de tempo), aquí, con el tiempo mediano de la canción (una mediana local se la llevan las
    ráfagas y las intros a medio tempo):
    - un hueco se rellena con round(hueco / tiempo) tiempos repartidos por igual entre sus dos golpes;
    - un golpe demasiado cerca del anterior se quita;
    - si antes del primer tramo regular solo hay algún golpe suelto y un hueco (una intro sin batería), se quitan y el
      pulso se extiende hacia atrás desde ese tramo hasta el principio de la canción.
    Sin huecos ni golpes de más, los tiempos tal cual."""
    if len(beats) <= RUN:
        return list(beats), False
    d = np.diff(beats)
    p = float(np.median(d))
    regular = np.abs(d - p) <= 0.25 * p
    i0 = next((i for i in range(len(d) - RUN + 1) if regular[i:i + RUN].all()), 0)
    start = i0 if 0 < i0 < RUN and (d[:i0] > GAP * p).any() else 0  # menos de un compás de golpes sueltos
    b = beats[start:]
    out, changed = [b[0]], start > 0
    for k in range(1, len(b)):
        gap = b[k] - out[-1]
        if gap < EXTRA * p:
            changed = True
            continue
        n = round(gap / p)
        if gap > GAP * p and n > 1:
            out += [out[-1] + gap * m / n for m in range(1, n)]
            changed = True
        out.append(b[k])
    if start:  # la intro, al pulso medio del principio del tramo regular
        m = min(64, len(out) - 1)  # unos 30 s: el error de 20 ms de cada golpe apenas cuenta
        step = (out[m] - out[0]) / m
        out = [out[0] - step * j for j in range(int(out[0] / step + 1e-9), 0, -1)] + out
    return out, changed


def _bar_starts(beats: list[float], downbeats: list[float], s0: float) -> list[float]:
    """Inicios de compás en una rejilla de tiempos rellena: uno de cada `bpb` tiempos, en la fase (posición módulo bpb)
    de la mayoría de los VOTE compases detectados desde s0, no la de un compás suelto. Solo los primeros: en una
    canción que cambia de fase más adelante (un compás de 2/4, golpes de más), manda la del principio del montaje."""
    bpb = _bpb(beats, downbeats)
    half = float(np.median(np.diff(beats))) / 2
    arr = np.asarray(beats)
    pos = [int(np.argmin(np.abs(arr - d))) for d in [d for d in downbeats if d >= s0 - half][:VOTE]]
    if not pos:
        return []
    phase = int(np.bincount([j % bpb for j in pos]).argmax())
    return beats[phase::bpb]


def _fixed_grid(a, s0: float) -> tuple[float, list[float], int, int]:
    """Modo fijo: (inicio, rejilla, tiempos por compás, unidad). El inicio pasa a un compás para que los cortes caigan
    en compás: al más cercano si está a menos de medio tiempo, si no al siguiente. La rejilla son los tiempos de la
    canción entera desde ahí (con los huecos rellenos y los compases en su fase dominante, ver `_repaired`). La unidad
    de Corto/Normal/Largo es un compás, o dos si el compás dura menos de 2 s (como cuentan los músicos las canciones
    rápidas)."""
    all_beats, repaired = _repaired(a.beats)
    bars = _bar_starts(all_beats, a.downbeats, s0) if repaired else a.downbeats
    half = float(np.median(np.diff(all_beats))) / 2 if len(all_beats) > 1 else 0.25
    near = min(bars, key=lambda d: abs(d - s0), default=None)
    if near is not None and abs(near - s0) <= half + 1e-6:
        s0 = near
    else:
        s0 = next((d for d in bars if d >= s0 - 1e-6), s0)
    beats = [b - s0 for b in all_beats if b > s0 + 1e-6]
    bpb = _bpb(beats, [b - s0 for b in a.downbeats if b > s0 + 1e-6])
    grid = [0.0] + beats
    beat = float(np.median(np.diff(grid))) if len(grid) > 2 else 0.5
    end = a.duration - s0
    if 1e-6 < end - grid[-1] <= beat + 1e-6:  # la canción acaba un tiempo después del último golpe detectado
        grid.append(end)
    return s0, grid, bpb, 2 if bpb * beat < 2.0 - 1e-6 else 1


def _ring_end(track, a, s0: float, grid: list[float]) -> float | None:
    """El final natural de un «replace» (relativo a `s0`), o el final de su tramo si acaba antes, si su tramo pasa de su
    último golpe a propósito (como el tema de los Vengadores) y sigue sonando más de un tiempo; None si no. Solo entonces el último plano
    sobre él puede pasar del último golpe hasta ahí (`_walk`): la rejilla no tiene tiempos en la cola. La canción del
    montaje solo llega a su cola con «Hasta el final de la canción» (`_tail`)."""
    if track is None or len(grid) < 2:
        return None
    end = min(natural_end(a), track.window[1]) - s0
    if track.window[1] <= s0 + grid[-1] + 0.05 or end - grid[-1] <= _beat(grid) + 1e-6:
        return None
    return end


def _tail(a, s0: float, grid: list[float], cap: float | None = None) -> float:
    """Hasta dónde llega (s desde `s0`) un último plano «Hasta el final de la canción»: su final natural (o `cap`, el
    final del tramo de un «replace», si acaba antes) si sigue sonando más de un tiempo después de su último golpe; si
    no, su último golpe (el último punto de la rejilla)."""
    end = min(natural_end(a), a.duration if cap is None else cap) - s0
    return end if len(grid) > 1 and end - grid[-1] > _beat(grid) + 1e-6 else grid[-1]


def _step_cuts(steps, u: int, bpb: int) -> list[int]:
    cuts = [0]
    for n in steps:
        cuts.append(cuts[-1] + round(n * u * bpb))
    return cuts


def to_end(project: Project) -> bool:
    """El último plano dura «Hasta el final de la canción» (`named`, `board.set_end`): desde su corte hasta el final
    natural de lo que suena debajo, encaje o no en compases. Solo cuenta en el último."""
    return bool(project.edit and project.edit.items) and project.edit.items[-1].named == "end"


def song_left(project: Project) -> tuple[float, float, float]:
    """(inicio, final, compás en s) de la canción entera desde donde empieza el montaje: el inicio es el compás de
    `_fixed_grid` y el final, hasta donde suena: su final natural si tiene cola (más de un tiempo de sonido después de
    su último golpe), adonde llega un último plano «Hasta el final de la canción» (`_tail`); si no, el último punto de
    su rejilla (el último golpe, o el final del fichero si cae a menos de un tiempo de él)."""
    music = _chosen_music(project)
    a = music.analysis
    s0, grid, bpb, _ = _fixed_grid(a, _window(project, music)[0])
    return s0, s0 + _tail(a, s0, grid), _beat(grid) * bpb


def half_bar(project: Project) -> tuple[float, float, str | None]:
    """Muy muy corto (XXS) con la canción elegida: (sus pasos, los segundos de medio compás, por qué no se ofrece o
    None). Es medio compás: 2 tiempos en 4/4, así que corta en el tiempo 3, un golpe de la rejilla como todos. Solo si
    el compás tiene mitad (un número par de tiempos) y medio compás dura al menos XXS_MIN_S."""
    music = _chosen_music(project)
    _, grid, bpb, u = _fixed_grid(music.analysis, _window(project, music)[0])
    seconds = _beat(grid) * bpb / 2
    why = None
    if bpb % 2:
        why = f"Un compás de {bpb} tiempos no tiene mitad: no hay Muy muy corto."
    elif seconds < XXS_MIN_S - 1e-6:
        why = (f"Con esta canción medio compás dura {seconds:.2f} s".replace(".", ",")
               + ": demasiado rápido para verlo en la tele.")
    return 0.5 / u, round(seconds, 2), why


def unit(project: Project) -> int:
    """Compases por paso de Corto/Normal/Largo con la canción elegida: 1, o 2 si es rápida."""
    music = _chosen_music(project)
    return _fixed_grid(music.analysis, _window(project, music)[0])[3]


def _fixed_bounds(steps: list[int], a, s0: float, overflow: bool = False,
                  end: bool = False) -> tuple[float, int, list[float]]:
    """Modo fijo: cada plano ocupa pasos × unidad × bpb tiempos seguidos de la canción desde el compás de s0.
    (inicio, bpb, cortes relativos al inicio). Con `end` («Hasta el final de la canción»), el último plano, si empieza
    antes del último golpe, acaba en `_tail`, sin contar sus pasos. Si la canción se acaba antes, ValueError; con
    `overflow`, los tiempos que faltan siguen al paso mediano de la canción (el storyboard enseña así un montaje que se
    pasa)."""
    s0, grid, bpb, u = _fixed_grid(a, s0)
    cuts = _step_cuts(steps, u, bpb)
    if end and len(cuts) > 1 and cuts[-2] < len(grid) - 1:
        return s0, bpb, [grid[c] for c in cuts[:-1]] + [_tail(a, s0, grid)]
    extra = cuts[-1] - (len(grid) - 1)
    if extra > 0:
        if not overflow:
            raise ValueError(f"la canción se acaba a los {_secs(grid[-1])} s; sobran {extra} tiempos: acorta algún plano")
        beat = _beat(grid)
        grid = grid + [grid[-1] + beat * k for k in range(1, extra + 1)]
    return s0, bpb, [grid[c] for c in cuts]


def _beat(grid: list[float]) -> float:
    return float(np.median(np.diff(grid))) if len(grid) > 2 else 0.5


# ---- Otros audios (`project.audio`, `tm audio`) ----------------------------------------------------------------------
#
# Como una pista de música conectada de Final Cut o una segunda pista de audio de Premiere, colocada sobre la estructura
# del montaje (el principio de un plano) para que se mueva con él. «replace»: la canción deja paso al tema desde ese plano
# hasta el final (o hasta el siguiente «replace»), y los planos de encima cuentan compases en la rejilla del tema; la
# canción no vuelve (un final con otro tema, el uso que lo pide, no la necesita, y volver no tendría compás donde caer).
# «over»: una capa encima que no mueve ningún corte; la canción se agacha debajo, como bajo el sonido de un clip.
# Las uniones van en compás: corte (con 10 ms de fundido para que no chasque, como el «auto-fade» de un DAW) o fundido de
# igual potencia (el Constant Power de Premiere y el +3 dB de Final Cut, los dos por defecto) de medio compás de la
# canción que sale, centrado en el compás. Un «replace» puede pedir uno más largo (`fade_bars`, en compases de la que
# sale), como la duración por defecto que se elige en Premiere o Final Cut: ese no se acorta sin material antes.

XFADE_BARS = 0.5  # fundido: medio compás de la que sale
DECLICK = 0.01  # corte: un fundido de 10 ms centrado en el compás
NATURAL_END = 0.5  # un tramo que acaba a menos de esto del final de su canción acaba en su final: no se funde


class _Run:
    """Lo que suena debajo de los planos desde `t0` (segundos del montaje): la canción o un audio «replace», desde su
    compás `s0`, con su rejilla rellena (`_fixed_grid`)."""

    def __init__(self, music, s0: float, grid: list[float], bpb: int, u: int, t0: float, track=None, k=None):
        self.music, self.s0, self.grid, self.bpb, self.unit, self.t0 = music, s0, grid, bpb, u, t0
        self.track, self.k = track, k  # el AudioTrack y su índice en project.audio (None: la canción)
        self.ring = _ring_end(track, music.analysis, s0, grid)  # hasta dónde puede pasar el último plano
        self.end = None  # dónde acaba si lo acaba un plano con `music_out` (después, silencio)
        self.out = 0.0  # y su fundido a silencio (s)
        self.after_gap = False  # un «replace» que entra después de un silencio: en su compás, sin adelantarse

    def at(self, j: int) -> float:
        """Segundos desde el inicio del tramo hasta su tiempo `j`: más allá del último tiempo, a paso mediano."""
        g = self.grid
        return g[j] if j < len(g) else g[-1] + _beat(g) * (j - len(g) + 1)

    @property
    def bar_s(self) -> float:
        return _beat(self.grid) * self.bpb


def _sources(project: Project) -> tuple[list[tuple[int, object, object]], list[str]]:
    """Los otros audios que pueden sonar, [(índice, AudioTrack, MusicCandidate)], y por qué no suena cada uno de los
    demás. Solo en montajes por pasos; un ancla que ya no existe (se quitaron planos) se avisa, no rompe nada."""
    if not project.audio:
        return [], []
    if not fixed(project):
        return [], ["los otros audios solo suenan en montajes por pasos (Corto/Normal/Largo): de momento no suenan"]
    music = {m.id: m for m in project.music}
    main = next((m.id for m in project.music if m.status == "chosen"), None)
    n = len(project.edit.items)
    ok, why = [], []
    for k, t in enumerate(project.audio):
        m = music.get(t.id)
        shot = t.at.get("shot")
        name = f"el audio {k + 1} («{m.title if m else t.id}»)"
        if m is None or m.analysis is None:
            why.append(f"{name} no está entre las canciones analizadas del proyecto: no suena")
        elif t.id == main:
            why.append(f"{name} es la canción del montaje: no suena dos veces")
        elif not isinstance(shot, int) or not 1 <= shot <= n:
            why.append(f"{name} empieza en el plano {shot}, y el montaje tiene {n}: no suena (muévelo con tm audio)")
        elif t.mode == "replace" and len(m.analysis.beats) <= RUN:
            why.append(f"{name} no tiene compases que contar: solo puede ir encima (over)")
        else:
            ok.append((k, t, m))
    return ok, why


def _walk(project: Project, steps: list[float], overflow: bool = False, end: bool | None = None) -> dict:
    """Modo fijo con otros audios o con silencios: los planos, uno detrás de otro, sobre lo que suena debajo de cada
    uno. Cada plano cuenta sus pasos × unidad × tiempos por compás de lo que suena al empezar él; un «replace» entra al
    empezar su plano (en un compás de la canción que sale, porque todos los planos acaban en compás) y desde su compás
    más cercano a su `window[0]`. Un plano con `music_out` acaba lo que suena; desde el siguiente y hasta el próximo
    «replace» (o el final), silencio: cada plano dura sus `seconds` (o, si no los tiene, lo que duraría sobre la canción
    que acaba de sonar), y el «replace» entra justo después, en su compás. Devuelve los cortes (`bounds`), los tramos
    (`runs`), los tiempos de cada plano (`beats`; 0 en silencio), dónde empieza cada plano en tiempos (`starts`), los
    tiempos del montaje (`T`, con `run_of`: de qué tramo es cada uno), qué planos van en silencio (`silent`) y los
    silencios (`gaps`, [inicio, fin] en s), lo que se pasa cada tramo de su canción (`extra`, tiempos) y por qué no
    suena algún audio (`problems`). `steps[i]` es el largo del plano i (None: el suyo en segundos). Con `end` (sin
    decir: `to_end`), el último plano, si empieza antes del último golpe de lo que suena, dura hasta él y su cola
    (`_tail`; la de un «replace», como mucho hasta el final de su tramo)."""
    tracks, problems = _sources(project)
    music = _chosen_music(project)
    s0, grid, bpb, u = _fixed_grid(music.analysis, _window(project, music)[0])
    runs = [_Run(music, s0, grid, bpb, u, 0.0)]
    if end is None:  # «Hasta el final de la canción»: solo con los planos de ahora
        end = to_end(project) and len(steps) == len(project.edit.items)
    by_shot = {}
    for k, t, m in tracks:
        if t.mode == "replace":
            if t.at["shot"] in by_shot:
                problems.append(f"el audio {k + 1} («{m.title}») sustituye a la canción desde el mismo plano que el "
                                f"{by_shot[t.at['shot']][0] + 1}: se pisan, y no suena")
                continue
            by_shot[t.at["shot"]] = (k, t, m)
    items = project.edit.items
    T, run_of, bounds, beats, starts, extra = [0.0], [], [0.0], [], [], {}
    silent, gaps = [], []
    j, cur, quiet, before = 0, runs[0], False, 0

    def to_the_end(r) -> None:
        """El tramo acaba en este plano: si su tramo pasa a propósito del último golpe (`_Run.ring`) y el plano llega a
        ese golpe o lo pasa sin llegar más allá de su final natural (y los de antes no lo pasan), acaba en el final
        natural: los tiempos de más de este plano no se cuentan."""
        if r.ring is None or before != 0:
            return
        t = T[-1] - r.t0
        if r.grid[-1] - 1e-6 <= t <= r.ring + 1e-6:
            extra.pop(id(r), None)
            T[-1] = bounds[-1] = r.t0 + r.ring

    for i, n in enumerate(steps):
        it = items[i] if i < len(items) else None
        if i + 1 in by_shot:
            k, t, m = by_shot[i + 1]
            prev = runs[-1]
            planned = prev.track and prev.t0 + (prev.track.window[1] - prev.s0) - bounds[-1]
            if prev.track is not None and not quiet and planned > prev.bar_s / 2:
                problems.append(f"el audio {k + 1} («{m.title}») empieza en el plano {i + 1}, antes de que acabe el "
                                f"{prev.k + 1} («{prev.music.title}»): se pisan, y no suena")
            else:
                ts0, tgrid, tbpb, tu = _fixed_grid(m.analysis, t.window[0])
                cur = _Run(m, ts0, tgrid, tbpb, tu, bounds[-1], t, k)
                cur.after_gap, quiet = quiet, False
                runs.append(cur)
                j = 0
        starts.append(len(T) - 1)
        silent.append(quiet)
        secs = it.seconds if it is not None and it.seconds else None
        if quiet:  # en silencio: segundos, a fotograma entero
            secs = secs if secs is not None else (n or 1) * cur.unit * cur.bar_s
            bounds.append(bounds[-1] + round(secs * FPS) / FPS)
            beats.append(0)
            gaps[-1][1] = bounds[-1]
            continue
        if end and i == len(steps) - 1 and j < len(cur.grid) - 1:  # «Hasta el final»: hasta su último golpe
            L = len(cur.grid) - 1 - j
            cap = cur.track.window[1] if cur.track is not None else None
            cur.ring = _tail(cur.music.analysis, cur.s0, cur.grid, cap)  # y su cola: `to_the_end`
        elif n is None:  # sobre música, un plano en segundos (una tarjeta) cuenta los compases enteros más cercanos
            L = cur.bpb * max(1, round((secs or 0) / cur.bar_s))
        else:
            L = round(n * cur.unit * cur.bpb)
        if cur.track is not None and L % cur.bpb:  # Muy corto en un tema de Corto de un compás: un compás
            L = cur.bpb * max(1, round(L / cur.bpb))
        before = extra.get(id(cur), 0)  # los que ya se pasaban antes de este plano
        for _ in range(L):
            j += 1
            if j > len(cur.grid) - 1:
                extra[id(cur)] = extra.get(id(cur), 0) + 1
            T.append(cur.t0 + cur.at(j))
            run_of.append(len(runs) - 1)
        beats.append(L)
        bounds.append(T[-1])
        if it is not None and it.music_out:  # acaba lo que suena: silencio desde el plano siguiente
            to_the_end(cur)
            cur.end = bounds[-1]
            cur.out = min(float(it.music_out.get("fade", 0.0) or 0.0), bounds[-1] - bounds[-2])
            quiet = True
            gaps.append([bounds[-1], bounds[-1]])
    if not quiet:
        to_the_end(cur)
    over_beats = sum(extra.values())
    if over_beats and not overflow:
        last = next(r for r in runs if id(r) in extra)
        end = last.t0 + last.grid[-1]
        what = "la canción" if last.track is None else f"«{last.music.title}»"
        raise ValueError(f"{what} se acaba a los {_secs(end)} s; sobran {over_beats} tiempos: acorta algún plano")
    return dict(bounds=bounds, runs=runs, beats=beats, starts=starts, T=T, run_of=run_of, tracks=tracks,
                problems=problems, extra=extra, over_beats=over_beats, silent=silent, gaps=[tuple(g) for g in gaps])


def shot_runs(project: Project, W: dict | None = None) -> list | None:
    """Con otros audios que suenan: el tramo (`_Run`: la canción o un «replace», con su rejilla, su compás y su unidad)
    en el que empieza cada plano (None en uno en silencio); None si no hay. `W`, un `_walk` ya hecho de los planos de
    ahora."""
    if W is None:
        if not _walks(project):
            return None
        W = _walk(project, [i.bars for i in project.edit.items], overflow=True)
    return [None if quiet else W["runs"][W["run_of"][j]] if j < len(W["run_of"]) else W["runs"][-1]
            for j, quiet in zip(W["starts"], W["silent"])]


def run_beats_left(W: dict, r) -> int:
    """Tiempos de la rejilla de `r` (hasta su último golpe) que no usa ningún plano: negativo si se pasan."""
    used = sum(1 for k in W["run_of"] if W["runs"][k] is r)
    return (len(r.grid) - 1) - used


def overrun_title(project: Project) -> str | None:
    """Con otros audios, el título del «replace» que se queda sin golpes antes que sus planos (None: la canción)."""
    if not _walks(project):
        return None
    W = _walk(project, [i.bars for i in project.edit.items], overflow=True)
    r = next((r for r in W["runs"] if id(r) in W["extra"]), None)
    return r.music.title if r is not None and r.track is not None else None


def _silences(project: Project) -> bool:
    """El montaje tiene un silencio (un plano con `music_out`) o un plano en segundos."""
    return bool(project.edit) and any(i.music_out or i.bars is None for i in project.edit.items)


def _walks(project: Project) -> bool:
    """Modo fijo que se recorre plano a plano (`_walk`): con otros audios que suenan, o con silencios."""
    return fixed(project) and (_silences(project) or (bool(project.audio) and bool(_sources(project)[0])))


def _mix(project: Project, W: dict) -> dict:
    """Qué suena en cada momento, con sus fundidos: piezas de audio en segundos del montaje. Cada pieza: `id` (de la
    canción), `kind` («song», «replace» u «over»), `track` (índice en project.audio; None la canción), `span` (dónde
    va en el montaje: entre compases), `t_in`/`t_out` (lo que suena de verdad, con la mitad de cada fundido fuera del
    compás), `src_in` (segundo de su canción en `t_in`), `fade_in`/`fade_out` (fundidos de igual potencia, en segundos)
    y `gain` (dB). `end`: «natural» si lo último que suena acaba en el final de su canción (no se funde), si no «fade»."""
    runs, T, D = W["runs"], W["T"], W["bounds"][-1]
    pieces = []
    for r, nxt in zip(runs, runs[1:] + [None]):
        a, b = r.t0, r.end if r.end is not None else nxt.t0 if nxt else D  # con `music_out`, hasta el silencio
        pieces.append({"id": r.music.id, "kind": "song" if r.track is None else "replace", "track": r.k,
                       "span": [round(a, 4), round(b, 4)], "t_in": a, "t_out": b, "src_in": r.s0, "fade_in": 0.0,
                       "fade_out": r.out, "gain": r.track.gain if r.track else 0.0})
    for i in range(1, len(pieces)):  # la unión, en el compás donde empieza la siguiente
        p, q = pieces[i - 1], pieces[i]
        if runs[i].after_gap:  # después de un silencio: el tema arranca en su compás, sin adelantarse
            q["fade_in"] = DECLICK
            continue
        t, j = runs[i].track, q["t_in"]
        if t.transition == "crossfade" and t.fade_bars is not None:
            # un fundido largo (`fade_bars`) no se acorta: empieza antes del compás lo que el tema tenga (hasta la
            # mitad) y la que sale sigue debajo el resto, mientras tenga canción y el tema dure
            x = runs[i - 1].bar_s * t.fade_bars
            back = min(x / 2, q["src_in"])
            left = runs[i - 1].music.analysis.duration - (p["src_in"] + j - p["t_in"])
            x = max(min(x, back + left, back + q["t_out"] - j), DECLICK)
            p["t_out"], p["fade_out"] = j - back + x, x
            q["t_in"], q["src_in"], q["fade_in"] = j - back, q["src_in"] - back, x
            continue
        x = runs[i - 1].bar_s * XFADE_BARS if t.transition == "crossfade" else DECLICK
        x = max(min(x, 2 * q["src_in"]), DECLICK)  # el tema no tiene antes de su segundo 0: el fundido se acorta
        p["t_out"], p["fade_out"] = j + x / 2, x
        back = min(x / 2, q["src_in"])
        q["t_in"], q["src_in"], q["fade_in"] = j - back, q["src_in"] - back, back + x / 2
    last = runs[-1]
    reach = last.s0 + D - last.t0
    natural = (last.end is None
               and (last.track is not None and reach >= last.music.analysis.duration - NATURAL_END
                    or last.ring is not None and abs(reach - last.s0 - last.ring) < 1e-3
                    and reach >= natural_end(last.music.analysis) - NATURAL_END))  # cortado en su tramo: funde
    for k, t, m in W["tracks"]:
        if t.mode != "over":
            continue
        s = W["starts"][t.at["shot"] - 1]
        quiet = W["silent"][t.at["shot"] - 1]  # en silencio: al empezar su plano (no hay compases que contar)
        j = s + int(t.at.get("bar") or 0) * runs[W["run_of"][s]].bpb if s < len(W["run_of"]) and not quiet else s
        if j >= len(T) - 1 and not quiet:
            W["problems"].append(f"el audio {k + 1} («{m.title}») empezaría después del final del montaje: no suena")
            continue
        # en su plano (el compás 0): donde empieza el plano, también si viene de un silencio (sin tiempos en `T`)
        at = W["bounds"][t.at["shot"] - 1] if quiet or j == s else T[j]
        bar = runs[W["run_of"][min(j, len(W["run_of"]) - 1)]].bar_s
        x = bar * XFADE_BARS if t.transition == "crossfade" else DECLICK
        back = min(x / 2, t.window[0])
        own_end = t.window[1] >= m.analysis.duration - NATURAL_END
        length = t.window[1] - t.window[0]
        end = at + length
        # sin acabar en el final de su canción, se funde: medio compás, o un cuarto de lo que dura si es corto
        out = DECLICK if own_end else max(DECLICK, min(bar * XFADE_BARS, length / 4))
        pieces.append({"id": m.id, "kind": "over", "track": k, "span": [round(at, 4), round(min(end, D), 4)],
                       "t_in": at - back, "t_out": min(end, D), "src_in": t.window[0] - back, "fade_in": back + x / 2,
                       "fade_out": out, "gain": t.gain})
    for p in pieces:
        for key in ("t_in", "t_out", "src_in", "fade_in", "fade_out"):
            p[key] = round(p[key], 4)
    gaps = [[round(a, 4), round(b, 4)] for a, b in W["gaps"] if b - a > 1e-6]  # solo si los hay: lo de antes, igual
    return {"pieces": pieces, "end": "natural" if natural else "fade", **({"gaps": gaps} if gaps else {})}


def after_song(tl) -> float:
    """Con un silencio (`music_out`), lo que dura el montaje después de que acabe la canción: el silencio y lo que
    suene después. 0 sin silencios."""
    mix = getattr(tl, "mix", None)
    return round(tl.duration - mix["pieces"][0]["span"][1], 4) if mix and mix.get("gaps") else 0.0


def _composite(W: dict, D: float):
    """Tiempos, compases, intensidad y energía del montaje con lo que suena debajo de cada plano (no solo la canción)."""
    T, run_of, runs, gaps = W["T"], W["run_of"], W["runs"], W["gaps"]

    def until(r) -> float:  # hasta dónde suena el tramo `r`
        return r.end if r.end is not None else W["bounds"][-1] if r is runs[-1] else runs[runs.index(r) + 1].t0

    marks = {}
    for r in runs:
        span = until(r) - r.t0
        marks[id(r)] = (_high_mask(r.music.analysis, r.s0, r.s0 + max(span, 0.1)), _energy(r.music.analysis, r.s0))
    beats = [t for t in T if 1e-6 < t < D - 1e-6]
    downs, j0 = [], {}
    for i, t in enumerate(T[1:], 1):
        r = run_of[i - 1]
        j0.setdefault(r, i - 1)
        if (i - j0[r]) % runs[r].bpb == 0 and 1e-6 < t < D - 1e-6:
            downs.append(t)
    downs += [r.t0 for r in runs[1:] if 1e-6 < r.t0 < D - 1e-6]
    downs = sorted(set(round(d, 9) for d in downs))

    def run_at(t: float):
        return next((r for r in reversed(runs) if r.t0 <= t + 1e-9), runs[0])

    def quiet(t: float) -> bool:
        return any(a - 1e-9 <= t < b - 1e-9 for a, b in gaps)

    def high(t: float) -> bool:  # en silencio nada es intenso
        r = run_at(t)
        return not quiet(t) and marks[id(r)][0](t - r.t0)

    def energy(t0: float, t1: float) -> float:
        r = run_at(t0)
        return 0.0 if quiet(t0) else marks[id(r)][1](t0 - r.t0, t1 - r.t0)

    sections = []
    for r in runs:
        end = until(r)
        sections += [s.start - r.s0 + r.t0 for s in r.music.analysis.sections
                     if r.t0 + SNAP < s.start - r.s0 + r.t0 < end - SNAP]
    return beats, downs, high, energy, sections, next((d for d in downs if high(d + 0.05)), None)


def audio_notes(project: Project) -> list[str]:
    """Avisos de los otros audios para el storyboard: los que no suenan y por qué, y si los planos que van encima de un
    «replace» no llegan al final de su tramo o se pasan (un final con otro tema se coloca desde su final)."""
    if not project.audio:
        return []
    tracks, why = _sources(project)
    if not tracks:
        return why
    try:
        W = _walk(project, [i.bars for i in project.edit.items], overflow=True)
    except ValueError as e:
        return [str(e)]
    _mix(project, W)  # los «over» que caerían fuera del montaje
    notes = list(W["problems"])
    D = W["bounds"][-1]
    for r, nxt in zip(W["runs"][1:], W["runs"][2:] + [None]):
        # su último golpe (o su final, si cae a menos de un tiempo; o su final natural, si tiene cola): más allá no hay
        # compases
        last = r.s0 + (r.ring if r.ring is not None else r.grid[-1])
        until = r.end if r.end is not None else nxt.t0 if nxt else D
        if r.end is not None or (r.ring is not None and abs(until - r.t0 - r.ring) < 1e-3):
            continue  # lo acaba un plano (`music_out`), o llega a su final natural: es su final
        planned = min(round((r.track.window[1] - r.s0) / r.bar_s), (len(r.grid) - 1) // r.bpb)
        got = round((until - r.t0) / r.bar_s, 1)
        name = f"«{r.music.title}» (audio {r.k + 1}, desde el plano {r.track.at['shot']})"
        # su tramo sigue después de su último golpe: los planos de encima no pueden llegar a su final; lo arregla
        # acabar el tramo ahí (empezarlo antes, si se quiere que dure lo mismo), no tocar los planos
        past = (f"pero deja de sonar en el {_secs(last)} s" if r.ring is not None else
                f"pero no tiene golpes después del {_secs(last)} s")
        tail = (f"; su tramo llega al {_secs(r.track.window[1])} s {past}: "
                f"acaba el tramo como mucho en el {_secs(last)} s (tm audio set --window)"
                if r.track.window[1] > last + r.bar_s / 2 else "")
        if got < planned - 0.5:
            left = planned - got
            notes.append(f"los planos sobre {name} duran {_secs(got)} compases y su tramo {planned}: se corta antes "
                         f"de su final; alarga o añade planos ({_secs(left)} {'compás' if left == 1 else 'compases'})"
                         + tail)
        elif tail and got <= planned + 0.5:
            notes.append(f"los planos sobre {name} llegan a su último golpe" + tail)
        elif got > planned + 0.5:
            notes.append(f"los planos sobre {name} duran {_secs(got)} compases y su tramo {planned}: sigue "
                         f"{_secs(got - planned)} compases más allá de su tramo; acorta o quita planos")
    return notes


def bed_end(tl) -> float:
    """Hasta dónde suena la canción del montaje: hasta el primer «replace», o todo."""
    mix = getattr(tl, "mix", None)
    return mix["pieces"][0]["span"][1] if mix else tl.duration


def track_seconds(project: Project, steps: list[float], k: int) -> float:
    """Modo fijo con otros audios: lo que dura el plano `k` (desde 0) si los planos tienen `steps`."""
    W = _walk(project, steps[:k + 1], overflow=True)
    return W["bounds"][-1] - W["bounds"][-2]


def overrun(project: Project) -> tuple[int, float]:
    """Cuánto se pasa de la canción un montaje de duración fija: (tiempos, segundos a paso mediano) después del último
    tiempo de la canción; (0, 0.0) si cabe o si no es de duración fija."""
    if not fixed(project):
        return 0, 0.0
    if _walks(project):
        W = _walk(project, [i.bars for i in project.edit.items], overflow=True)
        secs = sum(W["extra"][id(r)] * _beat(r.grid) for r in W["runs"] if id(r) in W["extra"])
        return (W["over_beats"], round(secs, 3)) if W["over_beats"] else (0, 0.0)
    if _ends(project):
        return 0, 0.0
    music = _chosen_music(project)
    _, grid, bpb, u = _fixed_grid(music.analysis, _window(project, music)[0])
    extra = sum(round(i.bars * u * bpb) for i in project.edit.items) - (len(grid) - 1)
    return (extra, round(extra * _beat(grid), 3)) if extra > 0 else (0, 0.0)


def rings(project: Project) -> bool:
    """Modo fijo sin otros audios: el último plano llega a la cola de la canción («Hasta el final de la canción»,
    `_fixed_bounds`): la música no se funde al final (ya acaba sola), como un «replace» que llega a su final (`_mix`,
    «natural»)."""
    if not to_end(project) or not fixed(project) or _walks(project):
        return False
    music = _chosen_music(project)
    a = music.analysis
    s0, grid, bpb, u = _fixed_grid(a, _window(project, music)[0])
    cuts = _step_cuts([i.bars for i in project.edit.items], u, bpb)
    return cuts[-2] < len(grid) - 1 and _tail(a, s0, grid) > grid[-1]


def _ends(project: Project) -> bool:
    """Modo fijo sin otros audios: el último plano es «Hasta el final de la canción» y empieza antes de su último golpe:
    no se pasa ni sobra nada."""
    if not to_end(project):
        return False
    music = _chosen_music(project)
    _, grid, bpb, u = _fixed_grid(music.analysis, _window(project, music)[0])
    return _step_cuts([i.bars for i in project.edit.items], u, bpb)[-2] < len(grid) - 1


def end_seconds(project: Project) -> float | None:
    """Lo que duraría el último plano «Hasta el final de la canción»: hasta su último golpe y su cola. None si no es de
    duración fija o si empieza en el último golpe o después."""
    if not fixed(project) or not project.edit.items:
        return None
    if _walks(project):
        W = _walk(project, [i.bars for i in project.edit.items], overflow=True, end=True)
        b = W["bounds"]
        r = W["runs"][W["run_of"][W["starts"][-1]]] if W["starts"][-1] < len(W["run_of"]) else None
        return None if r is None or W["silent"][-1] or r.ring is None else round(b[-1] - b[-2], 3)
    music = _chosen_music(project)
    a = music.analysis
    s0, grid, bpb, u = _fixed_grid(a, _window(project, music)[0])
    cuts = _step_cuts([i.bars for i in project.edit.items], u, bpb)
    if cuts[-2] >= len(grid) - 1:
        return None
    return round(_tail(a, s0, grid) - grid[cuts[-2]], 3)


SHIFT_BARS = 8  # compases detectados seguidos en otra fase para avisar de que la canción ha cambiado de compás


def bar_shifts(project: Project, duration: float) -> list[str]:
    """Modo fijo: dónde cambia la canción de compás dentro de los `duration` s del montaje. La fase del compás se fija
    al principio (`_bar_starts`) y los cortes la siguen hasta el final; si la canción mete un compás de 2/4 o el
    análisis cambia de fase, a partir de ahí los cortes caen en otro tiempo. Se avisa (no se mueve nada) cuando
    SHIFT_BARS compases detectados seguidos están en otra fase que la de los cortes."""
    if not fixed(project):
        return []
    music = _chosen_music(project)
    a = music.analysis
    s0, grid, bpb, _ = _fixed_grid(a, _window(project, music)[0])
    arr = np.asarray(grid)
    runs: list[tuple[int, float, int]] = []  # (fase, primer compás en tiempo del montaje, cuántos seguidos)
    for d in a.downbeats:
        t = d - s0
        if t <= 1e-6 or t >= duration - 1e-6:
            continue
        phase = int(np.argmin(np.abs(arr - t))) % bpb
        if runs and runs[-1][0] == phase:
            runs[-1] = (phase, runs[-1][1], runs[-1][2] + 1)
        else:
            runs.append((phase, t, 1))
    out, last = [], 0
    for phase, t, n in runs:
        if n >= SHIFT_BARS and phase != last:
            if phase:  # el compás cae `phase` tiempos después de un corte: el corte va en el tiempo bpb - phase + 1
                out.append(f"a partir de {int(t // 60)}:{int(t % 60):02d} la canción cambia de compás: los cortes "
                           f"caen en el tiempo {bpb - phase + 1}")
            last = phase
    return out


def xxs_issues(project: Project) -> list[str]:
    """Modo fijo: lo que un XXS (medio compás) descuadra. Uno solo, o una racha impar, deja todos los cortes de detrás
    a mitad de compás (los acentos solo van en el 1 y el cambio de parte cae medio compás tarde): se avisa desde el
    primer plano que empieza ahí, una vez por tramo. Y un XXS no abre ni cierra un montaje."""
    if not fixed(project):
        return []
    music = _chosen_music(project)
    _, _, bpb, u = _fixed_grid(music.analysis, _window(project, music)[0])
    items = project.edit.items
    runs = shot_runs(project) or [None] * len(items)
    walked = _walk(project, [i.bars for i in items], overflow=True)["beats"] if _walks(project) else None

    def half(k: int) -> bool:  # el plano k es un XXS sobre la canción del montaje
        r, bars = runs[k - 1], items[k - 1].bars
        return (r is None or r.track is None) and bars is not None and abs(bars * u - 0.5) < 1e-9

    out = [f"Un XXS no abre ni cierra un montaje (plano {k})." for k in sorted({1, len(items)}) if half(k)]
    beats, off_before = 0, False
    quiet = timeline_silent(project)
    for k, item in enumerate(items, 1):
        if quiet[k - 1]:  # después de un silencio la canción ya no vuelve: sus cortes acaban aquí
            break
        theme = runs[k - 1] is not None and runs[k - 1].track is not None
        if not half(k):  # dentro de una racha de XXS los cortes van al 3 a propósito: cuenta el plano que la sigue
            off = bpb % 2 == 0 and beats % bpb == bpb // 2
            if off and not off_before:
                out.append(f"«{runs[k - 1].music.title}» entra a mitad de compás de la canción (plano {k}): pon otro "
                           "XXS al lado o alarga uno medio compás." if theme else
                           f"Desde el plano {k} los cortes caen a mitad de compás: pon otro XXS al lado o alarga uno "
                           "medio compás.")
            off_before = off
        if theme:  # desde el tema, los cortes van en sus compases (y ahí no hay XXS)
            break
        # un plano en segundos (una tarjeta o un negro sobre la canción, de un proyecto editado a mano): los tiempos
        # que le dio el recorrido
        beats += round(item.bars * u * bpb) if item.bars is not None else walked[k - 1] if walked else 0
    return out


def timeline_silent(project: Project) -> list[bool]:
    """Qué planos van en silencio (después de un `music_out` y antes del siguiente «replace»)."""
    if not _walks(project):
        return [False] * len(project.edit.items)
    return _walk(project, [i.bars for i in project.edit.items], overflow=True)["silent"]


def _beats_at(project: Project):
    """Modo fijo: (segundos del tiempo j desde el inicio del montaje, tiempos por paso) con la canción elegida, como
    `_fixed_bounds`: más allá del último tiempo de la canción, a paso mediano."""
    music = _chosen_music(project)
    _, grid, bpb, u = _fixed_grid(music.analysis, _window(project, music)[0])
    beat = _beat(grid)
    return (lambda j: grid[j] if j < len(grid) else grid[-1] + beat * (j - len(grid) + 1)), u * bpb


def _longest(project: Project, item: EditItem, seconds) -> int:
    """El paso más largo (1, 2 o 3) que el material del vídeo (su window, ampliado: `_material`) llena frenándose como mucho lo que lo frena el montaje
    (`_floor`), como hace `_fit_clip`: sin imagen quieta al final (o menos de un fotograma, como cuenta el render).
    `seconds(k)` son los segundos de k pasos donde cae el plano. Fotos y vídeos sin duración, Largo; Corto siempre."""
    if footage_s(project, item) is None:
        return SHOT_BARS[-1]
    return max([k for k in SHOT_BARS if _fills(project, item, seconds(k))] or [SHOT_BARS[0]])


def _fills(project: Project, item: EditItem, need: float) -> bool:
    """¿El material del vídeo de `item` llena `need` segundos (ver `_longest`)? Las fotos, siempre."""
    if footage_s(project, item) is None:
        return True
    if item.pair_with:  # un par, si lo llena alguno de sus vídeos
        return any(_fills(project, s, need) for s in sides(item) if footage_s(project, s) is not None)
    from tm.speed import screen_seconds

    asset = next(a for a in project.assets if a.uuid == item.uuid)
    lo, hi = _material(item, asset, need)  # primero se amplía el material; después, se frena
    return need - screen_seconds(lo, hi, *_slowed(item.speed, item.ramp, _floor(item, asset))) <= 1 / FPS


MAX_WHOLE_BARS = 64


def max_whole_bars(project: Project, item: EditItem, position: int) -> int | None:
    """Modo fijo: cuántos compases enteros llena el vídeo de `item` si cae en `position` (como `max_bars`, para
    «Otro»); al menos 1. None en fotos: no tienen tope de material."""
    if footage_s(project, item) is None:
        return None
    if _walks(project):  # sobre un «replace», en compases del tema
        before = [i.bars for i in project.edit.items[:position]]
        r = shot_runs(project, _walk(project, before + [1], overflow=True))[-1]
        if r is not None and r.track is not None:
            k = 1
            while k < MAX_WHOLE_BARS and _fills(project, item, track_seconds(project, before + [(k + 1) / r.unit],
                                                                             position)):
                k += 1
            return k
    at, per = _beats_at(project)
    bpb = per / unit(project)
    j = sum(round(i.bars * per) for i in project.edit.items[:position])
    k = 1
    while k < MAX_WHOLE_BARS and _fills(project, item, at(j + round((k + 1) * bpb)) - at(j)):
        k += 1
    return k


def spare_beats(project: Project) -> int:
    """Modo fijo: tiempos de canción que quedan detrás del último plano (negativo si el montaje se pasa). Con un
    silencio, los que quedan detrás del último plano que suena sobre ella."""
    if _silences(project):
        W = _walk(project, [i.bars for i in project.edit.items], overflow=True)
        return run_beats_left(W, W["runs"][0])
    if _ends(project):  # el último plano llega hasta el final: no queda nada detrás
        return 0
    music = _chosen_music(project)
    _, grid, bpb, u = _fixed_grid(music.analysis, _window(project, music)[0])
    return (len(grid) - 1) - sum(round(i.bars * u * bpb) for i in project.edit.items)


REGULAR_RUN = 8  # tiempos seguidos a paso regular (±15 % del paso mediano) para decir que el ritmo ha entrado


def beatless_intro(project: Project) -> tuple[int, float] | None:
    """Si el montaje empieza en una intro sin pulso detectado, (compases, segundos) desde su inicio hasta el primer
    compás del ritmo regular: el largo de un primer plano que acaba justo cuando entra el ritmo. Sale del análisis
    crudo (`beats`, `downbeats`), no de la rejilla, para no depender de cómo rellena esta los huecos. None si no hay
    intro sin pulso, o si no es de duración fija."""
    if not fixed(project):
        return None
    music = _chosen_music(project)
    a = music.analysis
    s0, _, bpb, _ = _fixed_grid(a, _window(project, music)[0])
    beats = list(a.beats)
    if len(beats) <= REGULAR_RUN:
        return None
    gaps = np.diff(beats)
    step = float(np.median(gaps))
    first = next((k for k in range(len(gaps) - REGULAR_RUN + 1)
                  if all(abs(g - step) <= 0.15 * step for g in gaps[k:k + REGULAR_RUN])), None)
    if first is None or beats[first] <= s0:
        return None
    start = beats[first]
    down = next((d for d in a.downbeats if d >= start - step / 2), None)
    if down is None:
        return None
    length = down - s0
    stray = sum(1 for b in beats if s0 - 1e-6 <= b < start)
    if length < 1.5 * bpb * step or stray >= 0.5 * length / step:  # hay pulso (aunque sea irregular) o es muy corto
        return None
    return max(1, round(length / (bpb * step))), round(length, 2)

def max_bars(project: Project, item: EditItem, position: int) -> int:
    """Modo fijo: el paso más largo (1, 2 o 3) que el vídeo de `item` llena si cae en `position` (desde 0) del montaje,
    detrás de los planos que hay ahora antes de esa posición: los tiempos de la canción no son del todo iguales, así
    que el mismo paso dura algo distinto en cada sitio."""
    if _walks(project):  # sobre lo que suena ahí (un «replace» cuenta en su rejilla)
        before = [i.bars for i in project.edit.items[:position]]
        return _longest(project, item, lambda k: track_seconds(project, before + [k], position))
    at, per = _beats_at(project)
    j = sum(round(i.bars * per) for i in project.edit.items[:position])
    return _longest(project, item, lambda k: at(j + round(k * per)) - at(j))


def _capped(project: Project, steps: list[int], keep: int | None = None) -> list[int]:
    """`steps` de los planos, en orden, bajados a lo que llena cada vídeo donde cae (con los de antes ya bajados),
    salvo el plano `keep` (índice desde 0), que se queda como está."""
    if _walks(project):
        got: list = []
        quiet = timeline_silent(project)
        for k, (item, n) in enumerate(zip(project.edit.items, steps)):
            if n is None or quiet[k] or not item.media:  # en silencio o sin material: sus segundos, tal cual
                got.append(n)
                continue
            seconds = lambda s: track_seconds(project, got + [s], k)  # noqa: E731
            # como sin otros audios: un largo de «Otro» se queda mientras lo llene
            kept = n not in STEPS and n > SHOT_BARS[0] and _fills(project, item, seconds(n))
            got.append(n if k == keep or kept else min(n, _longest(project, item, seconds)))
        return got
    at, per = _beats_at(project)
    out, j = [], 0
    for k, (item, n) in enumerate(zip(project.edit.items, steps)):
        seconds = lambda s: at(j + round(s * per)) - at(j)  # noqa: E731
        # un largo de «Otro» se queda mientras lo llene; si no, baja al paso con nombre más largo que llena
        kept = n not in STEPS and n > SHOT_BARS[0] and _fills(project, item, seconds(n))
        out.append(n if k == keep or kept else min(n, _longest(project, item, seconds)))
        j += round(out[-1] * per)
    return out


def fit_footage(project: Project, keep: int | None = None) -> list[tuple[int, int, int]]:
    """Baja cada plano que ya no llena su vídeo (al cambiar de canción, de orden o la duración de uno de antes) al paso
    más largo que sí llena, salvo `keep` (índice desde 0: el que la persona acaba de cambiar). Es lo único que encoge
    solo. Devuelve (índice desde 0, antes, después) de cada plano que cambia; nada si el montaje no es de duración
    fija."""
    if not fixed(project):
        return []
    items = project.edit.items
    steps = _capped(project, [i.bars for i in items], keep)
    changes = [(k, i.bars, n) for k, (i, n) in enumerate(zip(items, steps)) if i.bars != n]
    for k, _, n in changes:
        items[k].bars = n
    return changes


def _layout(project: Project, style: dict, overflow: bool = False) -> dict:
    """Rejilla de tiempos de la música y reparto de los planos entre la parte tranquila y la intensa.

    En modo fijo (`fixed`) los cortes ya están decididos (`bounds`) y el tramo de canción acaba donde acaba el último
    plano; si no, `segments` dice qué parte de la rejilla reparte `_plan_segment` entre qué planos."""
    if not project.edit or not project.edit.items:
        raise ValueError("falta la especificación de montaje (EditSpec) con al menos un plano")
    music = _chosen_music(project)
    a = music.analysis
    s0, e0 = _window(project, music)
    bounds = W = mix = None
    if fixed(project) and _walks(project):  # con otros audios: cada plano sobre lo que suena debajo
        W = _walk(project, [i.bars for i in project.edit.items], overflow)
        s0, bpb, bounds = W["runs"][0].s0, W["runs"][0].bpb, W["bounds"]
        e0 = s0 + bounds[-1]
        mix = _mix(project, W)
    elif fixed(project):
        s0, bpb, bounds = _fixed_bounds([i.bars for i in project.edit.items], a, s0, overflow, end=to_end(project))
        e0 = s0 + bounds[-1]  # el tramo efectivo lo define el montaje; music.window no se toca
    D = e0 - s0
    beats, downs, high, t_high = _section(a, s0, e0)
    energy = _energy(a, s0)
    title_bars = downs
    section_starts = None
    if W is not None:
        beats, downs, high, energy, section_starts, t_high = _composite(W, D)
        title_bars = downs
    elif bounds is None:
        bpb = _bpb(beats, downs)
    elif _repaired(a.beats)[1]:  # el título sale en un compás de la rejilla rellena, también en una intro sin golpes
        title_bars = [t for t in _fixed_grid(a, s0)[1][::bpb] if 1e-6 < t < D - 1e-6]

    g = [0.0] + beats + [D]  # rejilla: cada intervalo es un tiempo
    on_bar = [j == 0 or j == len(g) - 1 or any(abs(g[j] - d) < 1 / FPS for d in downs) for j in range(len(g))]
    bar_line = lambda j: on_bar[j]  # noqa: E731

    assets = {x.uuid: x for x in project.assets}
    items = project.edit.items
    missing = [i.uuid for i in items if i.media and i.uuid not in assets]
    if missing:
        raise ValueError(f"planos que no están en el proyecto: {', '.join(missing)}")
    # una tarjeta o un negro, como una foto; un par, como su vídeo que más da (o como una foto, si no lleva)
    def lim(i: EditItem):
        if not i.media:
            return style["photo_min_s"], style["photo_max_s"], 0.0, float("inf")
        got = [_limits(s, assets[s.uuid], style) for s in sides(i)]
        videos = [g for g in got if g[3] != float("inf")]
        return max(videos, key=lambda g: g[3]) if i.pair_with and videos else got[0]

    lims = [lim(i) for i in items]
    weights = [style.get("hero_weight", 1.5) if i.emphasis == "hero" else 1.0 for i in items]

    # El primer "hero" arranca en el primer compás de la parte intensa (el drop), si cabe.
    last = len(g) - 1
    segments = [(0, last, 0, len(items))]
    drop = None
    h = next((k for k, i in enumerate(items) if i.emphasis == "hero"), None)
    if bounds is not None:  # modo fijo: no se mueve nada; si la estrella no cae en el golpe, lo avisa lint
        segments, drop = None, t_high
    elif h and t_high is not None:
        jh = min(range(len(g)), key=lambda j: abs(g[j] - t_high))
        if h <= jh and len(items) - h <= last - jh:
            segments = [(0, jh, 0, h), (jh, last, h, len(items))]
            drop = g[jh]
    elif t_high is not None:
        drop = t_high

    return dict(music=music, a=a, s0=s0, e0=e0, D=D, beats=beats, downs=downs, high=high, energy=energy, bpb=bpb,
                g=g, bar_line=bar_line, assets=assets, items=items, lims=lims, weights=weights, segments=segments,
                bounds=bounds, drop=drop, h=h, t_high=t_high, title_bars=title_bars, walk=W, mix=mix,
                section_starts=section_starts)


def budget(project: Project, style: dict) -> list[str]:
    """Cuántos tiempos tiene cada parte de la música y cuántos planos le tocan, para cuadrar el montaje antes."""
    L = _layout(project, style)
    g, items, segments = L["g"], L["items"], L["segments"]
    if segments is None:  # modo fijo: la duración sale de los compases; el objetivo es una guía
        total, target = L["D"], project.target_seconds
        diff = total - target
        note = (f"te pasas {_secs(diff)} s de los {_secs(target)}" if diff >= 0.05 else
                f"te faltan {_secs(-diff)} s para los {_secs(target)}" if diff <= -0.05 else f"justo {_secs(target)} s")
        return [f"duración fija por compases: {len(items)} planos, {len(g) - 1} tiempos = {_secs(total)} s; {note}"]
    beat = float(np.median(np.diff(g))) if len(g) > 2 else 0.5
    lines = []
    for j0, j1, i0, i1 in segments:
        part = "intensa" if len(segments) > 1 and i0 > 0 else ("tranquila" if len(segments) > 1 else "toda la música")
        fixed = sum(round(i.bars * L["bpb"]) for i in items[i0:i1] if i.bars)
        free = [k for k in range(i0, i1) if not items[k].bars]
        left = (j1 - j0) - fixed
        each = left / len(free) if free else 0
        line = (f"parte {part} ({g[j0]:.1f}–{g[j1]:.1f} s): {j1 - j0} tiempos, {i1 - i0} planos"
                f" ({fixed} tiempos fijos); quedan {left} para {len(free)} planos libres"
                f" ≈ {each:.1f} tiempos ({each * beat:.1f} s) cada uno")
        span = (j1 - j0) * beat
        good = max(1, round(span / style.get("comfortable_shot_s", 3.5)))
        line += f"; caben bien unos {good} planos"
        if free and each * beat < style.get("readable_shot_s", 3.0) - 1e-6:
            line += (f" — planos de {each * beat:.1f} s se leen mal en la tele: menos planos y más largos "
                     f"(mira cuáles sobran)")
        mn = style["photo_min_s"] / beat
        if free and each < mn:
            line += f" — no caben: el mínimo del estilo es {mn:.0f} tiempos; quita planos o acorta compases fijos"
        lines.append(line)
    h, t_high = L["h"], L["t_high"]
    if h is not None and t_high is not None and len(segments) == 1:
        lines.append(f"el plano estrella (nº {h + 1}) no puede caer en el golpe ({t_high:.1f} s): delante hay {h} planos "
                     f"y después no caben los {len(items) - h}; muévelo o quita planos")
    return lines


def build(project: Project, style: dict, overflow: bool = False) -> Timeline:
    """Línea de tiempo del montaje. Si se pasa de la canción, ValueError; con `overflow` (solo el storyboard) se
    construye igual, con los tiempos que faltan a paso mediano: la música se acaba antes que el vídeo."""
    L = _layout(project, style, overflow)
    (music, a, s0, e0, D, beats, downs, high, energy, bpb, g, bar_line, assets, items, lims, weights, segments, drop,
     h) = (L[k] for k in ("music", "a", "s0", "e0", "D", "beats", "downs", "high", "energy", "bpb", "g", "bar_line",
                          "assets", "items", "lims", "weights", "segments", "drop", "h"))

    bounds = L["bounds"]
    bounds_fixed = bounds is not None
    if bounds is None:
        bounds = [0.0]
        for j0, j1, i0, i1 in segments:
            args = (g, j0, j1, items[i0:i1], lims[i0:i1], weights[i0:i1], bar_line, high, style, bpb)
            try:
                cuts = _plan_segment(*args)
            except ValueError:  # no cabe respetando los mínimos: se vuelven preferencia
                cuts = _plan_segment(*args, strict=False)
            bounds += [g[j] for j in cuts] + [g[j1]]

    tr = style.get("transitions") or {"calm": "cut", "high": "cut", "section": style.get("section_transition", "cut"),
                                      "drop": "cut", "high_every": 0}
    section_starts = L["section_starts"]
    if section_starts is None:
        section_starts = [s.start - s0 for s in a.sections if s0 + SNAP < s.start < e0 - SNAP]
    # El cupo de transiciones suaves se reparte: la mitad para la parte tranquila (incluido el fundido inicial)
    # y el resto para la intensa, para que el estilo se note en las dos.
    cap = style["max_soft_transitions"]
    budget = {"calm": (cap + 1) // 2, "high": cap // 2}
    high_bar_count = 0
    out = []
    quiet = L["walk"]["silent"] if L["walk"] else [False] * len(items)
    for k, item in enumerate(items):
        asset = assets.get(item.uuid) if item.media else None
        t_in, t_out = bounds[k], bounds[k + 1]
        transition = "cut"
        zone = "high" if high(t_in + 0.05) else "calm"
        # se entra con corte en un silencio, en lo que lo sigue, tras un fundido a negro y en un plano con destello
        # (BeatAccent va dentro de la entrada: un fundido taparía el destello)
        plain = (quiet[k] or (k > 0 and (quiet[k - 1] or items[k - 1].music_out))
                 or not item.media or item.accent == "flash")
        if plain:
            pass
        elif k == 0:
            if style.get("fade_in") and budget["calm"]:
                transition = "dip"
                budget["calm"] -= 1
        else:
            if drop is not None and abs(t_in - drop) < 1 / FPS:
                wanted = tr.get("drop", "cut")
            elif any(abs(t_in - s) <= SNAP for s in section_starts):
                wanted = tr.get("section", "cut")
            elif not high(t_in + 0.05):
                wanted = tr.get("calm", "cut")
            else:
                on_b = any(abs(t_in - d) < 1 / FPS for d in downs)
                high_bar_count += on_b
                every = tr.get("high_every", 0)
                wanted = tr.get("high", "cut") if every and on_b and high_bar_count % every == 0 else "cut"
            if wanted != "cut" and budget[zone]:
                transition = wanted
                budget[zone] -= 1
        src_in = src_out = limit = None
        speed, ramp = item.speed, item.ramp
        extra = {}

        def clip(s: EditItem, a: Asset, start: float):
            """(src_in, src_out, velocidad, rampa, límite) de un vídeo que llena el plano."""
            src_in, end, limit = start, None, None
            if bounds_fixed:
                limit = _material(s, a, None)[1]  # hasta dónde llega el material limpio (para las transiciones)
                # `window` es el núcleo: si no llena el plano, se amplía antes de frenar
                lo, hi = _material(s, a, t_out - t_in)
                if hi is not None:
                    src_in, end = lo, hi
            speed, ramp, src_out = _fit_clip(s, a, src_in, t_out - t_in, end)
            return src_in, src_out, speed, ramp, limit

        def ken_burns() -> dict:
            zoom_in = item.zoom != "out" if item.zoom else k % 2 == 0  # fijo, o alterna por su posición
            kb = style["ken_burns"]
            motion = {"type": "kenburns", "from": kb["from"] if zoom_in else kb["to"],
                      "to": kb["to"] if zoom_in else kb["from"], "pan": "center", "easing": kb["easing"]}
            if item.zoom == "none":
                motion["to"] = motion["from"]
            if item.zoom:
                motion["zoom"] = item.zoom  # el render lo aplica también a una foto suelta (`montage_props`)
            return motion
        if asset is None:  # una tarjeta o un negro
            motion = {"type": "none"}
            if item.card is not None:
                extra = {"card": item.card.model_dump(mode="json"),
                         "fade_in": item.fade_in if item.fade_in is not None else CARD_FADE_S,
                         "fade_out": item.fade_out if item.fade_out is not None else CARD_FADE_S}
        elif item.pair_with:  # cada lado de vídeo, como un plano de vídeo; las fotos, con el movimiento del par
            left, right = sides(item)
            other = assets[item.pair_with]
            if asset.kind == "video":
                src_in, src_out, speed, ramp, limit = clip(left, asset, _limits(left, asset, style)[2])
            if other.kind == "video":
                p_in, p_out, p_speed, _, p_limit = clip(right, other, _limits(right, other, style)[2])
                extra.update(pair_src_in=p_in, pair_src_out=p_out, pair_speed=p_speed, pair_frame=item.pair_frame,
                             pair_src_limit=p_limit)
            if item.pair_sound:
                extra["pair_sound"] = True
            motion = ken_burns() if "photo" in (asset.kind, other.kind) else {"type": "none"}
        elif asset.kind == "video":
            src_in, src_out, speed, ramp, limit = clip(item, asset, lims[k][2])
            motion = {"type": "none"}
        else:
            motion = ken_burns()
        if quiet[k]:
            extra["silent"] = True
        if item.music_out:  # la imagen a negro con la música, en el mismo tramo
            fade = float(item.music_out.get("fade", 0.0) or 0.0)
            extra["fade_black"] = round(min(fade, t_out - t_in), 4)
        kind = "card" if item.card is not None else "black" if asset is None else "pair" if item.pair_with else \
            asset.kind
        video = asset is not None and asset.kind == "video"
        out.append(TimelineItem(
            uuid=item.uuid, pair_uuid=item.pair_with, kind=kind,
            t_in=round(t_in, 4), t_out=round(t_out, 4), src_in=src_in, src_out=src_out, motion=motion,
            transition_in=transition, natural_audio=float(getattr(item, "natural_audio", 0.0) or 0.0),
            speed=speed, ramp=ramp, frame=item.frame, src_limit=limit if video else None, **extra,
        ))

    # Acentos: el drop siempre; después, los cortes en compás de la parte intensa con mayor subida de energía,
    # separados al menos `accent_gap_bars` compases (2 por defecto): dos golpes seguidos suenan a mecánico.
    bar = float(np.median(np.diff(downs))) if len(downs) > 1 else 2.0
    refused = {id(out[k]) for k, i in enumerate(items) if i.accent in ("none", "flash") or not i.media or quiet[k]}
    pool = [it for it in out[1:] if id(it) not in refused and high(it.t_in + 0.05) and any(abs(it.t_in - d) < 1 / FPS for d in downs)]
    jump = lambda it: energy(it.t_in, it.t_in + 0.4) - energy(it.t_in - 0.4, it.t_in)  # noqa: E731
    ranked = sorted(pool, key=lambda it: (drop is not None and abs(it.t_in - drop) < 1 / FPS, jump(it)), reverse=True)
    chosen = []
    for it in ranked:
        if len(chosen) >= style["max_accents"]:
            break
        if all(abs(it.t_in - c.t_in) >= style.get("accent_gap_bars", 2) * bar - 1e-6 for c in chosen):
            chosen.append(it)
    for it in chosen:
        it.accent = style.get("accent", "punch")
    for it, item in zip(out, items):
        if item.accent == "flash":  # el que se pidió, siempre, en el corte de entrada (que va con corte)
            it.accent = "flash"

    extra = {"mix": L["mix"]} if L["mix"] else {}  # solo con otros audios: sin ellos, la de siempre byte a byte
    return Timeline(fps=FPS, duration=round(D, 4), music_id=music.id, music_offset=s0, items=out,
                    titles=_title(project.edit, D, L["title_bars"]), fade_out=float(style.get("fade_out_s", 0.0)),
                    **extra)


def normalize(project: Project, style: dict) -> list[tuple[int, float | None, int]]:
    """Pasa el montaje a Corto/Normal/Largo (1, 2 o 3 unidades, ver `unit`) y lo marca como de pasos.

    Sin la marca es un montaje de antes, donde `bars` eran compases reales, así que se convierten todos los planos: los
    compases que les da el reparto automático (que respeta los fijos de antes, sean 1, 2, 4 o 6), divididos por la
    unidad y redondeados; los segundos se mantienen salvo el redondeo a un paso. Con la marca, los planos sin paso
    válido pasan a Normal (sin el reparto de antes, que leería los pasos como compases). En los dos casos, ninguno más
    largo de lo que llena su vídeo donde cae (`max_bars`). Todo o nada: si con esos pasos
    la canción se acaba, ValueError y `project.edit` queda como estaba. Si no, los cambia y devuelve (índice desde 0,
    bars antes, bars después) de cada plano que cambia."""
    if fixed(project):
        return []
    if project.edit and project.edit.items and project.edit.lengths == "steps":
        items, music = project.edit.items, _chosen_music(project)
        steps = _capped(project, [i.bars if is_step(i.bars) else SHOT_BARS[1] for i in items])
        _fixed_bounds(steps, music.analysis, _window(project, music)[0], end=to_end(project))  # ¿cabe?
    else:
        L = _layout(project, style)
        g, bpb, items = L["g"], L["bpb"], project.edit.items
        u = _fixed_grid(L["a"], L["s0"])[3]
        tl = build(project, style)
        at = lambda t: min(range(len(g)), key=lambda j: abs(g[j] - t))  # noqa: E731
        steps = _capped(project, [min(SHOT_BARS[-1], max(SHOT_BARS[0], int((at(it.t_out) - at(it.t_in)) / (bpb * u)
                                                                            + 0.5))) for it in tl.items])
        _fixed_bounds(steps, L["a"], L["s0"], end=to_end(project))  # ¿cabe?
    changes = [(k, i.bars, n) for k, (i, n) in enumerate(zip(items, steps)) if i.bars != n]
    for k, _, n in changes:
        items[k].bars = n
    project.edit.lengths = "steps"
    return changes
