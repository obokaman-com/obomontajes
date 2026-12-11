import { execFile, spawn } from "node:child_process";
import { REPO } from "./paths.ts";

/**
 * Generous on purpose: the first `uv run` after a change syncs the environment, which can take a while. Without a
 * limit, a hung `uv` (a held lock) would leave the page on «Cargando…» and the request open forever.
 */
const TM_TIMEOUT_MS = 120_000;

/**
 * tm failed: `message` is its stderr (or why it could not run), `code` its exit status. Code 2 is a refusal: a change
 * tm would not apply, said in a Spanish sentence for the user.
 */
export class TmError extends Error {
  code: number | null;
  constructor(message: string, code: number | null) {
    super(message);
    this.code = code;
  }
}

/** Ejecuta `uv run tm <args>` en la raíz del repo y devuelve stdout. */
export function tmRun(args: string[], opts: { timeoutMs?: number } = {}): Promise<string> {
  const timeout = opts.timeoutMs ?? TM_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    execFile(
      "uv",
      ["run", "tm", ...args],
      { cwd: REPO, env: process.env, maxBuffer: 64 * 1024 * 1024, timeout, killSignal: "SIGKILL" },
      (err, stdout, stderr) => {
        if (err?.killed && err.signal === "SIGKILL") {
          return reject(new Error(`tm ${args.join(" ")} no ha respondido en ${timeout / 1000} s`));
        }
        if (err) return reject(new TmError(stderr.trim() || err.message, typeof err.code === "number" ? err.code : null));
        resolve(stdout);
      },
    );
  });
}

/**
 * How a long tm is spawned. Python block-buffers stdout when it is a pipe, so without PYTHONUNBUFFERED every line
 * would arrive at once when the process ends. `detached` makes it a process group leader, so a kill reaches python
 * and not only `uv`.
 */
export const streamSpawnOptions = () => ({
  cwd: REPO,
  env: { ...process.env, PYTHONUNBUFFERED: "1" },
  stdio: ["ignore", "pipe", "pipe"] as ["ignore", "pipe", "pipe"],
  detached: true,
});

/**
 * A long `uv run tm <args>` with no time limit, for the commands that report as they go (`story --listen`): `onLine`
 * gets each line of stdout as it is printed. `done` resolves with the exit status and stderr; it never rejects (a tm
 * that cannot start is code null, its reason in stderr). `kill` ends the whole process group.
 */
export function tmStream(
  args: string[],
  onLine: (line: string) => void,
): { done: Promise<{ code: number | null; stderr: string }>; kill: () => void } {
  const child = spawn("uv", ["run", "tm", ...args], streamSpawnOptions());
  const kill = () => {
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      child.kill("SIGTERM");
    }
  };
  const done = new Promise<{ code: number | null; stderr: string }>((resolve) => {
    let pending = "";
    let stderr = "";
    let settled = false;
    const end = (code: number | null) => {
      if (settled) return;
      settled = true;
      if (pending.trim()) onLine(pending);
      resolve({ code, stderr: stderr.trim() });
    };
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) if (line.trim()) onLine(line);
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => void (stderr += chunk));
    child.on("error", (e) => {
      stderr += e.message;
      end(null);
    });
    child.on("close", end);
  });
  return { done, kill };
}

/**
 * A `uv run tm <args>` that outlives the app (`render-status --wait`): its own process group, no pipes kept, not
 * waited for and never killed by the app. Whatever it has to say, it writes to the project's files.
 */
export function tmDetached(args: string[]): void {
  const child = spawn("uv", ["run", "tm", ...args], { cwd: REPO, env: process.env, stdio: "ignore", detached: true });
  child.on("error", (e) => process.stderr.write(`tm ${args.join(" ")}: ${e.message}\n`));
  child.unref();
}

/** Ejecuta `uv run tm <args>` y parsea stdout como JSON. */
export async function tmJson<T>(args: string[], opts: { timeoutMs?: number } = {}): Promise<T> {
  const stdout = await tmRun(args, opts);
  try {
    return JSON.parse(stdout) as T;
  } catch {
    throw new Error(`tm ${args.join(" ")}: salida no es JSON: ${stdout.slice(0, 200)}`);
  }
}
