"""tm migrate: de proyectos/<slug> a colecciones, moviendo (nunca copiando ni borrando) y reescribiendo rutas."""
import json
import os
from pathlib import Path

from conftest import make_project

from tm import config
from tm.cli import main
from tm.project import Asset, load


def _asset(uuid, original=None, kind="video"):
    from datetime import datetime

    return Asset(uuid=uuid, kind=kind, filename=f"{uuid}.mov", created=datetime(2026, 11, 29), width=1, height=1,
                 original=original)


def _legacy(home: Path, slug: str, assets, renders=(), title=None) -> Path:
    d = home / "proyectos" / slug
    (d / "cache" / "originals").mkdir(parents=True, exist_ok=True)
    p = make_project(slug)
    p.assets = assets
    p.renders = list(renders)
    data = json.loads(p.model_dump_json())
    if title:
        data["edit"] = {"style": "epic-trailer", "opening": "title", "items": [], "title": title}
    (d / "project.json").write_text(json.dumps(data))
    return d


def _file(path: Path, data=b"x") -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return str(path)


def _home(home: Path) -> dict:
    """Marruecos (y su resumen, con fotos propias y una que choca), Sant Pau (b y c por un enlace simbólico a su caché)
    y Lima, sola."""
    P = home / "proyectos"
    m_orig = P / "marruecos" / "cache" / "originals"
    v1 = _file(m_orig / "IMG_1.MOV", b"v1")
    clash = _file(m_orig / "5F3ECA17" / "IMG_9.HEIC", b"m")
    draft = _file(home / "marruecos-borrador.mp4", b"d")
    _legacy(home, "marruecos", [_asset("A1", v1), _asset("5F3ECA17-x", clash, "photo")],
            [{"quality": "draft", "path": draft}], title="Marruecos")
    r_orig = P / "marruecos-resumen" / "cache" / "originals"
    own = _file(r_orig / "A086AF18" / "IMG_2.HEIC", b"r")
    clash_r = _file(r_orig / "5F3ECA17" / "IMG_9.HEIC", b"r9")
    _legacy(home, "marruecos-resumen", [_asset("A1", v1), _asset("A086AF18-x", own, "photo"),
                                        _asset("5F3ECA17-x", clash_r, "photo")])
    s_orig = P / "sant-pau" / "cache" / "originals"
    s1 = _file(s_orig / "IMG_0108.MOV", b"s")
    look = _file(P / "sant-pau" / "cache" / "look" / "l.jpg")
    final = _file(home / "sant-pau.mp4", b"f")
    _legacy(home, "sant-pau", [_asset("S1", s1)], [{"quality": "final", "path": final}])
    for slug in ("sant-pau-b", "sant-pau-c"):
        d = _legacy(home, slug, [])
        (d / "cache" / "originals").rmdir()
        (d / "cache" / "originals").symlink_to(s_orig)
    c_own = _file(s_orig / "IMG_0089.HEIC", b"c")  # en la caché de sant-pau, escrita por el enlace de sant-pau-c
    c_path = str(P / "sant-pau-c" / "cache" / "originals" / "IMG_0089.HEIC")
    c = json.loads((P / "sant-pau-c" / "project.json").read_text())
    c["assets"] = [json.loads(_asset("S1", str(P / "sant-pau-c" / "cache" / "originals" / "IMG_0108.MOV"))
                              .model_dump_json()),
                   json.loads(_asset("C1", c_path, "photo").model_dump_json())]
    (P / "sant-pau-c" / "project.json").write_text(json.dumps(c))
    (P / "sant-pau-b" / "look-sp").symlink_to(P / "sant-pau" / "cache" / "look")
    _legacy(home, "lima", [])
    _file(home / "sant-pau-calido-borrador.mp4")  # un render que ningún proyecto anota
    # lima tiene un borrador suelto y otro con el mismo nombre dentro de su carpeta: el de dentro no se pisa
    _file(home / "lima-borrador.mp4", b"viejo")
    _file(P / "lima" / "lima-borrador.mp4", b"nuevo")
    lima = json.loads((P / "lima" / "project.json").read_text())
    lima["renders"] = [{"quality": "draft", "path": str(home / "lima-borrador.mp4")},
                       {"quality": "draft", "path": str(P / "lima" / "lima-borrador.mp4")}]
    (P / "lima" / "project.json").write_text(json.dumps(lima))
    (P / "solo-app").mkdir()  # la app creó la carpeta, pero el proyecto aún no existe
    _file(P / "solo-app" / "app.json", b"{}")
    _file(home / "musica" / "song.m4a")
    _file(home / "gustos.md")
    return {"v1": v1, "look": look, "c_own": c_own}


def _snapshot(home: Path) -> set:
    return {(str(p), p.is_symlink()) for p in home.rglob("*")}


def test_dry_run_prints_the_plan_and_touches_nothing(tmp_tm_home, capsys):
    _home(tmp_tm_home)
    before = _snapshot(tmp_tm_home)
    assert main(["migrate", "--dry-run", "--json"]) == 0
    plan = json.loads(capsys.readouterr().out)
    assert _snapshot(tmp_tm_home) == before
    groups = {c["id"]: c for c in plan["collections"]}
    assert set(groups) == {"marruecos", "sant-pau", "lima"}
    assert sorted(groups["marruecos"]["montajes"]) == ["marruecos", "marruecos-resumen"]
    assert sorted(groups["sant-pau"]["montajes"]) == ["sant-pau", "sant-pau-b", "sant-pau-c"]
    assert groups["marruecos"]["title"] == "Marruecos" and groups["sant-pau"]["title"] == "sant-pau"
    assert plan["dry_run"] is True and plan["moves"]
    left = {Path(x["path"]).name for x in plan["left"]}
    assert "sant-pau-calido-borrador.mp4" in left and "IMG_9.HEIC" in left
    assert "musica" not in left and "gustos.md" not in left
    assert "lima-borrador.mp4" in left and "solo-app" in left


def test_migrate_moves_everything_and_rewrites_paths(tmp_tm_home, capsys):
    _home(tmp_tm_home)
    total = sum(p.stat().st_size for p in tmp_tm_home.rglob("*") if p.is_file() and not p.is_symlink())
    assert main(["migrate", "--json"]) == 0
    capsys.readouterr()
    C = tmp_tm_home / "colecciones"
    m_mat = C / "marruecos" / "material"
    assert (m_mat / "IMG_1.MOV").read_bytes() == b"v1"
    assert (m_mat / "A086AF18" / "IMG_2.HEIC").read_bytes() == b"r"
    assert (m_mat / "5F3ECA17" / "IMG_9.HEIC").read_bytes() == b"m"
    assert config.project_dir("marruecos") == C / "marruecos" / "montajes" / "marruecos"

    m = load("marruecos")
    assert m.assets[0].original == str(m_mat / "IMG_1.MOV")
    assert m.renders[0]["path"] == str(config.project_dir("marruecos") / "marruecos-borrador.mp4")
    assert Path(m.renders[0]["path"]).read_bytes() == b"d"
    r = {a.uuid: a.original for a in load("marruecos-resumen").assets}
    assert r["A1"] == str(m_mat / "IMG_1.MOV")
    assert r["A086AF18-x"] == str(m_mat / "A086AF18" / "IMG_2.HEIC")
    # la que choca se queda en su sitio (dentro de su montaje) y sigue apuntada
    assert Path(r["5F3ECA17-x"]).read_bytes() == b"r9"

    s_mat = C / "sant-pau" / "material"
    c = {a.uuid: a.original for a in load("sant-pau-c").assets}
    assert c == {"S1": str(s_mat / "IMG_0108.MOV"), "C1": str(s_mat / "IMG_0089.HEIC")}
    assert Path(load("sant-pau").renders[0]["path"]).read_bytes() == b"f"
    # los enlaces que apuntaban a proyectos/ apuntan a donde está ahora lo suyo
    link = config.project_dir("sant-pau-b") / "look-sp"
    assert link.is_symlink() and (link / "l.jpg").exists()
    assert (config.project_dir("sant-pau-c") / "cache" / "originals" / "IMG_0108.MOV").exists()
    assert json.loads((C / "lima" / "coleccion.json").read_text())["id"] == "lima"

    # nada se borró: los mismos bytes, en otro sitio
    after = sum(p.stat().st_size for p in tmp_tm_home.rglob("*") if p.is_file() and not p.is_symlink())
    assert after >= total
    assert (tmp_tm_home / "sant-pau-calido-borrador.mp4").exists()
    assert (tmp_tm_home / "lima-borrador.mp4").read_bytes() == b"viejo"
    assert (config.project_dir("lima") / "lima-borrador.mp4").read_bytes() == b"nuevo"
    assert [r["path"] for r in load("lima").renders] == [str(tmp_tm_home / "lima-borrador.mp4"),
                                                         str(config.project_dir("lima") / "lima-borrador.mp4")]
    assert [p.name for p in (tmp_tm_home / "proyectos").iterdir()] == ["solo-app"]

    before = _snapshot(tmp_tm_home)
    assert main(["migrate", "--json"]) == 0
    plan = json.loads(capsys.readouterr().out)
    assert plan["moves"] == [] and _snapshot(tmp_tm_home) == before


def test_migrate_refuses_while_a_render_runs(tmp_tm_home, capsys):
    from tm.project import now_at

    d = _legacy(tmp_tm_home, "lima", [])
    (d / "render-final.json").write_text(json.dumps({"state": "running", "pid": os.getpid(), "started": now_at()}))
    assert main(["migrate", "--json"]) == 2
    assert d.exists()
    capsys.readouterr()
    assert main(["migrate", "--dry-run", "--json"]) == 0  # el plan sí se puede ver: dice qué lo impide
    assert json.loads(capsys.readouterr().out)["running"] == ["lima"]
