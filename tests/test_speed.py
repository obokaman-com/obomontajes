import math

import pytest

from tm.speed import EASE_S, screen_seconds, source_end

RAMP = {"until": 6.0, "speed": 4.0}


def _brake(s: float, e: float, d: float) -> float:
    """Clip que recorre un frenado de `d` s de pantalla de ×s a ×e: la velocidad baja en proporción (de ×8 a ×4 cuesta
    lo mismo que de ×2 a ×1), con la curva suave smoothstep sobre su logaritmo. Integrado aquí aparte, a lo bruto."""
    n = 20000
    total = 0.0
    for i in range(n):
        u = (i + 0.5) / n
        total += s * (e / s) ** (u * u * (3 - 2 * u))
    return d * total / n


def test_a_ramp_brakes_for_two_and_a_half_seconds_by_default():
    # 0 → t0 a ×4, frenado de EASE_S s, until → 10 a ×1
    assert EASE_S == 2.5
    need = _brake(4, 1, EASE_S)
    assert screen_seconds(0.0, 10.0, ramp=RAMP) == pytest.approx((6.0 - need) / 4 + EASE_S + 4.0, abs=1e-4)


def test_its_length_is_set_per_ramp_with_ease():
    ramp = {**RAMP, "ease": 1.5}
    need = _brake(4, 1, 1.5)
    assert screen_seconds(0.0, 10.0, ramp=ramp) == pytest.approx((6.0 - need) / 4 + 1.5 + 4.0, abs=1e-4)


def test_half_way_through_the_brake_it_goes_at_the_geometric_mean():
    """Lo que se ve: el ojo lee la velocidad en proporción, y a mitad de frenada va a √(×s·×e) (×2 de ×4 a ×1), no a
    la media (×2,5, que aún parece rápido y deja el frenado de verdad para el final)."""
    ramp = {"until": 20.0, "speed": 8.0}
    need = _brake(8, 1, EASE_S)
    t0 = (20.0 - need) / 8  # pantalla donde empieza el frenado
    h = 1e-4
    mid = t0 + EASE_S / 2
    v = (source_end(0.0, mid + h, ramp=ramp) - source_end(0.0, mid - h, ramp=ramp)) / (2 * h)
    assert v == pytest.approx(math.sqrt(8), rel=1e-3)


def test_a_short_fast_stretch_brakes_all_the_way_from_its_start():
    # 5→6 es menos de lo que pide el frenado: frena desde el primer fotograma, más deprisa
    d = 1.0 / (_brake(4, 1, 1.0))  # pantalla del frenado que recorre justo 1 s de clip
    assert screen_seconds(5.0, 8.0, ramp=RAMP) == pytest.approx(d + 2.0, abs=1e-4)


@pytest.mark.parametrize("screen", [0.3, 0.875, 1.2, 1.6, 1.875, 3.0, 5.875])
def test_source_end_undoes_screen_seconds(screen):
    assert screen_seconds(0.0, source_end(0.0, screen, ramp=RAMP), ramp=RAMP) == pytest.approx(screen, abs=1e-6)


def test_a_ramp_can_brake_into_slow_motion():
    # de ×4 a ×0,25: lo que sigue al 6 va a cámara lenta
    ramp = {"until": 6.0, "speed": 4.0, "to": 0.25}
    need = _brake(4, 0.25, EASE_S)
    assert screen_seconds(0.0, 10.0, ramp=ramp) == pytest.approx((6.0 - need) / 4 + EASE_S + 4.0 / 0.25, abs=1e-4)
    assert source_end(0.0, (6.0 - need) / 4 + EASE_S + 2.0, ramp=ramp) == pytest.approx(6.5, abs=1e-4)
