import cv2
import numpy as np
import pytest

from tm.stability import motion_profile


def _video(path, turn_deg_per_s=0.0, shake_px=0.0, pan_px_per_s=0.0, seconds=3, fps=30):
    rng = np.random.default_rng(0)
    base = cv2.GaussianBlur(rng.integers(0, 255, (720, 960), dtype=np.uint8), (0, 0), 3)
    base = cv2.cvtColor(cv2.normalize(base, None, 0, 255, cv2.NORM_MINMAX), cv2.COLOR_GRAY2BGR)
    out = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"mp4v"), fps, (480, 360))
    for i in range(seconds * fps):
        t = i / fps
        dx = pan_px_per_s * t + (rng.normal(0, shake_px) if shake_px else 0)
        dy = rng.normal(0, shake_px) if shake_px else 0
        m = cv2.getRotationMatrix2D((480, 360), turn_deg_per_s * t, 1.0)
        m[:, 2] += (dx, dy)
        frame = cv2.warpAffine(base, m, (960, 720))[180:540, 240:720]
        out.write(frame)
    out.release()
    return path


def test_steady_shot_is_steady(tmp_path):
    p = motion_profile(_video(tmp_path / "quieto.mp4", pan_px_per_s=20), 0, 3)
    assert p["turn"] < 2 and p["shake"] < 0.3


def test_banking_turn_is_measured(tmp_path):
    p = motion_profile(_video(tmp_path / "giro.mp4", turn_deg_per_s=25), 0, 3)
    assert p["turn"] == pytest.approx(25, abs=5)


def test_shake_is_measured(tmp_path):
    p = motion_profile(_video(tmp_path / "tiembla.mp4", shake_px=6), 0, 3)
    assert p["shake"] > 1.0


def test_missing_video_is_an_error_not_a_steady_shot(tmp_path):
    with pytest.raises(FileNotFoundError):
        motion_profile(tmp_path / "no-existe.mp4", 0, 3)


def test_jolts_measure_sudden_bumps_not_smooth_turns(tmp_path):
    turn = motion_profile(_video(tmp_path / "giro.mp4", turn_deg_per_s=25), 0, 3)
    bumps = motion_profile(_video(tmp_path / "golpes.mp4", shake_px=30), 0, 3)
    assert turn["jolt"] < 2 and bumps["jolt"] > 10
