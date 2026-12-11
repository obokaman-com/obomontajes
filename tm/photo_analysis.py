"""Análisis de fotos: huellas visuales (Vision), nitidez, caras y grupos de casi repetidas."""
from pathlib import Path

import cv2
import numpy as np

from tm.project import Asset, Project

# Ajustados con el material real (ver docs/pruebas-previas.md).
MAX_GAP_S = 90.0
MAX_DISTANCE = 0.26


def _vision_request(path: Path, request):
    import Quartz  # noqa: F401  (registra CoreGraphics para Vision)
    import Vision
    from Foundation import NSURL

    handler = Vision.VNImageRequestHandler.alloc().initWithURL_options_(NSURL.fileURLWithPath_(str(path)), None)
    ok, err = handler.performRequests_error_([request], None)
    if not ok:
        raise RuntimeError(f"Vision falló con {path}: {err}")
    return request.results() or []


def feature_print(path: Path) -> np.ndarray:
    import Vision

    obs = _vision_request(path, Vision.VNGenerateImageFeaturePrintRequest.alloc().init())
    if not obs:
        raise RuntimeError(f"Vision no dio huella para {path}")
    o = obs[0]
    raw = bytes(o.data())
    dtype = np.float32 if o.elementType() == Vision.VNElementTypeFloat else np.float64
    return np.frombuffer(raw, dtype=dtype)[: o.elementCount()].astype(np.float32)


def sharpness(path: Path) -> float:
    img = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE)
    if img is None:
        return 0.0
    h, w = img.shape
    s = 1024 / max(h, w)
    if s < 1:
        img = cv2.resize(img, (int(w * s), int(h * s)), interpolation=cv2.INTER_AREA)
    return float(cv2.Laplacian(img, cv2.CV_64F).var())


def face_quality(path: Path) -> float | None:
    import Vision

    faces = _vision_request(path, Vision.VNDetectFaceCaptureQualityRequest.alloc().init())
    q = [float(f.faceCaptureQuality()) for f in faces if f.faceCaptureQuality() is not None]
    return float(np.mean(q)) if q else None


def group_near_duplicates(assets: list[Asset], prints: dict[str, np.ndarray], max_gap_s: float = MAX_GAP_S,
                          max_distance: float = MAX_DISTANCE) -> list[list[str]]:
    """Componentes conexas: dos fotos se unen si se parecen y se hicieron con poco tiempo de diferencia."""
    ids = [a.uuid for a in assets]
    parent = {i: i for i in ids}

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for i, a in enumerate(assets):
        for b in assets[i + 1:]:
            if abs((a.created - b.created).total_seconds()) > max_gap_s:
                continue
            if float(np.linalg.norm(prints[a.uuid] - prints[b.uuid])) < max_distance:
                parent[find(a.uuid)] = find(b.uuid)
    groups: dict[str, list[str]] = {}
    for i in ids:
        groups.setdefault(find(i), []).append(i)
    return list(groups.values())


def _quality(a: Asset, m: dict, sharp_norm: float, use_faces: bool) -> float:
    overall = a.scores.get("overall", 0.0)
    if use_faces:
        return 0.5 * overall + 0.3 * sharp_norm + 0.2 * (m.get("face_quality") or 0.0)
    return 0.625 * overall + 0.375 * sharp_norm


def best_of(group: list[Asset], metrics: dict[str, dict]) -> str:
    top_sharp = max((metrics[a.uuid]["sharpness"] for a in group), default=0.0) or 1.0
    use_faces = any(metrics[a.uuid].get("face_quality") is not None for a in group)
    ranked = sorted(group, key=lambda a: (round(_quality(a, metrics[a.uuid], metrics[a.uuid]["sharpness"] / top_sharp,
                                                         use_faces), 3), a.favorite), reverse=True)
    return ranked[0].uuid


def analyze_photos(project: Project) -> Project:
    photos = [a for a in project.assets if a.kind == "photo" and a.previews]
    prints, metrics = {}, {}
    for a in photos:
        path = Path(a.previews[0])
        prints[a.uuid] = feature_print(path)
        metrics[a.uuid] = {"sharpness": sharpness(path), "face_quality": face_quality(path)}
        a.scores["sharpness"] = metrics[a.uuid]["sharpness"]
        if metrics[a.uuid]["face_quality"] is not None:
            a.scores["face_quality"] = metrics[a.uuid]["face_quality"]
    by_id = {a.uuid: a for a in photos}
    for n, ids in enumerate(group_near_duplicates(photos, prints), start=1):
        gid = f"g{n:03d}"
        members = [by_id[i] for i in ids]
        best = best_of(members, metrics)
        for a in members:
            a.group = gid
            if a.uuid == best:
                a.status = "suggested"
                a.reason = "única de su momento" if len(members) == 1 else f"la mejor de {len(members)} casi iguales"
            else:
                a.status = "rejected"
                worse = "más movida" if metrics[a.uuid]["sharpness"] < metrics[best]["sharpness"] else "peor valorada"
                a.reason = f"casi igual a {by_id[best].filename}, {worse}"
    return project
