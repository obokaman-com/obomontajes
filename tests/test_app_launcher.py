import fcntl
import json
import os
import subprocess

import pytest

from tm import app_launcher, cli


class FakeClock:
    def __init__(self):
        self.t = 0.0

    def now(self):
        return self.t

    def sleep(self, s):
        self.t += s


class FakeResponse:
    status = 200

    def read(self):
        return b"ok"

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


class FakeProc:
    def __init__(self, exit_code=None):
        self.exit_code = exit_code

    def poll(self):
        return self.exit_code


def write_server_json(tm_home, pid, port=4321, token="tok"):
    d = tm_home / ".app"
    d.mkdir(parents=True, exist_ok=True)
    (d / "server.json").write_text(json.dumps({"pid": pid, "port": port, "token": token}))


@pytest.fixture
def fake_env(tmp_tm_home, monkeypatch):
    clock = FakeClock()
    env = type("Env", (), {})()
    env.clock = clock
    env.popen_calls = []
    env.opened = []
    env.run_calls = []
    env.on_popen = None
    env.proc = FakeProc()
    monkeypatch.setattr(app_launcher, "_now", clock.now)
    monkeypatch.setattr(app_launcher, "_sleep", clock.sleep)

    def fake_popen(cmd, **kw):
        env.popen_calls.append((cmd, kw))
        if env.on_popen:
            env.on_popen()
        return env.proc

    monkeypatch.setattr(app_launcher.subprocess, "Popen", fake_popen)
    monkeypatch.setattr(app_launcher.subprocess, "run",
                        lambda cmd, **kw: env.run_calls.append((cmd, kw)))
    monkeypatch.setattr(app_launcher, "_open", lambda url: env.opened.append(url))
    monkeypatch.setattr(app_launcher, "_pid_alive", lambda pid: pid == os.getpid())
    monkeypatch.setattr(app_launcher, "_urlopen", lambda url, timeout=None: FakeResponse())
    monkeypatch.setattr(app_launcher, "_web_built", lambda: True)
    return env


def test_reuses_a_live_server(tmp_tm_home, fake_env):
    write_server_json(tmp_tm_home, os.getpid())
    url = app_launcher.launch()
    assert url == "http://127.0.0.1:4321/?t=tok"
    assert fake_env.popen_calls == []
    assert fake_env.opened == [url]


def test_starts_the_server_when_stale(tmp_tm_home, fake_env):
    write_server_json(tmp_tm_home, 999999, port=1111, token="old")
    fake_env.on_popen = lambda: write_server_json(tmp_tm_home, os.getpid(), port=2222, token="new")
    url = app_launcher.launch(open_browser=False)
    assert url == "http://127.0.0.1:2222/?t=new"
    (cmd, kw), = fake_env.popen_calls
    assert cmd == ["node", str(app_launcher.REPO / "app" / "server" / "main.ts")]
    assert kw["cwd"] == str(app_launcher.REPO)
    assert kw["start_new_session"] is True
    assert kw["stdout"].name == str(tmp_tm_home / ".app" / "server.log")
    assert fake_env.opened == []


def test_builds_the_web_when_dist_is_missing(tmp_tm_home, fake_env, monkeypatch):
    monkeypatch.setattr(app_launcher, "_web_built", lambda: False)
    fake_env.on_popen = lambda: write_server_json(tmp_tm_home, os.getpid())
    app_launcher.launch(open_browser=False)
    (cmd, kw), = fake_env.run_calls
    assert cmd == ["npm", "run", "build"]
    assert kw["cwd"] == str(app_launcher.REPO / "app")
    assert kw["check"] is True


def test_reports_the_log_when_the_server_never_answers(tmp_tm_home, fake_env):
    with pytest.raises(RuntimeError, match="server.log"):
        app_launcher.launch()
    assert fake_env.clock.t >= 10
    assert fake_env.opened == []


def test_tm_app_prints_the_url_and_opens_it(tmp_tm_home, fake_env, capsys):
    write_server_json(tmp_tm_home, os.getpid())
    assert cli.main(["app"]) == 0
    assert "http://127.0.0.1:4321/?t=tok" in capsys.readouterr().out
    assert fake_env.opened == ["http://127.0.0.1:4321/?t=tok"]


def test_tm_app_no_open_and_error(tmp_tm_home, fake_env, capsys):
    write_server_json(tmp_tm_home, os.getpid())
    assert cli.main(["app", "--no-open"]) == 0
    assert fake_env.opened == []
    (tmp_tm_home / ".app" / "server.json").unlink()
    assert cli.main(["app", "--no-open"]) == 1
    assert "server.log" in capsys.readouterr().err


def test_a_failed_web_build_is_reported_with_the_log(tmp_tm_home, fake_env, monkeypatch):
    monkeypatch.setattr(app_launcher, "_web_built", lambda: False)

    def boom(cmd, **kw):
        raise subprocess.CalledProcessError(1, cmd)

    monkeypatch.setattr(app_launcher.subprocess, "run", boom)
    with pytest.raises(RuntimeError, match="server.log"):
        app_launcher.launch()
    assert fake_env.popen_calls == []


def test_missing_npm_or_node_is_reported_with_the_log(tmp_tm_home, fake_env, monkeypatch):
    monkeypatch.setattr(app_launcher, "_web_built", lambda: False)

    def no_npm(cmd, **kw):
        raise FileNotFoundError("npm")

    monkeypatch.setattr(app_launcher.subprocess, "run", no_npm)
    with pytest.raises(RuntimeError, match="server.log"):
        app_launcher.launch()

    monkeypatch.setattr(app_launcher, "_web_built", lambda: True)

    def no_node(cmd, **kw):
        raise FileNotFoundError("node")

    monkeypatch.setattr(app_launcher.subprocess, "Popen", no_node)
    with pytest.raises(RuntimeError, match="server.log"):
        app_launcher.launch()


def test_fails_fast_when_the_server_process_exits(tmp_tm_home, fake_env):
    fake_env.proc = FakeProc(exit_code=1)
    with pytest.raises(RuntimeError, match="server.log"):
        app_launcher.launch()
    assert fake_env.clock.t < 1


def test_the_server_s_own_reason_is_said_when_it_stops_with_one(tmp_tm_home, fake_env):
    # main.ts says why it stops (the port taken) in the log: the user reads it in Terminal, not only «mira server.log»
    log = tmp_tm_home / ".app" / "server.log"

    def server_writes_its_reason():
        with open(log, "a") as f:
            f.write("montajes: arrancado una vez\n(node:1) ExperimentalWarning: algo\n"
                    "montajes: el puerto 4870 está ocupado por otro programa; ciérralo y vuelve a abrir Montajes\n")

    fake_env.on_popen = server_writes_its_reason
    fake_env.proc = FakeProc(exit_code=1)
    with pytest.raises(RuntimeError) as e:
        app_launcher.launch()
    assert str(e.value).startswith("el puerto 4870 está ocupado por otro programa")
    assert "server.log" in str(e.value)


def test_a_server_that_exits_0_lost_the_race_and_the_launcher_waits_for_the_winner(tmp_tm_home, fake_env, monkeypatch):
    # main.ts exits 0 when another server for this home is running or starting: that one's server.json will come
    fake_env.proc = FakeProc(exit_code=0)
    sleep = fake_env.clock.sleep

    def later(s):
        sleep(s)
        if fake_env.clock.t >= 1:
            write_server_json(tmp_tm_home, os.getpid(), port=3333, token="winner")

    monkeypatch.setattr(app_launcher, "_sleep", later)
    assert app_launcher.launch(open_browser=False) == "http://127.0.0.1:3333/?t=winner"


def test_the_launch_lock_is_held_while_starting_and_released_after(tmp_tm_home, fake_env):
    lock_path = tmp_tm_home / ".app" / "launch.lock"
    held = []

    def started():
        with open(lock_path, "a") as other:  # a second click, in another process, opens the same file
            try:
                fcntl.flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)
                held.append(False)
            except BlockingIOError:
                held.append(True)
        write_server_json(tmp_tm_home, os.getpid())

    fake_env.on_popen = started
    app_launcher.launch(open_browser=False)
    assert held == [True]
    with open(lock_path, "a") as other:
        fcntl.flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)  # free again: does not raise


def test_starts_a_new_server_when_the_pid_lives_but_health_fails(tmp_tm_home, fake_env, monkeypatch):
    write_server_json(tmp_tm_home, os.getpid(), port=1111, token="old")
    state = {"started": False}

    def urlopen(url, timeout=None):
        if "1111" in url:
            raise OSError("down")
        return FakeResponse()

    def started():
        state["started"] = True
        write_server_json(tmp_tm_home, os.getpid(), port=2222, token="new")

    monkeypatch.setattr(app_launcher, "_urlopen", urlopen)
    fake_env.on_popen = started
    assert app_launcher.launch(open_browser=False) == "http://127.0.0.1:2222/?t=new"
    assert state["started"]


def test_health_must_answer_ok(tmp_tm_home, fake_env, monkeypatch):
    write_server_json(tmp_tm_home, os.getpid())

    class Other(FakeResponse):
        def read(self):
            return b"nope"

    monkeypatch.setattr(app_launcher, "_urlopen", lambda url, timeout=None: Other())
    assert app_launcher._live_url() is None


def test_pid_zero_or_negative_is_not_alive():
    assert app_launcher._pid_alive(0) is False
    assert app_launcher._pid_alive(-5) is False
