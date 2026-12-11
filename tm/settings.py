"""Los ajustes de quien usa OboMontajes, fuera del repo y de sus datos: `~/.config/obomontajes/` (o
`$XDG_CONFIG_HOME/obomontajes/`, la carpeta de configuración de la especificación XDG, la que usan gh o uv). Así una
copia del repo se actualiza con `git pull` sin tocar lo de cada persona.

- `ajustes.json`: su nombre (`name`), el que oye Claude y enseña la app; `rules: "repo"` en el Mac de quien mantiene
  el repo, para que lo que aprende vaya a las reglas base.
- `reglas.md`: las reglas que aprende de esta persona (`rules_file`), que se suman a las base del repo.
"""
import json
import os
from pathlib import Path

APP = "obomontajes"


def config_dir() -> Path:
    base = os.environ.get("XDG_CONFIG_HOME") or Path(os.environ.get("HOME") or Path.home()) / ".config"
    return Path(base).expanduser() / APP


def _file() -> Path:
    return config_dir() / "ajustes.json"


def load() -> dict:
    try:
        data = json.loads(_file().read_text())
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def update(**fields) -> dict:
    """Cambia esos campos y guarda; un valor vacío lo quita. Se escribe entero en un temporal y se renombra."""
    data = load()
    for k, v in fields.items():
        v = v.strip() if isinstance(v, str) else v
        if v in (None, ""):
            data.pop(k, None)
        else:
            data[k] = v
    f = _file()
    f.parent.mkdir(parents=True, exist_ok=True)
    tmp = f.with_name(f".{f.name}.{os.getpid()}.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n")
    tmp.replace(f)
    return data


RULES_HEADER = """# Mis reglas

Lo aprendido de mis comentarios en los montajes. Se suma a las reglas base de la skill
(`references/editing-rules.md`) y, si chocan, manda esto.
"""


def rules_file() -> Path:
    """Donde se escriben las reglas aprendidas: las de esta persona (se crea con su cabecera), o las base del repo con
    `rules: "repo"`."""
    from tm.config import REPO

    if load().get("rules") == "repo":
        return REPO / "skill" / "obomontajes" / "references" / "editing-rules.md"
    f = config_dir() / "reglas.md"
    if not f.exists():
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(RULES_HEADER)
    return f


def user_name() -> str | None:
    name = load().get("name")
    return name.strip() if isinstance(name, str) and name.strip() else None


def who() -> str:
    """Cómo se llama quien usa la app, para lo que oye Claude y lo que ve la app: su nombre, o el de su usuario del
    Mac si aún no lo ha dicho (`tm setup`)."""
    import getpass

    return user_name() or getpass.getuser().capitalize()
