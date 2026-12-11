"""`python -m tm.native <props.json> <salida.mp4> [draft|final]`: lo que lanza `tm render` con el motor nativo. Escribe «Rendered
n/m» como Remotion; si falla, una línea con el porqué y sale con 1 (tm lo rehace con Remotion). Parado con SIGTERM,
borra lo que iba a medias y muere por la señal, como si no la hubiera atrapado (tm no lo rehace)."""
import os
import signal
import sys
from pathlib import Path

from tm.native import render


class _Stopped(BaseException):
    pass


def _stop(*_):
    raise _Stopped()


signal.signal(signal.SIGTERM, _stop)
try:
    render(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3] if len(sys.argv) > 3 else "draft",
           on_line=lambda line: print(line, flush=True))
except _Stopped:
    signal.signal(signal.SIGTERM, signal.SIG_DFL)
    os.kill(os.getpid(), signal.SIGTERM)
except Exception as e:  # noqa: BLE001 (cualquier fallo: lo dice en una línea y tm sigue con Remotion)
    print(f"Error: {e}", flush=True)
    sys.exit(1)
