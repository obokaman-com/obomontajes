import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path

import cv2
import numpy as np
import pytest
import soundfile as sf

from conftest import make_project
from test_video import ffprobe, frame_at, has_black_bars
from tm.project import Asset, MusicCandidate, Timeline, TimelineItem, save
from tm.render import prepare, run

T0 = datetime(2026, 11, 29, 12, 0, tzinfo=timezone(timedelta(hours=1)))


def ff(*args):
    subprocess.run(["ffmpeg", "-v", "error", "-y", *map(str, args)], check=True)


@pytest.fixture
def fixture_project(tmp_path, tmp_tm_home):
    d = tmp_path / "src"
    d.mkdir()
    for k, color in (("p1", (40, 120, 200)), ("p2", (200, 160, 60))):
        img = np.full((1500, 2000, 3), color, np.uint8)
        cv2.circle(img, (1000, 750), 400, (255, 255, 255), -1)
        cv2.imwrite(str(d / f"{k}.jpg"), img)
    ff("-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=4", "-f", "lavfi", "-i", "sine=f=440:d=4",
       "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", d / "clip.mp4")
    t = np.arange(10 * 44100) / 44100
    sf.write(d / "song.wav", 0.2 * np.sin(2 * np.pi * 220 * t), 44100)

    def photo(u):
        return Asset(uuid=u, kind="photo", filename=f"{u}.jpg", created=T0, width=2000, height=1500,
                     original=str(d / f"{u}.jpg"))

    assets = [photo("p1"), photo("p2"),
              Asset(uuid="c1", kind="video", filename="clip.mp4", created=T0, width=1280, height=720, duration=4,
                    original=str(d / "clip.mp4"))]
    music = MusicCandidate(id="m", title="t", url="u", reason="r", path=str(d / "song.wav"), status="chosen")
    kb = {"type": "kenburns", "from": 1.0, "to": 1.08, "pan": "center", "easing": "easeInOutCubic"}
    tl = Timeline(fps=30, duration=4.0, music_id="m", music_offset=2.0, items=[
        TimelineItem(uuid="p1", kind="photo", t_in=0, t_out=1.5, motion=kb),
        TimelineItem(uuid="c1", kind="video", t_in=1.5, t_out=3.0, src_in=1.0, src_out=2.5, motion={"type": "none"}),
        TimelineItem(uuid="p2", kind="photo", t_in=3.0, t_out=4.0, motion=kb),
    ])
    return make_project("demo").model_copy(update={"assets": assets, "music": [music], "timeline": tl})


def test_prepare_writes_props_and_intermediates(fixture_project):
    props = prepare(fixture_project, "draft")
    import json

    data = json.loads(props.read_text())
    assert (data["width"], data["height"], data["fps"], data["durationInFrames"]) == (960, 540, 30, 120)
    assert [i["from"] for i in data["items"]] == [0, 45, 90]
    assert all((props.parent / i["file"]).exists() for i in data["items"])
    assert (props.parent / data["audio"]).exists()


def test_a_fixed_montage_renders_the_cuts_of_the_current_grid(fixture_project):
    """La línea de tiempo guardada es de antes (otro motor, otra rejilla): en duración fija el render la rehace, como
    la vista previa, y corta en los compases de ahora (3 Cortos de un compás de 2 s desde el 2), no en los guardados."""
    import json

    from tm.project import EditItem, EditSpec, MusicAnalysis

    beats = np.arange(0.0, 10.0, 0.5)
    a = MusicAnalysis(bpm=120, beats=beats.tolist(), downbeats=beats[::4].tolist(), sections=[], energy=[0.5] * 100,
                      energy_hz=10, duration=10.0)
    p = fixture_project
    p.music = [p.music[0].model_copy(update={"analysis": a, "window": (2.0, 8.0)})]
    p.edit = EditSpec(style="epic-trailer", opening="best_shot", lengths="steps",
                      items=[EditItem(uuid=u, bars=1) for u in ("p1", "c1", "p2")])
    data = json.loads(prepare(p, "draft").read_text())
    assert data["durationInFrames"] == 180
    assert [i["from"] for i in data["items"]] == [0, 60, 120]
    assert p.timeline.duration == pytest.approx(6.0)  # la que usan las franjas del borrador


@pytest.mark.slow
def test_render_draft_fixture(fixture_project):
    save(fixture_project)  # run anota el render en el proyecto guardado
    out = run(fixture_project, "draft")
    info = ffprobe(out)
    assert (info.width, info.height, info.r_frame_rate) == (960, 540, "30/1")
    assert info.duration == pytest.approx(4, abs=0.1) and info.has_audio
    for t in (0.5, 2, 3.5):
        f = frame_at(out, t)
        assert cv2.cvtColor(f, cv2.COLOR_BGR2GRAY).mean() > 10
    assert not has_black_bars(out)
    assert out.name == "demo-borrador.mp4"
    assert fixture_project.renders[-1]["quality"] == "draft"


PAIR_T = 3.75


@pytest.fixture
def fixture_project_fx(fixture_project):
    kb = {"type": "kenburns", "from": 1.0, "to": 1.08, "pan": "left", "easing": "easeInOutCubic"}
    tl = Timeline(fps=30, duration=6.0, music_id="m", music_offset=0.0, items=[
        TimelineItem(uuid="p1", kind="photo", t_in=0, t_out=1.5, motion=kb, transition_in="dip"),
        TimelineItem(uuid="c1", kind="video", t_in=1.5, t_out=3.0, src_in=0.5, src_out=2.0, motion={"type": "none"},
                     transition_in="crossfade", natural_audio=0.8),
        TimelineItem(uuid="p1", pair_uuid="p2", kind="pair", t_in=3.0, t_out=4.5, motion=kb, transition_in="whip"),
        TimelineItem(uuid="p2", kind="photo", t_in=4.5, t_out=6.0, motion=kb, accent="punch"),
    ], titles=[{"text": "Sant Pau d'Ordal", "sub": "29 de noviembre de 2026", "t_in": 4.0, "t_out": 6.0}],
       fade_out=1.0)
    return fixture_project.model_copy(update={"timeline": tl})


def test_prepare_extends_outgoing_shot_under_soft_transitions(fixture_project_fx):
    import json

    data = json.loads(prepare(fixture_project_fx, "draft").read_text())
    by_from = {i["from"]: i for i in data["items"]}
    assert by_from[0]["extend"] > 0          # la foto sigue debajo del fundido del clip
    assert by_from[45]["extend"] > 0         # el clip sigue debajo del barrido del par
    assert by_from[90]["extend"] == 0        # al acento le sigue nada: corte seco
    assert by_from[90]["pair_file"]


@pytest.mark.slow
def test_render_with_fx(fixture_project_fx):
    save(fixture_project_fx)
    out = run(fixture_project_fx, "draft")
    assert ffprobe(out).duration == pytest.approx(6, abs=0.1)
    assert not has_black_bars(frame_at(out, PAIR_T + 0.5))
    first = cv2.cvtColor(frame_at(out, 0.0), cv2.COLOR_BGR2GRAY).mean()
    later = cv2.cvtColor(frame_at(out, 1.0), cv2.COLOR_BGR2GRAY).mean()
    assert first < 12 and later > 40  # arranca desde negro
    end = cv2.cvtColor(frame_at(out, 5.95), cv2.COLOR_BGR2GRAY).mean()
    assert end < 15  # y acaba fundiendo a negro


def test_prepare_hands_the_titles_the_system_font(fixture_project_fx):
    """El navegador del render no conoce -apple-system (cae en Helvetica Neue): tm le da la fuente del sistema, SF Pro,
    en su carpeta pública, y el rótulo la carga por su nombre. La vista previa no la recibe: su navegador ya la tiene."""
    import json

    props = prepare(fixture_project_fx, "draft")
    data = json.loads(props.read_text())
    assert data["titleFont"] == "SFNS.ttf"
    assert (props.parent / "SFNS.ttf").read_bytes()[:4] == Path("/System/Library/Fonts/SFNS.ttf").read_bytes()[:4]


def _title_widths(text: str, px: float) -> tuple[float, float]:
    """Ancho de `text` a `px` en SF Pro semibold (600, como el CSS) y en Helvetica Neue Bold."""
    from PIL import ImageFont

    sf = ImageFont.truetype("/System/Library/Fonts/SFNS.ttf", round(px))
    sf.set_variation_by_axes([600 if a["name"] == b"Weight" else px if a["name"] == b"Optical Size" else a["default"]
                              for a in sf.get_variation_axes()])
    hv = ImageFont.truetype("/System/Library/Fonts/HelveticaNeue.ttc", round(px), index=1)
    return sf.getlength(text), hv.getlength(text)


@pytest.mark.slow
def test_titles_render_in_sf_pro(fixture_project_fx):
    """Medido en el vídeo: la línea grande del rótulo mide lo que mide en SF Pro, no en Helvetica Neue (un 8 % más
    ancha), que es lo que salía antes."""
    save(fixture_project_fx)
    out = run(fixture_project_fx, "draft")
    f = frame_at(out, 4.8)  # el rótulo, entero desde 4,5 s; el fundido final empieza en 5
    h, w = f.shape[:2]
    white = (f.min(axis=2) > 215)[int(h * 0.78):, : int(w * 0.34)]  # la franja del rótulo, sin el círculo de la foto
    rows = np.flatnonzero(white.any(axis=1))
    bands = np.split(rows, np.flatnonzero(np.diff(rows) > 2) + 1)
    big = max(bands, key=len)  # la línea grande (la pequeña, en mayúsculas, es más baja)
    cols = np.flatnonzero(white[big].any(axis=0))
    measured = cols[-1] - cols[0] + 1
    sf, hv = _title_widths("Sant Pau d'Ordal", h * 0.058)
    sf -= 0.01 * h * 0.058 * len("Sant Pau d'Ordal")  # letter-spacing: -0.01em
    assert measured == pytest.approx(sf, rel=0.04), (measured, sf, hv)
    assert measured < hv * 0.95


def test_intermediate_cache_depends_on_grade(fixture_project, monkeypatch):
    import json

    import tm.render as render

    base = render.style_for(fixture_project)
    a = json.loads(prepare(fixture_project, "draft").read_text())["items"][0]["file"]
    monkeypatch.setattr(render, "style_for", lambda p: {**base, "color": {"contrast": 1.2, "saturation": 0.6}})
    b = json.loads(prepare(fixture_project, "draft").read_text())["items"][0]["file"]
    assert a != b


def test_variants_get_their_own_file_and_leave_the_project_alone(fixture_project, no_remotion):
    from tm.project import load, save
    from tm.render import output_path

    assert output_path(fixture_project, "draft", variant="dinamico").name == "demo-dinamico-borrador.mp4"
    save(fixture_project)
    out = run(fixture_project, "draft", variant="dinamico")
    assert out.name == "demo-dinamico-borrador.mp4" and out.exists()
    assert load("demo").renders == []


def test_photos_are_framed_and_zoomed_on_the_group(fixture_project, monkeypatch):
    import json

    import tm.focus

    monkeypatch.setattr(tm.focus, "detect", lambda path: {"faces": [[0.45, 0.05, 0.1, 0.1]] if "p1" in path.name
                                                          else [], "people": [], "salient": []})
    items = json.loads(prepare(fixture_project, "draft").read_text())["items"]
    framed, plain = items[0], items[2]
    assert framed["file"] == framed["file"].replace("_c0", "")  # la foto entera, sin recorte hacia el grupo
    start, end = framed["motion"]["start"], framed["motion"]["end"]
    assert start[2] == 1.0 and start[1] < 0.5  # todo el ancho, ya con el grupo dentro (4:3 en 16:9 recorta arriba)
    assert end[1] < 0.5 and end[2] < 1  # y se acerca al grupo, arriba
    assert plain["motion"]["end"][:2] == [0.5, 0.5]
    assert framed["motion"]["fit"] == "cover" and "crop" not in framed


def test_a_photo_with_another_shape_is_shown_whole_over_its_own_blur(fixture_project, monkeypatch):
    import json

    import tm.focus
    from tm import config

    monkeypatch.setattr(tm.focus, "detect", lambda path: {"faces": [], "people": [], "salient": []})
    src = Path(fixture_project.assets[0].original).with_name("tall.jpg")
    cv2.imwrite(str(src), np.full((2000, 1500, 3), (90, 140, 200), np.uint8))
    fixture_project.assets.append(fixture_project.assets[0].model_copy(
        update={"uuid": "p3", "width": 1500, "height": 2000, "original": str(src)}))
    fixture_project.timeline.items[2].uuid = "p3"
    items = json.loads(prepare(fixture_project, "draft").read_text())["items"]
    assert items[0]["motion"]["fit"] == "cover"  # 4:3 en 16:9: llena el cuadro
    tall = items[2]
    assert tall["motion"]["fit"] == "contain" and tall["motion"]["aspect"] == pytest.approx(0.75, abs=2e-3)
    img = cv2.imread(str(config.project_dir("demo") / "cache" / "draft" / tall["file"]))
    assert img.shape[1] / img.shape[0] == pytest.approx(0.75, abs=0.01)  # entera: sin recortar
    assert img.shape[0] >= 1.40 * 1.30 * 540  # y con resolución para el zoom final


def test_prepare_applies_clip_speed(fixture_project):
    import json

    from test_video import ffprobe

    c1 = fixture_project.timeline.items[1]
    c1.speed, c1.src_in, c1.src_out = 0.25, 1.0, 1.375  # 0,375 s de clip llenan 1,5 s en pantalla
    data = json.loads(prepare(fixture_project, "draft").read_text())
    f = next(i["file"] for i in data["items"] if i["uuid"] == "c1")
    d = ffprobe(fixture_project_dir(fixture_project) / f).duration
    assert 1.48 <= d <= 1.65  # cubre el plano entero; lo que sobre por redondeo de fotogramas no se ve


def fixture_project_dir(p):
    from tm import config

    return config.project_dir(p.slug) / "cache" / "draft"


def test_a_video_can_be_framed_off_centre(fixture_project):
    import json

    plain = next(i["file"] for i in json.loads(prepare(fixture_project, "draft").read_text())["items"] if i["uuid"] == "c1")
    fixture_project.timeline.items[1].frame = [0.5, 0.8]  # un vertical cuyo momento bueno está abajo
    framed = next(i["file"] for i in json.loads(prepare(fixture_project, "draft").read_text())["items"] if i["uuid"] == "c1")
    assert framed != plain and "_c0.500-0.800" in framed


def _edited_export(monkeypatch, fixture_project, stamp=77):
    """Fotos dice que p1 está editada: la exportación (falsa) deja su versión editada, girada en vertical."""
    import tm.photos_source as ps

    calls = []

    def export(uuids, dest, db=None):
        calls.append(list(uuids))
        out = ps.edited_dir(dest / "p1", stamp) / "p1_edited.jpg"
        out.parent.mkdir(parents=True, exist_ok=True)
        cv2.imwrite(str(out), np.full((2000, 1500, 3), (10, 200, 10), np.uint8))
        return {"p1": out}

    monkeypatch.setattr(ps, "edit_stamps", lambda uuids, library=None: {"p1": stamp} if "p1" in uuids else {})
    monkeypatch.setattr(ps, "export_originals", export)
    return calls


def test_a_photo_edited_in_photos_is_drawn_as_edited(fixture_project, monkeypatch):
    import json

    import tm.focus

    monkeypatch.setattr(tm.focus, "detect", lambda path: {"faces": [], "people": [], "salient": []})
    calls = _edited_export(monkeypatch, fixture_project)
    items = json.loads(prepare(fixture_project, "draft").read_text())["items"]
    assert calls == [["p1"]]  # solo la editada; el clip y la otra foto siguen con su original
    assert "edited-77" in fixture_project.assets[0].original
    assert "_e77" in items[0]["file"] and "_e77" not in items[2]["file"]  # otro archivo que el de antes de editarla
    # el encuadre sale de la foto que se dibuja (la editada es vertical), no de las medidas del elemento
    assert items[0]["motion"]["aspect"] == pytest.approx(0.75, abs=2e-3) and items[0]["motion"]["fit"] == "contain"
    prepare(fixture_project, "draft")
    assert calls == [["p1"]]  # ya está: no se vuelve a exportar


def test_a_video_edited_in_photos_without_new_timing_is_drawn_edited(fixture_project, monkeypatch):
    """Albert, México: un vídeo girado en Fotos salía tumbado. Se vuelve a exportar su versión editada, su intermedio
    es otro archivo y su copia ligera y sus miniaturas se rehacen con ella."""
    import json
    import subprocess

    import tm.photos_source as ps
    from tm import config

    calls = []

    def export(uuids, dest, db=None):
        calls.append(list(uuids))
        out = ps.edited_dir(dest / "c1", 5) / "clip.mov"
        out.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=720x1280:rate=30:duration=4",
                        "-c:v", "libx264", "-pix_fmt", "yuv420p", str(out)], check=True)  # girada: en vertical
        return {"c1": out}

    monkeypatch.setattr(ps, "edit_stamps", lambda uuids, library=None: {"c1": 5} if "c1" in uuids else {})
    monkeypatch.setattr(ps, "same_timing", lambda uuids, library=None: {"c1"} & set(uuids))
    monkeypatch.setattr(ps, "export_originals", export)
    cache = config.project_dir(fixture_project.slug) / "cache"
    proxy, thumb = cache / "proxy" / "c1.mp4", cache / "board" / "c1_1.30.jpg"
    for f in (proxy, thumb):
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(b"de antes de editarlo")
    items = json.loads(prepare(fixture_project, "draft").read_text())["items"]
    assert calls == [["c1"]] and "edited-5" in fixture_project.assets[2].original
    assert "_e5" in items[1]["file"]
    assert not thumb.exists() and proxy.read_bytes() != b"de antes de editarlo"  # se rehacen con la editada
    prepare(fixture_project, "draft")
    assert calls == [["c1"]]  # ya está


def test_an_upright_hdr_video_gets_a_new_intermediate(fixture_project, tmp_path):
    """Un vídeo vertical en HDR que el conversor sacó tumbado (11-12-2026) no reutiliza ese intermedio: otra clave."""
    import json

    hdr, src = tmp_path / "hdr.mov", tmp_path / "upright.mov"
    ff("-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=4", "-c:v", "libx265", "-pix_fmt", "yuv420p10le",
       "-tag:v", "hvc1", "-color_primaries", "bt2020", "-color_trc", "arib-std-b67", "-colorspace", "bt2020nc",
       "-x265-params", "log-level=error", hdr)
    ff("-display_rotation", "90", "-i", hdr, "-c", "copy", "-color_primaries", "bt2020", "-color_trc", "arib-std-b67",
       "-colorspace", "bt2020nc", src)  # girado con la matriz, como el iPhone
    fixture_project.assets[2] = fixture_project.assets[2].model_copy(update={"original": str(src)})
    items = json.loads(prepare(fixture_project, "draft").read_text())["items"]
    assert "_u" in items[1]["file"]


def test_a_slow_motion_video_edited_in_photos_keeps_its_original(fixture_project, monkeypatch):
    import tm.photos_source as ps

    monkeypatch.setattr(ps, "edit_stamps", lambda uuids, library=None: {"c1": 5} if "c1" in uuids else {})
    monkeypatch.setattr(ps, "same_timing", lambda uuids, library=None: set())
    monkeypatch.setattr(ps, "export_originals", lambda *a, **k: pytest.fail("no se vuelve a exportar"))
    before = fixture_project.assets[2].original
    prepare(fixture_project, "draft")
    assert fixture_project.assets[2].original == before


def test_photo_framing_comes_from_the_file_drawn_in_the_preview_too(fixture_project, monkeypatch):
    from tm.render import preview_props

    a = fixture_project.assets[0]
    fixture_project.assets[0] = a.model_copy(update={"width": 1500, "height": 2000})  # el elemento dice vertical
    item = preview_props(fixture_project)["items"][0]
    assert item["motion"]["aspect"] == pytest.approx(4 / 3, abs=1e-3) and item["motion"]["fit"] == "cover"


def test_a_photo_without_dimensions_stays_still_and_centred(fixture_project):
    from tm.render import montage_props

    fixture_project.assets[0] = fixture_project.assets[0].model_copy(update={"width": 0, "height": 0})
    props = montage_props(fixture_project, "draft", lambda m: {"file": "", "look": None}, None)
    m = props["items"][0]["motion"]
    assert m["start"] == m["end"] == [0.5, 0.5, 1.0] and m["fit"] == "cover"


def test_pair_uses_drawn_size(fixture_project_fx, monkeypatch):
    """Las mitades de un par se recortan con las medidas del archivo que se dibuja, no con las del elemento (una foto
    editada en Fotos puede haber cambiado de forma); sin medidas, al centro y sin dividir por cero."""
    import tm.focus
    import tm.render as render
    from tm.focus import frame_on
    from tm.prep import PHOTO_MARGIN
    from tm.render import preview_props

    monkeypatch.setattr(tm.focus, "detect", lambda path: {"faces": [[0.85, 0.4, 0.1, 0.1]], "people": [],
                                                          "salient": []})
    p = fixture_project_fx
    p.assets[0] = p.assets[0].model_copy(update={"width": 1500, "height": 2000})  # el elemento dice vertical
    fw, fh = (960 - 4) // 2 * PHOTO_MARGIN, 540 * PHOTO_MARGIN
    drawn, _ = frame_on(2000, 1500, fw, fh, (0.9, 0.45))  # el archivo es horizontal, 4:3
    wrong, _ = frame_on(1500, 2000, fw, fh, (0.9, 0.45))
    assert drawn[0] != pytest.approx(wrong[0], abs=1e-3)  # la prueba distingue las dos medidas

    pair = next(i for i in preview_props(p)["items"] if i["kind"] == "pair")
    assert pair["crop"] == pytest.approx(list(drawn), abs=1e-4)

    calls = []
    monkeypatch.setattr(render, "intermediate", lambda src, kind, *a, **kw: calls.append(kw.get("crop_center")))
    monkeypatch.setattr(render.subprocess, "run", lambda *a, **k: None)
    prepare(p, "draft")
    halves = [c for c in calls if c != (0.5, 0.5)]
    assert halves and halves[0] == pytest.approx(drawn, abs=1e-4)

    assert frame_on(0, 0, fw, fh, (0.9, 0.45)) == ((0.5, 0.5), (0.5, 0.5))  # una pareja sin medidas


def _fake_intermediate(monkeypatch, fail_on: str | None = None):
    """`intermediate` falso: tarda un poco, escribe en `out` (la mitad si falla) y anota cuántos corren a la vez."""
    import threading
    import time

    import tm.render

    state = {"now": 0, "peak": 0}
    lock = threading.Lock()

    def fake(src, kind, src_in, src_out, size, out, **kw):
        with lock:
            state["now"] += 1
            state["peak"] = max(state["peak"], state["now"])
        try:
            time.sleep(0.3)
            out.write_bytes(b"medio")
            if fail_on and Path(src).stem == fail_on:
                raise RuntimeError(f"falló ffmpeg: {src}")
            out.write_bytes(b"listo")
            return out
        finally:
            with lock:
                state["now"] -= 1

    monkeypatch.setattr(tm.render, "intermediate", fake)
    monkeypatch.setattr(tm.render, "image_size", lambda p: (10, 10))
    return state


def test_prepare_builds_the_intermediates_in_parallel(fixture_project, monkeypatch):
    state = _fake_intermediate(monkeypatch)
    props = prepare(fixture_project, "draft")
    assert state["peak"] > 1
    assert all(f.read_bytes() == b"listo" for f in props.parent.glob("*.jpg"))
    assert not list(props.parent.glob(".*part*"))


def test_a_failing_intermediate_raises_its_error_and_leaves_no_half_file(fixture_project, monkeypatch):
    from tm import config

    _fake_intermediate(monkeypatch, fail_on="p2")
    with pytest.raises(RuntimeError, match="falló ffmpeg: .*p2"):
        prepare(fixture_project, "draft")
    cache = config.project_dir(fixture_project.slug) / "cache" / "draft"
    assert [f.name for f in cache.iterdir() if f.name.startswith(".") or f.suffix in (".jpg", ".mp4") and
            f.read_bytes() != b"listo"] == []
