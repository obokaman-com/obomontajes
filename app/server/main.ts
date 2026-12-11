// Entry point of the Montajes app server: HTTP on 127.0.0.1, one Claude Code session per open montaje.
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { createApp } from "./http.ts";
import { Hub } from "./hub.ts";
import { liveServer, releaseInstance, takeLock } from "./instance.ts";
import { fakeRun } from "./mac.ts";
import { appDir } from "./paths.ts";
import { Sessions } from "./sessions.ts";

// TM_APP_PORT: test-only (0 = any free port), so tests never touch the real app's port
const PREFERRED_PORT = process.env.TM_APP_PORT ? Number(process.env.TM_APP_PORT) : 4870;
const dir = appDir();
mkdirSync(dir, { recursive: true, mode: 0o700 });

// one server per TM_HOME: a second one (a double click on OboMontajes.app) leaves the running one alone
const other = await liveServer(dir);
if (other) {
  console.error(`montajes: ya hay un servidor en marcha en http://127.0.0.1:${other.port} (pid ${other.pid})`);
  process.exit(0);
}
if (!(await takeLock(dir))) {
  console.error("montajes: otro servidor está arrancando");
  process.exit(0);
}

/**
 * The token, kept in the home (0600) and the same for every server: the installed app's cookie stays good across
 * restarts. A missing or damaged one is made anew (the user then opens the app once from OboMontajes.app or `tm app`).
 */
function keptToken(): string {
  const file = join(dir, "token");
  try {
    const t = readFileSync(file, "utf8").trim();
    if (/^[0-9a-f]{48}$/.test(t)) return t;
  } catch {}
  const t = randomBytes(24).toString("hex");
  writeFileSync(file, `${t}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return t;
}
const token = keptToken();
let port = PREFERRED_PORT;

const hub = new Hub();
// TM_CLAUDE_BIN: test-only stand-in for `claude` (the fake CLI in server/__tests__/fixtures)
const sessions = new Sessions({ hub, token, appUrl: () => `http://127.0.0.1:${port}`, claudeBin: process.env.TM_CLAUDE_BIN || undefined });
// TM_FAKE_MAC: test-only, for screenshots and manual checks. «Guardar en Fotos» and «Mostrar en el Finder» run
// nothing: `1` succeeds, a code (`-1743`, `-1712`, `-43`, `timeout`…) fails as osascript would (mac.ts `fakeRun`)
const run = process.env.TM_FAKE_MAC ? fakeRun(process.env.TM_FAKE_MAC) : undefined;
/**
 * Closing the last window stops Montajes after this long, as Salir does: a reload is back in about a second. 15 s, as
 * Bokeh waits before dropping an unused session (`--unused-session-lifetime`; a session's, not the server's).
 */
const IDLE_QUIT_MS = 15_000;
const { server, shutdown } = createApp({ token, sessions, hub, run, idleQuitMs: IDLE_QUIT_MS });

const listen = (p: number) =>
  new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(p, "127.0.0.1", () => {
      server.off("error", reject);
      resolve((server.address() as AddressInfo).port);
    });
  });

/** Leaves server.json and the lock only if they are still this process's, then exits. */
const exit = (code = 0) => {
  releaseInstance(dir);
  process.exit(code);
};

try {
  try {
    port = await listen(PREFERRED_PORT);
  } catch (e) {
    // the port belongs to something else (not a Montajes server for this home: the lock says so). No other port: the
    // installed app, its cookie and its offline page live on this one
    if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE") throw e;
    console.error(`montajes: el puerto ${PREFERRED_PORT} está ocupado por otro programa; ciérralo y vuelve a abrir Montajes`);
    exit(1);
  }
  const serverFile = join(dir, "server.json");
  writeFileSync(serverFile, JSON.stringify({ pid: process.pid, port, token }), { mode: 0o600 });
  chmodSync(serverFile, 0o600); // a file left from before keeps its mode otherwise
} catch (e) {
  console.error(e);
  exit(1);
}
console.error(`montajes: http://127.0.0.1:${port}`);

for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(sig, () => void shutdown().finally(() => exit()));
server.on("close", () => exit()); // after /api/quit, which has already stopped the sessions
