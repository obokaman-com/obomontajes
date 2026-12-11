import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, expect, test } from "vitest";
import { REPO } from "../paths.ts";
import { TmError, streamSpawnOptions, tmJson } from "../tm.ts";

beforeAll(() => {
  process.env.TM_HOME = mkdtempSync(join(tmpdir(), "tm-app-"));
  execFileSync("uv", ["run", "tm", "new", "demo", "--from", "2026-11-29", "--to", "2026-11-29"], {
    cwd: REPO,
    env: process.env,
    stdio: "pipe",
  });
});

test("tmJson gives up on a tm that never answers, and says so", async () => {
  const bin = mkdtempSync(join(tmpdir(), "tm-uv-"));
  writeFileSync(join(bin, "uv"), "#!/bin/sh\nexec sleep 30\n", { mode: 0o755 }); // a hung `uv run` (lock, sync)
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    const t0 = Date.now();
    await expect(tmJson(["list", "--json"], { timeoutMs: 300 })).rejects.toThrow("tm list --json no ha respondido en 0.3 s");
    expect(Date.now() - t0).toBeLessThan(5000);
  } finally {
    process.env.PATH = path;
  }
});

test("a refusal keeps tm's exit code and sentence, so the app can tell it from a failure", async () => {
  const bin = mkdtempSync(join(tmpdir(), "tm-uv-"));
  writeFileSync(join(bin, "uv"), "#!/bin/sh\necho 'No hay plano 9: el montaje tiene 3.' >&2\nexit 2\n", { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    const err = await tmJson(["shot", "demo", "9", "--bars", "1", "--json"]).catch((e) => e);
    expect(err).toBeInstanceOf(TmError);
    expect(err).toMatchObject({ code: 2, message: "No hay plano 9: el montaje tiene 3." });
  } finally {
    process.env.PATH = path;
  }
});

test("a long tm is spawned unbuffered and as its own process group", () => {
  const o = streamSpawnOptions();
  expect(o.env.PYTHONUNBUFFERED).toBe("1");
  expect(o.detached).toBe(true);
  expect(o.cwd).toBe(REPO);
});

test("tmJson parses stdout and throws stderr on failure", async () => {
  expect((await tmJson<{ step: string }>(["status", "demo", "--json"])).step).toBe("nuevo");
  await expect(tmJson(["status", "no-existe", "--json"])).rejects.toThrow(/no existe/);
});
