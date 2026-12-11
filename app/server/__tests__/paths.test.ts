import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { montajeSlugs, projectDir } from "../paths.ts";

let home: string;
const old = process.env.TM_HOME;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "tm-paths-"));
  process.env.TM_HOME = home;
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  if (old === undefined) delete process.env.TM_HOME;
  else process.env.TM_HOME = old;
});

const make = (dir: string, project = true) => {
  mkdirSync(dir, { recursive: true });
  if (project) writeFileSync(join(dir, "project.json"), "{}");
};

// the same rules as tm/config.py project_dir: the server and tm must always agree on a montaje's folder
test("a montaje's folder: in its collection, else the old layout, else a new collection of its own", () => {
  expect(projectDir("nuevo")).toBe(join(home, "colecciones", "nuevo", "montajes", "nuevo"));
  make(join(home, "proyectos", "viejo"));
  expect(projectDir("viejo")).toBe(join(home, "proyectos", "viejo"));
  make(join(home, "colecciones", "marruecos", "montajes", "resumen"));
  expect(projectDir("resumen")).toBe(join(home, "colecciones", "marruecos", "montajes", "resumen"));
  // a new montaje's app.json is written before tm makes its project: the same folder tm will use
  make(join(home, "colecciones", "otro", "montajes", "otro"), false);
  expect(projectDir("otro")).toBe(join(home, "colecciones", "otro", "montajes", "otro"));
});

test("every montaje folder, in both layouts", () => {
  make(join(home, "proyectos", "viejo"));
  make(join(home, "colecciones", "marruecos", "montajes", "resumen"));
  make(join(home, "colecciones", "otro", "montajes", "otro"), false);
  expect(montajeSlugs().sort()).toEqual(["otro", "resumen", "viejo"]);
});
