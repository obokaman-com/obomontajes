"""Pantallas partidas (pares) con vídeo: un vídeo vertical a un lado, junto a una foto o a otro vídeo. El lado
izquierdo usa los campos del plano (`window`, `speed`, `frame`); el derecho, los suyos (`pair_window`, `pair_speed`,
`pair_frame`). Cada lado de vídeo pasa por lo mismo que un plano de vídeo: su tramo, su velocidad, su último
fotograma quieto si no llena. Sin rampas. El par dura lo que da su vídeo más largo."""
from pathlib import Path

import pytest

from test_render import fixture_project  # noqa: F401  (fixture)
from test_timeline import EPIC, _photo, _video, analysis_120, project_with  # noqa: F401
from tm.project import EditItem, EditSpec
from tm.timeline import build


def _pair_spec(first, assets):
    rest = [_photo(f"p{i}", i + 10) for i in range(6)]
    return EditSpec(style="epic-trailer", opening="best_shot",
                    items=[first] + [EditItem(uuid=a.uuid) for a in rest]), assets + rest


def test_a_pair_with_a_video_on_the_left_takes_its_clip_span_like_a_video_shot(analysis_120):
    first = EditItem(uuid="v", pair_with="f", window=(2.0, 8.0), bars=2, speed=0.5)
    tl = build(project_with(_pair_spec(first, [_video("v", 0, 12.0), _photo("f", 1)]), analysis_120), EPIC)
    it = tl.items[0]
    assert (it.kind, it.pair_uuid) == ("pair", "f")
    assert it.t_out - it.t_in == pytest.approx(4.0)
    assert (it.src_in, it.speed) == (2.0, 0.5) and it.src_out == pytest.approx(4.0)  # 4 s a ×0,5: 2 s de clip
    assert getattr(it, "pair_src_in", None) is None  # la derecha es una foto
    assert it.motion["type"] == "kenburns"  # para la foto; el vídeo no se mueve


def test_a_pair_with_a_video_on_the_right_takes_its_own_span_and_speed(analysis_120):
    first = EditItem(uuid="f", pair_with="v", bars=2, pair_window=(1.0, 9.0), pair_speed=2.0)
    tl = build(project_with(_pair_spec(first, [_photo("f", 0), _video("v", 1, 12.0)]), analysis_120), EPIC)
    it = tl.items[0]
    assert it.src_in is None and it.src_out is None  # la izquierda es una foto
    assert (it.pair_src_in, it.pair_speed) == (1.0, 2.0) and it.pair_src_out == pytest.approx(9.0)  # 4 s a ×2
    assert not getattr(it, "pair_sound", False)
    assert it.motion["type"] == "kenburns"


def test_two_videos_each_keep_their_span_and_the_pair_has_no_motion(analysis_120):
    first = EditItem(uuid="a", pair_with="b", bars=2, window=(0.0, 3.0), pair_window=(5.0, 15.0))
    tl = build(project_with(_pair_spec(first, [_video("a", 0, 10.0), _video("b", 1, 20.0)]), analysis_120), EPIC)
    it = tl.items[0]
    assert it.t_out - it.t_in == pytest.approx(4.0)
    # la izquierda da 3 s, no llena (su último fotograma se queda quieto: lo pone el render); la derecha, sí
    assert (it.src_in, it.pair_src_in) == (0.0, 5.0) and it.src_out <= 3.0 + 1e-6
    assert it.pair_src_out == pytest.approx(9.0)
    assert it.motion == {"type": "none"}


def _props(project):
    """Props del render con un material falso que apunta qué pide cada lado."""
    from tm.render import montage_props

    asked = []

    def media(m):
        asked.append(m)
        return {"file": f"{m.kind}-{m.uuid}.{'mp4' if m.kind == 'video' else 'jpg'}"}

    return montage_props(project, "draft", media, None), asked


def test_the_render_prepares_each_video_side_like_a_video_shot_at_half_width(analysis_120):
    first = EditItem(uuid="v", pair_with="f", window=(2.0, 8.0), bars=2, speed=0.5, frame=[0.3, 0.5])
    p = project_with(_pair_spec(first, [_video("v", 0, 12.0), _photo("f", 1)]), analysis_120)
    p = p.model_copy(update={"timeline": build(p, EPIC)})
    props, asked = _props(p)
    entry = props["items"][0]
    assert entry["kind"] == "pair" and entry["sides"] == ["video", "photo"]
    assert (entry["file"], entry["pair_file"]) == ("video-v.mp4", "photo-f.jpg")
    left, right = asked[0], asked[1]
    half = ((props["width"] - props["pairGap"]) // 2, props["height"])
    assert (left.kind, left.size, left.src_in, left.speed, left.frame, left.hold) == ("video", half, 2.0, 0.5, [0.3, 0.5], 0.0)
    # 2 s de clip para 4 s de plano, y lo que sigue bajo la transición siguiente (a ×0,5), como un clip suelto
    assert left.src_out == pytest.approx(4.0 + entry["extend"] / 30 * 0.5, abs=1e-3)
    assert (right.kind, right.size, right.half) == ("photo", half, True)


def test_a_video_side_that_runs_out_holds_its_last_frame(analysis_120):
    first = EditItem(uuid="a", pair_with="b", bars=2, window=(0.0, 3.0), pair_window=(5.0, 15.0))
    p = project_with(_pair_spec(first, [_video("a", 0, 3.0), _video("b", 1, 20.0)]), analysis_120)
    p = p.model_copy(update={"timeline": build(p, EPIC)})
    props, asked = _props(p)
    assert props["items"][0]["sides"] == ["video", "video"]
    a, b = asked[0], asked[1]
    assert a.kind == b.kind == "video" and a.size == b.size
    assert a.hold > 0.5 and b.hold == 0.0  # 3 s de clip (frenado lo que se puede) para 4 s: el resto, quieto


def test_a_pair_of_photos_sends_what_it_always_sent(analysis_120):
    first = EditItem(uuid="f", pair_with="g", bars=2)
    p = project_with(_pair_spec(first, [_photo("f", 0), _photo("g", 1)]), analysis_120)
    p = p.model_copy(update={"timeline": build(p, EPIC)})
    entry = _props(p)[0]["items"][0]
    assert "sides" not in entry and entry["file"] == "photo-f.jpg" and entry["pair_file"] == "photo-g.jpg"


def test_a_pair_sounds_only_on_the_side_that_was_asked(analysis_120):
    def entry(**kw):
        first = EditItem(uuid="a", pair_with="b", bars=2, window=(0.0, 3.0), pair_window=(5.0, 9.0), **kw)
        p = project_with(_pair_spec(first, [_video("a", 0, 10.0), _video("b", 1, 20.0)]), analysis_120)
        p = p.model_copy(update={"timeline": build(p, EPIC)})
        return _props(p)[0]["items"][0]

    assert "soundSide" not in entry()  # sin sonido, de entrada
    assert entry(natural_audio=0.6)["soundSide"] == 0 and entry(natural_audio=0.6)["natural_audio"] == 0.6
    assert entry(natural_audio=0.6, pair_sound=True)["soundSide"] == 1


def test_a_photo_side_has_no_sound_to_give(analysis_120):
    first = EditItem(uuid="f", pair_with="v", bars=2, pair_window=(1.0, 5.0), natural_audio=0.6)
    p = project_with(_pair_spec(first, [_photo("f", 0), _video("v", 1, 12.0)]), analysis_120)
    p = p.model_copy(update={"timeline": build(p, EPIC)})
    assert "soundSide" not in _props(p)[0]["items"][0]


def test_the_live_preview_plays_each_video_side_from_its_original(analysis_120, tmp_path, monkeypatch):
    """Como un plano de vídeo: el original, desde su punto (`trimBefore`), a su velocidad, con su final quieto y su
    encuadre; los del lado derecho, con `pair_` delante."""
    import tm.photos_source
    from tm.render import preview_props

    monkeypatch.setattr(tm.photos_source, "edit_stamps", lambda uuids: {})
    first = EditItem(uuid="a", pair_with="b", bars=2, window=(0.0, 3.0), pair_window=(5.0, 13.0), pair_speed=2.0,
                     pair_frame=[0.4, 0.5])
    spec, assets = _pair_spec(first, [_video("a", 0, 3.0), _video("b", 1, 20.0)])
    for a in assets[:2]:
        (tmp_path / f"{a.uuid}.mov").write_bytes(b"")
        a.original = str(tmp_path / f"{a.uuid}.mov")
    p = project_with((spec, assets), analysis_120)
    p = p.model_copy(update={"timeline": build(p, EPIC)})
    entry = preview_props(p)["items"][0]
    assert entry["sides"] == ["video", "video"]
    assert (entry["file"], entry["pair_file"]) == (str(tmp_path / "a.mov"), str(tmp_path / "b.mov"))
    it = p.timeline.items[0]
    assert it.speed < 1  # 3 s para 4: frenado lo que se puede, como un plano de vídeo, y quieto al final
    assert (entry["trimBefore"], entry["playbackRate"]) == (0, it.speed) and entry["hold"] > 0
    assert (entry["pair_trimBefore"], entry["pair_playbackRate"], entry["pair_hold"]) == (150, 2.0, 0)
    assert entry["pair_crop"] == [0.4, 0.5]


def _clock(path, w, h, fps, seconds, step, hz):
    """Un vídeo que enseña su número de fotograma (una barra blanca en x = step·n), con un tono de `hz`."""
    import subprocess

    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i",
                    f"color=black:s={w}x{h}:r={fps}:d={seconds},format=yuv420p,"
                    f"geq=lum='if(between(X\\,{step}*N\\,{step}*N+{step * 3 // 2})\\,235\\,16)':cb=128:cr=128",
                    "-f", "lavfi", "-i", f"sine=f={hz}:d={seconds}:sample_rate=48000", "-c:v", "libx264",
                    "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(path)], check=True)


@pytest.mark.slow
def test_tm_renders_a_pair_of_videos_natively_each_at_its_speed_with_the_short_one_held(fixture_project, monkeypatch):
    """`tm render` (borrador, motor nativo, sus intermedios de verdad) de un par de dos vídeos, medido fotograma a
    fotograma: a la izquierda, un vídeo de 60 fps a ×0,5 (un fotograma suyo por cada uno del montaje: la barra avanza
    un paso por fotograma desde el 30); a la derecha, uno de 1 s a ×1 que se queda quieto en su último fotograma el
    segundo que le falta. Cada barra en su mitad, sin pasar a la otra. Suena solo la derecha (880 Hz; la izquierda
    lleva 440)."""
    import json

    import numpy as np

    from tm.config import project_dir
    from tm.project import Asset, Timeline, TimelineItem, save
    from tm.render import read_status, run

    monkeypatch.setenv("TM_ENGINE", "nativo")
    src = Path(fixture_project.assets[0].original).parent
    half, step = 478, 4  # (960 − 4) / 2 en el borrador
    _clock(src / "L.mp4", half, 540, 60, 3, step, 440)
    _clock(src / "R.mp4", half, 540, 30, 1, step, 880)
    t0 = fixture_project.assets[0].created
    videos = [Asset(uuid=u, kind="video", filename=f"{u}.mp4", created=t0, width=half, height=540, duration=d, fps=f,
                    original=str(src / f"{u}.mp4")) for u, d, f in (("L", 3.0, 60.0), ("R", 1.0, 30.0))]
    tl = Timeline(fps=30, duration=2.0, music_id="m", music_offset=0.0, items=[
        TimelineItem(uuid="L", pair_uuid="R", kind="pair", t_in=0, t_out=2.0, src_in=0.5, src_out=1.5, speed=0.5,
                     motion={"type": "none"}, natural_audio=0.8, pair_src_in=0.0, pair_src_out=1.0, pair_speed=1.0,
                     pair_sound=True)])
    p = fixture_project.model_copy(update={"assets": fixture_project.assets + videos, "timeline": tl})
    save(p)
    out = run(p, "draft")
    status = read_status(p.slug, "draft")
    assert status["engine"] == "nativo" and not status.get("fallback")
    props = json.loads((project_dir(p.slug) / "cache" / "draft" / "props.json").read_text())
    assert props["items"][0]["sides"] == ["video", "video"] and props["items"][0]["soundSide"] == 1

    raw = subprocess_out(["ffmpeg", "-v", "error", "-i", str(out), "-f", "rawvideo", "-pix_fmt", "gray", "-"])
    frames = np.frombuffer(raw, np.uint8).reshape(-1, 540, 960).astype(float)
    assert len(frames) == 60

    def bar(f, x0, x1):  # dónde empieza la barra (el centro de su brillo, menos media barra); None si no hay
        m = f[60:480, x0:x1].mean(0) - 16
        m[m < 40] = 0
        return None if m.sum() == 0 else float((np.arange(len(m)) * m).sum() / m.sum()) - (step * 3 // 2 - 1) / 2

    measured = {"izquierda": [], "derecha": []}
    for k in range(2, 58):  # sin el primer y el último par de fotogramas (entrada y fundido final)
        left, right = bar(frames[k], 0, half), bar(frames[k], half + 4, 960)
        measured["izquierda"].append(left)
        measured["derecha"].append(right)
        assert left == pytest.approx(step * (30 + k), abs=1.5), ("izquierda", k, left)
        assert right == pytest.approx(step * min(k, 29), abs=1.5), ("derecha", k, right)
    (project_dir(p.slug) / "medido.json").write_text(json.dumps(measured))

    pcm = np.frombuffer(subprocess_out(["ffmpeg", "-v", "error", "-i", str(out), "-vn", "-ac", "1", "-ar", "48000",
                                        "-f", "f32le", "-"]), np.float32)[4800:4800 + 48000]
    spec = np.abs(np.fft.rfft(pcm))
    hz = np.fft.rfftfreq(len(pcm), 1 / 48000)
    level = {f: spec[(hz > f - 5) & (hz < f + 5)].max() for f in (220, 440, 880)}
    assert level[880] > 10 * level[440], level  # suena la derecha; la izquierda, no


def subprocess_out(cmd):
    import subprocess

    return subprocess.run(cmd, capture_output=True, check=True).stdout


# ---- En el storyboard: agrupar y desagrupar con vídeos, y el sonido y la cámara lenta de cada lado ----
# board_project: p0 («Llegada»), v (vídeo, 1–5 s), p1 (★), p2 («Cumbre»), p3; fuera: además w (vídeo) en la despensa.

from test_board import _shot, board_project, fuera, pairs  # noqa: E402,F401  (fixtures)
from tm.project import load, save  # noqa: E402


def test_group_takes_a_video_with_its_span_speed_and_frame_and_without_its_sound(pairs, capsys):
    p = load("t")
    v = p.edit.items[1]
    v.speed, v.frame, v.natural_audio = 0.5, [0.3, 0.5], 0.6
    save(p)
    code, out = _shot(capsys, "1", "--group", "right")
    assert code == 0 and out["said"].startswith("Plano 1 con una foto y un vídeo;")
    it = load("t").edit.items[0]
    assert (it.uuid, it.pair_with, it.pair_window, it.pair_speed, it.pair_frame) == ("p0", "v", (1.0, 5.0), 0.5, [0.3, 0.5])
    assert it.natural_audio == 0 and not it.pair_sound  # en un par, de entrada mudo
    s = out["board"]["shots"][0]
    assert s["kind"] == "pair" and [x["kind"] for x in s["sides"]] == ["photo", "video"]
    assert (s["sides"][1]["uuid"], s["sides"][1]["speed"], s["sides"][1]["sound"]) == ("v", 0.5, False)


def test_ungroup_gives_the_video_back_with_its_sound_as_it_was(pairs, capsys):
    p = load("t")
    v = p.edit.items[1]
    v.speed, v.frame, v.natural_audio = 0.5, [0.3, 0.5], 0.6
    save(p)
    assert _shot(capsys, "2", "--group", "left")[0] == 0  # v a la derecha de p0
    assert _shot(capsys, "1", "--ungroup")[0] == 0
    p0, v = load("t").edit.items[:2]
    assert (v.uuid, v.window, v.speed, v.frame, v.natural_audio) == ("v", (1.0, 5.0), 0.5, [0.3, 0.5], 0.6)
    assert (p0.pair_with, p0.pair_window, p0.pair_speed, p0.pair_frame, p0.pair_sound) == (None, None, 1.0, None, False)


def test_a_video_on_the_left_gets_its_sound_and_ramp_back_on_ungroup(pairs, capsys):
    p = load("t")
    v = p.edit.items[1]
    v.natural_audio, v.ramp = 0.6, {"until": 3.0, "speed": 4}
    save(p)
    code, out = _shot(capsys, "2", "--group", "right")  # v y p1
    assert code == 0 and "sin su rampa" in out["said"]
    it = load("t").edit.items[1]
    assert (it.pair_with, it.ramp, it.natural_audio) == ("p1", None, 0)  # un par no lleva rampa
    assert _shot(capsys, "2", "--ungroup")[0] == 0
    v = load("t").edit.items[1]
    assert (v.ramp, v.natural_audio) == ({"until": 3.0, "speed": 4}, 0.6)


def test_ungrouping_a_scripted_pair_gives_the_right_video_its_span(pairs, capsys):
    p = load("t")
    p.edit.items[0].pair_with, p.edit.items[0].pair_window, p.edit.items[0].pair_speed = "v", (2.0, 4.0), 0.5
    p.edit.items[0].natural_audio, p.edit.items[0].pair_sound = 0.7, True
    del p.edit.items[1]
    save(p)
    assert _shot(capsys, "1", "--ungroup")[0] == 0
    p0, v = load("t").edit.items[:2]
    assert (v.uuid, v.window, v.speed, v.natural_audio) == ("v", (2.0, 4.0), 0.5, 0.7)  # sonaba la derecha
    assert p0.natural_audio == 0


def _two_videos():
    """El plano 2: v a la izquierda y w a la derecha."""
    p = load("t")
    it = p.edit.items[1]
    it.pair_with, it.pair_window = "w", (6.0, 9.0)
    save(p)


def test_only_one_side_of_two_videos_sounds(fuera, capsys):
    _two_videos()
    code, err = _shot(capsys, "2", "--sound", "on")
    assert code == 2 and "El plano 2 tiene dos vídeos: di cuál (--side left|right)." in err
    code, out = _shot(capsys, "2", "--sound", "on", "--side", "right")
    assert code == 0 and out["said"].startswith("Plano 2 (w, a la derecha) con su sonido")
    it = load("t").edit.items[1]
    assert it.natural_audio > 0 and it.pair_sound
    assert [x["sound"] for x in out["board"]["shots"][1]["sides"]] == [False, True]
    code, err = _shot(capsys, "2", "--sound", "on", "--side", "left")
    assert code == 2 and "El plano 2 ya suena por la derecha: quítale antes ese sonido." in err
    assert _shot(capsys, "2", "--sound", "off", "--side", "right")[0] == 0
    assert load("t").edit.items[1].natural_audio == 0


def test_a_photo_side_has_no_sound_switch(pairs, capsys):
    assert _shot(capsys, "1", "--group", "right")[0] == 0  # p0 y v
    code, err = _shot(capsys, "1", "--sound", "on", "--side", "left")
    assert code == 2 and "El lado izquierdo del plano 1 es una foto: no tiene sonido." in err
    code, out = _shot(capsys, "1", "--sound", "on")  # un solo vídeo: ese
    assert code == 0 and load("t").edit.items[0].pair_sound


def test_each_slow_motion_side_has_its_switch(fuera, capsys):
    from test_slowmo import _fps

    _fps("w", 120)
    _two_videos()
    s = _shot(capsys, "2", "--slow", "off", "--side", "right")[1]["board"]["shots"][1]
    assert s["sides"][0]["slowmo"] is None and s["sides"][1]["slowmo"] == {"on": False, "speed": 0.25}
    code, out = _shot(capsys, "2", "--slow", "on", "--side", "right")
    assert code == 0 and load("t").edit.items[1].pair_speed == 0.25
    assert out["board"]["shots"][1]["sides"][1]["slowmo"]["on"] is True


def test_ungroup_gives_the_right_video_its_ramp_back(pairs, capsys):
    p = load("t")
    p.edit.items[1].ramp = {"until": 3.0, "speed": 4}
    save(p)
    assert _shot(capsys, "2", "--group", "left")[0] == 0  # v, a la derecha de p0: sin su rampa en el par
    assert load("t").edit.items[0].ramp is None
    assert _shot(capsys, "1", "--ungroup")[0] == 0
    assert load("t").edit.items[1].ramp == {"until": 3.0, "speed": 4}


def test_undoing_an_ungroup_gives_the_pair_back_with_its_sound(pairs, capsys):
    """«Deshacer» tras desagrupar vuelve a juntar los dos (`--group right`): el par, como era, con el lado que sonaba."""
    assert _shot(capsys, "1", "--group", "right")[0] == 0  # p0 y v
    assert _shot(capsys, "1", "--sound", "on")[0] == 0
    level = load("t").edit.items[0].natural_audio
    assert _shot(capsys, "1", "--ungroup")[0] == 0
    code, out = _shot(capsys, "1", "--group", "right")
    it = load("t").edit.items[0]
    assert code == 0 and (it.pair_with, it.natural_audio, it.pair_sound) == ("v", level, True)
    assert getattr(it, "pair_undo", None) is None  # se gasta
