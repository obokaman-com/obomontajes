// Inicio by collection: the list, the collection's folder, «Otro montaje», deleting, the overlap question, tm free
// after Material, Claude's sessions and the repaso. The routes live here; http.ts only wires them in.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, dirname, join, resolve, sep } from "node:path";
import { oneLine } from "./board.ts";
import type { Hub, SessionControl } from "./hub.ts";
import { type Run, openFolder } from "./mac.ts";
import { montajeSlugs, projectDir, tmHome, who } from "./paths.ts";
import { type Draft, type FeedItem, readState, updateState } from "./state.ts";
import { TmError, tmJson, tmRun } from "./tm.ts";

const SLUG = /^[a-z0-9][a-z0-9-]*$/;
const TEXT_MAX = 400;
const LEGACY = "Este montaje es de antes de las colecciones: no puede tener otro montaje del mismo material.";
const NOT_RESTING = "Claude no está en reposo: solo se duerme cuando no está trabajando ni buscando el material.";
const JOIN_WAIT = "Claude aún está trayendo el material: júntalos cuando termine.";

/** A render of this montaje is running: its status file says so and its process lives (what tm checks to refuse). */
function renderRunning(slug: string): boolean {
  for (const q of ["draft", "final"]) {
    try {
      const st = JSON.parse(readFileSync(join(projectDir(slug), `render-${q}.json`), "utf8"));
      if (st?.state !== "running" || !Number.isInteger(st.pid)) continue;
      process.kill(st.pid, 0); // throws when the process is gone
      return true;
    } catch {
      // no file, unreadable, or its process gone
    }
  }
  return false;
}

/** A `tm` process for this montaje runs (Claude's `tm fetch-videos <slug>` in the background, say), from `ps`'s lines. */
export function tmRunningFor(ps: string, slug: string): boolean {
  return ps.split("\n").some((line) => {
    const args = line.trim().split(/\s+/);
    const tm = args.findIndex((a) => a === "tm" || a.endsWith("/tm"));
    return tm >= 0 && args.slice(tm + 1).includes(slug);
  });
}

/** The collection a montaje lives in, by its folder: `colecciones/<id>/montajes/<slug>`; null for an old one. */
function collectionOf(slug: string): string | null {
  const montajes = dirname(projectDir(slug));
  const cdir = dirname(montajes);
  return basename(montajes) === "montajes" && existsSync(join(cdir, "coleccion.json")) ? basename(cdir) : null;
}

/** The montajes of a collection that tm counts: the folders with a project.json (a draft's folder isn't one). */
function realMontajes(id: string): string[] {
  const dir = join(tmHome(), "colecciones", id, "montajes");
  try {
    return readdirSync(dir).filter((s) => SLUG.test(s) && existsSync(join(dir, s, "project.json")));
  } catch {
    return [];
  }
}

/** A montaje as `tm collections --json` gives it: tm's summary plus its folder and what it takes (or tm's error). */
type TmMontaje = { slug: string; folder: string; bytes: number } & Record<string, unknown>;
/** A collection as `tm collections --json` gives it. */
type TmCollection = {
  id: string;
  title: string;
  created: string | null;
  legacy: boolean;
  folder: string;
  cover: string | null;
  bytes: number;
  updated: string | null;
  montajes: TmMontaje[];
};
/** A montaje the user asked for whose project Claude has not created yet, as http.ts lists them. */
type DraftEntry = Draft & { slug: string; pending: number };

export type Deps = {
  hub: Hub;
  sessions: SessionControl;
  run: Run;
  /** Stops following a montaje's folder (it is gone, or moved). */
  unwatch: (slug: string) => void;
  /** Follows a montaje's folder again (after `tm join` moved it). */
  watchSummary: (slug: string) => void;
  /** Opens a new montaje's session (its start message goes with it). */
  openSession: (slug: string) => void;
  /** Opens the session if there is none; `nudge` false: the message that follows says what to do. */
  wake: (slug: string, nudge?: boolean) => void;
  /** The app's changes to a montaje, one after another. */
  serial: <T>(slug: string, fn: () => Promise<T>) => Promise<T>;
  /** The slug for a new montaje, from the user's words. */
  freeSlug: (text: string) => string;
  drafts: () => DraftEntry[];
  /** An error for the page: http.ts's HttpError. */
  fail: (status: number, message: string) => Error;
  readBody: (req: IncomingMessage) => Promise<Record<string, any>>;
};

const json = (res: ServerResponse, status: number, body: unknown) =>
  void res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
const empty = (res: ServerResponse) => void res.writeHead(204).end();
const hasProject = (slug: string) => existsSync(join(projectDir(slug), "project.json"));
const collectionInfo = (id: string) => join(tmHome(), "colecciones", id, "coleccion.json");

/** The collection's title, from its coleccion.json (its id when it can't be read). */
function titleOf(id: string): string {
  try {
    const t = JSON.parse(readFileSync(collectionInfo(id), "utf8")).title;
    return typeof t === "string" && t.trim() ? t.trim() : id;
  } catch {
    return id;
  }
}

/** How Claude names a new montaje (`tm new --title`), in both start messages. */
export const NAME_HOW =
  "un nombre corto de 2 a 4 palabras, sacado de lo que pide y de lo que encuentres y distinto del de sus otros montajes (por ejemplo «Marruecos con amigos» o «Cumple de Laia»)";

/** What Claude hears for «Otro montaje» (and again, from the draft, if his session is relaunched). */
export const otherText = (draft: Draft, slug: string) =>
  `${who()} quiere otro montaje de la colección «${titleOf(draft.in ?? "")}»: «${draft.text}». El material ya está en la colección: no lo busques. Crea el proyecto con \`tm new ${slug} --in ${draft.in}\` y \`--title\` (con \`--kind\` y \`--seconds\` si lo dice): ${NAME_HOW}. Cuando lo tengas, \`ready\` en el paso \`nuevo\`.`;

const REPASO_TEXT =
  who() + " va a borrar este montaje. Antes, repasa lo aprendido (el «Repaso» de la skill): todo el montaje, sus comentarios y lo que cambió y por qué. Propón las mejoras a la skill o a `references/editing-rules.md` con un `ask` en el paso `repaso`, con el texto concreto; escribe solo lo que acepte y termina con `done` en el paso `repaso`.";

/**
 * The last `ready` the user hasn't answered (nothing of theirs after it, and Claude didn't close the step with it), as
 * the web's `approvable`; the web decides with the montaje's summary whether it still waits for them.
 */
export function lastReady(feed: FeedItem[]): { id: string; step: string | null } | null {
  for (let i = feed.length - 1; i >= 0; i--) {
    const f = feed[i];
    if (f.kind === "albert") return null;
    if (f.kind === "ready") return f.text === "hecho" && !f.path ? null : { id: f.id, step: f.step ?? null };
  }
  return null;
}

/**
 * What the app keeps of a montaje beside tm's summary: its questions, its name, «Empezar», why it stopped, the repaso.
 * Its name is tm's `title` when it has one; the user's words only stand in for a montaje without it.
 */
function appExtras(slug: string, title?: unknown): Record<string, unknown> {
  try {
    const { pending, draft, started, repaso } = readState(slug);
    return {
      pending: pending.length,
      ...(draft && !title ? { title: draft.text } : {}),
      ...(started ? { started } : {}),
      ...(draft?.notice ? { notice: draft.notice } : {}),
      ...(repaso ? { repaso } : {}),
    };
  } catch {
    return { pending: 0 }; // unreadable app.json: shown as nothing pending
  }
}

export function collectionRoutes(deps: Deps) {
  const { hub, sessions, run, unwatch, fail } = deps;

  const refusal = (e: unknown): never => {
    throw e instanceof TmError && e.code === 2 ? fail(409, e.message) : e;
  };
  const listing = () => tmJson<TmCollection[]>(["collections", "--json"]);
  const draftRow = ({ slug, ...d }: DraftEntry) => ({ slug, draft: true, ...d, step: "nuevo" });

  /** A montaje gone for good: nothing queued for it, and every page drops it. */
  const gone = (slug: string) => {
    hub.dropQueued(slug, {}); // a new montaje with the same words gets this slug: none of these are for it
    hub.broadcast({ type: "removed", slug });
  };
  /**
   * A delete through tm, its montajes' Claude stopped first (he may be writing in the folder) and their folders no
   * longer followed. A render running refuses before anything stops, as tm would; any other refusal wakes again the
   * sessions that were awake and follows the folders again.
   */
  const removing = async (real: string[], drafts: string[], tm: string[]) => {
    const rendering = real.find(renderRunning);
    if (rendering) throw fail(409, `Se está renderizando «${rendering}»: espera a que termine el render.`);
    const slugs = [...real, ...drafts];
    const awake = slugs.filter((s) => ["starting", "ready"].includes(sessions.info(s).state));
    for (const slug of slugs) {
      await sessions.stop(slug);
      unwatch(slug);
    }
    try {
      await tmJson(tm);
    } catch (e) {
      for (const slug of real) deps.watchSummary(slug);
      for (const slug of awake) deps.wake(slug, false);
      refusal(e);
    }
    // an «Otro montaje» draft goes with its collection (one from before lives in its own folder)
    for (const slug of drafts) dropDraft(slug);
    for (const slug of slugs) gone(slug);
    hub.broadcast({ type: "collections" });
  };

  /** A draft's folder, and the collection folder around it if nothing else is left there. */
  const dropDraft = (slug: string) => {
    const dir = projectDir(slug);
    if (existsSync(join(dir, "project.json"))) return; // Claude made it after all: tm's to remove
    rmSync(dir, { recursive: true, force: true });
    for (const empty of [dirname(dir), dirname(dirname(dir))]) {
      try {
        rmdirSync(empty); // only when empty
      } catch {
        break;
      }
    }
  };

  /** The «Otro montaje» drafts of a collection, as the drafts list has them. */
  const draftsOf = (id: string) => deps.drafts().filter((d) => d.in === id).map((d) => d.slug);

  /** A montaje; the last real one of its collection takes the collection with it, as tm does, and its drafts too. */
  const deleteMontaje = async (slug: string) => {
    const id = collectionOf(slug);
    if (id && realMontajes(id).every((s) => s === slug)) {
      return removing([slug], draftsOf(id), ["delete-collection", id, "--json"]);
    }
    await removing([slug], [], ["delete", slug, "--json"]);
  };

  const deleteCollection = async (c: TmCollection) => {
    // an old montaje is its own collection: its id is its slug, and only `tm delete` knows how to remove it
    if (c.legacy) return removing([c.montajes[0]?.slug ?? c.id], [], ["delete", c.montajes[0]?.slug ?? c.id, "--json"]);
    await removing(
      c.montajes.map((m) => m.slug).filter((s) => SLUG.test(s)),
      draftsOf(c.id),
      ["delete-collection", c.id, "--json"],
    );
  };

  /** Why «Sí, júntalos» has to wait: Claude works on that montaje, or a tm command for it runs. */
  const joinWait = async (slug: string): Promise<string | null> => {
    const info = sessions.info(slug);
    if (info.state === "starting" || info.busy) return JOIN_WAIT;
    let ps = "";
    try {
      ps = await run("ps", ["-axo", "args="], { timeoutMs: 10_000 });
    } catch {
      return null; // can't tell: tm itself refuses while a render runs
    }
    return tmRunningFor(ps, slug) ? JOIN_WAIT : null;
  };

  /** Inicio: tm's collections, each montaje with what the app knows of it; the drafts of «Otro montaje» in theirs. */
  const list = async () => {
    const cols = await listing();
    const drafts = deps.drafts();
    return {
      collections: cols.map((c) => ({
        ...c,
        montajes: [
          ...drafts.filter((d) => d.in === c.id && !c.legacy).map(draftRow),
          ...c.montajes.map((m) => ({ ...m, ...(SLUG.test(m.slug) ? appExtras(m.slug, m.title) : { pending: 0 }) })),
        ],
      })),
      drafts: drafts.filter((d) => !d.in || !cols.some((c) => c.id === d.in && !c.legacy)).map(draftRow),
    };
  };

  /** Every session that exists: awake (starting, ready) or asleep (a conversation saved, no process). */
  const sessionList = () => {
    const out = [];
    for (const slug of montajeSlugs()) {
      if (!SLUG.test(slug)) continue;
      let state;
      try {
        state = readState(slug);
      } catch {
        continue;
      }
      const info = sessions.info(slug);
      const awake = info.state === "starting" || info.state === "ready";
      if (!state.session && !awake) continue;
      out.push({
        slug,
        state: info.state,
        busy: info.busy,
        pending: state.pending.length,
        ready: lastReady(state.feed),
        status: state.feed.findLast((f) => f.kind === "status")?.text ?? null,
        ...(state.draft ? { title: state.draft.text } : {}),
        project: hasProject(slug),
      });
    }
    return out;
  };

  /** Asked once, of a montaje the user started from the app with its own material, once its project is there. */
  const overlapOf = async (slug: string) => {
    const { draft, overlap } = readState(slug);
    if (!draft || draft.in || overlap || !hasProject(slug)) return [];
    try {
      return await tmJson<{ id: string; title: string; share: number; montajes: string[] }[]>(["overlap", slug, "--json"]);
    } catch {
      return []; // an old montaje, or tm couldn't tell: no question
    }
  };

  /**
   * After the user approved the material: `tm free` removes the videos that won't go in. Silent when it refuses or
   * fails (only logged); what it freed is kept in app.json and told to the pages.
   */
  const freeMaterial = async (slug: string) => {
    try {
      const { bytes } = await tmJson<{ bytes: number }>(["free", slug, "--json"]);
      if (!(bytes > 0)) return;
      updateState(slug, (s) => void (s.freed = bytes));
      hub.broadcast({ type: "freed", slug, bytes });
    } catch (e) {
      process.stderr.write(`montajes: tm free ${slug}: ${e instanceof Error ? e.message : String(e)}\n`);
    }
  };

  /** A bridge tool call: a repaso Claude did on his own (an `ask`, `ready` or `done` in the step `repaso`) is kept. */
  const noted = (slug: string, name: string, args: Record<string, unknown>) => {
    if (["ask", "ready", "done"].includes(name) && args.step === "repaso" && !readState(slug).repaso) {
      updateState(slug, (s) => void (s.repaso = new Date().toISOString()));
    }
  };

  const slugParam = (value: string) => {
    if (!SLUG.test(value)) throw fail(400, "slug no válido");
    return value;
  };

  /** The routes of this module; false when the request is not one of them. */
  const route = async (req: IncomingMessage, res: ServerResponse, method: string, pathname: string): Promise<boolean> => {
    if (pathname === "/api/collections" && method === "GET") return json(res, 200, await list()), true;
    if (pathname === "/api/sessions" && method === "GET") return json(res, 200, sessionList()), true;

    const c = pathname.match(/^\/api\/collections\/([^/]+)(?:\/(finder|montajes))?$/);
    if (c) {
      const id = slugParam(c[1]);
      const action = c[2];
      if (!action && method === "DELETE") {
        const col = (await listing()).find((x) => x.id === id);
        if (!col) throw fail(404, `la colección ${id} no existe`);
        await deleteCollection(col);
        return empty(res), true;
      }
      if (method !== "POST" || !action) return void res.writeHead(405).end(), true;
      if (action === "finder") {
        const col = (await listing()).find((x) => x.id === id);
        const root = resolve(tmHome()) + sep;
        if (!col || !resolve(col.folder).startsWith(root)) throw fail(404, `la colección ${id} no existe`);
        try {
          await openFolder(col.folder, run);
        } catch {
          throw fail(502, "No he podido abrir la carpeta en el Finder.");
        }
        return empty(res), true;
      }
      // «Otro montaje»: a draft in this collection; Claude makes it with `tm new … --in`
      if (sessions.stopping) throw fail(503, "Montajes se está cerrando.");
      const text = oneLine(String((await deps.readBody(req)).text ?? ""), TEXT_MAX);
      if (!text) throw fail(400, "text no válido");
      if (!existsSync(collectionInfo(id))) {
        throw existsSync(join(tmHome(), "proyectos", id, "project.json")) ? fail(409, LEGACY) : fail(404, `la colección ${id} no existe`);
      }
      const slug = deps.freeSlug(text);
      // its folder where `tm new --in` makes the project: anywhere else tm would move it in, and the watch on it (the
      // page hearing that the project is there) would go deaf
      mkdirSync(join(tmHome(), "colecciones", id, "montajes", slug), { recursive: true });
      updateState(slug, (s) => void (s.draft = { text, at: new Date().toISOString(), in: id }));
      deps.openSession(slug); // sends the start message
      hub.broadcast({ type: "collections" });
      return json(res, 200, { slug }), true;
    }

    const m = pathname.match(/^\/api\/montajes\/([^/]+)\/(delete|overlap|sleep|repaso)$/);
    if (!m) return false;
    const slug = slugParam(m[1]);
    const action = m[2];
    if (action === "overlap" && method === "GET") {
      const collections = await overlapOf(slug);
      const wait = collections.length ? await joinWait(slug) : null;
      return json(res, 200, { collections, ...(wait ? { wait } : {}) }), true;
    }
    if (method !== "POST") return void res.writeHead(405).end(), true;
    if (action === "sleep") {
      const info = sessions.info(slug);
      // a draft still looking for its material would end with «Claude no llegó a crear el montaje»
      if (info.state !== "ready" || info.busy || !hasProject(slug)) throw fail(409, NOT_RESTING);
      await sessions.stop(slug); // its conversation stays: it resumes when the montaje is opened
      return empty(res), true;
    }
    if (!hasProject(slug)) throw fail(404, `el montaje ${slug} no existe`);
    if (action === "delete") {
      await deleteMontaje(slug);
      return empty(res), true;
    }
    if (action === "repaso") {
      if (sessions.stopping) throw fail(503, "Montajes se está cerrando.");
      updateState(slug, (s) => void (s.repaso = new Date().toISOString()));
      deps.wake(slug, false);
      hub.toSession(slug, REPASO_TEXT, { kind: "repaso", step: "repaso" });
      return empty(res), true;
    }
    // overlap: «Sí, júntalos» (`join`: the collection) or «No, va aparte» (`join` null; `id` the one asked about)
    const body = await deps.readBody(req);
    const into = body.join;
    if (into !== null && (typeof into !== "string" || !SLUG.test(into))) throw fail(400, "join no válido");
    if (into) {
      // a join under Claude's `tm fetch-videos` would delete the collection his download is landing in
      const wait = await joinWait(slug);
      if (wait) throw fail(409, wait);
      await deps.serial(slug, () => tmRun(["join", slug, into]).catch(refusal));
      // the folder moved: follow it where it went
      unwatch(slug);
      deps.watchSummary(slug);
      hub.broadcast({ type: "collections" });
    }
    const asked = typeof body.id === "string" ? body.id : "";
    updateState(slug, (s) => void (s.overlap = { answer: into ? "joined" : "apart", id: into ?? asked, at: new Date().toISOString() }));
    return empty(res), true;
  };

  return { route, freeMaterial, noted };
}
