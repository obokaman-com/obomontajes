"""Las lecturas del guion (`tm guion --json`) y del estilo (`tm style`), y el cambio de tema."""
import json
from datetime import datetime

import pytest

from conftest import make_project, project_file
from test_board import _cli, board_project  # noqa: F401  (fixtures)
from tm import config
from tm.project import Asset, load, montaje_path, save


def _json(capsys, *args):
    capsys.readouterr()
    assert _cli(*args, "--json") == 0
    return json.loads(capsys.readouterr().out)


def _err(capsys, *args):
    capsys.readouterr()
    code = _cli(*args)
    return code, capsys.readouterr().err.strip()


SPINE = [{"title": "llegada", "music": "Parte tranquila", "what": "Llegamos de noche", "link": "por eso"},
         {"title": "Cumbre", "music": "El golpe", "what": "Arriba del todo", "link": "y al final"},
         {"title": "Vuelta", "music": "Final", "what": "Bajamos", "link": None}]


def test_guion_with_spine_and_motif(board_project, capsys):
    p = load("t")
    p.edit.idea = "Subir para ver el mar."
    p.edit.spine = SPINE
    p.edit.motif, p.edit.motif_from, p.edit.motif_to = "la gorra roja", "p0", "p3"
    save(p)
    g = _json(capsys, "guion", "t")
    b = _json(capsys, "board", "t")
    start = {s["act"]: s["t_in"] for s in b["shots"] if s["act"]}
    thumb = {a.uuid: a.previews[0] for a in p.assets}
    assert g == {
        "idea": "Subir para ver el mar.",
        # «llegada» encuentra a «Llegada» sin mirar mayúsculas
        "parts": [{**SPINE[0], "thumb": thumb["p0"], "start": 0.0, "seconds": pytest.approx(start["Cumbre"])},
                  {**SPINE[1], "thumb": thumb["p2"], "start": pytest.approx(start["Cumbre"]),
                   "seconds": pytest.approx(b["total_s"] - start["Cumbre"])},
                  # ninguna parte se llama «Vuelta»: solo ella se queda sin tiempo
                  {**SPINE[2], "thumb": None, "start": None, "seconds": None}],
        "motif": {"text": "la gorra roja",
                  "from": {"uuid": "p0", "n": 1, "thumb": thumb["p0"], "caption": "abre el día"},
                  "to": {"uuid": "p3", "n": 5, "thumb": thumb["p3"], "caption": None}},
        "shots": 5, "total_s": pytest.approx(b["total_s"]), "approved": False,
    }


def test_guion_repeated_titles_take_their_acts_in_order(board_project, capsys):
    """Dos partes con el mismo título: la primera, el primer plano con ese `act`; la segunda, el siguiente."""
    p = load("t")
    p.edit.items[3].act = "Llegada"  # el plano 4 abre otra «Llegada»
    p.edit.spine = [SPINE[0], {**SPINE[0], "title": "Llegada"}]
    save(p)
    g = _json(capsys, "guion", "t")
    b = _json(capsys, "board", "t")
    heads = [s["t_in"] for s in b["shots"] if s["act"]]
    assert [x["start"] for x in g["parts"]] == [0.0, pytest.approx(heads[1])]


def test_guion_survives_a_timeline_that_fails(board_project, capsys, monkeypatch):
    """Un error inesperado al hacer la línea de tiempo deja el guion sin tiempos, no sin guion."""
    import tm.board

    p = load("t")
    p.edit.spine = SPINE[:2]
    save(p)

    def boom(*_):
        raise KeyError("x")

    monkeypatch.setattr(tm.board, "timeline_for", boom)
    g = _json(capsys, "guion", "t")
    assert g["total_s"] is None and [x["title"] for x in g["parts"]] == ["llegada", "Cumbre"]
    assert [(x["start"], x["seconds"]) for x in g["parts"]] == [(None, None), (None, None)]


def test_guion_parts_on_the_storyboard_timeline(board_project, capsys):
    """Cada parte empieza donde el storyboard pone su primer plano y dura hasta la siguiente; la última, hasta el
    final del montaje."""
    p = load("t")
    p.edit.spine = SPINE[:2]
    save(p)
    g = _json(capsys, "guion", "t")
    b = _json(capsys, "board", "t")
    start = {s["act"]: s["t_in"] for s in b["shots"] if s["act"]}
    assert g["total_s"] == pytest.approx(b["total_s"])
    assert [x["start"] for x in g["parts"]] == [pytest.approx(start["Llegada"]), pytest.approx(start["Cumbre"])]
    assert [x["seconds"] for x in g["parts"]] == [pytest.approx(start["Cumbre"] - start["Llegada"]),
                                                  pytest.approx(b["total_s"] - start["Cumbre"])]
    assert g["parts"][0]["start"] == 0 and sum(x["seconds"] for x in g["parts"]) == pytest.approx(b["total_s"])


def test_guion_without_a_timeline_has_no_times(board_project, capsys):
    p = load("t")
    p.edit.spine = SPINE[:2]
    p.music = []  # sin canción no hay storyboard
    save(p)
    g = _json(capsys, "guion", "t")
    assert g["total_s"] is None
    assert [(x["start"], x["seconds"]) for x in g["parts"]] == [(None, None), (None, None)]


def test_guion_without_spine_uses_the_acts(board_project, capsys):
    p = load("t")
    g = _json(capsys, "guion", "t")
    thumb = {a.uuid: a.previews[0] for a in p.assets}
    assert [{k: x[k] for k in ("title", "music", "what", "link", "thumb")} for x in g["parts"]] == [
        {"title": "Llegada", "music": None, "what": None, "link": None, "thumb": thumb["p0"]},
        {"title": "Cumbre", "music": None, "what": None, "link": None, "thumb": thumb["p2"]}]
    assert g["parts"][0]["start"] == 0 and g["parts"][1]["start"] > 0  # las partes de los `act`, también con tiempos
    assert g["idea"] is None and g["motif"] == {"text": None, "from": None, "to": None} and g["shots"] == 5


def test_guion_without_edit(board_project, capsys):
    p = load("t")
    p.edit = None
    save(p)
    assert _json(capsys, "guion", "t") == {"idea": None, "parts": [], "motif": None, "shots": 0, "total_s": None,
                                           "approved": False}


def test_guion_approved(board_project, capsys):
    p = load("t")
    p.flow = 2
    save(p)
    assert _cli("approve", "t", "guion") == 0
    assert _json(capsys, "guion", "t")["approved"] is True


LONG = ["ABCDEF12-0000-0000-0000-000000000001", "BCDEF123-0000-0000-0000-000000000002",
        "CDEF1234-0000-0000-0000-000000000003"]


def _long_project():
    p = make_project("largo")
    p.assets = [Asset(uuid=u, kind="photo", filename=f"{i}.jpg", created=datetime(2026, 11, 29, 10, i), width=10,
                      height=10) for i, u in enumerate(LONG)]
    save(p)


def _edit(tmp_path, spec):
    f = tmp_path / "spec.json"
    f.write_text(json.dumps(spec))
    return _cli("edit", "largo", str(f))


def test_edit_resolves_a_short_motif(tmp_tm_home, tmp_path, capsys):
    _long_project()
    spec = {"style": "epic-trailer", "opening": "title", "items": [{"uuid": "ABCDEF12"}, {"uuid": "BCDEF123"}],
            "spine": [{"title": "Uno", "music": "Subida", "what": "x", "link": None}],
            "motif": "la gorra", "motif_from": "ABCDEF12", "motif_to": "BCDEF123"}
    assert _edit(tmp_path, spec) == 0
    e = load("largo").edit
    assert (e.motif_from, e.motif_to) == (LONG[0], LONG[1])
    assert e.spine == spec["spine"]


def test_edit_refuses_a_motif_that_is_not_a_shot(tmp_tm_home, tmp_path, capsys):
    _long_project()
    spec = {"style": "epic-trailer", "opening": "title", "items": [{"uuid": "ABCDEF12"}],
            "motif_to": "CDEF1234"}  # está en el material, pero no es ningún plano
    capsys.readouterr()
    assert _edit(tmp_path, spec) == 2
    assert "CDEF1234" in capsys.readouterr().err
    assert load("largo").edit is None


def test_edit_refuses_an_ambiguous_motif(tmp_tm_home, tmp_path, capsys):
    p = make_project("largo")
    uuids = ["AAAA1111-0000-0000-0000-000000000001", "AAAA2222-0000-0000-0000-000000000002"]
    p.assets = [Asset(uuid=u, kind="photo", filename=f"{i}.jpg", created=datetime(2026, 11, 29, 10, i), width=10,
                      height=10) for i, u in enumerate(uuids)]
    save(p)
    spec = {"style": "epic-trailer", "opening": "title", "items": [{"uuid": u} for u in uuids], "motif_from": "AAAA"}
    capsys.readouterr()
    assert _edit(tmp_path, spec) == 2
    assert capsys.readouterr().err.strip() == "«AAAA» es el principio de más de un plano."
    assert load("largo").edit is None


# --- tm style ----------------------------------------------------------------------------------------------------

STYLES = [{"name": "epic-trailer", "title": "Épico", "line": "Cortes al ritmo y golpes de zoom en el estallido"},
          {"name": "ritmo", "title": "Ritmo", "line": "Rápido, planos cortos, rótulos grandes"},
          {"name": "calido", "title": "Cálido", "line": "Sereno, fundidos largos"}]


def test_style_read(board_project, capsys):
    assert _json(capsys, "style", "t") == {"style": "epic-trailer", "styles": STYLES, "approved": False}


def _transitions(p):
    from tm.board import timeline_for
    from tm.render import style_for

    return [it.transition_in for it in (p.timeline or timeline_for(p, style_for(p))).items]


def test_style_change_rebuilds_and_bumps_rev(board_project, capsys):
    from tm.board import keep_notices

    rev = load("t").edit_rev
    before = _transitions(load("t"))  # Épico: sin barridos
    keep_notices("t", ["El plano 2 pasa a Corto: con la canción nueva, el vídeo no da para Normal."])
    capsys.readouterr()
    assert _cli("style", "t", "--json", "--", "ritmo") == 0  # --json va antes de «--»
    out = json.loads(capsys.readouterr().out)
    assert out["board"]["look"]["style"] == "ritmo" and out["said"]
    assert "El plano 2 pasa a Corto: con la canción nueva, el vídeo no da para Normal." in out["board"]["warnings"]
    assert not (config.project_dir("t") / "notices.json").exists()  # los avisos pendientes, a la app y una vez
    p = load("t")
    assert p.edit.style == "ritmo" and p.edit_rev == rev + 1 and p.timeline is not None
    after = _transitions(p)  # la línea de tiempo guardada es la de Ritmo: transiciones en barrido
    assert "whip" not in before and "whip" in after
    m = json.loads(montaje_path("t").read_text())
    assert m["style"] == "ritmo" and m["rev"] == rev + 1


def test_style_unknown_name_is_refused(board_project, capsys):
    before = project_file("t").read_bytes()
    code, err = _err(capsys, "style", "t", "--", "neon")
    assert code == 2 and "neon" in err
    assert project_file("t").read_bytes() == before


def _approve_all(slug="t"):
    p = load(slug)
    p.flow = 2
    save(p)
    for step in ("guion", "board", "style"):
        assert _cli("approve", slug, step) == 0


def test_style_already_approved_is_refused(board_project, capsys):
    _approve_all()
    before = project_file("t").read_bytes()
    assert _err(capsys, "style", "t", "--", "ritmo") == (2, "El estilo ya está aprobado.")
    assert project_file("t").read_bytes() == before
    assert _json(capsys, "style", "t")["approved"] is True


def test_style_needs_rounded_lengths(board_project, capsys):
    from test_board import _unrounded

    _unrounded()
    code, err = _err(capsys, "style", "t", "--", "ritmo")
    assert code == 2 and "redondear" in err
    assert load("t").edit.style == "epic-trailer"


def test_edit_keeps_the_approved_style(board_project, tmp_path, capsys):
    assert _cli("style", "t", "--", "calido") == 0
    _approve_all()
    data = json.loads(montaje_path("t").read_text())
    data.update(style="ritmo", title="Otro título")
    f = tmp_path / "spec.json"
    f.write_text(json.dumps(data))
    capsys.readouterr()
    assert _cli("edit", "t", str(f)) == 0
    out = capsys.readouterr().out
    assert "calido" in out and "ritmo" in out
    p = load("t")
    assert p.edit.style == "calido" and p.edit.title == "Otro título"
    assert json.loads(montaje_path("t").read_text())["style"] == "calido"


def test_edit_that_only_changes_the_approved_style_saves_nothing(board_project, tmp_path, capsys):
    assert _cli("style", "t", "--", "calido") == 0
    _approve_all()
    data = json.loads(montaje_path("t").read_text())
    data["style"] = "ritmo"  # Claude solo trae otro tema
    f = tmp_path / "spec.json"
    f.write_text(json.dumps(data))
    before = project_file("t").read_bytes()
    capsys.readouterr()
    assert _cli("edit", "t", str(f)) == 0
    out = capsys.readouterr()
    assert out.out.strip() == "El estilo está aprobado: se queda «calido» (el montaje traía «ritmo»)." and not out.err
    assert project_file("t").read_bytes() == before
