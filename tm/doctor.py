"""`tm doctor`: qué necesita OboMontajes en este Mac, qué falta y cómo se arregla, una línea por requisito (como
`brew doctor` o `flutter doctor`). `tm setup` hace la parte que no instala Homebrew: el nombre, los conversores nativos
y el permiso de Fotos.

Los permisos de macOS (acceso total al disco, Fotos) son del programa que arranca el proceso: `tm doctor` desde la
Terminal dice los de la Terminal; el que lanza Claude dentro de la app, los de la app.
"""
import json
import os
import platform
import re
import shutil
import sqlite3
import subprocess
import time
from dataclasses import asdict, dataclass
from pathlib import Path

from tm import config, settings

REPO = config.REPO
SKILL = REPO / "skill" / "obomontajes"
NODE_MIN = (22, 18)  # la primera que ejecuta TypeScript sin opciones (el servidor es `node server/main.ts`)
FDA = ("Ajustes del Sistema › Privacidad y seguridad › Acceso total al disco: activa la Terminal (y OboMontajes, la "
       "app, si la usas)")


@dataclass
class Check:
    key: str
    title: str
    ok: bool | None  # None: un aviso, no impide nada
    detail: str
    fix: str = ""


def _which(cmd: str) -> str | None:
    return shutil.which(cmd)


def _out(cmd: list[str]) -> str:
    try:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=20).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return ""


def mac_check() -> Check:
    arm = platform.system() == "Darwin" and platform.machine() == "arm64"
    return Check("mac", "Mac con chip Apple", arm, f"macOS {platform.mac_ver()[0]}, {platform.machine()}" if arm else
                 f"{platform.system()} {platform.machine()}", "" if arm else
                 "OboMontajes necesita un Mac con chip Apple (M1 o posterior): sus modelos de audio usan MLX.")


def xcode_check() -> Check:
    found = _out(["xcrun", "--find", "swiftc"]) if _which("xcrun") else ""
    return Check("xcode", "Herramientas de Xcode", bool(found), found or "no encuentro swiftc",
                 "" if found else "xcode-select --install")


def ffmpeg_check() -> Check:
    if not (_which("ffmpeg") and _which("ffprobe")):
        return Check("ffmpeg", "ffmpeg", False, "no está instalado", "brew install ffmpeg")
    version = " ".join(_out(["ffmpeg", "-version"]).split()[:3])  # «ffmpeg version 9.1»
    x264 = "libx264" in _out(["ffmpeg", "-hide_banner", "-encoders"])
    return Check("ffmpeg", "ffmpeg", x264, version if x264 else f"{version}, sin libx264",
                 "" if x264 else "brew reinstall ffmpeg (la de Homebrew lleva libx264)")


def node_ok(version: str) -> bool:
    m = re.match(r"v?(\d+)\.(\d+)", version or "")
    return bool(m) and (int(m[1]), int(m[2])) >= NODE_MIN


def node_check() -> Check:
    if not _which("node"):
        return Check("node", "Node", False, "no está instalado", "brew install node")
    v = _out(["node", "--version"])
    ok = node_ok(v)
    return Check("node", "Node", ok, v if ok else f"{v}: hace falta {NODE_MIN[0]}.{NODE_MIN[1]} o posterior",
                 "" if ok else "brew upgrade node")


def uv_check() -> Check:
    found = _which("uv")
    return Check("uv", "uv", bool(found), _out(["uv", "--version"]) if found else "no está instalado",
                 "" if found else "brew install uv")


def deps_check() -> Check:
    missing = [p for p in ("app/node_modules", "render/node_modules", "app/web/dist") if not (REPO / p).is_dir()]
    return Check("deps", "Dependencias de la app", not missing, "instaladas" if not missing else
                 f"falta {', '.join(missing)}", "" if not missing else "./setup.sh")


NATIVE = (("tools/sdr_export", "tm/native/sdr_export.swift"), ("tools/native_render", "tm/native/render.swift"))


def native_check() -> Check:
    stale = [b for b, src in NATIVE
             if not (REPO / b).exists() or (REPO / b).stat().st_mtime < (REPO / src).stat().st_mtime]
    return Check("native", "Conversores nativos", None if stale else True,
                 "compilados" if not stale else f"sin compilar: {', '.join(stale)} (se compilan solos la primera vez)",
                 "" if not stale else "uv run tm setup")


def build_native() -> None:
    from tm import native, prep

    prep._sdr_export_bin()
    native._bin()


def claude_checks() -> list[Check]:
    if not _which("claude"):
        return [Check("claude", "Claude Code", False, "no está instalado", "brew install --cask claude-code")]
    out = [Check("claude", "Claude Code", True, _out(["claude", "--version"]))]
    try:
        status = json.loads(_out(["claude", "auth", "status", "--json"]) or "{}")
    except ValueError:
        status = {}
    logged = bool(status.get("loggedIn"))
    out.append(Check("login", "Sesión de Claude", logged, status.get("authMethod", "") or "con sesión" if logged else
                     "sin sesión iniciada", "" if logged else "claude auth login"))
    return out


def skill_check() -> Check:
    link = Path(os.environ.get("HOME") or Path.home()) / ".claude" / "skills" / "obomontajes"
    if not link.exists():
        return Check("skill", "La skill de montajes", False, f"no está en {link}", "./setup.sh")
    if link.resolve() != SKILL.resolve():
        return Check("skill", "La skill de montajes", False, f"{link} apunta a otra copia: {link.resolve()}",
                     f"rm {link} && ./setup.sh")
    return Check("skill", "La skill de montajes", True, f"{link} → este repo")


def name_check() -> Check:
    name = settings.user_name()
    return Check("name", "Tu nombre", bool(name), name or "sin nombre", "" if name else "uv run tm setup")


def library_check() -> Check:
    from tm.photos_source import library_path

    lib = library_path()
    db = Path(lib or "/nonexistent") / "database" / "Photos.sqlite"
    if not lib or not Path(lib).exists():
        return Check("library", "Fototeca de Fotos", False, "no encuentro ninguna",
                     "Abre Fotos una vez (crea la fototeca) y vuelve a probar")
    try:
        con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
        try:
            n = con.execute("select count(*) from ZASSET").fetchone()[0]
        finally:
            con.close()
    except (sqlite3.Error, OSError):
        return Check("library", "Fototeca de Fotos", False, f"no puedo leer {lib}", FDA)
    return Check("library", "Fototeca de Fotos", True, f"{lib.name}: {n} fotos y vídeos")


AUTH = {0: "sin decidir", 1: "restringido", 2: "denegado", 3: "concedido", 4: "limitado a unas fotos"}


def photos_status() -> int | None:
    try:
        import Photos

        return int(Photos.PHPhotoLibrary.authorizationStatusForAccessLevel_(Photos.PHAccessLevelReadWrite))
    except Exception:  # noqa: BLE001  sin PhotoKit no hay nada que decir
        return None


def photos_check() -> Check:
    s = photos_status()
    if s is None:
        return Check("photos", "Permiso de Fotos", None, "no lo puedo comprobar")
    fix = {0: "uv run tm setup", 4: "Ajustes del Sistema › Privacidad y seguridad › Fotos: «Acceso completo»"}.get(
        s, "Ajustes del Sistema › Privacidad y seguridad › Fotos: activa la Terminal (y OboMontajes)")
    return Check("photos", "Permiso de Fotos", True if s == 3 else None if s == 4 else False, AUTH.get(s, str(s)),
                 "" if s == 3 else fix)


def ask_photos_access() -> str:
    """Pide el permiso de Fotos (el cuadro de macOS) y espera la respuesta, hasta dos minutos."""
    try:
        import Photos
        from Foundation import NSDate, NSRunLoop
    except ImportError:
        return "sin PhotoKit"
    got: dict = {}

    def answered(status) -> None:  # PyObjC: un bloque `void` no puede devolver nada
        got["s"] = int(status)

    Photos.PHPhotoLibrary.requestAuthorizationForAccessLevel_handler_(Photos.PHAccessLevelReadWrite, answered)
    end = time.monotonic() + 120
    while "s" not in got and time.monotonic() < end:
        NSRunLoop.currentRunLoop().runUntilDate_(NSDate.dateWithTimeIntervalSinceNow_(0.2))
    return AUTH.get(got.get("s", 0), "?")


def home_check() -> Check:
    home = config.tm_home()
    probe = home
    while not probe.exists() and probe != probe.parent:
        probe = probe.parent
    ok = os.access(probe, os.W_OK)
    return Check("home", "Carpeta de los montajes", ok, str(home), "" if ok else f"Da permiso de escritura en {probe}")


LAUNCHER = Path(os.environ.get("HOME") or Path.home()) / "Applications" / "OboMontajes.app"


def launcher_check() -> Check:
    app = Path(os.environ.get("HOME") or Path.home()) / "Applications" / LAUNCHER.name
    if not app.exists():
        return Check("launcher", "La app", None, f"no está en {app}", "tools/make-launcher.sh")
    script = app / "Contents" / "Resources" / "Scripts" / "main.scpt"
    here = bool(script.exists()) and f"cd {REPO} " in _out(["osadecompile", str(script)])  # compilado: no se lee tal cual
    return Check("launcher", "La app", True if here else None, str(app) if here else f"{app} es de otra copia del repo",
                 "" if here else "tools/make-launcher.sh")


def checks() -> list[Check]:
    return [mac_check(), xcode_check(), ffmpeg_check(), node_check(), uv_check(), deps_check(), native_check(),
            *claude_checks(), skill_check(), name_check(), library_check(), photos_check(), home_check(),
            launcher_check()]


def report(found: list[Check], as_json: bool) -> tuple[str, int]:
    bad = any(c.ok is False for c in found)
    if as_json:
        return json.dumps({"ok": not bad, "checks": [asdict(c) for c in found]}, ensure_ascii=False, indent=1), int(bad)
    lines = []
    for c in found:
        lines.append(f"{'✓' if c.ok else '!' if c.ok is None else '✗'} {c.title} — {c.detail}")
        if c.fix and c.ok is not True:
            lines.append(f"    → {c.fix}")
    lines.append("" if not bad else "\nArregla lo marcado con ✗ y vuelve a ejecutar «uv run tm doctor».")
    return "\n".join(lines).rstrip() + "\n", int(bad)
