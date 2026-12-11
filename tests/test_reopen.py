"""«Volver a abrir» cualquier paso por el que ya se pasó (`tm reopen`) y «Listo» (`tm approve` del paso abierto)."""
import json
import os

import pytest

from conftest import project_file
from test_board import _cli, board_project  # noqa: F401  (fixtures)
from test_timeline_bars import _photo
from tm.project import _step, load, now_at, save
from tm.reopen import dependents, plan


@pytest.fixture
def ready(board_project):
    """Un montaje de hoy con todo lo de antes del guion dado por bueno y el guion, el storyboard y el estilo aprobados
    (está en el Borrador). En la despensa, lo del montaje; fuera, una foto más (p4)."""
    p = load("t")
    p.flow = 2
    p.assets = [*p.assets, _photo("p4", 30).model_copy(update={"description": "la tarta"})]
    for a in p.assets:
        a.pantry = a.uuid != "p4"
    p.pantry_ok = p.musts_ok = p.musts_searched = p.listen_ok = True
    p.listen = []
    save(p)
    for step in ("guion", "board", "style"):
        assert _cli("approve", "t", step) == 0
    assert _step(load("t")) == "draft"
    return load("t")


def _err(capsys, *args):
    capsys.readouterr()
    code = _cli(*args)
    return code, capsys.readouterr().err.strip()


def _json(capsys, *args):
    capsys.readouterr()
    assert _cli(*args, "--json") == 0
    return json.loads(capsys.readouterr().out)


# ---- el mapa de dependencias: un solo sitio ----

def test_the_dependency_map():
    for step in ("material", "must", "listen", "music"):
        assert dependents(step) == ["guion", "board", "style", "draft"]
    assert dependents("guion") == ["board", "style", "draft"]
    assert dependents("board") == ["style", "draft"]
    assert dependents("style") == ["draft"]
    assert dependents("draft") == []


def test_the_plan_says_what_each_reopen_keeps_and_sends_to_review(ready):
    p = load("t")
    p.must_haves = [{"text": "la cumbre", "uuid": "p2"}]
    rows = plan(p)
    assert set(rows) == {"material", "must", "listen", "music", "guion", "board", "style"}  # el borrador no está aprobado
    # Material: los imprescindibles y la canción se quedan (Qué escuchar no tiene nada: no sale); lo demás, a revisar
    assert [(r["step"], r["keep"]) for r in rows["material"]] == [
        ("must", True), ("music", True), ("guion", False), ("board", False), ("style", False)]
    assert [(r["step"], r["keep"]) for r in rows["music"]] == [("guion", False), ("board", False), ("style", False)]
    assert [(r["step"], r["keep"]) for r in rows["style"]] == []  # el borrador aún no tiene nada
    facts = {r["step"]: r["facts"] for r in rows["material"]}
    assert facts["board"] == {"shots": 5} and facts["must"] == {"musts": 1} and facts["music"] == {"title": "t"}
    assert facts["style"]["title"]


# ---- tm reopen, paso a paso: qué aprobaciones se van, cuáles se quedan y las marcas «a revisar» ----

def test_reopen_material_keeps_musts_and_song_and_sends_the_rest_to_review(ready, capsys):
    assert _cli("reopen", "t", "material") == 0
    p = load("t")
    assert _step(p) == "material" and p.reopened["step"] == "material"
    assert p.approved == {} and not p.pantry_ok
    assert p.musts_ok and p.listen_ok and any(m.status == "chosen" for m in p.music)
    assert p.review == ["guion", "board", "style"]  # el borrador no tiene nada todavía
    raw = json.loads(project_file("t").read_text())
    assert raw["step"] == "material" and raw["review"] == ["guion", "board", "style"]  # guardado: sobrevive a reinicios
    assert len(p.edit.items) == 5  # nada se borra


def test_reopen_music_sends_guion_board_style_and_draft(ready, capsys):
    p = load("t")
    p.renders = [{"quality": "draft", "path": "/x.mp4", "at": now_at(), "version": 1, "rev": p.edit_rev}]
    save(p)
    assert _cli("reopen", "t", "music") == 0
    p = load("t")
    assert _step(p) == "music" and p.approved == {} and p.review == ["guion", "board", "style", "draft"]
    assert any(m.status == "chosen" for m in p.music)  # la canción sigue elegida hasta que la persona elija otra


def test_reopen_style_sends_only_the_draft(ready, capsys):
    p = load("t")
    p.renders = [{"quality": "draft", "path": "/x.mp4", "at": now_at(), "version": 1, "rev": p.edit_rev}]
    save(p)
    assert _cli("reopen", "t", "style") == 0
    p = load("t")
    assert _step(p) == "style" and set(p.approved) == {"guion", "board"} and p.review == ["draft"]


def test_reopen_must_and_listen_open_their_own_step(ready, capsys):
    assert _cli("reopen", "t", "must") == 0
    p = load("t")
    assert _step(p) == "must" and not p.musts_ok and p.pantry_ok and p.review == ["guion", "board", "style"]
    assert _cli("approve", "t", "must") == 0
    assert _cli("reopen", "t", "listen") == 0
    p = load("t")
    assert _step(p) == "listen" and not p.listen_ok and p.musts_ok


def test_reopen_the_four_approvals_keeps_its_behaviour(ready, capsys):
    assert _cli("reopen", "t", "board") == 0
    p = load("t")
    assert set(p.approved) == {"guion"} and _step(p) == "board" and p.review == ["style"]


def test_reopen_draft(ready, capsys):
    p = load("t")
    p.approved["draft"] = now_at()
    save(p)
    assert _step(load("t")) == "final"
    assert _cli("reopen", "t", "draft") == 0
    p = load("t")
    assert _step(p) == "draft" and set(p.approved) == {"guion", "board", "style"} and p.review == []


# ---- lo que no se puede reabrir ----

def test_refusals(ready, capsys):
    assert _err(capsys, "reopen", "t", "draft") == (2, "Ese paso no está aprobado.")
    assert _cli("reopen", "t", "music") == 0
    before = project_file("t").read_bytes()
    code, err = _err(capsys, "reopen", "t", "material")
    assert code == 2 and err == "Ya tienes abierto Música: pulsa «Listo» antes de abrir otro paso."
    assert project_file("t").read_bytes() == before


def test_an_earlier_approval_reopens_over_an_open_one_as_always(ready, capsys):
    assert _cli("reopen", "t", "board") == 0
    assert _cli("reopen", "t", "guion") == 0  # como siempre; el storyboard abierto, con su trabajo, queda a revisar
    p = load("t")
    assert _step(p) == "guion" and p.approved == {} and p.review == ["board", "style"]
    assert _cli("reopen", "t", "material") == 0
    p = load("t")
    assert _step(p) == "material" and p.review == ["guion", "board", "style"]


def test_a_step_not_reached_yet_is_refused(board_project, capsys):
    p = load("t")
    p.flow, p.music, p.edit = 2, [], None  # sin canción ni guion y sin despensa aprobada: está en el Material
    save(p)
    assert _step(load("t")) == "material"
    assert _err(capsys, "reopen", "t", "music") == (2, "Todavía no has llegado a ese paso.")
    assert _err(capsys, "reopen", "t", "material") == (2, "Todavía no has llegado a ese paso.")


def test_no_reopen_while_a_render_runs(ready, tmp_tm_home, capsys):
    from tm import render

    render.write_status("t", "draft", render.new_status(pid=os.getpid(), started=now_at()))
    code, err = _err(capsys, "reopen", "t", "material")
    assert code == 2 and err == "Se está renderizando: espera a que termine para volver a abrir un paso."
    assert load("t").reopened is None


def test_an_old_project_is_still_refused(board_project, capsys):
    assert _err(capsys, "reopen", "t", "material") == (2, "Este montaje es de antes: no tiene aprobaciones.")


def test_an_old_project_without_the_fields_loads_as_today(ready):
    raw = json.loads(project_file("t").read_text())
    raw.pop("reopened", None)
    raw.pop("review", None)
    project_file("t").write_text(json.dumps(raw))
    p = load("t")
    assert p.reopened is None and p.review == [] and _step(p) == "draft"
    from tm.summary import summary

    s = summary(p)
    assert s["reopened"] is None and s["review"] == [] and s["reached"] == "draft"


# ---- «Listo» ----

def test_listo_on_material_moves_a_used_shot_out_and_says_what_changed(ready, capsys):
    p = load("t")
    p.must_haves = [{"text": "la cumbre", "uuid": "p2"}, {"text": "el primero", "uuid": "p0"}]
    save(p)
    assert _cli("reopen", "t", "material") == 0
    assert _cli("pantry", "t", "--add", "p4") == 0
    assert _cli("pantry", "t", "--remove", "p1", "p2") == 0  # p1 es el plano 3; p2, el 4, es imprescindible (★)
    p = load("t")
    assert [i.uuid for i in p.edit.items] == ["p0", "v", "p1", "p2", "p3"]  # nada sale antes de «Listo»
    rev = p.edit_rev
    out = _json(capsys, "approve", "t", "material")
    p = load("t")
    assert p.reopened is None and p.pantry_ok and _step(p) == "guion"  # el primero «a revisar»
    assert [i.uuid for i in p.edit.items] == ["p0", "v", "p2", "p3"] and p.edit_rev == rev + 1
    listo = out["listo"]
    assert listo["step"] == "material" and listo["review"] == ["guion", "board", "style"]
    ch = listo["changes"]
    assert ch["added"] == [{"uuid": "p4", "kind": "photo", "what": "la tarta"}]
    assert [(r["uuid"], r["shots"]) for r in ch["removed"]] == [("p1", [3]), ("p2", [4])]
    assert ch["out"] == [{"n": 3, "what": "p1.jpg"}]
    assert ch["stayed"] == [{"n": 4, "what": "p2.jpg", "why": "El plano 4 no puede faltar (★): no se puede quitar."}]
    assert ch["musts"] == ["la cumbre"]


def test_listo_clears_the_marks_one_by_one_as_albert_approves(ready, capsys):
    assert _cli("reopen", "t", "material") == 0
    assert _cli("approve", "t", "material") == 0
    assert load("t").review == ["guion", "board", "style"]
    assert _cli("approve", "t", "guion") == 0
    p = load("t")
    assert p.review == ["board", "style"] and _step(p) == "board"


def test_listo_on_music_says_the_new_song(ready, capsys):
    p = load("t")
    p.music = [*p.music, p.music[0].model_copy(update={"id": "m2", "title": "Otra", "status": "proposed"})]
    save(p)
    assert _cli("reopen", "t", "music") == 0
    assert _cli("music", "choose", "t", "m2") == 0
    assert _step(load("t")) == "music"  # elegir no cierra: cierra «Listo»
    out = _json(capsys, "approve", "t", "music")
    assert out["listo"]["changes"] == {"song": {"from": "t", "to": "Otra"}}
    assert _step(load("t")) == "guion"


def test_listo_on_must_says_what_was_added_and_removed(ready, capsys):
    p = load("t")
    p.must_haves = [{"text": "la cumbre", "uuid": "p2"}]
    save(p)
    assert _cli("reopen", "t", "must") == 0
    assert _cli("must", "t", "--add", "la tarta") == 0
    assert _cli("must", "t", "--remove", "0") == 0
    out = _json(capsys, "approve", "t", "must")
    assert out["listo"]["changes"] == {"added": ["la tarta"], "removed": ["la cumbre"]}


def test_approving_a_step_that_is_not_open_has_no_listo(ready, capsys):
    p = load("t")
    p.approved.pop("style")
    save(p)
    out = _json(capsys, "approve", "t", "style")
    assert out["listo"] is None and out["step"] == "draft"


# ---- «Listo» en Material: todos los planos tocados, con su número y lo que eran ----

def test_listo_on_material_takes_out_every_shot_that_uses_a_removed_clip(ready, capsys):
    p = load("t")
    p.edit.items.insert(3, p.edit.items[1].model_copy(update={"window": (2.0, 4.0), "act": None}))  # v en el 2 y el 4
    save(p)
    assert [i.uuid for i in load("t").edit.items] == ["p0", "v", "p1", "v", "p2", "p3"]
    assert _cli("reopen", "t", "material") == 0
    assert _cli("pantry", "t", "--remove", "v") == 0
    ch = _json(capsys, "approve", "t", "material")["listo"]["changes"]
    assert [i.uuid for i in load("t").edit.items] == ["p0", "p1", "p2", "p3"]
    assert [(r["uuid"], r["shots"]) for r in ch["removed"]] == [("v", [2, 4])]
    assert [o["n"] for o in ch["out"]] == [2, 4] and ch["stayed"] == []
    assert all(o["what"] for o in ch["out"])


def test_listo_on_material_leaves_a_pair_with_the_photo_still_in(ready, capsys):
    p = load("t")
    p.assets = [*p.assets, _photo("p5", 31).model_copy(update={"pantry": True, "description": "la ola"})]
    pair = p.edit.items[2]  # p1, el plano 3
    pair.pair_with, pair.why = "p5", "las dos olas"
    bars = pair.bars
    save(p)
    assert _cli("reopen", "t", "material") == 0
    assert _cli("pantry", "t", "--remove", "p5") == 0
    ch = _json(capsys, "approve", "t", "material")["listo"]["changes"]
    items = load("t").edit.items
    assert [(i.uuid, i.pair_with) for i in items] == [("p0", None), ("v", None), ("p1", None), ("p2", None), ("p3", None)]
    assert items[2].bars == bars and items[2].why == "las dos olas"  # su duración y su línea se quedan
    assert ch["out"] == [] and ch["single"] == [{"n": 3, "gone": "la ola", "left": "p1.jpg"}]
    assert [(r["uuid"], r["shots"]) for r in ch["removed"]] == [("p5", [3])]


def test_listo_on_material_takes_out_a_pair_whose_two_photos_left(ready, capsys):
    p = load("t")
    p.assets = [*p.assets, _photo("p5", 31).model_copy(update={"pantry": True})]
    p.edit.items[2].pair_with = "p5"
    save(p)
    assert _cli("reopen", "t", "material") == 0
    assert _cli("pantry", "t", "--remove", "p1", "p5") == 0
    ch = _json(capsys, "approve", "t", "material")["listo"]["changes"]
    assert [i.uuid for i in load("t").edit.items] == ["p0", "v", "p2", "p3"]
    assert [o["n"] for o in ch["out"]] == [3] and ch["single"] == []


def test_listo_on_material_reports_every_removal_however_many(ready, capsys):
    p = load("t")
    p.assets = [*p.assets, *(_photo(f"q{k}", 40 + k).model_copy(update={"pantry": True}) for k in range(12))]
    save(p)
    assert _cli("reopen", "t", "material") == 0
    assert _cli("pantry", "t", "--remove", *(f"q{k}" for k in range(12)), "p0", "p3") == 0
    ch = _json(capsys, "approve", "t", "material")["listo"]["changes"]
    assert len(ch["removed"]) == 14
    assert [o["n"] for o in ch["out"]] == [1, 5]
    assert [i.uuid for i in load("t").edit.items] == ["v", "p1", "p2"]


def test_a_step_still_to_review_stays_in_the_sheet_and_in_what_reopen_says(ready, capsys):
    assert _cli("reopen", "t", "material") == 0
    assert _cli("approve", "t", "material") == 0
    p = load("t")
    assert p.review == ["guion", "board", "style"] and not p.approved
    # nada aprobado, pero el storyboard sigue «a revisar»: su fila sale en la hoja de Música
    assert [r["step"] for r in plan(p)["music"] if not r["keep"]] == ["guion", "board", "style"]
    assert _json(capsys, "reopen", "t", "music")["review"] == ["guion", "board", "style"]


def test_reopening_an_earlier_step_over_an_open_one_says_the_whole_list(ready, capsys):
    assert _cli("reopen", "t", "board") == 0
    assert load("t").review == ["style"]
    assert _json(capsys, "reopen", "t", "guion")["review"] == ["board", "style"]


def test_a_pair_that_loses_its_photo_leaves_its_video_as_it_was_in_the_pair(ready, capsys):
    """El vídeo de la derecha que se queda solo se lleva su tramo, su velocidad y su sonido (si sonaba él)."""
    from test_timeline_bars import _video

    p = load("t")
    p.assets = [*p.assets, _video("w9", 10.0, 31).model_copy(update={"pantry": True})]
    pair = p.edit.items[2]  # p1, el plano 3
    pair.pair_with, pair.pair_window, pair.pair_speed, pair.pair_frame = "w9", (2.0, 5.0), 0.5, [0.4, 0.5]
    pair.natural_audio, pair.pair_sound = 0.7, True
    save(p)
    assert _cli("reopen", "t", "material") == 0
    assert _cli("pantry", "t", "--remove", "p1") == 0
    _json(capsys, "approve", "t", "material")
    it = load("t").edit.items[2]
    assert (it.uuid, it.pair_with, it.window, it.speed, it.frame, it.natural_audio) == ("w9", None, (2.0, 5.0), 0.5, [0.4, 0.5], 0.7)
    assert (it.pair_window, it.pair_speed, it.pair_frame, it.pair_sound) == (None, 1.0, None, False)


def test_a_pair_that_loses_its_sounding_video_leaves_its_photo_silent(ready, capsys):
    from test_timeline_bars import _video

    p = load("t")
    p.assets = [*p.assets, _video("w9", 10.0, 31).model_copy(update={"pantry": True})]
    pair = p.edit.items[2]
    pair.pair_with, pair.pair_window, pair.natural_audio, pair.pair_sound = "w9", (2.0, 5.0), 0.7, True
    save(p)
    assert _cli("reopen", "t", "material") == 0
    assert _cli("pantry", "t", "--remove", "w9") == 0
    _json(capsys, "approve", "t", "material")
    it = load("t").edit.items[2]
    assert (it.uuid, it.pair_with, it.natural_audio, it.pair_window, it.pair_sound) == ("p1", None, 0.0, None, False)
