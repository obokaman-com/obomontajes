import json
import subprocess
from pathlib import Path
from types import SimpleNamespace

import cv2
import numpy as np
import pytest

from tm.prep import intermediate, to_sdr_proxy
from tm.video_analysis import frames_for_review, signals, windows


def ff(*args):
    subprocess.run(["ffmpeg", "-v", "error", "-y", *map(str, args)], check=True)


def ffprobe(path) -> SimpleNamespace:
    out = subprocess.run(["ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", str(path)],
                         capture_output=True, text=True, check=True).stdout
    d = json.loads(out)
    v = next(s for s in d["streams"] if s["codec_type"] == "video")
    return SimpleNamespace(width=v["width"], height=v["height"], r_frame_rate=v["r_frame_rate"],
                           avg_frame_rate=v["avg_frame_rate"], color_transfer=v.get("color_transfer"),
                           duration=float(d["format"]["duration"]),
                           has_audio=any(s["codec_type"] == "audio" for s in d["streams"]))


def frame_at(path, t) -> np.ndarray:
    cap = cv2.VideoCapture(str(path))
    cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000)
    ok, frame = cap.read()
    cap.release()
    assert ok
    return frame


def has_black_bars(path_or_frame) -> bool:
    f = frame_at(path_or_frame, 0.5) if isinstance(path_or_frame, (str, Path)) else path_or_frame
    g = cv2.cvtColor(f, cv2.COLOR_BGR2GRAY)
    h, w = g.shape
    edges = [g[: h // 20], g[-h // 20:], g[:, : w // 20], g[:, -w // 20:]]
    return any(e.mean() < 8 for e in edges)


@pytest.fixture(scope="module")
def media(tmp_path_factory):
    d = tmp_path_factory.mktemp("media")
    clip = d / "clip.mp4"
    ff("-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:duration=5",
       "-f", "lavfi", "-i", "smptebars=size=640x360:rate=30:duration=5",
       "-f", "lavfi", "-i", "sine=frequency=1000:duration=10",
       "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[v];"
                          "[2:a]volume='if(between(t,3,3.4),1,0.02)':eval=frame[a]",
       "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", clip)
    c43 = d / "c43.mp4"
    ff("-f", "lavfi", "-i", "testsrc2=size=1440x1080:rate=60:duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", c43)
    plain = d / "plain.mp4"
    ff("-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", plain)
    rot = d / "rot.mp4"
    ff("-display_rotation", "90", "-i", plain, "-c", "copy", rot)
    vfr = d / "vfr.mp4"
    ff("-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:duration=3",
       "-vf", "select='not(mod(n\\,3))+lt(n\\,10)'", "-fps_mode", "vfr", "-c:v", "libx264", "-pix_fmt", "yuv420p", vfr)
    hdr = d / "hdr.mov"
    ff("-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=2", "-c:v", "libx265", "-pix_fmt", "yuv420p10le",
       "-tag:v", "hvc1", "-color_primaries", "bt2020", "-color_trc", "arib-std-b67", "-colorspace", "bt2020nc",
       "-x265-params", "log-level=error", hdr)
    # un vídeo en modo Cine del iPhone lleva, además de la imagen, una pista de vídeo de profundidad («dish») que
    # AVFoundation no decodifica como imagen: aquí, una segunda pista que tampoco sabe decodificar (FFV1)
    depth = d / "depth.mov"
    ff("-f", "lavfi", "-i", "testsrc=size=160x90:rate=30:duration=2", "-c:v", "ffv1", depth)
    cine = d / "cine.mov"
    hlg = ["-c", "copy", "-color_primaries:v:0", "bt2020", "-color_trc:v:0", "arib-std-b67", "-colorspace:v:0",
           "bt2020nc"]  # al copiar, la imagen sigue en HLG
    ff("-i", hdr, "-i", depth, "-map", "0:v", "-map", "1:v", *hlg, cine)
    flat = d / "flat.mov"  # la misma copia sin la profundidad: con qué se compara
    ff("-i", hdr, "-map", "0:v", *hlg, flat)
    upright = d / "upright.mov"  # grabado en vertical: el iPhone gira la imagen con la matriz, no los píxeles
    ff("-display_rotation", "90", "-i", hdr, "-map", "0:v", *hlg, upright)
    photo = d / "photo.jpg"
    cv2.imwrite(str(photo), cv2.resize(frame_at(plain, 0.5), (900, 1200)))
    return SimpleNamespace(clip=clip, c43=c43, rot=rot, vfr=vfr, hdr=hdr, cine=cine, flat=flat, upright=upright,
                           photo=photo, dir=d)


@pytest.fixture(scope="module")
def clip_signals(media):
    return signals(to_sdr_proxy(media.clip, media.dir / "proxy.mp4"))


def test_proxy_is_small_sdr_cfr(media):
    info = ffprobe(to_sdr_proxy(media.hdr, media.dir / "hdr_proxy.mp4"))
    assert info.width == 640 and info.color_transfer == "bt709" and info.r_frame_rate == "30/1"


def test_signals_find_scene_change_and_loud_peak(clip_signals):
    assert any(abs(t - 5) < 0.2 for t in clip_signals["scenes"])
    assert int(np.argmax(clip_signals["loudness"])) == 3
    assert len(clip_signals["motion"]) == len(clip_signals["loudness"]) == 10


def test_windows_prefer_peak_and_avoid_scene_cut(clip_signals):
    ws = windows(clip_signals, 10)
    w = ws[0]
    assert w.start <= 3.0 <= w.end and not (w.start < 5 < w.end)
    assert any("volumen" in r for r in w.reasons)
    for a in ws:
        for b in ws:
            if a is not b:
                assert a.end <= b.start or b.end <= a.start  # sin solaparse


def test_frames_for_review(media, clip_signals):
    out = frames_for_review(media.clip, windows(clip_signals, 10)[:2], media.dir / "review")
    assert cv2.imread(str(out)) is not None


def test_intermediate_fills_frame_for_4x3_and_rotated(media):
    for c in (media.c43, media.rot):
        out = intermediate(c, "video", 0, 1.5, (1920, 1080), media.dir / f"i_{c.stem}.mp4")
        info = ffprobe(out)
        assert (info.width, info.height) == (1920, 1080) and info.color_transfer == "bt709"
        assert info.duration == pytest.approx(1.5, abs=0.1)
        assert not has_black_bars(out)


def test_intermediate_constant_fps(media):
    info = ffprobe(intermediate(media.vfr, "video", 0, 2, (960, 540), media.dir / "v.mp4"))
    assert info.r_frame_rate == info.avg_frame_rate == "30/1"


def test_intermediate_converts_hdr_to_sdr(media):
    info = ffprobe(intermediate(media.hdr, "video", 0.5, 1.5, (960, 540), media.dir / "h.mp4"))
    assert info.color_transfer == "bt709" and info.duration == pytest.approx(1.0, abs=0.1)


def test_an_hdr_video_with_a_depth_track_converts_its_picture_only(media):
    """Modo Cine (Albert, México: dos vídeos fallaban con «Cannot Decode»): solo la imagen, la profundidad no."""
    out = intermediate(media.cine, "video", 0.5, 1.5, (960, 540), media.dir / "c.mp4")
    info = ffprobe(out)
    assert info.color_transfer == "bt709" and info.duration == pytest.approx(1.0, abs=0.1)
    same = intermediate(media.flat, "video", 0.5, 1.5, (960, 540), media.dir / "c0.mp4")
    assert np.abs(frame_at(out, 0.5).astype(int) - frame_at(same, 0.5).astype(int)).mean() < 1  # la misma imagen


def test_an_upright_hdr_video_stays_upright_and_whole(media, tmp_path):
    """Albert, México: un vídeo vertical salía en un cuadro horizontal, con media imagen en negro."""
    from tm.prep import _sdr_source

    out, _ = _sdr_source(media.upright, 0.5, 1.0, tmp_path)
    info = ffprobe(out)
    assert (info.width, info.height) == (720, 1280)
    f = frame_at(out, 0.5)
    assert f[:, -f.shape[1] // 4:].mean() > 30  # su cuarto derecho tiene imagen, no negro


def test_intermediate_photo_has_motion_margin(media):
    out = intermediate(media.photo, "photo", None, None, (1920, 1080), media.dir / "p.jpg")  # la mitad de un par
    img = cv2.imread(str(out))
    assert img.shape[1] >= 1920 and img.shape[0] >= 1080
    assert img.shape[1] / img.shape[0] == pytest.approx(16 / 9, abs=0.01)


def test_intermediate_whole_photo_is_big_enough_for_the_final_zoom(media, tmp_path):
    out = intermediate(media.photo, "photo", None, None, (1920, 1080), tmp_path / "v.jpg", whole=True)
    img = cv2.imread(str(out))  # 900×1200, vertical en 16:9: entera, arranca a ×1,40 de 1080 y suma ×1,30
    assert img.shape[1] / img.shape[0] == pytest.approx(0.75, abs=0.01)
    assert img.shape[0] >= 1.40 * 1.30 * 1080
    wide = tmp_path / "w.jpg"
    cv2.imwrite(str(wide), np.full((900, 1200, 3), 128, np.uint8))
    img = cv2.imread(str(intermediate(wide, "photo", None, None, (1920, 1080), tmp_path / "w2.jpg", whole=True)))
    assert img.shape[1] >= 1.30 * 1920 and img.shape[1] / img.shape[0] == pytest.approx(4 / 3, abs=0.01)


def test_grade_filter_applies_style_color(media):
    from tm.prep import grade_filter

    g = grade_filter({"contrast": 1.06, "saturation": 1.3, "warmth": 0.05})
    dull = media.dir / "dull.mp4"  # poco saturado, para que se note la saturación
    ff("-i", media.c43, "-vf", "hue=s=0.4", "-c:v", "libx264", "-pix_fmt", "yuv420p", dull)
    plain = intermediate(dull, "video", 0, 1, (960, 540), media.dir / "ng.mp4")
    graded = intermediate(dull, "video", 0, 1, (960, 540), media.dir / "g.mp4", grade=g)
    sat = lambda p: cv2.cvtColor(frame_at(p, 0.5), cv2.COLOR_BGR2HSV)[..., 1].mean()
    assert sat(graded) > sat(plain) * 1.05
    photo = intermediate(media.photo, "photo", None, None, (960, 540), media.dir / "gp.jpg", grade=g)
    assert cv2.imread(str(photo)).shape[1] >= 960
    assert grade_filter(None) is None


def test_intermediate_slow_motion_stretches_the_clip(media):
    info = ffprobe(intermediate(media.clip, "video", 1.0, 2.0, (640, 360), media.dir / "slow.mp4", speed=0.25))
    assert info.duration == pytest.approx(4.0, abs=0.1)
    assert info.avg_frame_rate == "30/1"


def test_intermediate_ramp_is_fast_then_normal(media):
    from tm.speed import screen_seconds

    ramp = {"until": 2.0, "speed": 4.0}
    info = ffprobe(intermediate(media.clip, "video", 0.0, 4.0, (640, 360), media.dir / "ramp.mp4", ramp=ramp))
    # 2 s frenando de ×4 a ×1 (menos de lo que pide un frenado entero: frena desde el principio) + 2 s normales
    assert info.duration == pytest.approx(screen_seconds(0.0, 4.0, ramp=ramp), abs=0.05)
    assert 2.0 < info.duration < 4.0


def _ramp_speeds(media, ramp: dict, seconds: float) -> np.ndarray:
    """La velocidad de cada fotograma de un clip con `ramp`, leída de un borde que avanza 30 px por segundo de clip
    (la parte clara de cada fotograma dice de qué segundo sale)."""
    clock = media.dir / "clock30.mp4"
    if not clock.exists():
        ff("-f", "lavfi", "-i", "color=black:size=1280x72:rate=30:duration=40",
           "-vf", "geq=lum='clip(16+(T*30+40-X)*219,16,235)':cb=128:cr=128",
           "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "4", clock)
    name = "eased-" + "-".join(f"{k}{v:g}" for k, v in sorted(ramp.items())) + ".mp4"
    out = intermediate(clock, "video", 0.0, seconds, (1280, 72), media.dir / name, ramp=ramp)
    cap = cv2.VideoCapture(str(out))
    t = []
    while (ok := cap.read())[0]:
        t.append(cv2.cvtColor(ok[1], cv2.COLOR_BGR2GRAY).mean() / 255 * 1280 / 30)
    return np.diff(t) * 30


def test_a_ramp_into_slow_motion_on_a_120_fps_clip_has_no_dent(media):
    """De ×4 a ×¼ en un vídeo de 120 fps (lo que pidió Albert: frenar hasta cámara lenta si hay fotogramas de sobra):
    al final cada fotograma del montaje es uno del clip; medido, sin el diente de medio fotograma donde la mezcla
    pasa a tomar el fotograma del centro."""
    from tm.speed import source_end

    clock = media.dir / "clock120.mp4"
    ff("-f", "lavfi", "-i", "color=black:size=1280x72:rate=120:duration=8",
       "-vf", "geq=lum='clip(16+(T*120+40-X)*219,16,235)':cb=128:cr=128",
       "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "1", clock)
    ramp = {"until": 6.0, "speed": 4.0, "to": 0.25, "ease": 1.5}
    out = intermediate(clock, "video", 0.0, 7.0, (1280, 72), media.dir / "slowramp.mp4", ramp=ramp)
    cap = cv2.VideoCapture(str(out))
    t = []
    while (ok := cap.read())[0]:
        t.append(cv2.cvtColor(ok[1], cv2.COLOR_BGR2GRAY).mean() / 255 * 1280 / 120)
    speed = np.diff(t) * 30
    theory = np.diff([source_end(0.0, i / 30, ramp=ramp) for i in range(len(t))]) * 30
    assert speed[-30:-3] == pytest.approx(0.25, abs=0.02)  # el último segundo, a ×¼ y fotograma a fotograma
    k = np.flatnonzero(theory < 0.4)[0]  # de ×0,4 a ×¼: la mezcla se acaba y se toma el fotograma del centro
    assert np.abs(speed[k:-3] - theory[k:-3]).max() < 0.03
    assert np.diff(speed[k - 1:-3]).max() < 0.03  # al frenar no vuelve a acelerar (sin alinear: 0,04)


def test_a_ramp_brakes_for_as_long_as_it_says_and_in_proportion(media):
    """La rampa del paseo por la medina (×8 y frenar hasta ×1): medida fotograma a fotograma, sigue la curva de
    `tm.speed` (sin dientes ni saltos), frena durante `ease` s y a mitad de frenada va a √8 ≈ ×2,8. Antes frenaba en
    1 s y bajando en línea recta, a ×4,5 a mitad: se veía como llegar a la misma velocidad."""
    from tm.speed import EASE_S, source_end

    for ease in (EASE_S, 1.5):
        ramp = {"until": 30.0, "speed": 8.0, "ease": ease}
        speed = _ramp_speeds(media, ramp, 36.0)
        k = np.arange(len(speed) + 1)
        theory = np.diff([source_end(0.0, i / 30, ramp=ramp) for i in k]) * 30
        assert np.abs(speed[3:-3] - theory[3:-3]).max() < 0.25  # lo medido, sobre la curva teórica
        braking = (speed > 1.1) & (speed < 7.5)
        assert braking.sum() == pytest.approx(((theory > 1.1) & (theory < 7.5)).sum(), abs=2)
        assert braking.sum() > ease * 30 * 0.6  # la frenada se ve: más de media `ease` entre ×7,5 y ×1,1
        mid = np.flatnonzero(braking)[[0, -1]].mean()
        assert speed[int(mid) - 1:int(mid) + 2].mean() == pytest.approx(np.sqrt(8), abs=0.25)
        assert np.abs(np.diff(speed[3:-3])).max() < 0.5  # sin saltos de un fotograma al siguiente


@pytest.mark.parametrize("fps", [120, 240])
def test_a_slow_motion_clip_shows_each_of_its_frames_once(media, fps):
    """Un vídeo de cámara lenta a su velocidad (`tm.speed.slowmo_speed`: 30/fps) enseña cada fotograma suyo una vez:
    ni repetidos (tirones) ni saltados. Un borde que avanza 1 px por fotograma del original dice cuál es cada uno."""
    from tm.speed import slowmo_speed

    clock = media.dir / f"clock{fps}.mp4"
    ff("-f", "lavfi", "-i", f"color=black:size=640x360:rate={fps}:duration=1",
       "-vf", f"geq=lum='if(lte(X\\,N*2+40)\\,235\\,16)':cb=128:cr=128",
       "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "4", clock)
    speed = slowmo_speed(SimpleNamespace(kind="video", fps=fps))
    out = intermediate(clock, "video", 0.25, 0.75, (640, 360), media.dir / f"slow{fps}.mp4", speed=speed)
    cap = cv2.VideoCapture(str(out))
    n = []
    while (ok := cap.read())[0]:
        row = cv2.cvtColor(ok[1], cv2.COLOR_BGR2GRAY)[180]
        n.append(((row > 128).sum() - 41) / 2)  # el fotograma del original que se ve
    assert len(n) == round(0.5 / speed * 30)  # medio segundo de clip: 2 s a ¼, 4 s a ⅛
    assert np.diff(n).tolist() == [1.0] * (len(n) - 1)  # de uno en uno, del primero al último


def test_fast_motion_blends_frames_instead_of_skipping_them(media):
    # fotogramas alternos negro/blanco: saltando de 4 en 4 saldría siempre el mismo; fundiéndolos, gris
    flicker = media.dir / "flicker.mp4"
    ff("-f", "lavfi", "-i", "color=black:size=320x180:rate=30:duration=4", "-vf", "geq=lum='if(mod(N,2),255,0)':cb=128:cr=128",
       "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "10", flicker)
    fast = intermediate(flicker, "video", 0.0, 4.0, (320, 180), media.dir / "fast.mp4", speed=4.0)
    ramp = intermediate(flicker, "video", 0.0, 4.0, (320, 180), media.dir / "framp.mp4", ramp={"until": 2.0, "speed": 4.0})
    assert 60 < frame_at(fast, 0.5).mean() < 200
    assert 60 < frame_at(ramp, 0.25).mean() < 200


def test_a_whispered_line_is_brought_up_to_speaking_level(media):
    # el sonido real de un móvil puede ser un susurro (−60 dB de media): bajo la música no se oiría
    quiet = media.dir / "quiet.mp4"
    ff("-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=3", "-f", "lavfi", "-i", "sine=frequency=400:duration=3",
       "-af", "volume=0.02", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", quiet)
    out = intermediate(quiet, "video", 0.0, 3.0, (320, 180), media.dir / "loud.mp4")
    probe = subprocess.run(["ffmpeg", "-i", str(out), "-af", "volumedetect", "-f", "null", "-"],
                           capture_output=True, text=True).stderr
    mean = float(probe.split("mean_volume:")[1].split("dB")[0])
    assert mean > -30
