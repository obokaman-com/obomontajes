"""`tm doctor` y los ajustes de cada persona: un Mac recién estrenado ve qué le falta y cómo arreglarlo."""
import json
import os
import subprocess
import sys
from pathlib import Path

from tm import doctor, settings
from tm.cli import main


def _bare_doctor(tmp_path: Path) -> dict[str, dict]:
    """`tm doctor --json` como en un Mac sin Homebrew ni nada instalado: PATH del sistema, HOME y datos vacíos."""
    home = tmp_path / "home"
    home.mkdir()
    env = {"PATH": "/usr/bin:/bin", "HOME": str(home), "TM_HOME": str(home / "Movies" / "Montajes"),
           "XDG_CONFIG_HOME": str(home / ".config"), "TM_PHOTOS_LIBRARY": str(home / "nada.photoslibrary")}
    out = subprocess.run([sys.executable, "-m", "tm", "doctor", "--json"], env=env, capture_output=True, text=True,
                         cwd=Path(__file__).parent.parent)
    assert out.returncode == 1, out.stderr  # algo falta: no sale bien
    return {c["key"]: c for c in json.loads(out.stdout)["checks"]}


def test_a_bare_mac_is_told_what_is_missing_and_how_to_fix_it(tmp_path):
    checks = _bare_doctor(tmp_path)
    for key, fix in (("ffmpeg", "brew install ffmpeg"), ("node", "brew install node"),
                     ("claude", "brew install --cask claude-code"), ("skill", "./setup.sh"),
                     ("name", "uv run tm setup"), ("library", "Fotos")):
        assert checks[key]["ok"] is False, key
        assert fix in checks[key]["fix"], (key, checks[key]["fix"])
    assert checks["mac"]["ok"] is True  # este Mac sí es de chip Apple
    assert all(c["title"] and c["detail"] for c in checks.values())


def test_doctor_says_all_is_well_in_text_too(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(doctor, "checks", lambda: [doctor.Check("mac", "Mac con chip Apple", True, "arm64")])
    assert main(["doctor"]) == 0
    assert "✓ Mac con chip Apple" in capsys.readouterr().out


def test_settings_live_in_the_xdg_config_folder(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "cfg"))
    assert settings.user_name() is None
    monkeypatch.setattr("getpass.getuser", lambda: "laia")
    assert settings.who() == "Laia"  # sin nombre aún, el de su usuario del Mac
    settings.update(name="  Laia ")
    assert settings.user_name() == settings.who() == "Laia"
    assert json.loads((tmp_path / "cfg" / "obomontajes" / "ajustes.json").read_text()) == {"name": "Laia"}
    monkeypatch.delenv("XDG_CONFIG_HOME")
    monkeypatch.setenv("HOME", str(tmp_path / "h"))
    assert settings.config_dir() == tmp_path / "h" / ".config" / "obomontajes"


def test_setup_asks_the_name_once_and_keeps_it(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "cfg"))
    monkeypatch.setattr(doctor, "ask_photos_access", lambda: "authorized")
    monkeypatch.setattr(doctor, "build_native", lambda: None)
    answers = iter(["", "Laia"])  # un nombre vacío no vale: lo vuelve a pedir
    monkeypatch.setattr("builtins.input", lambda prompt="": next(answers))
    assert main(["setup"]) == 0
    assert settings.user_name() == "Laia"
    monkeypatch.setattr("builtins.input", lambda prompt="": (_ for _ in ()).throw(AssertionError("no pregunta")))
    assert main(["setup"]) == 0  # ya tiene nombre: no lo vuelve a pedir
    assert "Laia" in capsys.readouterr().out


def test_node_version_is_read_against_the_minimum():
    assert doctor.node_ok("v22.18.0") and doctor.node_ok("v26.1.0")
    assert not doctor.node_ok("v22.17.1") and not doctor.node_ok("v20.0.0") and not doctor.node_ok("")


def test_the_skill_link_is_checked_against_this_repo(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    assert doctor.skill_check().ok is False
    link = tmp_path / ".claude" / "skills" / "obomontajes"
    link.parent.mkdir(parents=True)
    os.symlink(tmp_path, link)  # apunta a otra parte
    c = doctor.skill_check()
    assert c.ok is False and "otra copia" in c.detail
    link.unlink()
    os.symlink(doctor.SKILL, link)
    assert doctor.skill_check().ok is True


def test_learned_rules_go_to_the_persons_config_unless_they_keep_them_in_the_repo(tmp_path, monkeypatch, capsys):
    """Las reglas que aprende cada persona no ensucian su copia del repo (ni le rompen `git pull`)."""
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "cfg"))
    assert main(["rules"]) == 0
    mine = tmp_path / "cfg" / "obomontajes" / "reglas.md"
    assert capsys.readouterr().out.strip() == str(mine)
    assert mine.read_text().startswith("# Mis reglas")  # se crea con su cabecera, para que haya dónde escribir
    mine.write_text("# Mis reglas\n\n- una mía\n")
    assert main(["rules"]) == 0 and "una mía" in mine.read_text()  # no la vuelve a crear
    settings.update(rules="repo")
    capsys.readouterr()
    assert main(["rules"]) == 0
    assert capsys.readouterr().out.strip() == str(doctor.SKILL / "references" / "editing-rules.md")


def test_what_claude_hears_carries_the_persons_name(tmp_tm_home, tmp_path, monkeypatch):
    import pytest
    from conftest import make_project
    from tm.collection import free
    from tm.errors import Refused
    from tm.project import save

    save(make_project("demo"))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "cfg"))
    settings.update(name="Laia")
    with pytest.raises(Refused, match="Laia aún no ha aprobado la despensa"):
        free("demo")
