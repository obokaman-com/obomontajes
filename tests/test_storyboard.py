import json
from datetime import datetime, timedelta, timezone

from conftest import make_project
from tm import config
from tm.project import Asset, EditItem, EditSpec, Timeline, TimelineItem
from tm.storyboard import lint, story_gaps

EPIC = json.loads((config.REPO / "render" / "styles" / "epic-trailer.json").read_text())
T0 = datetime(2026, 11, 29, 12, 0, tzinfo=timezone(timedelta(hours=1)))


def _assets():
    return [
        Asset(uuid="v1", kind="video", filename="v1.mp4", created=T0, width=3840, height=2160, duration=20.0),
        Asset(uuid="p1", kind="photo", filename="p1.jpg", created=T0, width=4000, height=3000, group="g001"),
        Asset(uuid="p2", kind="photo", filename="p2.jpg", created=T0, width=4000, height=3000, group="g001"),
        Asset(uuid="p3", kind="photo", filename="p3.jpg", created=T0, width=4000, height=3000, group="g002",
              status="rejected", reason="movida"),
    ]


def _project(items, edit_items=None):
    p = make_project("demo").model_copy(update={"assets": _assets()})
    p.timeline = Timeline(fps=30, duration=items[-1].t_out, music_id="m", music_offset=0, items=items)
    p.edit = EditSpec(style="epic-trailer", opening="title", items=edit_items or [EditItem(uuid=i.uuid) for i in items])
    return p


def _it(uuid, kind, t_in, t_out, src_in=None):
    src_out = None if src_in is None else src_in + (t_out - t_in)
    return TimelineItem(uuid=uuid, kind=kind, t_in=t_in, t_out=t_out, src_in=src_in, src_out=src_out, motion={"type": "none"})


def test_lint_flags_a_photo_that_flashes_by():
    p = _project([_it("v1", "video", 0, 3.2, 0), _it("p1", "photo", 3.2, 3.6), _it("v1", "video", 3.6, 6.8, 10)])
    issues = lint(p, EPIC)
    assert any("p1" in i and "dura" in i for i in issues)


def test_lint_flags_the_same_clip_moment_twice():
    p = _project([_it("v1", "video", 0, 3.2, 2.0), _it("p1", "photo", 3.2, 6.4), _it("v1", "video", 6.4, 9.6, 3.0)])
    assert any("repite" in i for i in lint(p, EPIC))


def test_lint_flags_two_photos_of_the_same_group_and_rejected_material():
    p = _project([_it("p1", "photo", 0, 3.2), _it("v1", "video", 3.2, 6.4, 0), _it("p2", "photo", 6.4, 9.6),
                  _it("p3", "photo", 9.6, 12.8)])
    issues = lint(p, EPIC)
    assert any("mismo grupo" in i for i in issues)
    assert any("descartad" in i and "p3" in i for i in issues)


def test_lint_is_quiet_on_a_clean_timeline():
    p = _project([_it("v1", "video", 0, 3.2, 0), _it("p1", "photo", 3.2, 6.4), _it("v1", "video", 6.4, 9.6, 10)])
    assert lint(p, EPIC) == []


def test_selection_sheet_shows_each_chosen_photo_with_its_alternatives(tmp_tm_home, tmp_path):
    import cv2
    import numpy as np

    from tm.sheets import selection_sheet

    assets = _assets()
    for a in assets:
        f = tmp_path / f"{a.uuid}.jpg"
        cv2.imwrite(str(f), np.full((40, 30, 3), 120, np.uint8))
        a.previews = [str(f)]
    p = make_project("demo").model_copy(update={"assets": assets})
    p.edit = EditSpec(style="epic-trailer", opening="title", items=[EditItem(uuid="v1"), EditItem(uuid="p1")])
    sheet, codes = selection_sheet(p, tmp_path / "sel.jpg")
    assert sheet.exists()
    assert codes == {"2": "p1", "2B": "p2"}  # el plano 2 es la foto p1; su alternativa del mismo grupo es 2B


def test_lookalike_shots_close_together_are_flagged(tmp_path):
    import cv2
    import numpy as np

    from tm.storyboard import lookalikes

    imgs = [np.zeros((240, 320, 3), np.uint8) for _ in range(4)]
    cv2.circle(imgs[0], (160, 120), 80, (0, 0, 255), -1)
    imgs[1][::20] = (255, 255, 255)  # rayas
    imgs[2][:] = np.linspace(0, 255, 320, dtype=np.uint8)[None, :, None]  # degradado
    imgs[3][:120, :160] = (0, 255, 0); imgs[3][120:, 160:] = (255, 0, 0)  # damero
    frames = []
    for k, img in enumerate(imgs):
        f = tmp_path / f"{k}.jpg"
        cv2.imwrite(str(f), img)
        frames.append(f)
    frames[2] = frames[0]  # el plano 3 es casi igual que el 1
    issues = lookalikes(frames)
    assert len(issues) == 1 and "1 y 3" in issues[0]


def test_storyboard_page_tells_what_each_shot_shows_and_why(tmp_tm_home, tmp_path):
    import cv2
    import numpy as np

    from tm.storyboard import storyboard_page

    assets = _assets()
    for a in assets:
        f = tmp_path / f"{a.uuid}.jpg"
        cv2.imwrite(str(f), np.full((40, 30, 3), 120, np.uint8))
        a.previews = [str(f)]
    assets[0].story = [{"start": 0, "end": 4, "text": "despega entre cipreses", "star": True},
                       {"start": 12, "end": 16, "text": "el piloto en cuadro", "avoid": True}]
    assets[1].description = "Silvia sonriendo con las viñas detrás"
    items = [_it("v1", "video", 0, 3.2, 0.5), _it("p1", "photo", 3.2, 3.6)]
    edit = [EditItem(uuid="v1", why="presentar el lugar", act="El lugar", shot="aéreo"),
            EditItem(uuid="p1", why="la familia")]
    p = _project(items, edit)
    p.assets = assets
    p.edit.idea = "Un día de campo en grupo"
    p.edit.motif = "la cuenta atrás del niño"
    p.edit.title = "Título de prueba"
    page = storyboard_page(p, EPIC, beat=0.4).read_text()
    for text in ("Un día de campo en grupo", "El lugar", "presentar el lugar", "despega entre cipreses",
                 "Silvia sonriendo", "8 tiempos", "fogonazo", "la cuenta atrás del niño", "aéreo",
                 "título: Título de prueba"):
        assert text in page, text
    assert "el piloto en cuadro" not in page  # ese tramo del vídeo no entra en el plano
    assert page.count("<img") == 4  # tres fotogramas del vídeo (inicio, medio, final) y la foto


def test_lint_uses_the_video_log_and_the_frame_shape():
    assets = _assets()
    assets[0].story = [{"start": 0, "end": 4, "text": "despega", "avoid": True},
                       {"start": 8, "end": 12, "text": "se abre el paisaje", "star": True}]
    vertical = Asset(uuid="p9", kind="photo", filename="p9.jpg", created=T0, width=3000, height=4000)
    p = _project([_it("v1", "video", 0, 3.2, 2.0), _it("p9", "photo", 3.2, 6.4)])
    p.assets = assets + [vertical]
    issues = lint(p, EPIC)
    assert any("v1" in i and "evitar" in i for i in issues)  # 2,0–5,2 pisa «despega»
    assert any("v1" in i and "estrella" in i for i in issues)  # y no llega al momento estrella
    photo = [i for i in issues if "p9" in i and "vertical" in i]  # foto vertical sola: va entera, no se recorta
    assert photo and "entera" in photo[0] and "recortará" not in photo[0]


def test_lint_warns_that_a_lone_vertical_video_is_cropped():
    assets = _assets()
    assets[0].width, assets[0].height = 1080, 1920
    p = _project([_it("v1", "video", 0, 3.2, 2.0)])
    p.assets = assets
    video = [i for i in lint(p, EPIC) if "v1" in i and "vertical" in i]
    assert video and "recortará" in video[0]


def test_lint_flags_three_shots_of_the_same_kind_in_a_row():
    items = [_it("v1", "video", 0, 3.2, 0), _it("p1", "photo", 3.2, 6.4), _it("v1", "video", 6.4, 9.6, 10)]
    edit = [EditItem(uuid="v1", shot="aéreo"), EditItem(uuid="p1", shot="aéreo"), EditItem(uuid="v1", shot="aéreo")]
    assert any("aéreo" in i and "seguidos" in i for i in lint(_project(items, edit), EPIC))


def test_story_slots_are_checked():
    items = [_it("v1", "video", 0, 3.2, 0), _it("p1", "photo", 3.2, 6.4)]
    p = _project(items, [EditItem(uuid="v1"), EditItem(uuid="p1")])
    issues = story_gaps(p)
    assert any("idea" in i for i in issues) and any("motivo" in i for i in issues)
    assert any("para qué" in i and "1" in i for i in issues) and any("parte" in i for i in issues)
    p.edit.idea, p.edit.motif = "x", "y"
    p.edit.items = [EditItem(uuid="v1", why="a", act="A", shot="aéreo"), EditItem(uuid="p1", why="b", shot="retrato")]
    assert story_gaps(p) == []


def test_jolts_are_flagged_but_smooth_turns_are_not(tmp_tm_home, tmp_path):
    from test_stability import _video

    from tm.storyboard import motion_issues

    spin = _video(tmp_path / "giro.mp4", turn_deg_per_s=25, seconds=4)  # giro fluido: le gusta a Albert
    jolt = _video(tmp_path / "golpes.mp4", shake_px=30, seconds=4)
    assets = [Asset(uuid="spin", kind="video", filename="g.mp4", created=T0, width=480, height=360, duration=4,
                    original=str(spin)),
              Asset(uuid="jolt", kind="video", filename="j.mp4", created=T0, width=480, height=360, duration=4,
                    original=str(jolt))]
    p = _project([_it("spin", "video", 0, 3.2, 0.2), _it("jolt", "video", 3.2, 6.4, 0.2)])
    p.assets = assets
    issues = motion_issues(p)
    assert any("plano 2" in i and "golpes" in i for i in issues)
    assert not any("plano 1" in i for i in issues)


def test_missing_must_haves_are_flagged():
    p = _project([_it("v1", "video", 0, 3.2, 0.0), _it("p1", "photo", 3.2, 6.4)])
    p.must_haves = [{"text": "el despegue", "uuid": "v1", "window": [0, 4]},
                    {"text": "la salida a las viñas", "uuid": "v1", "window": [12, 16]},
                    {"text": "la foto de todos"}]
    issues = lint(p, EPIC)
    assert not any("el despegue" in i for i in issues)
    assert any("falta un imprescindible" in i and "la salida a las viñas" in i for i in issues)
    assert any("sin localizar" in i and "la foto de todos" in i for i in issues)


def test_cut_sheet_shows_both_sides_of_every_cut(tmp_tm_home, tmp_path):
    from test_stability import _video

    from tm.storyboard import cut_sheet

    video = _video(tmp_path / "borrador.mp4", pan_px_per_s=30, seconds=7)
    p = _project([_it("v1", "video", 0, 3.2, 0), _it("p1", "photo", 3.2, 6.4), _it("v1", "video", 6.4, 7.0, 10)])
    sheet, n = cut_sheet(p, video)
    assert sheet.exists() and n == 2  # dos cortes: 3,2 s y 6,4 s


def test_selection_sheet_skips_photos_albert_vetoed(tmp_tm_home, tmp_path):
    import cv2
    import numpy as np

    from tm.sheets import selection_sheet

    assets = _assets()
    for a in assets:
        f = tmp_path / f"{a.uuid}.jpg"
        cv2.imwrite(str(f), np.full((40, 30, 3), 120, np.uint8))
        a.previews = [str(f)]
    assets[3].group = "g001"  # p3 en el grupo de p1 y p2
    assets[2].description = "Retrato con los ojos medio cerrados. Albert: no le gusta."  # p2 vetada
    p = make_project("demo").model_copy(update={"assets": assets})
    p.edit = EditSpec(style="epic-trailer", opening="title", items=[EditItem(uuid="p3")])
    _, codes = selection_sheet(p, tmp_path / "sel.jpg")
    assert "p2" not in codes.values()


def test_star_moment_used_by_another_shot_of_the_same_clip_is_enough():
    p = _project([_it("v1", "video", 0, 3.2, 0.0), _it("p1", "photo", 3.2, 6.4), _it("v1", "video", 6.4, 9.6, 6.0)])
    v = next(a for a in p.assets if a.uuid == "v1")
    v.story = [{"start": 0, "end": 3, "text": "el despegue", "star": True}]
    assert not any("momento estrella" in i for i in lint(p, EPIC))


def test_speed_jump_ignores_photos(tmp_tm_home, tmp_path):
    from test_stability import _video

    from tm.storyboard import motion_issues

    fast = _video(tmp_path / "rapido.mp4", pan_px_per_s=400, seconds=4)
    p = _project([_it("p1", "photo", 0, 3.2), _it("fast", "video", 3.2, 6.4, 0.2)])
    p.assets = p.assets + [Asset(uuid="fast", kind="video", filename="r.mp4", created=T0, width=480, height=360,
                                 duration=4, original=str(fast))]
    assert not any("salto de ritmo" in i for i in motion_issues(p))


from test_board import _cli, board_project  # noqa: E402,F401  (el montaje de duración fija del tablero)


def test_review_warns_about_the_rendered_cuts_not_the_saved_ones(board_project, monkeypatch, capsys):
    """En duración fija el render rehace la línea de tiempo; la revisión también: sus avisos nombran los planos y
    tramos del vídeo renderizado, no los de una línea guardada de antes (aquí, con el vídeo el primero)."""
    import tm.stability
    import tm.storyboard
    from tm.project import load, save
    from tm.render import output_path, style_for
    from tm.timeline import build

    p = load("t")
    fresh = build(p, style_for(p))
    p.timeline = fresh.model_copy(update={"items": [fresh.items[1], fresh.items[0]] + fresh.items[2:]})
    save(p)
    video = output_path(p, "draft")
    video.parent.mkdir(parents=True, exist_ok=True)
    video.write_bytes(b"")
    monkeypatch.setattr(tm.storyboard, "cut_sheet", lambda p, video: ("hoja.jpg", 0))
    ranges = []
    monkeypatch.setattr(tm.stability, "motion_profile",
                        lambda src, a, b: (ranges.append((a, b)), {"jolt": 50.0, "speed": 10.0})[1])
    capsys.readouterr()
    assert _cli("review", "t") == 0
    out = capsys.readouterr().out
    assert "plano 2 (v) da golpes" in out and "plano 1 (v)" not in out
    assert ranges == [(fresh.items[1].src_in, fresh.items[1].src_out)]
    assert load("t").timeline == p.timeline  # no se guarda nada


def test_storyboard_page_tells_each_side_of_a_pair_with_a_video_its_own_span(tmp_tm_home, tmp_path):
    """Un par con una foto a la izquierda y un vídeo a la derecha: el guion del vídeo, el de su tramo (no el de la
    izquierda, que no tiene), y el tramo de cada lado de vídeo en la línea del plano."""
    import cv2
    import numpy as np

    from tm.storyboard import lint, storyboard_page

    assets = _assets()
    for a in assets:
        f = tmp_path / f"{a.uuid}.jpg"
        cv2.imwrite(str(f), np.full((40, 30, 3), 120, np.uint8))
        a.previews = [str(f)]
    assets[0].story = [{"start": 0, "end": 4, "text": "despega entre cipreses", "star": True},
                       {"start": 12, "end": 16, "text": "el piloto en cuadro", "avoid": True}]
    pair = TimelineItem(uuid="p1", pair_uuid="v1", kind="pair", t_in=0, t_out=3.2, motion={"type": "none"},
                        pair_src_in=1.0, pair_src_out=4.2, pair_speed=1.0)
    p = _project([pair, _it("p2", "photo", 3.2, 6.4)], [EditItem(uuid="p1", pair_with="v1"), EditItem(uuid="p2")])
    p.assets = assets
    page = storyboard_page(p, EPIC, beat=0.4).read_text()
    assert "despega entre cipreses" in page and "el piloto en cuadro" not in page
    assert "v1 1,0–4,2 s" in page
    lint(p, EPIC)  # sin romperse
