"""Hojas de contactos: rejillas de miniaturas etiquetadas para que el agente revise material de un vistazo."""
from pathlib import Path
from typing import Callable

import cv2
import numpy as np


def _thumb(path: Path, cell: int) -> np.ndarray:
    img = cv2.imread(str(path))
    if img is None:
        img = np.full((cell * 3 // 4, cell, 3), 40, np.uint8)
    h, w = img.shape[:2]
    scale = cell / max(w, h)
    img = cv2.resize(img, (max(1, int(w * scale)), max(1, int(h * scale))), interpolation=cv2.INTER_AREA)
    canvas = np.full((cell, cell, 3), 20, np.uint8)
    y, x = (cell - img.shape[0]) // 2, (cell - img.shape[1]) // 2
    canvas[y:y + img.shape[0], x:x + img.shape[1]] = img
    return canvas


def contact_sheet(images: list[Path], out: Path, cols: int = 6, label: Callable[[Path], str] | None = None,
                  cell: int = 320) -> Path:
    rows = max(1, -(-len(images) // cols))
    sheet = np.full((rows * cell, cols * cell, 3), 0, np.uint8)
    for i, path in enumerate(images):
        r, c = divmod(i, cols)
        t = _thumb(Path(path), cell)
        if label:
            text = label(Path(path))[: max(40, cell // 8)]
            cv2.rectangle(t, (0, cell - 22), (cell, cell), (0, 0, 0), -1)
            cv2.putText(t, text, (4, cell - 6), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (255, 255, 255), 1, cv2.LINE_AA)
        sheet[r * cell:(r + 1) * cell, c * cell:(c + 1) * cell] = t
    out.parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(out), sheet, [cv2.IMWRITE_JPEG_QUALITY, 85])
    return out


def selection_sheet(project, out: Path, max_alternatives: int = 5) -> tuple[Path, dict[str, str]]:
    """Cada foto escogida (una fila por plano) seguida de sus alternativas del mismo grupo de casi iguales.

    Devuelve la hoja y los códigos: «3» es la foto del plano 3; «3B», «3C»… sus alternativas. Así la persona puede
    decir «la 3 no, mejor la 3C» sin saber nombres de archivo.
    """
    assets = {a.uuid: a for a in project.assets}
    rows: list[list[tuple[str, Path]]] = []
    codes: dict[str, str] = {}
    for k, item in enumerate(project.edit.items, 1):
        for n, uuid in enumerate(filter(None, (item.uuid, item.pair_with))):
            a = assets[uuid]
            if a.kind != "photo":
                continue
            code = f"{k}" if n == 0 else f"{k}p"
            row = [(code, Path(a.previews[0]))]
            codes[code] = uuid
            alts = [x for x in project.assets if x.group and x.group == a.group and x.uuid != uuid
                    and "no le gusta" not in (x.description or "")]  # lo ya vetado no se vuelve a ofrecer
            alts.sort(key=lambda x: (-x.favorite, -x.scores.get("overall", 0)))
            for letter, alt in zip("BCDEFGH", alts[:max_alternatives]):
                codes[f"{code}{letter}"] = alt.uuid
                row.append((f"{code}{letter}", Path(alt.previews[0])))
            rows.append(row)
    cols = max((len(r) for r in rows), default=1)
    cell = 300
    images, labels = [], {}
    for r in rows:
        for i in range(cols):
            if i < len(r):
                code, path = r[i]
                key = Path(f"{path}#{code}")
                labels[str(key)] = code + ("  <- elegida" if i == 0 else "")
                images.append(key)
            else:
                images.append(Path("#vacio"))
    real = {str(k): Path(str(k).split("#")[0]) for k in images}
    sheet = np.full((max(1, len(rows)) * cell, cols * cell, 3), 0, np.uint8)
    for i, key in enumerate(images):
        if str(key) == "#vacio":
            continue
        r, c = divmod(i, cols)
        t = _thumb(real[str(key)], cell)
        cv2.rectangle(t, (0, cell - 22), (cell, cell), (0, 0, 0), -1)
        cv2.putText(t, labels[str(key)], (4, cell - 6), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 1, cv2.LINE_AA)
        sheet[r * cell:(r + 1) * cell, c * cell:(c + 1) * cell] = t
    out.parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(out), sheet, [cv2.IMWRITE_JPEG_QUALITY, 85])
    return out, codes
