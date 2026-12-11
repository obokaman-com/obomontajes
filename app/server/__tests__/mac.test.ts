import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { PHOTOS_SCRIPT, type Run, RunError, fakeRun, importToPhotos, photosFailure, revealInFinder } from "../mac.ts";

/** A runner that records what it would run and answers `reply` (never the real osascript or open). */
const fake = (reply: () => Promise<string>) => {
  const calls: { cmd: string; args: string[]; timeoutMs: number }[] = [];
  const run: Run = (cmd, args, opts) => {
    calls.push({ cmd, args, timeoutMs: opts.timeoutMs });
    return reply();
  };
  return { run, calls };
};

test("importToPhotos runs the Photos script through osascript, the path as its argument, and returns how many came in", async () => {
  const { run, calls } = fake(async () => "1\n");
  expect(await importToPhotos("/Users/x/Movies/Montajes/a b.mp4", run)).toBe(1);
  expect(calls).toHaveLength(1);
  const { cmd, args, timeoutMs } = calls[0];
  expect(cmd).toBe("osascript");
  // every line of the script as its own -e, then the path: the script gets it in `on run argv`, never inside its text
  expect(args).toEqual([...PHOTOS_SCRIPT.flatMap((l) => ["-e", l]), "/Users/x/Movies/Montajes/a b.mp4"]);
  expect(PHOTOS_SCRIPT.join("\n")).not.toContain("a b.mp4");
  // the runner waits longer than the script's own limit, so Photos' timeout (-1712) is the one that speaks
  expect(timeoutMs).toBeGreaterThan(600_000);
});

test("the Photos script makes the album Montajes when it is missing and imports into it, checking duplicates", () => {
  const script = PHOTOS_SCRIPT.join("\n");
  expect(script).toMatch(/^on run argv\nset p to item 1 of argv\n/);
  // the file is an alias before Photos is asked anything: a missing one fails there (-43)
  expect(script.indexOf("set f to (POSIX file p) as alias")).toBeLessThan(script.indexOf('tell application "Photos"'));
  expect(script).toContain("with timeout of 600 seconds");
  expect(script).toContain('if exists album "Montajes" then');
  expect(script).toContain('set theAlbum to make new album named "Montajes"');
  expect(script).toContain("import {f} into theAlbum skip check duplicates false");
  expect(script).toContain("return count of imported");
});

// osacompile only compiles (Photos' dictionary is read, nothing is sent to it): the fake runner never sees a syntax
// error, which osascript reports before running anything
test.runIf(process.platform === "darwin")("the Photos script compiles", () => {
  const dir = mkdtempSync(join(tmpdir(), "photos-script-"));
  try {
    const r = spawnSync("osacompile", ["-o", join(dir, "p.scpt"), ...PHOTOS_SCRIPT.flatMap((l) => ["-e", l])], {
      encoding: "utf8",
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("importToPhotos reads an empty import as 0 and refuses an answer that is not a count, or no answer", async () => {
  expect(await importToPhotos("/x.mp4", fake(async () => "0\n").run)).toBe(0);
  await expect(importToPhotos("/x.mp4", fake(async () => "hola").run)).rejects.toThrow(/hola/);
  for (const out of ["", "\n", "-1", "1.5"]) {
    await expect(importToPhotos("/x.mp4", fake(async () => out).run), JSON.stringify(out)).rejects.toThrow(/no es un número/);
  }
});

test("the fake runner for screenshots runs nothing: success by default, or the failure it is given", async () => {
  expect(await importToPhotos("/x.mp4", fakeRun("1"))).toBe(1);
  expect(await importToPhotos("/x.mp4", fakeRun())).toBe(1);
  await expect(revealInFinder("/x.mp4", fakeRun())).resolves.toBeUndefined();
  const permission = await importToPhotos("/x.mp4", fakeRun("-1743")).catch((e) => e);
  expect(photosFailure(permission).message).toMatch(/^Dale permiso/);
  const late = await importToPhotos("/x.mp4", fakeRun("timeout")).catch((e) => e);
  expect(photosFailure(late).message).toMatch(/^Fotos no ha contestado/);
  expect(photosFailure(await importToPhotos("/x.mp4", fakeRun("-43")).catch((e) => e))).toEqual({ message: "No encuentro el vídeo terminado." });
});

test("importToPhotos passes the runner's failure on as it is", async () => {
  const err = new RunError("execution error: Not authorized to send Apple events to Photos. (-1743)");
  await expect(importToPhotos("/x.mp4", fake(() => Promise.reject(err)).run)).rejects.toBe(err);
});

test("photosFailure says each osascript failure in the user's words, the unknown ones with the detail", () => {
  const PERMISSION = "Dale permiso para controlar Fotos en Ajustes del Sistema → Privacidad y seguridad → Automatización.";
  const TIMEOUT = "Fotos no ha contestado a tiempo. Mira si te está preguntando algo y vuelve a probar.";
  expect(photosFailure(new RunError("execution error: Not authorized to send Apple events to Photos. (-1743)"))).toEqual({ message: PERMISSION });
  expect(photosFailure(new RunError("not authorized"))).toEqual({ message: PERMISSION });
  expect(photosFailure(new RunError("execution error: Photos got an error: AppleEvent timed out. (-1712)"))).toEqual({ message: TIMEOUT });
  expect(photosFailure(new RunError("osascript no ha respondido en 660 s", true))).toEqual({ message: TIMEOUT });
  expect(photosFailure(new RunError("execution error: File /Users/x/a.mp4 wasn’t found. (-43)"))).toEqual({ message: "No encuentro el vídeo terminado." });
  expect(photosFailure(new RunError("execution error: Photos got an error: Can't get album. (-1728)"))).toEqual({
    message: "No he podido guardarlo en Fotos.",
    detail: "execution error: Photos got an error: Can't get album. (-1728)",
  });
});

test("revealInFinder runs open -R on the path", async () => {
  const { run, calls } = fake(async () => "");
  await revealInFinder("/Users/x/Movies/Montajes/a.mp4", run);
  expect(calls.map((c) => [c.cmd, ...c.args])).toEqual([["open", "-R", "/Users/x/Movies/Montajes/a.mp4"]]);
});
