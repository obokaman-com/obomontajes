import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/** Raíz del repo, calculada desde la ubicación de este archivo (no desde el cwd). */
export const REPO = resolve(import.meta.dirname, "..", "..");

export { configDir, who } from "./who.ts";

export function tmHome(): string {
  return process.env.TM_HOME || join(homedir(), "Movies", "Montajes");
}

const collections = () => join(tmHome(), "colecciones");
const legacy = () => join(tmHome(), "proyectos");
const list = (dir: string): string[] => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

/**
 * A montaje's folder, by the same rules as tm/config.py `project_dir` (they must always agree): the one in its
 * collection (`colecciones/<c>/montajes/<slug>`), else the old layout (`proyectos/<slug>`) if its project is there,
 * else a new collection of its own.
 */
export function projectDir(slug: string): string {
  const hits = list(collections())
    .map((c) => join(collections(), c, "montajes", slug))
    .filter((d) => existsSync(d));
  if (hits.length) return hits.find((d) => existsSync(join(d, "project.json"))) ?? hits[0];
  const old = join(legacy(), slug);
  if (existsSync(join(old, "project.json"))) return old;
  return join(collections(), slug, "montajes", slug);
}

/** Every montaje folder's slug, in both layouts (a new one may have only its app.json yet). */
export function montajeSlugs(): string[] {
  const inCollections = list(collections()).flatMap((c) => list(join(collections(), c, "montajes")));
  return [...new Set([...inCollections, ...list(legacy())])];
}

export function appDir(): string {
  return join(tmHome(), ".app");
}
