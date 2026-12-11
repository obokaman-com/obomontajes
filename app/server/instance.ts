// One app server per TM_HOME: server.json says where the running one is, server.lock who owns that file.
import { linkSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type ServerInfo = { pid: number; port: number; token: string };

/** A lock this young belongs to a server that is still starting (it writes server.json right after listening). */
const LOCK_YOUNG_MS = 10_000;
const LOCK_TRIES = 3;

function alive(pid: unknown): boolean {
  if (!Number.isInteger(pid) || (pid as number) <= 0) return false;
  try {
    process.kill(pid as number, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

const readJson = (file: string): Record<string, unknown> | null => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null; // missing or half-written
  }
};

/** The server described by `<dir>/server.json`, when it is another live process that answers /health. */
export async function liveServer(dir: string): Promise<ServerInfo | null> {
  const info = readJson(join(dir, "server.json")) as ServerInfo | null;
  if (!info || info.pid === process.pid || !alive(info.pid)) return null;
  try {
    const res = await fetch(`http://127.0.0.1:${info.port}/health`, { signal: AbortSignal.timeout(1000) });
    return res.ok && (await res.text()).trim() === "ok" ? info : null;
  } catch {
    return null;
  }
}

/**
 * Takes `<dir>/server.lock` for this process, for its lifetime. False when another server holds it: a live pid that
 * took it moments ago (still starting), or the one server.json names and that answers /health. A lock left by a
 * crash is taken over, even when its pid is alive again as some other process (a reboot reuses pids).
 */
export async function takeLock(dir: string): Promise<boolean> {
  const lock = join(dir, "server.lock");
  for (let i = 0; i < LOCK_TRIES; i++) {
    const tmp = `${lock}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ pid: process.pid, at: Date.now() }), { mode: 0o600 });
    try {
      linkSync(tmp, lock); // atomic, fails if the lock exists, and nobody ever reads it half-written
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    } finally {
      rmSync(tmp, { force: true });
    }
    const held = readJson(lock);
    if (held && held.pid !== process.pid && alive(held.pid)) {
      if (Date.now() - Number(held.at) < LOCK_YOUNG_MS) return false;
      if ((await liveServer(dir))?.pid === held.pid) return false;
    }
    rmSync(lock, { force: true }); // stale: its server is gone
  }
  return false;
}

/** Removes the lock and server.json, each only while it still belongs to this process. */
export function releaseInstance(dir: string): void {
  for (const name of ["server.json", "server.lock"]) {
    const file = join(dir, name);
    if (readJson(file)?.pid === process.pid) rmSync(file, { force: true });
  }
}
