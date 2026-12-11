from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import cv2
import numpy as np
import pytest

from conftest import make_project
from tm.photo_analysis import analyze_photos, best_of, feature_print, group_near_duplicates, sharpness
from tm.project import Asset

T0 = datetime(2026, 11, 29, 12, 0, tzinfo=timezone(timedelta(hours=1)))


def _scene(seed: int) -> np.ndarray:
    rng = np.random.default_rng(seed)
    img = np.full((600, 800, 3), rng.integers(60, 200, 3), np.uint8)
    for _ in range(25):
        c = tuple(int(x) for x in rng.integers(0, 255, 3))
        p1 = tuple(int(x) for x in rng.integers(0, 700, 2))
        p2 = (p1[0] + int(rng.integers(40, 200)), p1[1] + int(rng.integers(40, 200)))
        if rng.random() < 0.5:
            cv2.rectangle(img, p1, p2, c, -1)
        else:
            cv2.circle(img, p1, int(rng.integers(20, 90)), c, -1)
    return img


def _asset(uuid, path, minutes, overall=0.5, favorite=False):
    return Asset(uuid=uuid, kind="photo", filename=f"{uuid}.jpg", created=T0 + timedelta(minutes=minutes),
                 favorite=favorite, width=800, height=600, scores={"overall": overall}, previews=[str(path)])


@pytest.fixture
def synthetic(tmp_path):
    a = _scene(1)
    noisy = np.roll(a, 2, axis=1).astype(np.int16) + np.random.default_rng(9).integers(-6, 6, a.shape)
    imgs = {
        "a": a,
        "a_noisy": np.clip(noisy, 0, 255).astype(np.uint8),
        "b": _scene(2),
        "c_far_in_time": a.copy(),
        "sharp": _scene(3),
    }
    imgs["blurred"] = cv2.GaussianBlur(imgs["sharp"], (0, 0), 6)
    paths = {}
    for k, im in imgs.items():
        paths[k] = tmp_path / f"{k}.jpg"
        cv2.imwrite(str(paths[k]), im)
    minutes = {"a": 0, "a_noisy": 0.5, "b": 1, "c_far_in_time": 10, "sharp": 20, "blurred": 20.2}
    overall = {"a": 0.7, "a_noisy": 0.3}
    assets = [_asset(k, paths[k], minutes[k], overall.get(k, 0.5)) for k in ("a", "a_noisy", "b", "c_far_in_time")]
    pair = [_asset(k, paths[k], minutes[k]) for k in ("sharp", "blurred")]
    return SimpleNamespace(
        assets=assets,
        prints={x.uuid: feature_print(paths[x.uuid]) for x in assets},
        group_with_blurred=pair,
        metrics={x.uuid: {"sharpness": sharpness(paths[x.uuid]), "face_quality": None} for x in pair},
        all_assets=assets,
    )


def test_near_duplicates_grouped_only_when_close_in_time(synthetic):
    groups = group_near_duplicates(synthetic.assets, synthetic.prints)
    assert sorted(map(sorted, groups)) == [["a", "a_noisy"], ["b"], ["c_far_in_time"]]


def test_best_of_prefers_sharper_when_scores_tie(synthetic):
    assert best_of(synthetic.group_with_blurred, synthetic.metrics) == "sharp"


def test_best_of_favorite_breaks_ties(synthetic):
    g = [a.model_copy(update={"favorite": a.uuid == "blurred"}) for a in synthetic.group_with_blurred]
    m = {k: {"sharpness": 1.0, "face_quality": None} for k in ("sharp", "blurred")}
    assert best_of(g, m) == "blurred"


def test_analyze_marks_one_suggested_per_group(synthetic):
    p = make_project("x").model_copy(update={"assets": synthetic.all_assets})
    p = analyze_photos(p)
    groups = {a.group for a in p.assets if a.kind == "photo"}
    assert len(groups) == 3  # {a, a_noisy}, {b}, {c}
    for g in groups:
        members = [a for a in p.assets if a.group == g]
        assert sum(a.status == "suggested" for a in members) == 1
        assert all(a.reason for a in members)
    noisy = next(a for a in p.assets if a.uuid == "a_noisy")
    assert noisy.status == "rejected" and "a.jpg" in noisy.reason
