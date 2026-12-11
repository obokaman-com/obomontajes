// A montaje's name (`tm title`) and carrying a montaje to another Mac: «Exportar» writes a .montaje to Downloads and
// shows it in the Finder; «Importar un montaje» (or a .montaje dropped on Inicio) makes it here with `tm import`, and
// its new Claude hears where it came from and what is missing. The routes live here; http.ts only wires them in.
import { who } from "./paths.ts";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { Hub, SessionControl } from "./hub.ts";
import { type Run, revealInFinder } from "./mac.ts";
import { REOPEN_LABELS } from "./reopen.ts";
import { TmError, tmJson } from "./tm.ts";

const SLUG = /^[a-z0-9][a-z0-9-]*$/;
/** What `tm import` refuses too: said here before the file is even sent to tm. */
export const NOT_MONTAJE = "Ese archivo no es un montaje: tiene que acabar en .montaje.";
const TOO_BIG = "Ese archivo es demasiado grande para ser un montaje.";
/** A .montaje is some tens of KB; anything this big was dropped by mistake. */
const IMPORT_MAX = 50 * 1024 * 1024;
/** Opening Photos, and downloading and analysing every song again, take minutes. */
const IMPORT_TIMEOUT_MS = 30 * 60_000;
const EXPORT_TIMEOUT_MS = 10 * 60_000;
const LIST_MAX = 10;

/** What `tm import --json` answers. */
export type Imported = {
  slug: string;
  title: string;
  collection: string;
  step: string;
  total: number;
  found: number;
  missing_items: { uuid: string; filename: string | null; created: string | null }[];
  missing_songs: { id: string; title: string; url: string; window: [number, number] | null; chosen: boolean; why: string | null }[];
  started: string | null;
  from: { slug: string | null; title: string | null; exported_at: string | null };
};

const STEP_NAMES: Record<string, string> = { nuevo: "Nuevo montaje", ...REOPEN_LABELS, final: "Final", done: "Terminado" };

/** «2026-06-14T09:44:47+02:00» → «14/06/2026 09:44:47»: the time on the clock where it was taken, as Fotos shows it. */
export function shotTime(iso: string | null): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(iso ?? "");
  return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}:${m[6]}` : (iso ?? "");
}

/** At most LIST_MAX, then «y N más». */
const some = (items: string[]) =>
  items.length > LIST_MAX ? `${items.slice(0, LIST_MAX).join("; ")} y ${items.length - LIST_MAX} más` : items.join("; ");

/** What Claude hears first in an imported montaje: where it came from, at which step it is, and what is missing. */
export function importText(r: Imported): string {
  const step = STEP_NAMES[r.step] ?? r.step;
  const lines = [
    `Este montaje se ha importado de otro Mac («${r.from.title ?? r.title}»): trae todo su estado, pero no el material descargado ni la conversación de antes. Está en el paso ${step}.`,
  ];
  if (r.missing_items.length) {
    const items = r.missing_items.map((m) => `${m.filename ?? m.uuid} (${shotTime(m.created)})`);
    lines.push(
      `Faltan ${r.missing_items.length} de ${r.total} fotos y vídeos, que la fototeca de este Mac no tiene: ${some(items)}. Siguen en el montaje con su uuid de antes y sin miniatura: díselo a ${who()} y propón qué hacer con sus planos.`,
    );
  } else {
    lines.push(`Ha encontrado las ${r.total} fotos y vídeos en la fototeca; los vídeos se bajan de iCloud cuando hagan falta.`);
  }
  for (const s of r.missing_songs) {
    const window = s.window ? ` --window ${s.window.join(",")}` : "";
    lines.push(
      `Falta por descargar la canción «${s.title}»${s.chosen ? " (la elegida)" : ""}: bájala con \`tm music add ${r.slug} ${s.url}${window}\` cuando haya red.`,
    );
  }
  lines.push(`Mira dónde está con \`tm status ${r.slug}\` y sigue con ${who()} desde ese paso.`);
  return lines.join(" ");
}

/** What Claude hears when the user renames the montaje. */
export const renamedText = (title: string) => `${who()} ha llamado al montaje «${title}».`;

export type Deps = {
  hub: Hub;
  sessions: SessionControl;
  run: Run;
  /** Opens the session if there is none; `nudge` false: the message that follows says what to do. */
  wake: (slug: string, nudge?: boolean) => void;
  serial: <T>(slug: string, fn: () => Promise<T>) => Promise<T>;
  /** Marks the montaje started in its app.json, as «Empezar» does. */
  markStarted: (slug: string, at: string) => void;
  hasProject: (slug: string) => boolean;
  fail: (status: number, message: string) => Error;
  readBody: (req: IncomingMessage) => Promise<Record<string, any>>;
};

const json = (res: ServerResponse, status: number, body: unknown) =>
  void res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));

/** The request's bytes, up to `max` (413 beyond). */
async function readRaw(req: IncomingMessage, max: number, fail: Deps["fail"]): Promise<Buffer> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw fail(413, TOO_BIG);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function transferRoutes(deps: Deps) {
  const { hub, sessions, run, fail } = deps;
  const refusal = (e: unknown): never => {
    throw e instanceof TmError && e.code === 2 ? fail(409, e.message) : e;
  };

  const rename = async (req: IncomingMessage, slug: string) => {
    const body = await deps.readBody(req);
    if (typeof body.title !== "string") throw fail(400, "title no válido");
    // `--` first: a name that starts with «-» is not read as an option
    const { title } = await deps.serial(slug, () => tmJson<{ title: string }>(["title", slug, "--json", "--", body.title]).catch(refusal));
    // one line, for when Claude is next at it: a rename alone doesn't wake him; only the last one is said
    hub.dropQueued(slug, { kind: "title" });
    hub.toSession(slug, renamedText(title), { kind: "title" });
    hub.broadcast({ type: "collections" });
    return { title };
  };

  const exportOne = async (slug: string) => {
    const { path } = await tmJson<{ path: string }>(["export", slug, "--json"], { timeoutMs: EXPORT_TIMEOUT_MS }).catch(refusal);
    try {
      await revealInFinder(path, run);
    } catch {
      // the file is there: the page says where
    }
    return { path, name: basename(path) };
  };

  const importOne = async (req: IncomingMessage, name: string) => {
    if (sessions.stopping) throw fail(503, "Montajes se está cerrando.");
    if (!/\.montaje$/i.test(name)) throw fail(400, NOT_MONTAJE);
    const bytes = await readRaw(req, IMPORT_MAX, fail);
    const dir = mkdtempSync(join(tmpdir(), "montajes-import-"));
    try {
      const file = join(dir, basename(name));
      writeFileSync(file, bytes);
      const got = await tmJson<Imported>(["import", file, "--json"], { timeoutMs: IMPORT_TIMEOUT_MS }).catch(refusal);
      if (!SLUG.test(got.slug) || !deps.hasProject(got.slug)) throw fail(500, "tm no ha creado el montaje.");
      if (got.started) deps.markStarted(got.slug, got.started);
      hub.broadcast({ type: "collections" });
      // a new conversation, as for any montaje; its first message says where it comes from and what is missing
      deps.wake(got.slug, false);
      hub.toSession(got.slug, importText(got), { kind: "import", step: got.step });
      return got;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  /** The routes of this module; false when the request is not one of them. */
  const route = async (req: IncomingMessage, res: ServerResponse, method: string, pathname: string, url: URL): Promise<boolean> => {
    if (pathname === "/api/import") {
      if (method !== "POST") return void res.writeHead(405).end(), true;
      return json(res, 200, await importOne(req, url.searchParams.get("name") ?? "")), true;
    }
    const m = pathname.match(/^\/api\/montajes\/([^/]+)\/(title|export)$/);
    if (!m) return false;
    if (method !== "POST") return void res.writeHead(405).end(), true;
    const slug = m[1];
    if (!SLUG.test(slug)) throw fail(400, "slug no válido");
    if (!deps.hasProject(slug)) throw fail(404, `el montaje ${slug} no existe`);
    return json(res, 200, m[2] === "title" ? await rename(req, slug) : await exportOne(slug)), true;
  };

  return { route };
}
