"""Rutas de datos del usuario. Todo cuelga de TM_HOME (por defecto ~/Movies/Montajes).

Una colección (`colecciones/<id>/`) tiene el material descargado una sola vez (`material/`) y sus montajes dentro
(`montajes/<slug>/`, con sus renders). Los slugs son únicos en todo TM_HOME: la carpeta de un montaje se encuentra por
su slug, esté en la colección que esté.
"""
import glob
import os
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent


def tm_home() -> Path:
    return Path(os.environ.get("TM_HOME") or Path.home() / "Movies" / "Montajes").expanduser()


def collections_dir() -> Path:
    return tm_home() / "colecciones"


def legacy_dir(slug: str) -> Path:
    """Donde estaba un proyecto antes de las colecciones (`tm migrate` lo mueve)."""
    return tm_home() / "proyectos" / slug


def project_dir(slug: str) -> Path:
    """La carpeta del montaje: la de su colección; si aún no se ha migrado, la de antes; si no existe, la de una
    colección nueva con su mismo nombre."""
    hits = [Path(p) for p in glob.glob(str(collections_dir() / "*" / "montajes" / glob.escape(slug)))]
    if hits:
        return next((d for d in hits if (d / "project.json").exists()), hits[0])
    legacy = legacy_dir(slug)
    if (legacy / "project.json").exists():
        return legacy
    return collections_dir() / slug / "montajes" / slug


def collection_dir(slug: str) -> Path | None:
    """La colección del montaje, o None si sigue en la disposición de antes."""
    d = project_dir(slug)
    return d.parent.parent if d.parent.name == "montajes" else None


def material_dir(slug: str) -> Path:
    """Donde van los originales descargados: el `material/` de su colección (en un proyecto de antes, su caché)."""
    c = collection_dir(slug)
    return c / "material" if c else project_dir(slug) / "cache" / "originals"


def renders_dir(slug: str) -> Path:
    """Donde van los vídeos del montaje: su carpeta; los de un proyecto sin migrar, sueltos en TM_HOME como siempre."""
    return project_dir(slug) if collection_dir(slug) else tm_home()


def music_dir() -> Path:
    return tm_home() / "musica"


def taste_file() -> Path:
    return tm_home() / "gustos.md"


def downloads_dir() -> Path:
    """Donde `tm export` deja el `.montaje`: Descargas (TM_DOWNLOADS para las pruebas)."""
    return Path(os.environ.get("TM_DOWNLOADS") or Path.home() / "Downloads").expanduser()


def render_engine() -> str:
    """Con qué se renderiza: «nativo» (`tm.native`, el de por defecto; si falla, se rehace con Remotion) o «remotion».
    TM_ENGINE, o lo que diga el archivo `motor` de TM_HOME, que la app también ve (no hereda las variables de la
    terminal): con `remotion` dentro se vuelve a Remotion."""
    if os.environ.get("TM_ENGINE"):
        return os.environ["TM_ENGINE"].strip()
    f = tm_home() / "motor"
    return (f.read_text().strip() or "nativo") if f.is_file() else "nativo"
