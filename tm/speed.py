"""Velocidad de un plano de vídeo: constante (cámara lenta, rápida) o en rampa (rápido hasta un punto y después frena).

Los tiempos `src_*` son del clip original; la duración en pantalla sale de dividir por la velocidad.

Una rampa `{"until": s, "speed": x, "to": y, "ease": d}` va a ×x y frena hasta llegar a ×y (por defecto 1, velocidad
normal) justo en el segundo `until` del clip. El frenado dura `ease` segundos en pantalla (EASE_S si no se dice), como
la transición de velocidad de Final Cut, cuya duración se arrastra: un cambio en seco se nota como un tirón, y uno
corto, como llegar a la misma velocidad. La velocidad baja en proporción (de ×8 a ×4 cuesta lo mismo que de ×2 a ×1:
el ojo lee la velocidad así), con una curva suave al empezar y al acabar (smoothstep sobre su logaritmo); a mitad de
frenada va a √(x·y), ×2,8 de ×8 a ×1. Bajándola en línea recta pasaba media frenada por encima de ×4,5 y el frenado
de verdad se veía al final, de golpe. Ni Final Cut ni Premiere ni Resolve publican su curva ni su duración por
defecto: la curva proporcional y los 2,5 s son nuestros, elegidos mirando el plano 4 de Marruecos."""

from functools import lru_cache

import numpy as np

EASE_S = 2.5  # segundos en pantalla que tarda una rampa en pasar de una velocidad a otra, si no dice `ease`
EASE_RANGE = (0.5, 6.0)  # lo que vale `ease`
_GRID = 4097  # puntos de la tabla de un frenado: entre ellos, interpolación lineal (error de micras de segundo)


@lru_cache(maxsize=64)
def _profile(s: float, e: float) -> tuple[np.ndarray, np.ndarray]:
    """Un frenado de un segundo de pantalla de ×s a ×e: (pantalla de 0 a 1, clip recorrido hasta ahí)."""
    u = np.linspace(0.0, 1.0, _GRID)
    v = s * (e / s) ** (u * u * (3 - 2 * u))
    covered = np.concatenate([[0.0], np.cumsum((v[1:] + v[:-1]) / 2 * np.diff(u))])
    return u, covered


def _ease(src_in: float, ramp: dict) -> tuple[float, float, float, float, float]:
    """(inicio del frenado en el clip, su duración en pantalla, `until`, velocidad inicial, velocidad final)."""
    s, e = ramp["speed"], ramp.get("to", 1.0)
    d = min(max(ramp.get("ease", EASE_S), EASE_RANGE[0]), EASE_RANGE[1])
    until = max(ramp["until"], src_in)
    mean = _profile(s, e)[1][-1]  # velocidad media del frenado
    need = d * mean  # clip que recorre un frenado completo
    span = until - src_in
    if span < need:  # no hay tanto material rápido: frena desde el primer fotograma, más deprisa
        return src_in, span / mean, until, s, e
    return until - need, d, until, s, e


def _eased_source(tau: float, d: float, s: float, e: float) -> float:
    """Clip recorrido tras `tau` segundos de pantalla dentro de un frenado de `d` segundos (integral de la velocidad)."""
    u, covered = _profile(s, e)
    return d * float(np.interp(tau / d, u, covered))


def _eased_screen(src: float, d: float, s: float, e: float) -> float:
    """Lo contrario: segundos de pantalla hasta recorrer `src` de clip dentro del frenado."""
    u, covered = _profile(s, e)
    return d * float(np.interp(src / d, covered, u))


def screen_seconds(src_in: float, src_end: float, speed: float = 1.0, ramp: dict | None = None) -> float:
    """Cuánto dura en pantalla el material entre src_in y src_end."""
    if not ramp:
        return (src_end - src_in) / speed
    t0, d, until, s, e = _ease(src_in, ramp)
    if src_end <= t0:
        return (src_end - src_in) / s
    fast = (t0 - src_in) / s
    if src_end < until:
        return fast + _eased_screen(src_end - t0, d, s, e)
    return fast + d + (src_end - until) / e


def source_end(src_in: float, screen: float, speed: float = 1.0, ramp: dict | None = None) -> float:
    """Hasta dónde del clip llega un plano que dura `screen` segundos en pantalla."""
    if not ramp:
        return src_in + screen * speed
    t0, d, until, s, e = _ease(src_in, ramp)
    fast = (t0 - src_in) / s
    if screen <= fast:
        return src_in + screen * s
    if screen <= fast + d:
        return t0 + _eased_source(screen - fast, d, s, e)
    return until + (screen - fast - d) * e



# ---- La cámara lenta de los vídeos de alta frecuencia ----

SLOWMO_FPS = 100  # desde aquí, un vídeo es de cámara lenta (Quik: más de 99; los de 60 fps del móvil, no)


def known_fps(asset) -> float | None:
    """Los fotogramas por segundo del vídeo: los guardados o, si no se sabían y está el original, leídos de él (y
    apuntados en el asset: quien lo guarde los guarda). None si no hay cómo saberlos."""
    if asset.fps is None and asset.kind == "video" and asset.original:
        from pathlib import Path

        from tm.prep import clip_fps

        if Path(asset.original).exists():
            asset.fps = clip_fps(Path(asset.original))
    return asset.fps


def slowmo_speed(asset) -> float | None:
    """La velocidad a la que va un vídeo de cámara lenta: fps del montaje / fps del vídeo, cada fotograma suyo uno del
    montaje (120 → ×¼, 240 → ×⅛), como la velocidad automática de iMovie y Final Cut. None si no es de cámara lenta
    (o no se saben sus fps)."""
    from tm.timeline import FPS

    if asset.kind != "video" or not asset.fps or asset.fps < SLOWMO_FPS:
        return None
    return round(FPS / round(asset.fps), 4)  # el iPhone graba a 119,95 o 239,9: son 120 y 240
