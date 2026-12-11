import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import type http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createApp } from "../http.ts";
import { Hub } from "../hub.ts";
import { REPO, appDir, configDir, projectDir, tmHome } from "../paths.ts";
import { Sessions } from "../sessions.ts";
import { readState, updateState } from "../state.ts";

const TOKEN = "s3cret-token";
const FAKE = join(import.meta.dirname, "fixtures", "fake-claude.mjs");
const OPEN_TEXT = "Albert ha abierto el montaje «a» en la app. Sigue donde lo dejaste.";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ACCEPT_DELAY_MS = 800;
const NESTED_ENV = ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"];

let base: string;
let logFile: string;
let hub: Hub;
let server: http.Server;
let url: string;
let sessions: Sessions | undefined;
let savedEnv: Record<string, string | undefined>;
/**
 * What the sessions did to the hub, in order: `state <slug> <state>[ busy]`, `ended <slug>`, `toSession <slug> <kind>`,
 * `release <slug> <kind>` (the open event, ahead of what was held).
 */
let calls: string[];
let sent: { slug: string; content: string; meta: Record<string, string> }[];

type Rec = {
  pid?: number;
  argv?: string[];
  env?: Record<string, string | null>;
  received?: string;
  channel?: { content: string; meta: Record<string, string> };
  mark?: string;
  at?: number;
};
const records = (): Rec[] =>
  readFileSync(logFile, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
const launches = () => records().filter((r) => r.argv);
const received = () => records().flatMap((r) => (r.received === undefined ? [] : [r.received]));
const channels = () => records().flatMap((r) => (r.channel ? [r.channel] : []));
const markAt = (name: string) => records().find((r) => r.mark === name)?.at;
const lastPid = () => launches().at(-1)!.pid!;
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const waitFor = async (cond: () => boolean, what: string, ms = 15000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};
/** For "nothing else happens" checks: waits until `ms` after the fake's mark `name`. */
const pastMark = async (name: string, ms: number) => {
  await waitFor(() => markAt(name) !== undefined, `mark ${name}`);
  await waitFor(() => Date.now() >= markAt(name)! + ms, `${ms} ms after ${name}`);
};
const stateOf = (slug = "a") => sessions!.info(slug).state;

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), "tm-sessions-"));
  savedEnv = Object.fromEntries(["TM_HOME", ...NESTED_ENV].map((k) => [k, process.env[k]]));
  process.env.TM_HOME = join(base, "home");
  logFile = join(base, "fake.log");
  writeFileSync(logFile, "");
  process.env.FAKE_CLAUDE_LOG = logFile;
  delete process.env.FAKE_CLAUDE_MODE;
  delete process.env.FAKE_CLAUDE_ANIMATE_MS;
  mkdirSync(projectDir("a"), { recursive: true });
  writeFileSync(join(projectDir("a"), "project.json"), "{}");

  calls = [];
  sent = [];
  hub = new Hub();
  const broadcast = hub.broadcast.bind(hub);
  hub.broadcast = (e) => {
    if (e.type === "state") {
      const s = e.session as { state: string; busy: boolean };
      calls.push(`state ${e.slug} ${s.state}${s.busy ? " busy" : ""}`);
    }
    broadcast(e);
  };
  const ended = hub.sessionEnded.bind(hub);
  hub.sessionEnded = (slug) => {
    calls.push(`ended ${slug}`);
    ended(slug);
  };
  const toSession = hub.toSession.bind(hub);
  hub.toSession = (slug, content, meta) => {
    calls.push(`toSession ${slug} ${meta.kind}`);
    sent.push({ slug, content, meta });
    toSession(slug, content, meta);
  };
  const release = hub.release.bind(hub);
  hub.release = (slug, content, meta) => {
    calls.push(`release ${slug} ${meta.kind}`);
    sent.push({ slug, content, meta });
    release(slug, content, meta);
  };
});

afterEach(async () => {
  await sessions?.stopAll();
  sessions = undefined;
  if (server?.listening) {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(base, { recursive: true, force: true });
});

/** A real app (Hub + HTTP on a free port) so the real bridge connects end to end. */
async function start(
  opts: { readyTimeoutMs?: number; claudeBin?: string; openDelayMs?: number; openMaxMs?: number; stopAllMaxMs?: number } = {},
) {
  sessions = new Sessions({ hub, token: TOKEN, appUrl: () => url, claudeBin: FAKE, openDelayMs: 50, ...opts });
  ({ server } = createApp({ token: TOKEN, sessions, hub }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return sessions;
}

/** Opens `a` and waits for ready. */
async function ready(s: Sessions) {
  s.open("a");
  await waitFor(() => stateOf() === "ready", "ready");
  return lastPid();
}

test("screen returns the visible rows without trailing blanks, null without a process", async () => {
  const s = await start();
  expect(s.screen("a")).toBeNull();
  await ready(s);
  await waitFor(() => (s.screen("a")?.rows ?? []).some((r) => r.includes("Claude Code (fake)")), "fake prompt on screen");
  const { rows, ansi, cols, rows_count } = s.screen("a")!;
  expect([cols, rows_count]).toEqual([160, 50]);
  expect(ansi).toContain("38;5;208"); // the fake's orange line keeps its colour
  expect(rows.at(-1)).not.toBe("");
  expect(rows.every((r) => r === r.trimEnd())).toBe(true);
  expect(rows.length).toBeLessThan(50);
});

const settingsOf = (argv: string[]) => JSON.parse(argv[argv.indexOf("--settings") + 1]);

// Claude's file tools don't go through the sandbox (code.claude.com/docs/en/sandboxing), so its denyWrite doesn't stop
// them: an Edit deny rule does, for Write and NotebookEdit too and for its subagents (code.claude.com/docs/en/permissions)
test("a session can't change the engine with Claude's file tools, only the skill", async () => {
  const s = await start();
  await ready(s);
  const deny: string[] = settingsOf(launches()[0].argv!).permissions.deny;
  const edit = (p: string) => `Edit(/${join(REPO, p)})`;
  // what any checkout holds (in a worktree .git is a file, and CLAUDE.md is ignored by Albert's global gitignore)
  const engine = ["tm/**", "tests/**", "app/**", "render/**", "tools/**", "docs/**"];
  expect(deny).toEqual(expect.arrayContaining([...engine, "pyproject.toml", "uv.lock"].map(edit)));
  expect(deny.every((r) => r.startsWith("Edit(//"))).toBe(true); // `//` is absolute; `/` would be the settings' folder
  expect(deny.filter((r) => r.includes("/skill"))).toEqual([]);
});

test("first open creates the session id and passes --session-id; second launch uses --resume", async () => {
  const s = await start();
  s.open("a");
  s.open("a"); // already starting: nothing
  await waitFor(() => stateOf() === "ready", "ready");
  s.open("a"); // already ready: nothing

  const id = readState("a").session!;
  expect(id).toMatch(UUID);
  const cfg = join(appDir(), "sessions", "a.mcp.json");
  // only the app's own tools: none of the user's other MCP servers start inside the app (they'd act, and ask macOS for
  // permissions, in the app's name)
  // the sandbox: any command runs without asking the user, but can't write outside its scratch folder nor reach the
  // network; tm runs outside it (Photos, music), by its own allow rule
  const sandbox = {
  sandbox: {
    enabled: true,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: false,
    excludedCommands: ["uv run tm:*"],
    network: { allowedDomains: [] },
    filesystem: { allowWrite: [`/private/tmp/claude-${process.getuid?.() ?? 501}`], denyWrite: [REPO] },
  },
  // The user can't answer the terminal: messages from their other Claude sessions arrive without being held
  crossSessionInbound: "accept",
};
  // the settings are checked on their own below: their deny list depends on what the repo holds
  const tail = ["--settings", expect.any(String), "--strict-mcp-config", "--mcp-config", cfg, "--allowedTools", "mcp__montajes", "Bash(uv run tm:*)"];
  // reading, never writing: the skill and its references, and the sheets tm leaves in the montajes' folder
  tail.push("Read(~/.claude/skills/obomontajes/**)", `Read(/${join(REPO, "skill")}/**)`, `Read(/${tmHome()}/**)`);
  tail.push("Read(//private/tmp/claude-*/**)", "Edit(//private/tmp/claude-*/**)", "Write(//private/tmp/claude-*/**)"); // its own scratch files (guiones, montaje)
  tail.push(`Read(/${configDir()}/**)`, `Edit(/${join(configDir(), "reglas.md")})`); // the person's rules, outside the repo
  // telling the development session what the user asks of the engine, and its skill: neither asks them each time
  tail.push("SendMessage", "Skill");
  tail.push("--dangerously-load-development-channels", "server:montajes");
  expect(launches().map((l) => l.argv)).toEqual([["--session-id", id, "--name", "Montajes: a", ...tail]]);
  expect(settingsOf(launches()[0].argv!)).toEqual({ ...sandbox, permissions: { deny: expect.any(Array) } });
  expect(statSync(cfg).mode & 0o777).toBe(0o600);
  expect(JSON.parse(readFileSync(cfg, "utf8"))).toEqual({
    mcpServers: {
      montajes: {
        command: process.execPath,
        args: [join(REPO, "app", "bridge", "main.ts")],
        env: { TM_APP_URL: url, TM_APP_TOKEN: TOKEN, TM_APP_SLUG: "a" },
      },
    },
  });

  const first = lastPid();
  s.stop("a");
  await waitFor(() => !alive(first), "first process gone");
  await ready(s);
  expect(launches().map((l) => l.argv)).toEqual([
    ["--session-id", id, "--name", "Montajes: a", ...tail],
    ["--resume", id, ...tail],
  ]);
  expect(readState("a").session).toBe(id);
});

test("the child does not inherit the nested Claude Code session markers", async () => {
  process.env.CLAUDECODE = "1";
  process.env.CLAUDE_CODE_ENTRYPOINT = "cli";
  const s = await start();
  await ready(s);
  expect(launches()[0].env).toEqual({ CLAUDECODE: null, CLAUDE_CODE_ENTRYPOINT: null });
  expect(process.env.CLAUDECODE).toBe("1"); // the server's own env is untouched
});

test("accepts the development-channels warning even when words are split by cursor codes", async () => {
  const s = await start();
  await ready(s);
  // the fake draws the warning again right after Enter; a second Enter would come one accept delay later
  await pastMark("redrawn", ACCEPT_DELAY_MS + 300);
  expect(received()).toEqual(["\r"]);
});

test("once connected, neither the warning text nor 'No conversation found' is acted on", async () => {
  process.env.FAKE_CLAUDE_MODE = "echo"; // prints both as conversation text after the open event
  const id = "11111111-2222-3333-4444-555555555555";
  updateState("a", (st) => void (st.session = id));
  const s = await start();
  const pid = await ready(s);
  await pastMark("echoed", ACCEPT_DELAY_MS + 300);
  expect(received()).toEqual([]);

  process.kill(pid, "SIGTERM"); // the session that ran goes away
  await waitFor(() => stateOf() === "dead", "dead");
  expect(readState("a").session).toBe(id);
  expect(s.info("a").error).toMatch(/^Claude se ha cerrado \(código \d+\)\.$/); // not «al arrancar»: it was working
  expect(s.info("a").tail).toContain("Claude Code (fake)");
});

test("sends the open event once the bridge connects and only then becomes ready", async () => {
  const s = await start();
  s.open("a");
  await waitFor(() => channels().length === 1, "open event in the fake");
  expect(s.info("a")).toEqual({ state: "ready", busy: false });
  expect(calls).toEqual(["state a starting", "release a open", "state a ready"]);
  expect(sent).toEqual([{ slug: "a", content: OPEN_TEXT, meta: { kind: "open" } }]);
  expect(channels()).toEqual([{ content: OPEN_TEXT, meta: { kind: "open" } }]);
});

test("sends the open event only once the screen has been quiet, and only once", async () => {
  process.env.FAKE_CLAUDE_ANIMATE_MS = "1200";
  const s = await start({ openDelayMs: 300 });
  s.open("a");
  await waitFor(() => hub.bridgeConnected("a"), "bridge connected");
  expect(channels()).toEqual([]); // connected, but Claude is still drawing its startup
  expect(stateOf()).toBe("starting");
  await waitFor(() => channels().length === 1, "open event in the fake");
  const quiet = markAt("quiet")!;
  expect(quiet).toBeDefined();
  expect(records().find((r) => r.channel)!.at!).toBeGreaterThanOrEqual(quiet + 250);
  await new Promise((r) => setTimeout(r, 600));
  expect(sent.filter((m) => m.meta.kind === "open")).toHaveLength(1);
  expect(channels()).toHaveLength(1);
});

test("what the user sends while Claude starts waits for the open event, then follows it in order", async () => {
  process.env.FAKE_CLAUDE_ANIMATE_MS = "1200"; // Claude Code drops channel events that arrive before this goes quiet
  const s = await start({ openDelayMs: 300 });
  const send = (text: string) =>
    fetch(`${url}/api/montajes/a/send`, {
      method: "POST",
      headers: { cookie: `tm_token=${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ kind: "answer", text, ask_id: "a1", step: "music" }),
    });
  s.open("a");
  expect((await send("antes")).status).toBe(204); // before the bridge connects
  await waitFor(() => hub.bridgeConnected("a"), "bridge connected");
  expect(stateOf()).toBe("starting"); // connected, but not ready until the open event has gone out
  expect((await send("durante")).status).toBe(204);

  await waitFor(() => channels().length === 3, "three events in the fake");
  expect(channels().map((c) => c.content)).toEqual([OPEN_TEXT, "antes", "durante"]);
  const quiet = markAt("quiet")!;
  expect(records().filter((r) => r.channel).every((r) => r.at! >= quiet)).toBe(true);
  expect(stateOf()).toBe("ready");
});

test("sends the open event at the latest openMaxMs after the bridge connected, even if the screen never settles", async () => {
  process.env.FAKE_CLAUDE_ANIMATE_MS = "3000";
  const s = await start({ openDelayMs: 500, openMaxMs: 800 });
  s.open("a");
  await waitFor(() => channels().length === 1, "open event in the fake");
  expect(markAt("quiet")).toBeUndefined(); // still animating
});

test("sends nothing when the process ends before the prompt is up", async () => {
  process.env.FAKE_CLAUDE_ANIMATE_MS = "3000";
  const s = await start({ openDelayMs: 400, openMaxMs: 1000 });
  s.open("a");
  await waitFor(() => hub.bridgeConnected("a"), "bridge connected");
  const pid = lastPid();
  s.stop("a");
  await waitFor(() => !alive(pid), "process gone");
  await new Promise((r) => setTimeout(r, 1500));
  expect(sent).toEqual([]);
  expect(channels()).toEqual([]);
});

test("sends the open event once per process, not when its bridge reconnects", async () => {
  const s = await start();
  let connects = 0;
  hub.onBridgeConnect(() => connects++);
  s.open("a");
  await waitFor(() => channels().length === 1, "open event in the fake");

  // another stream for the slug ends the bridge's; when this one goes, the bridge reconnects by itself
  const ctrl = new AbortController();
  const res = await fetch(`${url}/bridge/stream?slug=a`, { headers: { "x-tm-token": TOKEN }, signal: ctrl.signal });
  expect(res.status).toBe(200);
  ctrl.abort();
  await waitFor(() => connects === 3 && hub.bridgeConnected("a"), "bridge reconnect");

  hub.toSession("a", "sentinel", { kind: "message" });
  await waitFor(() => channels().length === 2, "sentinel in the fake");
  expect(channels().map((c) => c.content)).toEqual([OPEN_TEXT, "sentinel"]);
  expect(sent.filter((m) => m.meta.kind === "open")).toHaveLength(1);
  expect(s.info("a").state).toBe("ready");
});

test("goes dead with the screen tail when no bridge connects in time", async () => {
  process.env.FAKE_CLAUDE_MODE = "stuck";
  const s = await start({ readyTimeoutMs: 500 });
  s.open("a");
  await waitFor(() => records().some((r) => r.pid), "launch");
  s.interrupt("a"); // starting: Escape would answer the prompt, so nothing is written
  await waitFor(() => stateOf() === "dead", "dead");
  const info = s.info("a");
  expect(info.busy).toBe(false);
  expect(info.error).toBe("Claude no ha respondido en 1 s."); // our words; what it showed goes apart
  expect(info.tail).toBe("Quick safety check\nDo you trust the files in this folder?");
  expect(calls).toEqual(["state a starting", "ended a", "state a dead"]);
  // a --session-id launch that never connected may have no conversation: the next open starts fresh
  expect(readState("a").session).toBeNull();

  const pid = lastPid();
  await s.stopAll(); // waits for the killed process to be gone
  expect(alive(pid)).toBe(false);
  expect(received()).toEqual([]);
});

test("the folder-trust prompt ends the session at once with instructions, and is never answered", async () => {
  process.env.FAKE_CLAUDE_MODE = "trust"; // trusting the folder is the user's to do, never ours
  const s = await start({ readyTimeoutMs: 30_000 });
  const t0 = Date.now();
  s.open("a");
  await waitFor(() => stateOf() === "dead", "dead", 5000);
  expect(Date.now() - t0).toBeLessThan(5000);
  expect(s.info("a").error).toBe(
    `Claude Code pide que confíes en la carpeta del proyecto. Abre un terminal, ejecuta «cd ${REPO} && claude», elige «Yes, I trust this folder» y sal con /exit. Luego pulsa «Volver a intentarlo».`,
  );
  expect(calls).toEqual(["state a starting", "ended a", "state a dead"]);
  expect(readState("a").session).toBeNull(); // nothing ran
  const pid = lastPid();
  await s.stopAll();
  expect(alive(pid)).toBe(false);
  expect(received()).toEqual([]);
});

test("a missing claude program goes dead with a Spanish error, not an empty one", async () => {
  const s = await start({ claudeBin: join(base, "no-existe", "claude") });
  s.open("a");
  await waitFor(() => stateOf() === "dead", "dead");
  expect(s.info("a").error).toBe("No encuentro el programa claude.");
  expect(launches()).toEqual([]);
});

test("a process that exits on start with nothing on screen says so, with its exit code", async () => {
  const bin = join(base, "quiet-claude");
  writeFileSync(bin, "#!/bin/sh\nexit 3\n", { mode: 0o755 });
  const s = await start({ claudeBin: bin });
  s.open("a");
  await waitFor(() => stateOf() === "dead", "dead");
  expect(s.info("a").error).toBe("Claude se ha cerrado al arrancar (código 3).");
});

test("interrupt writes Escape only while busy, and stop kills the process", async () => {
  const s = await start();
  const pid = await ready(s);

  s.interrupt("a"); // idle: a double Escape would open the rewind selector, so nothing is written
  process.kill(pid, "SIGUSR1");
  await waitFor(() => s.info("a").busy, "busy");
  s.interrupt("a");
  await waitFor(() => received().includes("\x1b"), "Escape");
  expect(received()).toEqual(["\r", "\x1b"]);

  calls = [];
  s.stop("a");
  expect(s.info("a")).toEqual({ state: "off", busy: false });
  expect(calls).toEqual(["ended a", "state a off"]);
  await s.stopAll();
  expect(alive(pid)).toBe(false);
});

test("stop resolves once the process has exited, and at once when there is none", async () => {
  const s = await start();
  const pid = await ready(s);
  await s.stop("a");
  expect(alive(pid)).toBe(false);
  await s.stop("a"); // nothing running: resolves straight away
  await s.stop("zzz");
});

test("stop falls back to SIGKILL when the process ignores SIGTERM", async () => {
  process.env.FAKE_CLAUDE_MODE = "stubborn";
  const s = await start();
  const pid = await ready(s);
  const t0 = Date.now();
  s.stop("a");
  await s.stopAll();
  expect(Date.now() - t0).toBeGreaterThanOrEqual(2900);
  expect(alive(pid)).toBe(false);
});

test("once stopAll has begun, nothing launches: not open, not POST /open", async () => {
  process.env.FAKE_CLAUDE_MODE = "stubborn"; // ignores SIGTERM, so stopAll takes the whole kill grace
  const s = await start();
  const pid = await ready(s);
  const stopping = s.stopAll();
  s.open("a");
  const res = await fetch(`${url}/api/montajes/a/open`, {
    method: "POST",
    headers: { cookie: `tm_token=${TOKEN}`, "content-type": "application/json" },
    body: "{}",
  });
  expect(res.status).toBe(503);
  await stopping;
  s.open("a");
  await new Promise((r) => setTimeout(r, 300));
  expect(launches().map((l) => l.pid)).toEqual([pid]);
  expect(stateOf()).toBe("off");
});

test("stopAll gives up waiting after stopAllMaxMs if a pty never reports its exit", async () => {
  const s = await start({ stopAllMaxMs: 300 });
  // stands in for a pty whose exit never arrives
  const { running } = s as unknown as { running: Set<{ exited: Promise<void> }> };
  const stuck = { exited: new Promise<void>(() => {}) };
  running.add(stuck);
  const t0 = Date.now();
  await s.stopAll();
  expect(Date.now() - t0).toBeGreaterThanOrEqual(290);
  expect(Date.now() - t0).toBeLessThan(4000); // far below the 5 s default: the option is what bounds it
  running.delete(stuck);
});

test("busy follows the rendered status line through in-place redraws, and each change is broadcast", async () => {
  const s = await start();
  const pid = await ready(s);
  process.kill(pid, "SIGUSR1");
  await waitFor(() => s.info("a").busy, "busy");
  // ~12 KB of spinner and timer updates that never repeat "esc to interrupt": the line is still on screen
  await pastMark("spun", 500);
  expect(s.info("a").busy).toBe(true);
  process.kill(pid, "SIGUSR2");
  await waitFor(() => !s.info("a").busy, "not busy");
  expect(calls.filter((c) => c.startsWith("state"))).toEqual([
    "state a starting",
    "state a ready",
    "state a ready busy",
    "state a ready",
  ]);
});

test("a --resume launch with no conversation clears the session id; the next open starts fresh", async () => {
  process.env.FAKE_CLAUDE_MODE = "notfound";
  const old = "11111111-2222-3333-4444-555555555555";
  updateState("a", (st) => void (st.session = old));
  const s = await start();
  s.open("a");
  await waitFor(() => stateOf() === "dead", "dead");
  expect(s.info("a").error).toBe("Claude se ha cerrado al arrancar (código 1).");
  expect(s.info("a").tail).toContain(`No conversation found with session ID: ${old}`);
  expect(readState("a").session).toBeNull();
  expect(calls).toEqual(["state a starting", "ended a", "state a dead"]);

  await ready(s);
  const fresh = readState("a").session!;
  expect(fresh).toMatch(UUID);
  expect(fresh).not.toBe(old);
  expect(launches().map((l) => l.argv!.slice(0, 2))).toEqual([
    ["--resume", old],
    ["--session-id", fresh],
  ]);
});
