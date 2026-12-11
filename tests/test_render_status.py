"""Estado del render en disco (render-<quality>.json): fases, avance, fallos, procesos muertos o reutilizados,
--wait y --background. Remotion es siempre un ejecutable falso (TM_REMOTION); `prepare` también es falso."""
import json
import os
import signal
import subprocess
import sys
import threading
import time
from datetime import datetime, timedelta, timezone

import pytest

from conftest import project_file
from test_board import _cli, board_project  # noqa: F401  (fixtures)
from tm import config
from tm.errors import Refused
from tm.project import load, save

FAKE = '''#!{python}
import json, os, signal, sys, time
args = sys.argv[1:]
out = args[2]
props = next(a.split("=", 1)[1] for a in args if a.startswith("--props="))
n = json.load(open(props))["durationInFrames"]
mode = os.environ.get("FAKE_REMOTION", "ok")
pause = float(os.environ.get("FAKE_REMOTION_PAUSE", "0"))
if os.environ.get("FAKE_REMOTION_ARGS"):
    open(os.environ["FAKE_REMOTION_ARGS"], "w").write(json.dumps(args))
print("Bundling 100%", flush=True)
print("Getting composition", flush=True)
for i in range(0, n + 1, max(1, n // 6)):
    sys.stdout.write(f"Rendered {{i}}/{{n}}, time remaining: 1s\\r")  # partido también por \\r
    sys.stdout.flush()
    time.sleep(pause)
    if mode == "term" and i > 0:
        os.kill(os.getppid(), signal.SIGTERM)
        time.sleep(30)
open(out, "wb").write(b"a medias")
if mode == "fail":
    sys.stderr.write("Error: la composición explotó\\n")
    sys.exit(1)
sys.stdout.write(f"Rendered {{n}}/{{n}}\\nEncoded {{n - 1}}/{{n}}\\nEncoded {{n}}/{{n}}\\n")
open(out, "wb").write(b"video " + os.path.basename(out).encode())
'''


@pytest.fixture
def fake_remotion(tmp_path, monkeypatch):
    """Remotion falso y `prepare` falso (props.json con los fotogramas de la línea de tiempo)."""
    import tm.render as render

    exe = tmp_path / "fake-remotion"
    exe.write_text(FAKE.format(python=sys.executable))
    exe.chmod(0o755)
    monkeypatch.setenv("TM_REMOTION", str(exe))

    def prepare(project, quality):
        pub = config.project_dir(project.slug) / "cache" / quality
        pub.mkdir(parents=True, exist_ok=True)
        tl = project.timeline
        path = pub / "props.json"
        path.write_text(json.dumps({"durationInFrames": round(tl.duration * tl.fps) if tl else 120}))
        return path

    monkeypatch.setattr(render, "prepare", prepare)
    return exe


@pytest.fixture
def drafting(board_project):
    """Montaje nuevo en el paso del borrador: guion, storyboard y estilo aprobados, con su línea de tiempo."""
    from tm.board import timeline_for
    from tm.render import style_for

    p = load("t")
    p.flow = 2
    p.approved = {"guion": "2026-12-08T10:00:00.000Z", "board": "2026-12-08T10:01:00.000Z",
                  "style": "2026-12-08T10:02:00.000Z"}
    p.timeline = timeline_for(p, style_for(p))
    save(p)
    return load("t")


def _record(monkeypatch):
    import tm.render as render

    seen = []
    real = render.write_status

    def spy(slug, quality, st):
        seen.append(dict(st))
        real(slug, quality, st)

    monkeypatch.setattr(render, "write_status", spy)
    return seen


def _sleeper(seconds=30, *extra, **kw):
    return subprocess.Popen([sys.executable, "-c", f"import time; time.sleep({seconds})", *extra], **kw)


def _ago(seconds):
    t = datetime.now(timezone.utc) - timedelta(seconds=seconds)
    return t.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def test_status_in_each_phase(drafting, fake_remotion, monkeypatch):
    import tm.render as render

    monkeypatch.setattr(render, "WRITE_EVERY_S", 0.0)
    seen = _record(monkeypatch)
    out = render.run(drafting, "draft")
    frames = round(drafting.timeline.duration * drafting.timeline.fps)
    assert seen[0]["state"] == "running" and seen[0]["phase"] == "preparing"
    assert seen[0]["pid"] == os.getpid() and seen[0]["path"] == str(out) and seen[0]["frame"] is None
    rendering = [s for s in seen if s["phase"] == "rendering" and s["state"] == "running"]
    assert rendering[0]["frames"] == frames and isinstance(rendering[0]["pgid"], int)
    progress = [s["frame"] for s in rendering if s["frame"] is not None]
    assert progress and progress == sorted(progress) and progress[-1] == frames  # leído de «Rendered N/T»
    last = seen[-1]
    entry = load("t").renders[-1]
    assert last["state"] == "done" and last["at"] == entry["at"] == last["ended"] and last["path"] == entry["path"]
    assert render.read_status("t", "draft") == last
    assert out.read_bytes() == b"video t-borrador-v1.part.mp4"  # Remotion escribió el temporal, renombrado
    assert entry["at"].endswith("Z") and len(entry["at"]) == 24  # como las aprobaciones: comparables
    log = render.log_path("t", "draft").read_text()
    assert "Rendered 0/" in log and "Encoded" in log  # la salida de Remotion, copiada


def test_status_is_written_atomically(drafting, fake_remotion, monkeypatch):
    import tm.render as render

    replaced = []
    real = os.replace
    monkeypatch.setattr(render.os, "replace", lambda a, b: (replaced.append((str(a), str(b))), real(a, b)))
    render.run(drafting, "draft")
    target = str(render.status_path("t", "draft"))
    writes = [a for a, b in replaced if b == target]
    assert writes and all(a != target and os.path.dirname(a) == os.path.dirname(target) for a in writes)
    assert not [f for f in os.listdir(os.path.dirname(target)) if f.startswith(".render-")]  # sin temporales


def test_progress_is_written_at_most_once_a_second(drafting, fake_remotion, monkeypatch):
    import tm.render as render

    monkeypatch.setenv("FAKE_REMOTION_PAUSE", "0.15")
    seen = _record(monkeypatch)
    t0 = time.monotonic()
    render.run(drafting, "draft")
    elapsed = time.monotonic() - t0
    progress = [s for s in seen if s["state"] == "running" and s["frame"] is not None]
    assert progress and len(progress) <= elapsed / render.WRITE_EVERY_S + 1


def test_remotion_renders_in_its_headless_shell_with_six_tabs(drafting, fake_remotion, monkeypatch, tmp_path):
    # medido en este Mac (M6, 600 fotogramas): con el Chrome instalado, 44 s el borrador y el final con 2 pestañas, y
    # más pestañas iban más lentas; con chrome-headless-shell de Remotion, 7 s el borrador y 12 s el final con 6
    import tm.render as render

    args_file = tmp_path / "args.json"
    monkeypatch.setenv("FAKE_REMOTION_ARGS", str(args_file))
    render.run(drafting, "draft")
    args = json.loads(args_file.read_text())
    assert "--concurrency=6" in args
    assert not [a for a in args if a.startswith(("--browser-executable", "--chrome-mode"))]


def test_a_failing_prepare_writes_failed(drafting, fake_remotion, monkeypatch):
    import tm.render as render

    def broken(project, quality):
        raise ValueError("la canción de la línea de tiempo no está descargada")

    monkeypatch.setattr(render, "prepare", broken)
    with pytest.raises(ValueError):
        render.run(drafting, "draft")
    st = render.read_status("t", "draft")
    assert st["state"] == "failed" and st["phase"] == "preparing"
    assert st["error"] == "la canción de la línea de tiempo no está descargada" and st["ended"]
    assert load("t").renders == []


def test_a_failing_remotion_keeps_the_good_file(drafting, fake_remotion, monkeypatch):
    import tm.render as render

    good = render.run(drafting, "final")
    assert good.name == "t.mp4" and good.read_bytes() == b"video t.part.mp4"
    monkeypatch.setenv("FAKE_REMOTION", "fail")
    with pytest.raises(RuntimeError, match="explotó"):
        render.run(load("t"), "final")
    st = render.read_status("t", "final")
    assert st["state"] == "failed" and "Remotion falló" in st["error"] and "explotó" in st["error"]
    assert good.read_bytes() == b"video t.part.mp4"  # el bueno de antes, intacto
    assert not good.with_name("t.part.mp4").exists()  # el temporal, borrado
    assert [r["quality"] for r in load("t").renders] == ["final"]


def test_sigterm_writes_failed_and_stops_remotion(drafting, fake_remotion, monkeypatch):
    import tm.render as render

    monkeypatch.setenv("FAKE_REMOTION", "term")  # el Remotion falso manda SIGTERM a tm a mitad del render
    monkeypatch.setattr(render, "WRITE_EVERY_S", 0.0)
    before = signal.getsignal(signal.SIGTERM)
    with pytest.raises(SystemExit):
        render.run(drafting, "draft")
    assert signal.getsignal(signal.SIGTERM) == before
    st = render.read_status("t", "draft")
    assert st["state"] == "failed" and st["error"] == "El render se paró."
    with pytest.raises(ProcessLookupError):
        os.killpg(st["pgid"], 0)  # el grupo de Remotion, parado
    assert not (config.project_dir("t") / "t-borrador-v1.part.mp4").exists()
    assert load("t").renders == []


def test_a_dead_pid_is_failed_with_the_log_tail(drafting, capsys):
    import tm.render as render

    gone = subprocess.Popen(["true"])
    gone.wait()
    render.write_status("t", "draft", render.new_status(pid=gone.pid, started=_ago(5), phase="rendering"))
    render.log_path("t", "draft").write_text("Rendered 3/90\rRendered 4/90\nError: Chrome se cerró\n")
    capsys.readouterr()
    assert _cli("render-status", "t", "draft", "--json") == 0
    st = json.loads(capsys.readouterr().out)
    assert st["state"] == "failed" and st["error"].startswith("El render se cortó.")
    assert st["error"].endswith("Rendered 4/90\nError: Chrome se cerró")
    assert render.read_status("t", "draft")["state"] == "failed"  # guardado


def test_a_reused_pid_does_not_count_as_alive(drafting):
    import tm.render as render

    other = _sleeper()
    try:
        render.write_status("t", "draft", render.new_status(pid=other.pid, started=_ago(0)))
        assert render.status("t", "draft")["state"] == "running"  # arrancó antes que el render: es el suyo
        render.write_status("t", "draft", render.new_status(pid=other.pid, started=_ago(3600)))
        st = render.status("t", "draft")
        assert st["state"] == "failed" and st["error"].startswith("El render se cortó.")  # arrancó después: otro
    finally:
        other.kill()
        other.wait()


def test_wait_until_it_is_not_running(drafting, capsys, monkeypatch):
    import tm.render as render

    monkeypatch.setattr(render, "POLL_S", 0.05)
    worker = _sleeper()
    render.write_status("t", "draft", render.new_status(pid=worker.pid, started=_ago(0), phase="rendering"))

    def finish():
        time.sleep(0.3)
        render.write_status("t", "draft", render.new_status(state="done", pid=worker.pid, at="x"))

    threading.Thread(target=finish).start()
    capsys.readouterr()
    try:
        assert _cli("render-status", "t", "draft", "--json", "--wait") == 0
    finally:
        worker.kill()
        worker.wait()
    assert json.loads(capsys.readouterr().out)["state"] == "done"

    short = _sleeper(0.3)  # muere sin escribir nada: --wait acaba igual, en fallo
    render.write_status("t", "draft", render.new_status(pid=short.pid, started=_ago(0)))
    assert _cli("render-status", "t", "draft", "--json", "--wait") == 0
    assert json.loads(capsys.readouterr().out)["state"] == "failed"
    short.wait()
    assert _cli("render-status", "t", "draft", "--wait") == 1  # en texto, un fallo sale con 1
    assert "se cortó" in capsys.readouterr().err


def test_a_second_render_is_refused(drafting, fake_remotion, capsys):
    import tm.render as render

    busy = _sleeper()
    try:
        st = render.new_status(pid=busy.pid, started=_ago(0), path="/x.mp4")
        render.write_status("t", "draft", st)
        with pytest.raises(Refused, match="Ya se está renderizando."):
            render.run(drafting, "draft")
        assert render.read_status("t", "draft") == st
        capsys.readouterr()
        assert _cli("render", "t", "draft", "--background") == 2
        assert capsys.readouterr().err.strip() == "Ya se está renderizando."
        assert render.read_status("t", "draft") == st
    finally:
        busy.kill()
        busy.wait()


def test_a_final_is_refused_while_a_draft_renders(drafting, fake_remotion, capsys):
    import tm.render as render

    busy = _sleeper()
    try:
        st = render.new_status(pid=busy.pid, started=_ago(0), path="/x.mp4")
        render.write_status("t", "draft", st)
        with pytest.raises(Refused, match="Claude está renderizando un borrador: espera a que termine."):
            render.run(drafting, "final")
        capsys.readouterr()
        drafting.approved["draft"] = "2026-12-08T10:03:00.000Z"
        save(drafting)
        assert _cli("render", "t", "final", "--background") == 2
        assert capsys.readouterr().err.strip() == "Claude está renderizando un borrador: espera a que termine."
        assert render.read_status("t", "final") is None  # nothing was claimed or launched
        assert render.read_status("t", "draft") == st
    finally:
        busy.kill()
        busy.wait()


def test_a_dead_draft_does_not_hold_the_final_back(drafting, fake_remotion):
    import tm.render as render

    dead = _sleeper(0)
    dead.wait()
    render.write_status("t", "draft", render.new_status(pid=dead.pid, started=_ago(5), path="/x.mp4"))
    render.run(drafting, "final")
    assert render.read_status("t", "final")["state"] == "done"


CHILD = '''import json, sys, time
open(sys.argv[1], "w").write(json.dumps(sys.argv[2:]))
time.sleep(30)
'''


@pytest.fixture
def fake_child(tmp_path, monkeypatch):
    """El hijo de --background: apunta sus argumentos y se queda vivo (no renderiza nada)."""
    import tm.cli as cli

    script = tmp_path / "child.py"
    script.write_text(CHILD)
    argv = tmp_path / "argv.json"
    monkeypatch.setattr(cli, "RENDER_CHILD", [sys.executable, str(script), str(argv)])
    return argv


def _wait_for(path):
    for _ in range(100):
        if path.exists() and path.read_text():
            return json.loads(path.read_text())
        time.sleep(0.05)
    raise AssertionError(f"{path} no apareció")


def test_background_writes_running_with_the_child_pid(drafting, fake_child, capsys):
    import tm.render as render

    capsys.readouterr()
    assert _cli("render", "t", "draft", "--background") == 0
    assert "t-borrador-v1.mp4" in capsys.readouterr().out
    assert _wait_for(fake_child) == ["render", "t", "draft"]
    st = render.read_status("t", "draft")
    try:
        assert st["state"] == "running" and st["phase"] == "preparing" and st["path"].endswith("t-borrador-v1.mp4")
        assert render.status("t", "draft")["state"] == "running"  # el hijo arrancó antes de `started`: vivo
        assert _cli("render", "t", "draft", "--background") == 2  # uno vivo: rechazado
        assert capsys.readouterr().err.strip() == "Ya se está renderizando."
    finally:
        os.kill(st["pid"], signal.SIGKILL)
    for _ in range(100):  # el hijo, ya sin padre que lo recoja en este test, puede quedar un momento
        if render.status("t", "draft")["state"] == "failed":
            break
        time.sleep(0.05)
    assert render.status("t", "draft")["error"].startswith("El render se cortó.")


def test_background_passes_the_variant(drafting, fake_child, capsys):
    import tm.render as render

    assert _cli("render", "t", "draft", "--background", "--variant", "ritmo") == 0
    args = _wait_for(fake_child)
    try:
        assert args == ["render", "t", "draft", "--variant", "ritmo"]
        assert render.read_status("t", "draft") is None  # una variante no escribe estado
    finally:
        subprocess.run(["pkill", "-f", str(fake_child)])


def test_the_background_child_takes_over_its_parents_status(drafting, fake_remotion):
    """El hijo encuentra `running` con su propio pid (lo escribió el padre): es el suyo, no otro render."""
    import tm.render as render

    started = _ago(1)
    render.write_status("t", "draft", render.new_status(pid=os.getpid(), started=started))
    render.log_path("t", "draft").write_text("línea del hijo antes de renderizar\n")
    render.run(drafting, "draft")
    st = render.read_status("t", "draft")
    assert st["state"] == "done" and st["started"] == started
    assert render.log_path("t", "draft").read_text().startswith("línea del hijo")  # el registro no se vacía


def test_an_orphan_remotion_group_is_killed_before_relaunching(drafting, fake_remotion):
    import tm.render as render

    orphan = _sleeper(30, "remotion", start_new_session=True)
    stranger = _sleeper(30, "otra-cosa", start_new_session=True)
    try:
        render.write_status("t", "draft", render.new_status(state="failed", pgid=stranger.pid))
        render.run(drafting, "draft")
        assert stranger.poll() is None  # un grupo que no es de Remotion no se toca
        render.write_status("t", "draft", render.new_status(state="failed", pgid=orphan.pid))
        render.run(load("t"), "draft")
        assert orphan.wait(timeout=5) == -signal.SIGKILL
    finally:
        for proc in (orphan, stranger):
            proc.kill()
            proc.wait()


def test_variants_write_no_status(drafting, fake_remotion):
    import tm.render as render

    out = render.run(drafting, "draft", variant="ritmo")
    assert out.name == "t-ritmo-borrador.mp4" and out.exists()
    assert render.read_status("t", "draft") is None and not render.log_path("t", "draft").exists()
    assert load("t").renders == [] and project_file("t").exists()


def test_a_failure_after_the_rename_says_where_the_video_is(drafting, fake_remotion, monkeypatch):
    """El vídeo ya está en su sitio pero no se puede anotar en el proyecto: `failed`, sin borrarlo y sin `done`."""
    import tm.render as render

    def full(slug, fn):
        raise OSError("disco lleno")

    monkeypatch.setattr(render, "update", full)
    with pytest.raises(OSError, match="disco lleno"):
        render.run(drafting, "draft")
    out = config.project_dir("t") / "t-borrador-v1.mp4"
    st = render.read_status("t", "draft")
    assert out.is_file() and st["state"] == "failed" and st["path"] == str(out)
    assert st["error"] == f"El vídeo quedó en {out}, pero no se pudo anotar en el proyecto: disco lleno"
    assert load("t").renders == []


def test_sigterm_after_the_rename_waits_until_it_is_noted(drafting, fake_remotion, monkeypatch):
    """Un SIGTERM que llega entre el renombrado y `done` espera: el render queda anotado y `done`, y la señal llega
    después, al manejador de antes."""
    import tm.render as render

    real = render.update
    got = []

    def update_then_term(slug, fn):
        os.kill(os.getpid(), signal.SIGTERM)  # bloqueada: queda pendiente
        return real(slug, fn)

    monkeypatch.setattr(render, "update", update_then_term)
    before = signal.signal(signal.SIGTERM, lambda *a: got.append(render.read_status("t", "draft")["state"]))
    try:
        out = render.run(drafting, "draft")
    finally:
        signal.signal(signal.SIGTERM, before)
    assert got == ["done"]  # llegó, y después de `done`
    assert out.is_file() and load("t").renders[-1]["path"] == str(out)
    assert signal.SIGTERM not in signal.pthread_sigmask(signal.SIG_BLOCK, set())  # desbloqueada otra vez


def test_a_finished_render_is_never_treated_as_an_orphan(drafting, fake_remotion):
    import tm.render as render

    survivor = _sleeper(30, "remotion", start_new_session=True)
    try:
        render.write_status("t", "draft", render.new_status(state="done", pgid=survivor.pid))
        render.run(drafting, "draft")
        assert survivor.poll() is None
    finally:
        survivor.kill()
        survivor.wait()


def test_the_version_is_counted_on_the_fresh_project(drafting, fake_remotion):
    """Un proyecto en memoria de antes de otra versión no repite su número."""
    import tm.render as render

    stale = load("t")
    render.run(load("t"), "draft")
    out = render.run(stale, "draft")
    assert out.name == "t-borrador-v2.mp4"
    assert [r["version"] for r in load("t").renders] == [1, 2]


def test_signals_are_restored_even_if_the_failed_write_breaks(drafting, fake_remotion, monkeypatch):
    """`save_status` falla dentro del `finally`: el manejador de SIGTERM y la máscara vuelven igual."""
    import tm.render as render

    def broken(project, quality):
        raise ValueError("prepare roto")

    def disk_full(slug, quality, st):
        if st["state"] == "failed":
            raise OSError("disco lleno")
        real(slug, quality, st)

    real = render.write_status
    monkeypatch.setattr(render, "prepare", broken)
    monkeypatch.setattr(render, "write_status", disk_full)
    before = signal.getsignal(signal.SIGTERM)
    with pytest.raises(OSError, match="disco lleno"):
        render.run(drafting, "draft")
    assert signal.getsignal(signal.SIGTERM) == before
    assert signal.SIGTERM not in signal.pthread_sigmask(signal.SIG_BLOCK, set())


def test_a_failed_done_write_is_tried_once_more(drafting, fake_remotion, monkeypatch):
    """Anotado en `renders` pero la escritura de `done` falla: un segundo intento la deja en `done`, no en
    `running`; y las señales vuelven aunque haya pasado por la ventana bloqueada."""
    import tm.render as render

    real = render.write_status
    tries = []

    def flaky(slug, quality, st):
        if st["state"] == "done" and not tries:
            tries.append(1)
            raise OSError("disco lleno un momento")
        real(slug, quality, st)

    monkeypatch.setattr(render, "write_status", flaky)
    before = signal.getsignal(signal.SIGTERM)
    with pytest.raises(OSError, match="un momento"):
        render.run(drafting, "draft")
    st = render.read_status("t", "draft")
    entry = load("t").renders[-1]
    assert st["state"] == "done" and st["at"] == entry["at"] and st["error"] is None
    assert signal.getsignal(signal.SIGTERM) == before
    assert signal.SIGTERM not in signal.pthread_sigmask(signal.SIG_BLOCK, set())


def test_a_live_render_is_alive_whatever_the_process_language():
    # osxphotos, al importarse, pone el proceso en el idioma del sistema; `ps` sigue dando la fecha en inglés
    import locale

    import tm.render as render

    other = _sleeper()
    before = locale.setlocale(locale.LC_TIME)
    try:
        locale.setlocale(locale.LC_TIME, "es_ES.UTF-8")
        assert render.alive(render.new_status(pid=other.pid, started=_ago(0)))
    finally:
        locale.setlocale(locale.LC_TIME, before)
        other.kill()
        other.wait()


FAKE_NATIVE = '''#!{python}
import os, signal, sys, time
props, out, quality = sys.argv[1:4]
mode = os.environ.get("FAKE_NATIVE", "ok")
print("Rendered 15/30", flush=True)
if mode == "term":
    os.kill(os.getppid(), signal.SIGTERM)
    time.sleep(30)
if mode == "fail":
    print("Fatal error: no se puede leer a.jpg", flush=True)
    sys.exit(1)
if mode == "killed":  # parado desde fuera (otro proceso manda la señal a su grupo)
    os.kill(os.getpid(), signal.SIGKILL)
print("Rendered 30/30", flush=True)
open(out, "wb").write(b"nativo " + quality.encode())
'''


@pytest.fixture
def native(drafting, fake_remotion, tmp_path, monkeypatch):
    """El render nativo (el de por defecto), con un binario falso."""
    exe = tmp_path / "fake-native"
    exe.write_text(FAKE_NATIVE.format(python=sys.executable))
    exe.chmod(0o755)
    monkeypatch.setenv("TM_NATIVE", str(exe))
    monkeypatch.delenv("TM_ENGINE")
    return drafting


def test_the_native_engine_renders_drafts_and_finals_and_says_so(native):
    """Con su calidad cada uno: el render nativo recibe cuál es (`tm.native.QUALITY`)."""
    import tm.render as render

    out = render.run(native, "draft")
    assert out.read_bytes() == b"nativo draft"
    assert render.read_status("t", "draft")["engine"] == "nativo"
    assert load("t").renders[-1]["engine"] == "nativo"
    final = render.run(load("t"), "final")
    assert final.read_bytes() == b"nativo final" and load("t").renders[-1]["engine"] == "nativo"


def test_the_motor_file_brings_remotion_back(native):
    """`remotion` en el archivo `motor` de TM_HOME, que la app también ve (no hereda las variables de la terminal)."""
    import tm.render as render

    (config.tm_home() / "motor").write_text("remotion\n")
    assert render.run(native, "draft").read_bytes().startswith(b"video")
    assert load("t").renders[-1]["engine"] == "remotion"


def test_a_failing_native_render_is_redone_with_remotion_and_says_why(native, monkeypatch, capsys):
    import tm.render as render

    monkeypatch.setenv("FAKE_NATIVE", "fail")
    out = render.run(native, "draft")
    assert out.read_bytes().startswith(b"video")
    st = render.read_status("t", "draft")
    assert st["state"] == "done" and st["engine"] == "remotion"
    said = "El render nativo falló (Fatal error: no se puede leer a.jpg); se rehace con Remotion."
    assert said in render.log_path("t", "draft").read_text() and said in capsys.readouterr().err
    assert load("t").renders[-1]["engine"] == "remotion"
    assert st["fallback"] == said  # la app lo enseña mientras renderiza: Remotion tarda más
    monkeypatch.delenv("FAKE_NATIVE")
    render.run(load("t"), "draft")
    assert render.read_status("t", "draft")["fallback"] is None  # el render siguiente empieza sin él


def test_stopping_a_native_render_does_not_start_remotion(native, monkeypatch, tmp_path):
    import tm.render as render

    monkeypatch.setenv("FAKE_NATIVE", "term")
    monkeypatch.setenv("FAKE_REMOTION_ARGS", str(tmp_path / "remotion-args.json"))
    with pytest.raises(SystemExit):
        render.run(native, "draft")
    assert render.read_status("t", "draft")["error"] == "El render se paró."
    assert not (tmp_path / "remotion-args.json").exists()


def test_a_native_render_killed_from_outside_does_not_start_remotion(native, monkeypatch, tmp_path):
    import tm.render as render

    monkeypatch.setenv("FAKE_NATIVE", "killed")
    monkeypatch.setenv("FAKE_REMOTION_ARGS", str(tmp_path / "remotion-args.json"))
    with pytest.raises(RuntimeError, match="El render nativo se paró"):
        render.run(native, "draft")
    assert render.read_status("t", "draft")["state"] == "failed"
    assert not (tmp_path / "remotion-args.json").exists()
