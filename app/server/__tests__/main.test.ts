import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";

// Real server processes, each on its own temp TM_HOME and a random port (TM_APP_PORT=0): never the real app's.
const MAIN = join(import.meta.dirname, "..", "main.ts");
const FAKE = join(import.meta.dirname, "fixtures", "fake-claude.mjs");

let home: string;
let appDir: string;
let children: ChildProcess[];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "tm-main-"));
  appDir = join(home, ".app");
  children = [];
});

afterEach(async () => {
  for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
  rmSync(home, { recursive: true, force: true });
});

const serverJson = () => JSON.parse(readFileSync(join(appDir, "server.json"), "utf8")) as { pid: number; port: number; token: string };
const lockPid = () => (JSON.parse(readFileSync(join(appDir, "server.lock"), "utf8")) as { pid: number }).pid;

function startServer(port = "0"): { child: ChildProcess; exited: Promise<number | null>; err: () => string } {
  const env = { ...process.env, TM_HOME: home, TM_APP_PORT: port, TM_CLAUDE_BIN: FAKE };
  const child = spawn(process.execPath, [MAIN], { env, stdio: ["ignore", "ignore", "pipe"] });
  let err = "";
  child.stderr!.on("data", (d) => (err += String(d)));
  children.push(child);
  // `close`, not `exit`: by then its stderr is all read
  return { child, exited: new Promise((r) => child.once("close", (code) => r(code))), err: () => err };
}

const waitFor = async (cond: () => boolean, what: string, ms = 15000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};

const running = async (pid: number) => {
  const info = serverJson();
  expect(info.pid).toBe(pid);
  expect(await (await fetch(`http://127.0.0.1:${info.port}/health`)).text()).toBe("ok");
};

test("a second server for the same home exits at once and leaves the first one's server.json alone", async () => {
  const first = startServer();
  await waitFor(() => existsSync(join(appDir, "server.json")), "server.json");
  const before = serverJson();
  await running(first.child.pid!);
  expect(lockPid()).toBe(first.child.pid);

  const second = startServer();
  expect(await second.exited).toBe(0);
  expect(serverJson()).toEqual(before);
  await running(first.child.pid!);

  first.child.kill("SIGTERM");
  expect(await first.exited).toBe(0);
  expect(existsSync(join(appDir, "server.json"))).toBe(false);
  expect(existsSync(join(appDir, "server.lock"))).toBe(false);
});

test("a server still starting holds the lock: a second one started meanwhile exits", async () => {
  mkdirSync(appDir, { recursive: true });
  // a live process that took the lock a moment ago and hasn't written server.json yet (dated ahead, so a slow
  // node start here can't age it past the young window)
  writeFileSync(join(appDir, "server.lock"), JSON.stringify({ pid: process.pid, at: Date.now() + 60_000 }));
  const second = startServer();
  expect(await second.exited).toBe(0);
  expect(existsSync(join(appDir, "server.json"))).toBe(false);
});

test("a lock left by a crash is taken over, even when its pid now belongs to an unrelated process", async () => {
  mkdirSync(appDir, { recursive: true });
  // after a reboot the old pid may be alive again as something else: old enough, and no server answers for it
  writeFileSync(join(appDir, "server.lock"), JSON.stringify({ pid: process.pid, at: Date.now() - 60_000 }));
  writeFileSync(join(appDir, "server.json"), JSON.stringify({ pid: process.pid, port: 9, token: "old" }));
  const server = startServer();
  await waitFor(() => existsSync(join(appDir, "server.json")) && serverJson().pid === server.child.pid, "new server.json");
  await running(server.child.pid!);
  expect(lockPid()).toBe(server.child.pid);
});

test("the token is kept in the home (0600) and reused by the next server: an installed app's cookie stays good", async () => {
  const first = startServer();
  await waitFor(() => existsSync(join(appDir, "server.json")), "server.json");
  const { token } = serverJson();
  expect(token).toMatch(/^[0-9a-f]{48}$/);
  expect(readFileSync(join(appDir, "token"), "utf8").trim()).toBe(token);
  expect(statSync(join(appDir, "token")).mode & 0o777).toBe(0o600);
  first.child.kill("SIGTERM");
  expect(await first.exited).toBe(0);
  const second = startServer();
  await waitFor(() => existsSync(join(appDir, "server.json")), "server.json again");
  expect(serverJson().token).toBe(token);
});

test("a token file that isn't a token is replaced by a good one", async () => {
  mkdirSync(appDir, { recursive: true });
  writeFileSync(join(appDir, "token"), "abc\n");
  startServer();
  await waitFor(() => existsSync(join(appDir, "server.json")), "server.json");
  expect(serverJson().token).toMatch(/^[0-9a-f]{48}$/);
  expect(readFileSync(join(appDir, "token"), "utf8").trim()).toBe(serverJson().token);
});

test("its port taken by something else, the server says so and stops: no other port (the installed app lives on its)", async () => {
  const other = createServer();
  await new Promise<void>((r) => other.listen(0, "127.0.0.1", () => r()));
  const port = (other.address() as AddressInfo).port;
  try {
    const server = startServer(String(port));
    expect(await server.exited).toBe(1);
    expect(server.err()).toContain(`el puerto ${port} está ocupado`);
    expect(existsSync(join(appDir, "server.json"))).toBe(false);
    expect(existsSync(join(appDir, "server.lock"))).toBe(false);
  } finally {
    await new Promise((r) => other.close(r));
  }
  // the port free again, the next start comes up on it (no lock left behind to make it think it lost a race)
  const again = startServer(String(port));
  await waitFor(() => existsSync(join(appDir, "server.json")), "server.json after the port is freed");
  expect(serverJson().port).toBe(port);
  await running(again.child.pid!);
});
