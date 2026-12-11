"""Lanzador de la app: reutiliza el servidor local si ya corre, o lo arranca, y abre el navegador."""
import fcntl
import http.client
import json
import os
import subprocess
import time
import urllib.request

from tm import config
from tm.config import REPO

WAIT_SECONDS = 10
POLL_SECONDS = 0.2

_now = time.monotonic
_sleep = time.sleep
_urlopen = urllib.request.urlopen


def _open(url: str) -> None:
    subprocess.run(["open", url], check=False)


def _pid_alive(pid: int) -> bool:
    if not isinstance(pid, int) or pid <= 0:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def _web_built() -> bool:
    return (REPO / "app" / "web" / "dist").is_dir()


def _live_url() -> str | None:
    """URL del servidor si server.json existe, su proceso vive y /health responde."""
    try:
        info = json.loads((config.tm_home() / ".app" / "server.json").read_text())
        port, token = info["port"], info["token"]
        if not _pid_alive(info["pid"]):
            return None
        with _urlopen(f"http://127.0.0.1:{port}/health", timeout=1) as r:
            if r.status != 200 or r.read().strip() != b"ok":
                return None
    except (OSError, http.client.HTTPException, ValueError, KeyError, TypeError):
        return None
    return f"http://127.0.0.1:{port}/?t={token}"


def launch(open_browser: bool = True) -> str:
    url = _live_url()
    if url is None:
        app_dir = config.tm_home() / ".app"
        app_dir.mkdir(parents=True, exist_ok=True)
        # a second click while this one builds or starts the server waits here, then finds it running; the kernel
        # drops the lock when this process ends, however it ends
        with open(app_dir / "launch.lock", "a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            url = _live_url() or _start(app_dir)
    if open_browser:
        _open(url)
    return url


def _start(app_dir) -> str:
    """Arranca el servidor y espera a que responda. Si sale con 0, otro servidor de este TM_HOME le ganó: se espera a ese."""
    log_path = app_dir / "server.log"
    failure = f"no se pudo arrancar el servidor de la app; mira {log_path}"
    try:
        with open(log_path, "ab") as log:
            start = log.tell()
            if not _web_built():
                subprocess.run(["npm", "run", "build"], cwd=str(REPO / "app"), stdout=log, stderr=log,
                               stdin=subprocess.DEVNULL, check=True)
            proc = subprocess.Popen(["node", str(REPO / "app" / "server" / "main.ts")], cwd=str(REPO),
                                    stdout=log, stderr=log, stdin=subprocess.DEVNULL, start_new_session=True)
    except (subprocess.CalledProcessError, FileNotFoundError) as e:
        raise RuntimeError(failure) from e
    url = None
    deadline = _now() + WAIT_SECONDS
    while url is None and _now() < deadline:
        _sleep(POLL_SECONDS)
        url = _live_url()
        if url is None and proc.poll() not in (None, 0):
            raise RuntimeError(_reason(log_path, start) or failure)
    if url is None:
        raise RuntimeError(f"el servidor de la app no respondió en {WAIT_SECONDS} s; mira {log_path}")
    return url


def _reason(log_path, start: int) -> str | None:
    """Lo que el servidor dijo al pararse en este arranque (su última línea «montajes: …»), con dónde mirar más."""
    try:
        with open(log_path, "rb") as f:
            f.seek(start)
            lines = f.read().decode("utf-8", "replace").splitlines()
    except OSError:
        return None
    said = [ln.removeprefix("montajes: ") for ln in lines if ln.startswith("montajes: ")]
    return f"{said[-1]} (más en {log_path})" if said else None
