from datetime import date

import pytest


@pytest.fixture(autouse=True)
def settings_of_albert(tmp_path_factory, monkeypatch):
    """Ningún test lee ni escribe los ajustes reales (`~/.config/obomontajes`): los suyos dicen que se llama Albert,
    el nombre que esperan los mensajes de los tests."""
    cfg = tmp_path_factory.mktemp("config")
    (cfg / "obomontajes").mkdir()
    (cfg / "obomontajes" / "ajustes.json").write_text('{"name": "Albert"}')
    monkeypatch.setenv("XDG_CONFIG_HOME", str(cfg))


@pytest.fixture(autouse=True)
def no_photos_library(monkeypatch):
    """Ningún test lee la fototeca real: sin fototeca, `photos_source.edit_stamps` no ve ninguna foto editada."""
    import tm.photos_source

    monkeypatch.setattr(tm.photos_source, "library_path", lambda: None)


@pytest.fixture(autouse=True)
def remotion_only_when_slow(request, tmp_path_factory, monkeypatch):
    """Fuera de la pasada lenta nadie llama a Remotion de verdad: un render real se marca `slow`. Un test que pone
    su propio Remotion falso (`no_remotion`, `TM_REMOTION`) lo cambia después. Tampoco al render nativo, que es el de
    por defecto: los tests rápidos van con el motor de Remotion (falso), salvo los que encienden el nativo (con uno
    falso, `TM_NATIVE`). En la pasada lenta, el de por defecto."""
    import sys

    if request.node.get_closest_marker("slow"):
        return
    monkeypatch.setenv("TM_ENGINE", "remotion")
    exe = tmp_path_factory.getbasetemp() / "remotion-only-when-slow"
    if not exe.exists():
        exe.write_text(f"#!{sys.executable}\nimport sys\n"
                       "sys.exit('Remotion de verdad en un test rápido: márcalo @pytest.mark.slow o usa no_remotion')\n")
        exe.chmod(0o755)
    monkeypatch.setenv("TM_REMOTION", str(exe))


@pytest.fixture
def no_remotion(tmp_path, monkeypatch):
    """Remotion falso para los tests que no miran el vídeo: escribe un archivo de salida y dice que acabó."""
    import sys

    exe = tmp_path / "no-remotion"
    exe.write_text(f"#!{sys.executable}\nimport sys\nopen(sys.argv[3], 'wb').write(b'video')\nprint('Rendered 1/1')\n")
    exe.chmod(0o755)
    monkeypatch.setenv("TM_REMOTION", str(exe))
    return exe


@pytest.fixture
def tmp_tm_home(tmp_path, monkeypatch):
    monkeypatch.setenv("TM_HOME", str(tmp_path / "Montajes"))
    return tmp_path / "Montajes"


def make_project(slug: str):
    from tm.project import Project, Source

    return Project(
        slug=slug,
        kind="trailer",
        target_seconds=30,
        resolution="1080p",
        notes="",
        source=Source(kind="photos", date_from=date(2026, 11, 29), date_to=date(2026, 11, 29), bbox=None, album=None),
        assets=[],
        music=[],
        edit=None,
        timeline=None,
        renders=[],
    )


def project_file(slug: str):
    from tm import config

    return config.project_dir(slug) / "project.json"
