"""Hacia dónde mira una foto y cómo se mueve la cámara sobre ella.

Detección con Apple Vision (local): caras, personas y la zona más llamativa. El encuadre de una foto suelta es el de
la página de prueba que eligió Albert (`subject()` y `camera()` de tests/fixtures/kenburns-reference.html): de la foto
entera a un 30 % más de zoom hacia lo que importa, como los dos rectángulos de Final Cut, sin dejar fuera a nadie.
Los pares siguen con `frame_on` (recorte hacia el centro de las caras)."""
import math
from pathlib import Path

MOVE = 1.30  # zoom que suma el movimiento
START_MISMATCH = 1.40  # las fotos que no tienen la forma del vídeo arrancan ya acercadas
MIN_MOVE = 1.12  # si el recuadro obliga a frenar el zoom, al menos esto de recorrido
PAD = 0.02  # margen del recuadro, por lado
MISMATCH = 1.5  # proporciones que difieren más que esto: foto entera sobre su propio fondo desenfocado

Box = list[float]  # x, y, ancho, alto, normalizado, origen arriba a la izquierda


def detect(path: Path) -> dict:
    """Caras, personas (cuerpo entero) y zonas llamativas (de mayor a menor confianza) de una foto, normalizadas con
    el origen arriba a la izquierda y con la orientación de la foto ya aplicada."""
    import Vision

    from tm.photo_analysis import _vision_request

    def top_left(o) -> Box:
        (x, y), (w, h) = o.boundingBox()
        return [round(x, 4), round(1 - y - h, 4), round(w, 4), round(h, 4)]

    people = Vision.VNDetectHumanRectanglesRequest.alloc().init()
    people.setUpperBodyOnly_(False)
    salient = [s for o in _vision_request(path, Vision.VNGenerateAttentionBasedSaliencyImageRequest.alloc().init())
               for s in (o.salientObjects() or [])]
    salient.sort(key=lambda s: -s.confidence())
    return {"faces": [top_left(o) for o in _vision_request(path, Vision.VNDetectFaceRectanglesRequest.alloc().init())],
            "people": [top_left(o) for o in _vision_request(path, people)],
            "salient": [top_left(s) for s in salient]}


def image_size(path: Path) -> tuple[int, int] | None:
    """Ancho y alto de una imagen tal como se ve (con su orientación EXIF aplicada), sin decodificarla. None si no se
    puede leer."""
    import Quartz
    from Foundation import NSURL

    src = Quartz.CGImageSourceCreateWithURL(NSURL.fileURLWithPath_(str(path)), None)
    props = Quartz.CGImageSourceCopyPropertiesAtIndex(src, 0, None) if src else None
    if not props or not props.get("PixelWidth") or not props.get("PixelHeight"):
        return None
    w, h = int(props["PixelWidth"]), int(props["PixelHeight"])
    return (h, w) if int(props.get("Orientation") or 1) >= 5 else (w, h)


def face_center(det: dict) -> tuple[float, float] | None:
    """Centro del rectángulo que abarca todas las caras (el foco de los pares)."""
    boxes = det.get("faces") or []
    if not boxes:
        return None
    x0 = min(b[0] for b in boxes); x1 = max(b[0] + b[2] for b in boxes)
    y0 = min(b[1] for b in boxes); y1 = max(b[1] + b[3] for b in boxes)
    return ((x0 + x1) / 2, (y0 + y1) / 2)


def subject(det: dict) -> list[float] | None:
    """Lo que no puede salir del cuadro (x0, y0, x1, y1): las caras con el pelo y la barbilla; sin caras, las
    personas; sin nada, no hay tope."""
    boxes = [[x - 0.15 * w, y - 0.35 * h, w * 1.3, h * 1.85] for x, y, w, h in det.get("faces") or []]
    if not boxes:
        boxes = det.get("people") or []
    if not boxes:
        return None
    return [max(0, min(b[0] for b in boxes)), max(0, min(b[1] for b in boxes)),
            min(1, max(b[0] + b[2] for b in boxes)), min(1, max(b[1] + b[3] for b in boxes))]


def focus_point(det: dict) -> tuple[float, float] | None:
    """Hacia dónde va el zoom: el centro de lo que importa (caras o personas) o, si no hay nadie, el de la zona más
    llamativa."""
    s = subject(det)
    if s:
        return ((s[0] + s[2]) / 2, (s[1] + s[3]) / 2)
    if det.get("salient"):
        x, y, w, h = det["salient"][0]
        return (x + w / 2, y + h / 2)
    return None


def attention(path: Path) -> tuple[float, float] | None:
    """Centro de atención de una foto (ver `focus_point`)."""
    return focus_point(detect(path))


def fit_for(iw: float, ih: float, W: float, H: float) -> str:
    """«contain» (la foto entera sobre su propio fondo desenfocado) si su proporción y la del vídeo difieren en más
    de un 50 %; si no, «cover» (llena el cuadro)."""
    return "contain" if abs(math.log((iw / ih) / (W / H))) > math.log(MISMATCH) else "cover"


def _base(iw: float, ih: float, W: float, H: float, fit: str) -> float:
    return max(W / iw, H / ih) if fit == "cover" else min(W / iw, H / ih)


def prepared_size(iw: int, ih: int, W: int, H: int) -> tuple[int, int]:
    """Tamaño de la foto preparada para un vídeo W×H: la foto entera, con un píxel por píxel de salida en el zoom
    más cercano posible (el recuadro de las caras solo puede frenarlo)."""
    fit = fit_for(iw, ih, W, H)
    s = _base(iw, ih, W, H, fit) * (MOVE if fit == "cover" else START_MISMATCH * MOVE)
    return math.ceil(iw * s), math.ceil(ih * s)


def plan(iw: float, ih: float, W: float, H: float, subj: list[float] | None,
         focus: tuple[float, float] | None) -> dict:
    """Encuadre inicial y final de una foto de iw×ih px en un vídeo W×H, como `camera()` de la página de referencia:
    `start` y `end` son [centro x, centro y, ancho] del trozo de foto que llena el cuadro, en fracciones de la foto
    (el ancho puede pasar de 1 en «contain»). `subj`: recuadro de `subject`; `focus`: hacia dónde ir si no hay nadie.
    PhotoShot interpola entre los dos con easeInOutSine; el recorrido ya está comprobado en 60 puntos. Sin medidas
    de la foto, quieta y centrada."""
    if not iw or not ih:
        return {"fit": "cover", "start": [0.5, 0.5, 1.0], "end": [0.5, 0.5, 1.0]}
    fit = fit_for(iw, ih, W, H)
    fits = fit == "cover"
    base = _base(iw, ih, W, H, fit)
    z0 = 1.0 if fits else START_MISMATCH
    z1 = z0 * MOVE
    S = None
    if subj:  # recuadro con su margen, sin salirse de la foto (una cara pegada al borde ya la corta la foto)
        S0 = [v * (ih if i % 2 else iw) for i, v in enumerate(subj)]
        mx, my = (S0[2] - S0[0]) * PAD, (S0[3] - S0[1]) * PAD
        S = [max(0, S0[0] - mx), max(0, S0[1] - my), min(iw, S0[2] + mx), min(ih, S0[3] + my)]
    fx, fy = (focus[0] * iw, focus[1] * ih) if focus else (iw / 2, ih / 2)
    if S:
        fx, fy = (S[0] + S[2]) / 2, (S[1] + S[3]) / 2
        bw, bh = S[2] - S[0], S[3] - S[1]
        zmax = min(W / bw, H / bh) / base  # más zoom que esto deja a alguien fuera
        if z1 > zmax:
            z1 = max(zmax, 1 if fits else 0)
            z0 = min(z0, z1 / MIN_MOVE)
            if fits:
                z0 = max(1, z0)  # llenando el cuadro no se puede bajar de 1 sin enseñar bordes
    z0, z1 = max(1, z0), max(1, z1)  # nunca más pequeña que el cuadro
    aspect = H / W

    def clamp(x, a, b):
        return min(b, max(a, x))

    def rect(z, cx, cy):
        return (W / (base * z), cx, cy)

    def fix(r):  # dentro de la foto (o la foto centrada si es más pequeña) y con el recuadro dentro
        w, cx, cy = r
        h = w * aspect
        if S:
            if w >= S[2] - S[0]:
                cx = clamp(cx, S[2] - w / 2, S[0] + w / 2)
            if h >= S[3] - S[1]:
                cy = clamp(cy, S[3] - h / 2, S[1] + h / 2)
        cx = iw / 2 if w >= iw else clamp(cx, w / 2, iw - w / 2)
        cy = ih / 2 if h >= ih else clamp(cy, h / 2, ih - h / 2)
        return (w, cx, cy)

    def ok(r):
        w, cx, cy = r
        h, e = w * aspect, 0.5
        in_x = abs(cx - iw / 2) < e if w >= iw else cx - w / 2 > -e and cx + w / 2 < iw + e
        in_y = abs(cy - ih / 2) < e if h >= ih else cy - h / 2 > -e and cy + h / 2 < ih + e
        if not in_x or not in_y:
            return False
        if not S:
            return True
        return (cx - w / 2 <= S[0] + e and cx + w / 2 >= S[2] - e and cy - h / 2 <= S[1] + e
                and cy + h / 2 >= S[3] - e)

    def lerp(a, b, p):
        return tuple(x + (y - x) * p for x, y in zip(a, b))

    r0 = fix(rect(z0, fx if z0 > 1 else iw / 2, fy if z0 > 1 else ih / 2))
    r1 = fix(rect(z1, fx, fy))
    # primero se acerca el final al inicio en posición; si ni así vale, se reduce el zoom final hasta que valga
    end = r0
    for zk in (1, 0.85, 0.7, 0.55, 0.4, 0.25, 0.1, 0):
        w = r0[0] + (r1[0] - r0[0]) * zk
        cand = next((c for k in (1, 0.8, 0.6, 0.4, 0.2, 0)
                     for c in [fix((w, r0[1] + (r1[1] - r0[1]) * k, r0[2] + (r1[2] - r0[2]) * k))]
                     if all(ok(lerp(r0, c, i / 60)) for i in range(61))), None)
        if cand:
            end = cand
            break

    def norm(r):
        return [round(r[1] / iw, 6), round(r[2] / ih, 6), round(r[0] / iw, 6)]

    return {"fit": fit, "start": norm(r0), "end": norm(end)}


def frame_on(img_w: float, img_h: float, frame_w: float, frame_h: float,
             focus: tuple[float, float] | None) -> tuple[tuple[float, float], tuple[float, float]]:
    """Recorte que llena el cuadro con el foco lo más centrado posible sin salirse de la foto (pares).

    Devuelve (posición del recorte para `prep._photo`, 0–1 por eje; foco dentro del cuadro recortado, 0–1). Sin foco o
    sin medidas de la foto, al centro."""
    if focus is None or img_w <= 0 or img_h <= 0:
        return (0.5, 0.5), (0.5, 0.5)
    s = max(frame_w / img_w, frame_h / img_h)
    iw, ih = img_w * s, img_h * s
    crop, inside = [], []
    for f, size, frame in ((focus[0], iw, frame_w), (focus[1], ih, frame_h)):
        spare = size - frame
        off = min(max(f * size - frame / 2, 0.0), spare)
        crop.append(off / spare if spare > 1e-6 else 0.5)
        inside.append((f * size - off) / frame)
    return (crop[0], crop[1]), (inside[0], inside[1])
