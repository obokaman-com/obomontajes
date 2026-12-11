import { randomBytes } from "node:crypto";
import { type FSWatcher, createReadStream, existsSync, readFileSync, rmSync, statSync, watch, writeFileSync } from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { homedir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { COOKIE, authorized, sameOrigin, tokenMatches } from "./auth.ts";
import {
  type Board,
  type Normalized,
  carryNotices,
  commentWaiting,
  draftReviewed,
  forWeb,
  isNotice,
  editsBlock,
  media,
  oneLine,
  pantryForWeb,
  previewForWeb,
  roundedSaid,
  roundedShots,
  roundedText,
} from "./board.ts";
import { NAME_HOW, collectionRoutes, otherText } from "./collections.ts";
import { transferRoutes } from "./transfer.ts";
import { Hub, type SessionControl } from "./hub.ts";
import { type Run, execRun, importToPhotos, photosFailure, revealInFinder } from "./mac.ts";
import { serveMedia } from "./media.ts";
import { type Listo, REOPEN_LABELS, listoSaid, reopenSaid } from "./reopen.ts";
import { montajeSlugs, projectDir, REPO, who } from "./paths.ts";
import { type Ask, type FeedItem, readState, updateState } from "./state.ts";
import { TmError, tmDetached, tmJson, tmRun, tmStream } from "./tm.ts";

const DIST = join(REPO, "app", "web", "dist");
/** The web's own files as written (Vite copies them to dist): the installed app's are served from here, built or not. */
const PUBLIC = join(REPO, "app", "web", "public");
/**
 * What installing the app needs, served without the cookie: the browser asks for the manifest and its icons without
 * it, and the service worker is the same for everyone. Nothing in them is private.
 */
const INSTALL_FILES: Record<string, string> = {
  "/manifest.webmanifest": "application/manifest+json",
  "/sw.js": "text/javascript; charset=utf-8",
  "/icon-192.png": "image/png",
  "/icon-512.png": "image/png",
};
/** `cd <repo> && uv run tm app`, the repo under ~ when it is there: what the offline page offers to copy. */
export const startCommand = (repo = REPO, home = homedir()): string => {
  const shown = repo === home || repo.startsWith(home + sep) ? `~${repo.slice(home.length)}` : repo;
  const quoted = /^[\w@%+=:,./~-]+$/.test(shown) ? shown : `'${repo.replaceAll("'", "'\\''")}'`;
  return `cd ${quoted} && uv run tm app`;
};
const escapeHtml = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** What a browser without the cookie sees instead of a blank window (an installed app that lost it, an old tab). */
const NO_COOKIE_PAGE = `<!DOCTYPE html><html lang="es"><meta charset="utf-8"><meta name="color-scheme" content="dark"><title>OboMontajes</title>
<body style="font:15px/1.5 -apple-system,system-ui,sans-serif;display:grid;place-items:center;height:100vh;margin:0;background:#20242e;color:#fff">
<p style="max-width:420px;text-align:center">Para entrar, abre OboMontajes una vez desde <b>OboMontajes.app</b> (o con <code>uv run tm app</code>): te deja pasar en este navegador.</p></body></html>`;
/**
 * How long the browser keeps a file of the built web (its path under dist/): a file Vite named by its content hash
 * (assets/index-B3IP1m1l.js) never changes, so for good; anything else (index.html, logo.svg) is asked again each
 * time, so a rebuild shows at once.
 */
export const staticCache = (rel: string): string =>
  /^assets\/[^/]+-[\w-]{8}\.[a-z0-9]+$/i.test(rel.split(sep).join("/")) ? "public, max-age=31536000, immutable" : "no-cache";
const SLUG = /^[a-z0-9][a-z0-9-]*$/;
const SEND_KINDS = ["answer", "approve", "changes", "message"];
const STOP_TEXT = "Para lo que estés haciendo.";
const STATIC_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

class HttpError extends Error {
  status: number;
  /** What a command said, for the page's `title` (the message is the user's). */
  detail?: string;
  constructor(status: number, message: string, detail?: string) {
    super(message);
    this.status = status;
    if (detail) this.detail = detail;
  }
}

const json = (res: ServerResponse, status: number, body: unknown) =>
  void res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
const empty = (res: ServerResponse, status = 204) => void res.writeHead(status).end();

async function readBody(req: IncomingMessage): Promise<Record<string, any>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new HttpError(413, "cuerpo demasiado grande");
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    if (typeof body !== "object" || body === null || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw new HttpError(400, "JSON no válido");
  }
}

function slugOf(value: unknown): string {
  if (typeof value !== "string" || !SLUG.test(value)) throw new HttpError(400, "slug no válido");
  return value;
}

/** Routes that write need a real montaje: otherwise updateState would create its folder. */
function mustExist(slug: string): string {
  if (!existsSync(join(projectDir(slug), "project.json"))) throw new HttpError(404, `el montaje ${slug} no existe`);
  return slug;
}

/** A montaje as far as its routes go: its project exists, or the user asked for it and Claude is still creating it. */
function known(slug: string): string {
  if (existsSync(join(projectDir(slug), "project.json")) || readState(slug).draft) return slug;
  throw new HttpError(404, `el montaje ${slug} no existe`);
}

const SLUG_MAX = 40;

/** «Sant Pau, 2ª visita» → `sant-pau-2a-visita`: lowercase, no accents, hyphens, at most 40 characters. */
export function slugFromText(text: string, room = 0): string {
  const base = text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, SLUG_MAX - room)
    .replace(/^-+|-+$/g, "");
  return base || "montaje";
}

/** The slug for a new montaje: from its text, with `-2`, `-3`… when that one is taken (a folder is there). */
function freeSlug(text: string): string {
  const first = slugFromText(text);
  if (!existsSync(projectDir(first))) return first;
  for (let n = 2; ; n++) {
    const slug = `${slugFromText(text, `-${n}`.length)}-${n}`;
    if (!existsSync(projectDir(slug))) return slug;
  }
}

/** Montajes the user asked for whose project does not exist yet, newest first. */
function drafts(): { slug: string; at: string; text: string; notice?: string; pending: number }[] {
  const out = [];
  for (const slug of montajeSlugs()) {
    if (!SLUG.test(slug) || existsSync(join(projectDir(slug), "project.json"))) continue;
    try {
      const state = readState(slug);
      if (state.draft) out.push({ slug, ...state.draft, pending: state.pending.length });
    } catch {
      // unreadable app.json: not listed
    }
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}

const TEXT_MAX = 400;
const MUST_MAX = 200;
const MUSTS_MAX = 12;

/**
 * `day`, `limit` and `only` (in or out) of the pantry, from the URL or the body, as tm's arguments (400 when they are not a
 * day, a count or a filter).
 */
function pantryView(day: unknown, limit: unknown, only?: unknown): string[] {
  if (only !== undefined && only !== null && only !== "in" && only !== "out") throw new HttpError(400, "only no válido");
  if (day !== undefined && day !== null && (typeof day !== "string" || !/^[\w][\w.:-]*$/.test(day))) {
    throw new HttpError(400, "day no válido");
  }
  const n = typeof limit === "string" ? Number(limit) : limit;
  if (limit !== undefined && limit !== null && !(Number.isInteger(n) && (n as number) >= 1)) {
    throw new HttpError(400, "limit no válido");
  }
  return [
    ...(typeof day === "string" ? ["--day", day] : []),
    ...(n !== undefined && n !== null ? ["--limit", String(n)] : []),
    ...(typeof only === "string" ? ["--only", only] : []),
  ];
}

const startText = (text: string, slug: string) =>
  `${who()} quiere un montaje nuevo: «${text}». Busca el material (paso 1 de la skill) y crea el proyecto como ${slug} con \`--title\`: ${NAME_HOW}; cuando lo tengas, \`ready\` en el paso \`nuevo\`.`;

/** «Tráiler de 60 s», «Resumen de 3 min», or just the length (the user's «Otra duración»); a vertical one says so. */
const lengthWhat = (kind: string, seconds: number, format = "horizontal") => {
  const length = lengthText(seconds, kind === "summary");
  const what = kind === "trailer" ? `Tráiler de ${length}` : kind === "summary" ? `Resumen de ${length}` : length;
  return format === "vertical" ? `${what}, en vertical (9:16, para historias de Instagram)` : what;
};
/**
 * What Claude hears when the user presses «Empezar» (and again, rebuilt from tm, if that Claude stopped before
 * proposing). `collection`: a montaje made with «Otro montaje», its material described already: its despensa starts
 * from the one the user approved in a sibling, cut to this one's length (copied as is, it would fit the sibling's).
 */
const beginText = (what: string, musts: string[], collection?: string) =>
  `${who()} empieza: ${what}. No puede faltar: ${musts.length ? musts.join("; ") : "nada en concreto"}. Sigue con el material (paso 2): ${
    collection
      ? `ya está descrito, completa solo lo que falte. Propón la despensa partiendo de la que ${who()} dio por buena en un montaje hermano de la colección ${collection} (\`tm collections --json\` los lista; su despensa, con \`tm pantry <hermano> --json --only in\`), recortada a la duración de este (su \`fit\`), con \`tm pantry --propose\``
      : "descríbelo todo y propón la despensa con `tm pantry --propose`"
  }; cuando la tengas, \`ready\` en el paso \`material\`.`;

const APPROVED = "La selección ya está aprobada. Si quieres cambiarla, vuelve a abrir Material.";
const CLOSED = "Este paso ya está cerrado.";

/** What Claude does next, after «sigue» or «Sigue», once the pantry is settled (with musts, and without). */
const mustsNext = (slug: string) => `con los imprescindibles: localízalos y guárdalos con \`tm must ${slug} archivo --searched\`.`;
const listenNext = (slug: string) => `con Qué escuchar: propón qué escuchar con \`tm listen ${slug} --propose archivo\`.`;
const MUSIC_NEXT = "Sigue con Música: propón tres canciones con `tm music add`, la favorita primero.";
const GUION_NEXT = "Sigue con el guion: escríbelo y guárdalo con `tm edit`; cuando esté, `ready` en el paso `guion`.";
/** What Claude hears when the user approves the script, the storyboard and the style (and again after a relaunch). */
const GUION_OK =
  who() + " aprueba el guion. Sigue con el storyboard: `tm timeline`, `tm storyboard` y el crítico; cuando esté, `ready` en el paso `board`.";
const BOARD_OK = who() + " aprueba el storyboard. Espera a que elija el estilo.";
/** How Claude renders a draft, as the skill says: in the background, then waiting for it (the app watches it too). */
const renderDraft = (slug: string) =>
  `\`tm render ${slug} draft --background\` y espéralo con \`tm render-status ${slug} draft --wait\`; revísalo con \`tm review\` y avísale con \`ready\` en el paso \`draft\`.`;
const styleOk = (slug: string, title: string) =>
  `${who()} aprueba el estilo «${oneLine(title, SAY_MAX)}». Renderiza el borrador: ${renderDraft(slug)}`;
const COMMENT_MAX = 600;
/** What Claude hears when a draft render fails (once per render): why, from tm's first line, and to render it again. */
const draftFailed = (slug: string, error: unknown) => {
  const why = oneLine(String(error ?? "").split("\n")[0] ?? "", COMMENT_MAX);
  return `El render del borrador ha fallado${why ? `: «${why}»` : ""}. Arregla lo que lo para y vuelve a renderizarlo: ${renderDraft(slug)}`;
};
/** What Claude hears when the user comments the script (and again after a relaunch, while the comment waits). */
const guionComment = (text: string) =>
  `${who()} comenta el guion: «${text}». Cámbialo con \`tm edit\` y avísale con \`ready\` en el paso \`guion\`.`;
/**
 * A comment on the draft, as `tm draft --json` gives it. `sent_in`: the version that was the last when it was sent (one
 * left unsent on an older version goes with the next request); none on one sent before tm saved it: its own version.
 */
type DraftComment = { id: number; version: number; t: number | null; text: string; by: string; sent: boolean; sent_in?: number };
/** The comments the user sent with version `n`'s request (an older version's too). */
const sentWith = (comments: DraftComment[] | undefined, n: number) =>
  (comments ?? []).filter((c) => c.by === "albert" && c.sent && (c.sent_in ?? c.version) === n);
/** `tm draft --json`, as far as the server reads it. */
type DraftRaw = {
  versions?: { path?: unknown; at?: unknown; lanes?: { shots?: { thumb?: unknown }[] } | null }[];
  comments?: DraftComment[];
  current?: number | null;
  waiting?: boolean;
};
/** `tm final --json`, as far as the server reads it. */
type FinalRaw = {
  path: string | null;
  exists: boolean;
  at: string | null;
  saved: { at: string; saved: string } | null;
  status: { state?: string } | null;
};
/** A comment's instant as the user reads it: «0:11,0» (minutes, seconds and tenths, rounded to the tenth). */
const clock = (t: number) => {
  const tenths = Math.round(t * 10);
  const s = Math.floor(tenths / 10) % 60;
  return `${Math.floor(tenths / 600)}:${String(s).padStart(2, "0")},${tenths % 10}`;
};
/** What Claude hears when the user asks for changes to version `n` (and again after a relaunch, while they wait). */
const draftChanges = (slug: string, n: number, comments: Pick<DraftComment, "id" | "version" | "t" | "text">[]) =>
  `${who()} pide cambios en el borrador v${n}: ${comments
    .map((c) => `[#${c.id}${c.version !== n ? ` de la v${c.version}` : ""}${typeof c.t === "number" ? ` en ${clock(c.t)}` : ""}] «${oneLine(c.text, COMMENT_MAX)}»`)
    .join("; ")}. Aplícalos, contesta cada uno con \`tm comment ${slug} reply <id> --resolved-in ${n + 1} -- <texto>\` (sin \`--resolved-in\` si no lo aplicas, con el motivo), renderiza la versión siguiente, revísala con \`tm review\` y avísale con \`ready\` en el paso \`draft\`.`;
/** What Claude hears on a new launch when the last version is in and he hasn't said `ready` on it. */
const draftReview = (n: number) =>
  `El borrador v${n} ya está renderizado y ${who()} no puede aprobarlo hasta que lo revises: revísalo con \`tm review\` y avísale con \`ready\` en el paso \`draft\`.`;
const draftOk = (n: number) =>
  `${who()} aprueba el borrador v${n}. La app renderiza el final; no lo lances tú. Convierte en reglas sus comentarios de este montaje (paso 8) y espera.`;
const IN_PHOTOS = "Ya está en Fotos, en el álbum Montajes.";
const RENDERING_DRAFT = "Claude está renderizando un borrador: espera a que termine.";
const RENDERING_NEXT = "Claude está renderizando la versión siguiente: espera a que termine para pedir más cambios.";
const REVIEWING = "Claude lo está revisando: espera a que te avise.";
const RENDERING_FINAL = "Se está renderizando el final: espera a que termine.";
const RENDERING_REOPEN = "Se está renderizando: espera a que termine para volver a abrir un paso.";
const NO_FINAL = "Todavía no hay ningún vídeo final.";
const RENDER_FILES: Record<string, "draft" | "final"> = { "render-draft.json": "draft", "render-final.json": "final" };
type StyleView = { style?: string | null; styles?: { name: string; title: string }[]; approved?: boolean };
/** The Spanish title of the montaje's theme (its name when tm has none for it). */
const styleTitle = (view: StyleView) => {
  const name = view.style ?? "";
  return view.styles?.find((s) => s.name === name)?.title || name;
};

/** The little the app needs from tm's project.json (tm owns it and saves it whole, with os.replace). */
type Facts = {
  assets: number;
  proposed: boolean;
  approved: boolean;
  kind: string;
  seconds: number;
  musts: string[];
  /**
   * tm's step (project.py `_step`), as tm saved it in project.json; for a montaje tm has not saved since it began
   * saving it, what `tm status` said about this very file; null when neither is there (unknown).
   */
  step: string | null;
  /** 0: a montaje from before the user's approvals; 2: made by today's tm. */
  flow: number;
  /** The steps the user approved (guion, board, style), with when (UTC ISO, like the feed's `at`). */
  approvals: Record<string, string>;
  searched: boolean;
  /** Claude proposed what to listen to (an empty list counts). */
  listen: boolean;
  /** Songs with a stretch: the ones Música shows (music.py `listing`). */
  songs: number;
  script: boolean;
  /**
   * tm's renders: how many versions of the draft (draft.py `versions`: one per `version`; old entries without one
   * that share a file are one), the last final render's `at` and the last draft render's (null when there is none).
   */
  renders: { versions: number; final: string | null; draft: string | null };
  /** What the final renders at (project.py `resolution`): «Renderizando en 4K» before any file says it. */
  resolution: "1080p" | "4k";
  /** The video's shape (project.py `format`), chosen with «Empezar». */
  format: "horizontal" | "vertical";
  /** The step the user reopened («Volver a abrir», tm/reopen.py), null when none is open. */
  reopened: string | null;
};

/** project.json's `renders` as `Facts.renders`. */
const rendersOf = (renders: unknown): Facts["renders"] => {
  const list: { quality?: unknown; version?: unknown; path?: unknown; at?: unknown }[] = Array.isArray(renders) ? renders : [];
  const drafts = list.filter((r) => r?.quality === "draft");
  const versions = new Set(drafts.map((r) => (Number.isInteger(r.version) ? `v${r.version}` : `p${String(r.path)}`))).size;
  const final = list.findLast((r) => r?.quality === "final")?.at;
  const last = drafts.at(-1)?.at;
  return { versions, final: typeof final === "string" ? final : null, draft: typeof last === "string" ? last : null };
};

/** tm's step for each project.json with none saved: what the server's own `tm status` calls said, with the file's mtime. */
const statusSteps = new Map<string, { mtimeMs: number; step: string }>();
const mtimeOf = (file: string) => {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return null;
  }
};

/** `tm status --json`; its step is remembered for project.json as it was all through the call (unchanged by it). */
async function status<T>(slug: string): Promise<T> {
  const file = join(projectDir(slug), "project.json");
  const before = mtimeOf(file);
  const summary = await tmJson<T>(["status", slug, "--json"]);
  const step = (summary as { step?: unknown } | null)?.step;
  if (before !== null && before === mtimeOf(file) && typeof step === "string") statusSteps.set(file, { mtimeMs: before, step });
  return summary;
}

/** project.json read as is: null when there is none; throws when it can't be read (half a file, not JSON). */
function facts(slug: string): Facts | null {
  const file = join(projectDir(slug), "project.json");
  const mtimeMs = mtimeOf(file); // before reading: a newer file read after it is one tm saved, with its own step
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  const p = JSON.parse(raw) ?? {};
  const assets: { pantry?: unknown }[] = Array.isArray(p.assets) ? p.assets : [];
  const musts: { text?: unknown }[] = Array.isArray(p.must_haves) ? p.must_haves : [];
  const music: { status?: unknown; window?: unknown }[] = Array.isArray(p.music) ? p.music : [];
  const script = (p.edit ?? null) !== null;
  const cached = statusSteps.get(file);
  const step = typeof p.step === "string" ? p.step : cached && cached.mtimeMs === mtimeMs ? cached.step : null;
  const approvals = typeof p.approved === "object" && p.approved !== null && !Array.isArray(p.approved) ? p.approved : {};
  const reopened = typeof p.reopened?.step === "string" ? (p.reopened.step as string) : null;
  return {
    assets: assets.length,
    proposed: assets.some((a) => a?.pantry === true),
    // tm's step is past Material once the pantry is approved, or (an older montaje) once there is a script: summary.py;
    // Material reopened is open again, script or not
    approved: reopened !== "material" && (p.pantry_ok === true || script),
    kind: String(p.kind ?? ""),
    seconds: Number(p.target_seconds),
    musts: musts.map((m) => m?.text).filter((t): t is string => typeof t === "string" && !!t),
    step,
    flow: Number(p.flow) || 0,
    approvals: Object.fromEntries(Object.entries(approvals).filter((e): e is [string, string] => typeof e[1] === "string")),
    searched: p.musts_searched === true,
    listen: Array.isArray(p.listen),
    songs: music.filter((m) => Array.isArray(m?.window)).length,
    script,
    renders: rendersOf(p.renders),
    resolution: p.resolution === "4k" ? "4k" : "1080p",
    format: p.format === "vertical" ? "vertical" : "horizontal",
    reopened,
  };
}

/** `facts`, with null also for a project.json that can't be read (half-written: tm is at it, and tm will refuse). */
const factsOrNull = (slug: string): Facts | null => {
  try {
    return facts(slug);
  } catch {
    return null;
  }
};

/** Whether the material is settled; an unreadable project.json is left to tm to refuse. */
const approved = (slug: string) => !!factsOrNull(slug)?.approved;
/** The user's pantry, kind and length can't change once the material is settled: that is Claude's now. */
const notApproved = (slug: string) => {
  if (approved(slug)) throw new HttpError(409, APPROVED);
};
/**
 * Imprescindibles, Qué escuchar, Música, Guion, Storyboard and Estilo change only while the montaje is on that step
 * (read from project.json, without a tm call): an unknown step is closed too. A project.json that can't be read (or is
 * gone since the route checked it) is left to tm.
 */
const atStep = (slug: string, step: string) => {
  const f = factsOrNull(slug);
  if (f && f.step !== step) throw new HttpError(409, CLOSED);
};

/**
 * Borrador's comments, requests and approval: only on its step, on a montaje of today's tm (one from before shows its
 * draft read-only). A project.json that can't be read is left to tm.
 */
const draftOpen = (slug: string) => {
  const f = factsOrNull(slug);
  if (f && (f.step !== "draft" || f.flow < 2)) throw new HttpError(409, CLOSED);
};

/**
 * The user approved the storyboard of a montaje made by today's tm (one from before keeps it open, whatever its step).
 */
const boardApproved = (slug: string) => {
  const f = factsOrNull(slug);
  return !!f && f.flow >= 2 && !!f.approvals.board;
};
/**
 * The user's lengths, moves and storyboard changes for Claude stop once they approved the storyboard; Claude's own
 * changes go on through tm. An unreadable project.json is left to tm.
 */
const boardOpen = (slug: string) => {
  if (boardApproved(slug)) throw new HttpError(409, CLOSED);
};

/** One of `tm audio ls --json`'s items. */
type AudioItem = { n: number; title: string; at: { shot: number; bar?: number }; mode: "replace" | "over"; transition: "cut" | "crossfade" };

/** What Claude hears about a change in «Otros audios»: what it is now and, for a theme that takes over, that the shots
 * over it are his to fit. */
export const audioSaid = (action: string, x: AudioItem | null): string => {
  if (!x) return who() + " ha cambiado los otros audios: míralos con `tm audio ls`.";
  const title = `«${oneLine(x.title, SAY_MAX)}»`;
  if (action === "music/audio/rm") return `${who()} quita el audio ${x.n} (${title}).`;
  const after = x.at.bar ? ` (${x.at.bar} ${x.at.bar > 1 ? "compases" : "compás"} después)` : "";
  const how = `${x.mode === "replace" ? "sustituye a la canción" : "suena encima de la canción"} desde el plano ${x.at.shot}${after}, con ${x.transition === "cut" ? "corte" : "fundido"}`;
  const fit = x.mode === "replace" ? " Mira con `tm audio ls` y `tm board` que los planos de encima lleguen justo al final de su tramo." : "";
  const what = action === "music/audio" ? `${who()} añade otro audio, ${title}: ${how}.` : `${who()} cambia el audio ${x.n} (${title}): ${how}.`;
  return what + fit;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const PANTRY_ORDERS = ["add", "remove", "sure", "unsure"] as const;

/** «60 s», «3 min»: a summary of whole minutes (two or more) reads in minutes. */
const lengthText = (seconds: number, summary: boolean) =>
  summary && seconds >= 120 && seconds % 60 === 0 ? `${seconds / 60} min` : `${seconds} s`;

const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const id = (prefix: string, bytes: number) => prefix + randomBytes(bytes).toString("hex");
const count = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1;
/** A uuid or its start, as tm takes them: letters, digits and dashes, never starting with a dash. */
const uuidKey = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9-]*$/.test(v);
/** The shot the page sees at that number (`uuid`, or `uuid+pair` for a pair): tm changes nothing if it's another. */
const expectKey = (v: unknown): v is string =>
  typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9-]*(\+[A-Za-z0-9][A-Za-z0-9-]*)?$/.test(v);

/** A shot change's `expect` (optional; the page always sends it), or 400. */
const expectOf = (body: Record<string, unknown>): string | undefined => {
  if (body.expect === undefined) return undefined;
  if (!expectKey(body.expect)) throw new HttpError(400, "expect no válido");
  return body.expect;
};

/** A pair's side for a sound or slow-motion switch (`--side left|right`; none: a single video), or 400. */
const sideOf = (body: Record<string, unknown>): string[] => {
  if (body.side === undefined) return [];
  if (body.side !== "left" && body.side !== "right") throw new HttpError(400, "side no válido");
  return ["--side", body.side];
};

/** A tm call whose refusals (exit 2) are the user's to read: 409 with tm's sentence. */
const refusal = (e: unknown): never => {
  if (!(e instanceof TmError) || e.code !== 2) throw e;
  throw new HttpError(409, e.message);
};
const tmCall = <T>(args: string[]) => tmJson<T>(args).catch(refusal);
/** The same for a tm command that prints text, not JSON (its stdout). */
const tmText = (args: string[], opts: { timeoutMs?: number } = {}) => tmRun(args, opts).catch(refusal);

type Listening = { done: number; total: number; failed: { uuid: string; why: string; reason: string }[]; running: boolean };

const SAY_MAX = 300;
/** What Claude hears when a listening ends (and again, rebuilt from tm, if that Claude stopped before hinting). */
const heardText = (slug: string, heard: number, failed: Listening["failed"]) =>
  `${who()} ha escuchado ${heard} ${heard === 1 ? "vídeo" : "vídeos"}. Lee lo que se dice con \`tm listen ${slug} --json\` y sugiere cuáles se oyen en el montaje con \`tm listen ${slug} --hint archivo\`.` +
  failed.map((f) => {
    const reason = oneLine(f.reason, SAY_MAX);
    // Un motivo que ya lleva paréntesis no se vuelve a envolver en otros.
    return ` No se pudo escuchar «${oneLine(f.why, SAY_MAX)}»${/[()]/.test(reason) ? `: ${reason}` : ` (${reason})`}.`;
  }).join("");
const UUID = /^[\w][\w.-]*$/;
const quoted = (items: string[]) => items.map((x) => `«${x}»`).join("; ");
/** A tm path as a `/media` URL, in each of these keys of every item. */
const withMedia = (raw: Record<string, any>, keys: string[]) => ({
  ...raw,
  items: (raw.items ?? []).map((it: Record<string, unknown>) => ({ ...it, ...Object.fromEntries(keys.map((k) => [k, media(it[k])])) })),
});

/** `tm guion --json` for the web: each part's thumb and the motif's two shots' thumbs as `/media` URLs. */
const guionForWeb = (raw: Record<string, any>) => {
  const shot = (s: Record<string, unknown> | null | undefined) => s && { ...s, thumb: media(s.thumb) };
  return {
    ...raw,
    parts: (raw.parts ?? []).map((p: Record<string, unknown>) => ({ ...p, thumb: media(p.thumb) })),
    motif: raw.motif && { ...raw.motif, from: shot(raw.motif.from), to: shot(raw.motif.to) },
  };
};

/** Storyboard changes the page sends to Claude: a non-empty list of sentences, or undefined when there are none. */
function editsOf(value: unknown, required: boolean): string[] | undefined {
  if (value === undefined && !required) return undefined;
  if (!Array.isArray(value) || !value.every((l) => typeof l === "string" && l.trim())) {
    throw new HttpError(400, "edits o lines no válidos");
  }
  if (!value.length && required) throw new HttpError(400, "no hay cambios que enviar");
  return value.length ? value : undefined;
}

/** project.json as it is now (inode and mtime: tm saves with os.replace), "" when it can't be read. */
const stamp = (slug: string) => {
  try {
    const st = statSync(join(projectDir(slug), "project.json"));
    return `${st.ino}:${st.mtimeMs}`;
  } catch {
    return "";
  }
};

export function createApp(opts: {
  token: string;
  sessions: SessionControl;
  hub?: Hub;
  /** What runs «Guardar en Fotos» and «Mostrar en el Finder» (the tests give a fake one). */
  run?: Run;
  /**
   * With no page open for this long, Montajes stops as with Salir: closing its last window closes it. A reload is
   * back well before. Not before a first page has come, nor while something is at work (it waits). Off without it.
   */
  idleQuitMs?: number;
}): {
  server: http.Server;
  hub: Hub;
  /** What Salir does, for the signal handlers: tell the pages, stop the sessions, close the server. */
  shutdown: () => Promise<void>;
} {
  const { token, sessions } = opts;
  const run = opts.run ?? execRun;
  const hub = opts.hub ?? new Hub();
  const watchers = new Map<string, { watcher: FSWatcher; timer?: NodeJS.Timeout }>();

  const addFeed = (slug: string, item: Omit<FeedItem, "id" | "at">) => {
    const full = { id: id("f", 4), ...item, at: new Date().toISOString() } as FeedItem;
    updateState(slug, (s) => void s.feed.push(full));
    hub.broadcast({ type: "feed", slug, item: full });
  };

  // ---- Storyboard: every change goes through tm (which locks and owns the project); nothing goes to Claude here ----

  /** Board reads in flight: overlapping reads of a montaje share one tm call (the first one can take ~20 s). */
  const reads = new Map<string, Promise<Board>>();
  const opening = new Map<string, Promise<Board & { said?: string }>>();
  /** The app's changes to each montaje, one after another (shot, normalize). */
  const queues = new Map<string, Promise<unknown>>();
  /** What each montaje's listening has done so far: the last result stays after the end, a new `listen/go` replaces it. */
  const listening = new Map<string, Listening>();
  /** Kill handles of the listening processes that are running (shutdown ends them). */
  const listeners = new Set<() => void>();
  /** project.json as the app's last change left it: the watcher then has no news for the pages. */
  const savedByApp = new Map<string, string>();
  /** Montajes whose storyboard a page has had: the watcher keeps it current even once the script is gone. */
  const shown = new Set<string>();
  /** Bumped by every app change: a board read begun before one is stale and is read again. */
  const generations = new Map<string, number>();
  /** The board read ahead of time on opening a montaje, until the first GET takes it (or a change makes it stale). */
  const warm = new Map<string, Board>();
  /** Bumped by every change that makes a board read ahead of time stale (an app change, the watcher's re-read). */
  const epochs = new Map<string, number>();
  /** One-time notices tm gave to a read nobody got (a board read ahead of time that went stale): owed to the next GET. */
  const owed = new Map<string, string[]>();
  const keepNotices = (slug: string, board: Board | undefined) => {
    const lines = board?.warnings.filter(isNotice) ?? [];
    if (lines.length) owed.set(slug, [...new Set([...(owed.get(slug) ?? []), ...lines])]);
  };
  /** The board read ahead of time is dropped (what a change made stale, a watcher gone): its notices stay owed. */
  const dropWarm = (slug: string) => {
    keepNotices(slug, warm.get(slug));
    warm.delete(slug);
  };
  const stale = (slug: string) => {
    dropWarm(slug);
    epochs.set(slug, (epochs.get(slug) ?? 0) + 1);
  };
  const withOwed = (slug: string, board: Board): Board => {
    const lines = owed.get(slug);
    owed.delete(slug);
    return lines ? carryNotices({ ...board, warnings: lines }, board) : board;
  };

  const serial = <T>(slug: string, fn: () => Promise<T>): Promise<T> => {
    const run = (queues.get(slug) ?? Promise.resolve()).catch(() => {}).then(fn);
    queues.set(slug, run);
    run.finally(() => queues.get(slug) === run && queues.delete(slug)).catch(() => {});
    return run;
  };

  const emit = (slug: string, board: Board) => {
    hub.broadcast({ type: "board", slug, board });
    return board;
  };

  /** An app change through tm: afterwards, the watcher skips the save it made, and reads begun before it are stale. */
  const applied = async <T>(slug: string, call: () => Promise<T>): Promise<T> => {
    const before = stamp(slug);
    const out = await call();
    const after = stamp(slug);
    if (after !== before) savedByApp.set(slug, after); // a no-op saves nothing: Claude's changes still count
    generations.set(slug, (generations.get(slug) ?? 0) + 1);
    reads.delete(slug);
    stale(slug);
    return out;
  };

  /**
   * `tm board --json` for the web, shared by overlapping reads. `fresh`: one that starts after any read already
   * running (the watcher needs the board as it is after the change it saw). A read that an app change overtook (its
   * board already went out) is read again, keeping the one-time notices it took, so nobody gets the board from before.
   */
  const readBoard = (slug: string, fresh = false, mark = true): Promise<Board> => {
    const running = reads.get(slug);
    if (running && !fresh) return running;
    const start = (): Promise<Board> => {
      const newer = reads.get(slug); // begun after the read we waited for: as fresh as one of ours
      if (newer) return newer;
      const generation = generations.get(slug);
      const p = tmCall<Board>(["board", slug, "--json"]).then(async (raw) => {
        const board = forWeb(raw);
        if (generations.get(slug) === generation) return board;
        if (reads.get(slug) === p) reads.delete(slug); // (`applied` already did) a read waiting for itself never ends
        return carryNotices(board, await readBoard(slug, true, mark));
      });
      reads.set(slug, p);
      if (mark) shown.add(slug); // (a read ahead of time is no page having the storyboard)
      p.finally(() => reads.get(slug) === p && reads.delete(slug)).catch(() => {});
      return p;
    };
    return running ? running.catch(() => {}).then(start) : start();
  };

  /**
   * GET board. The first time (`needs_normalize`) tm rounds every shot to Corto/Normal/Largo: the status line says so,
   * every page gets the new board, and the answer carries `said` (the change; shot by shot up to three) for the page's
   * list of changes Claude hasn't heard about and `before` (the old seconds of each shot whose length changed, by `n`).
   * A rounding that changes no length says nothing. If tm refuses (or fails), the board stays as it was, with why in
   * `refused`.
   */
  const openBoard = (slug: string): Promise<Board & { said?: string; before?: Record<number, number> }> => {
    const running = opening.get(slug);
    if (running) return running;
    const p = (async () => {
      shown.add(slug);
      const ahead = warm.get(slug); // read when the montaje was opened: its thumbnails are done
      warm.delete(slug);
      const first = withOwed(slug, ahead ?? (await readBoard(slug)));
      if (!first.ready || !first.needs_normalize) return first;
      return serial(slug, async () => {
        let out: Normalized;
        try {
          out = await applied(slug, () => tmCall<Normalized>(["board", slug, "normalize", "--json"]));
        } catch (e) {
          // refused (the song ends first…) or failed: the board as it was, with its one-time notices, and why
          return { ...first, refused: e instanceof Error ? e.message : String(e) };
        }
        const board = emit(slug, carryNotices(first, forWeb(out.board)));
        const rounded = roundedShots(first, board);
        if (!rounded.length) return board;
        addFeed(slug, { kind: "status", text: roundedText(rounded.length) });
        const before = Object.fromEntries(rounded.map((r) => [r.n, r.before]));
        return { ...board, said: roundedSaid(rounded), before };
      });
    })();
    opening.set(slug, p);
    p.finally(() => opening.delete(slug)).catch(() => {});
    return p;
  };

  /**
   * On opening a montaje that has a script: reads its board in the background (the first read draws every thumbnail,
   * ~20 s), through the same shared read as the GET, so one arriving meanwhile waits for it and none starts another.
   * The board waits for the first GET, which still does the rounding: only the reading is brought forward. Silent
   * if it fails: the page asks again when it gets there.
   */
  const prepareBoard = async (slug: string) => {
    if (reads.has(slug) || opening.has(slug)) return;
    try {
      const summary = await status<{ shots?: number }>(slug);
      if (!summary.shots || reads.has(slug) || opening.has(slug)) return;
      dropWarm(slug); // opening reads again, never trusts an old one (thumbnails are cached: cheap); its notices stay owed
      const epoch = epochs.get(slug) ?? 0;
      const board = await readBoard(slug, false, false);
      if ((epochs.get(slug) ?? 0) === epoch && !opening.has(slug)) warm.set(slug, board);
      else if (!opening.has(slug)) keepNotices(slug, board); // overtaken by a change: nobody will get this one
    } catch {
      // the page will read it when the user gets there
    }
  };

  /**
   * A length or a move (`tm shot`): `{said, board}` for the page that asked (`said` is "" when nothing changed; the
   * board's warnings say which shots tm lowered), and the board for every page.
   */
  const changeShot = (slug: string, args: string[], expect?: string) =>
    serial(slug, async () => {
      boardOpen(slug); // in turn: an approval just before it closed the storyboard
      const at = expect !== undefined ? [`--expect=${expect}`] : [];
      const out = await applied(slug, () => tmCall<{ said: string; board: Board }>(["shot", slug, ...args, ...at, "--json"]));
      return { said: out.said, board: emit(slug, forWeb(out.board)) };
    });

  /** «Ajustar a la canción» (`tm music fit`): a board change like a shot's, with the same rules. */
  const changeFit = (slug: string, undo: boolean) =>
    serial(slug, async () => {
      boardOpen(slug);
      const out = await applied(slug, () =>
        tmCall<{ said: string; board: Board }>(["music", "fit", slug, ...(undo ? ["--undo"] : []), "--json"]),
      );
      return { said: out.said, board: emit(slug, forWeb(out.board)) };
    });

  /** A pantry change (`tm pantry`): the view for the page that asked and for every page. */
  const changePantry = (slug: string, args: string[], shown: string[] = []) =>
    serial(slug, async () => {
      notApproved(slug); // in turn: an «ok» just before it settled the material
      const raw = await applied(slug, () => tmCall<Record<string, any>>(["pantry", slug, ...args, ...shown, "--json"]));
      const { count, sure, verdict, ok } = raw;
      hub.broadcast({ type: "pantry", slug, count, sure, verdict, ok }); // pages refetch their own day and limit
      return pantryForWeb(raw);
    });

  type RenderFile = { state?: unknown; pid?: unknown; started?: unknown; ended?: unknown; error?: unknown };
  /**
   * A render status file as it is on disk, without tm's check that its process lives: its text and what it says
   * (null when it is gone, half there or not an object).
   */
  const renderOnDisk = (slug: string, quality: "draft" | "final"): { text: string; st: RenderFile } | null => {
    try {
      const text = readFileSync(join(projectDir(slug), `render-${quality}.json`), "utf8");
      const st = JSON.parse(text);
      return typeof st === "object" && st !== null && !Array.isArray(st) ? { text, st } : null;
    } catch {
      return null;
    }
  };
  const rendering = (slug: string) => (["draft", "final"] as const).some((q) => renderOnDisk(slug, q)?.st.state === "running");
  /** Each render status file as the pages last got it (fs.watch tells one save several times), by `slug/quality`. */
  const renderSent = new Map<string, string>();
  /**
   * The draft renders being watched by a `tm render-status --wait` of this server's, by `slug/pid/started`: Claude
   * launches the draft (in the foreground, often), and nothing else would see it die. The final has its own detached
   * one, launched with it.
   */
  const draftWatches = new Set<string>();
  /**
   * The failed draft renders Claude has been told about, by `slug/pid/started`: once each. One that ended before this
   * server started is old news (the file system may report a write from before a new watcher).
   */
  const draftFailures = new Set<string>();
  const bootAt = Date.now();
  const draftFailedTell = (slug: string, st: RenderFile) => {
    if (st.state !== "failed" || sessions.stopping) return;
    const key = `${slug}/${String(st.pid)}/${String(st.started)}`;
    if (draftFailures.has(key)) return;
    draftFailures.add(key);
    const ended = typeof st.ended === "string" ? Date.parse(st.ended) : NaN;
    if (ended < bootAt - 2000 || factsOrNull(slug)?.step !== "draft") return;
    // one message even when the wake's own relaunch says it too (from the file), or one still waits in the queue
    wake(slug, false);
    approvalAgain(slug, draftFailed(slug, st.error), { kind: "draft-failed", step: "draft" });
  };
  const watchDraft = (slug: string, st: RenderFile) => {
    draftFailedTell(slug, st);
    const key = `${slug}/${String(st.pid)}/${String(st.started)}`;
    if (st.state !== "running" || draftWatches.has(key) || sessions.stopping) return;
    draftWatches.add(key);
    const run = tmStream(["render-status", slug, "draft", "--wait"], () => {});
    listeners.add(run.kill); // Salir ends it: the next open checks again
    void run.done.finally(() => {
      listeners.delete(run.kill);
      draftWatches.delete(key);
    });
  };
  /** A render status file tm rewrote: read from disk (no tm call) and sent to every page as it is. */
  const renderChanged = (slug: string, quality: "draft" | "final") => {
    const file = renderOnDisk(slug, quality);
    if (!file || renderSent.get(`${slug}/${quality}`) === file.text) return; // gone, not there yet, or already sent
    renderSent.set(`${slug}/${quality}`, file.text);
    hub.broadcast({ type: "render", slug, quality, ...file.st });
    if (quality === "draft") {
      watchDraft(slug, file.st);
      landed(slug, file.st);
    }
  };
  /**
   * The draft renders a relaunch found running (and so said nothing about), by montaje: `slug/pid/started`. The new
   * Claude didn't launch it, so nobody waits on it: when it ends `done`, Borrador's message goes (to review it).
   */
  const unheard = new Map<string, string>();
  const landed = (slug: string, st: RenderFile) => {
    const key = `${slug}/${String(st.pid)}/${String(st.started)}`;
    if (unheard.get(slug) !== key || st.state === "running") return;
    unheard.delete(slug);
    const f = factsOrNull(slug);
    if (st.state === "done" && f && !sessions.stopping) draftAgain(slug, f); // a failure has its own message
  };
  /**
   * On opening a montaje: tm's own reading of each render whose file says it is running (`tm render-status`, which
   * saves `failed` for one whose process died while the app was closed), for every page; a draft still running is
   * watched from then on. Silent if it fails.
   */
  const checking = new Map<string, Promise<void>>();
  /** Ends when tm has read them (at once when no file says running); one read at a time per montaje. */
  const checkRenders = (slug: string): Promise<void> => {
    const running = (["draft", "final"] as const).filter((q) => renderOnDisk(slug, q)?.st.state === "running");
    if (!running.length) return Promise.resolve();
    const already = checking.get(slug);
    if (already) return already;
    const reads = running.map((quality) =>
      tmJson<RenderFile | null>(["render-status", slug, quality, "--json"]).then(
        (st) => {
          if (!st) return;
          hub.broadcast({ type: "render", slug, quality, ...st });
          if (quality === "draft") watchDraft(slug, st);
        },
        () => {}, // the page reads it with the draft or the final
      ),
    );
    const done = Promise.all(reads).then(() => void checking.delete(slug));
    checking.set(slug, done);
    return done;
  };

  /**
   * Re-reads the summary whenever tm rewrites project.json (os.replace: watch the folder, not the file), and sends
   * the renders' progress as tm writes it.
   */
  const watchSummary = (slug: string) => {
    if (watchers.has(slug)) return;
    let watcher: FSWatcher;
    try {
      watcher = watch(projectDir(slug));
    } catch {
      return; // no folder yet: nothing to watch
    }
    const entry: { watcher: FSWatcher; timer?: NodeJS.Timeout } = { watcher };
    watchers.set(slug, entry);
    watcher.on("change", (_type, name) => {
      const quality = name ? RENDER_FILES[String(name)] : undefined;
      if (quality) return renderChanged(slug, quality);
      if (name && name !== "project.json") return;
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => void refresh(slug), 300);
    });
    watcher.on("error", () => unwatch(slug));
  };

  /**
   * After a change to project.json: the summary, then (once there is a script) the board, unless the change was the
   * app's own, whose board already went out.
   */
  const refresh = async (slug: string) => {
    await queues.get(slug)?.catch(() => {}); // an app change still running: its board is on the way
    stale(slug);
    let summary: { shots?: number };
    try {
      summary = await status(slug);
    } catch {
      return; // a half-written or broken project: the next change will tell
    }
    hub.broadcast({ type: "summary", slug, summary });
    const now = stamp(slug);
    if (now && now === savedByApp.get(slug)) return;
    if (!summary.shots && !shown.has(slug)) return; // no script yet: no storyboard to show
    try {
      const board = emit(slug, await readBoard(slug, true));
      keepNotices(slug, board); // the page may not be on the Storyboard (Conversación): its GET on mount still shows them
    } catch {
      // the next change will tell
    }
  };
  const unwatch = (slug: string) => {
    stale(slug); // nothing keeps a board read ahead of time current once the watcher is gone
    // a watcher opened again sends the renders as they are then (and a montaje deleted leaves nothing behind)
    renderSent.delete(`${slug}/draft`);
    renderSent.delete(`${slug}/final`);
    const w = watchers.get(slug);
    if (!w) return;
    clearTimeout(w.timer);
    w.watcher.close();
    watchers.delete(slug);
  };

  // a render goes on without Claude: its progress still reaches the pages (the next session end, or the server's
  // close, ends the watcher)
  hub.onSessionEnded((slug) => {
    if (!rendering(slug)) unwatch(slug);
  });
  /** A montaje the user asked for whose Claude has brought no material in yet (no project, or an empty one). */
  const noMaterial = (slug: string) => {
    try {
      return !facts(slug)?.assets;
    } catch {
      return false; // half-written: tm is at it
    }
  };
  // a draft whose Claude is gone and brought no material: it stays, with why, and the user can discard it
  hub.onSessionEnded((slug) => {
    const { draft, started } = readState(slug);
    if (!draft || started || !noMaterial(slug)) return;
    const notice = "Claude no llegó a crear el montaje.";
    const state = updateState(slug, (s) => void (s.draft && (s.draft.notice = notice)));
    hub.broadcast({ type: "draft", slug, draft: state.draft });
  });

  /** A message that replaces any queued copy of itself (one a dead session never delivered). */
  const again = (slug: string, text: string, meta: Record<string, string>) => {
    hub.dropQueued(slug, meta);
    hub.toSession(slug, text, meta);
  };
  /**
   * An approval's message rebuilt from what is saved, unless the one the user's approval sent still waits in the queue:
   * that one may carry their storyboard changes, which the rebuilt one doesn't.
   */
  const approvalAgain = (slug: string, text: string, meta: Record<string, string>) => {
    if (!hub.hasQueued(slug, meta)) hub.toSession(slug, text, meta);
  };

  /**
   * Imprescindibles, Qué escuchar, Música, Guion, Storyboard and Borrador, for a new launch whose Claude stopped with
   * his part of the step undone, from what is saved: the musts not searched, nothing proposed to listen to, what the
   * user heard with no hints yet, no songs, no script or the user's comment on it with no `ready` since, no storyboard
   * `ready` since the user approved the script, no draft since they approved the style. An unknown step gets nothing.
   */
  const stepAgain = (slug: string, f: Facts, feed: FeedItem[]) => {
    // a step the user reopened is theirs to change until «Listo»: nothing to rebuild (the script's comment and the
    // draft's requests still go, as on their first time)
    if (f.reopened && f.reopened !== "guion" && f.reopened !== "draft") return;
    if (f.step === "must" && !f.searched) again(slug, `Sigue ${mustsNext(slug)}`, { kind: "start", step: "must" });
    else if (f.step === "listen" && !f.listen) again(slug, `Sigue ${listenNext(slug)}`, { kind: "start", step: "listen" });
    else if (f.step === "listen" && !listening.get(slug)?.running) {
      // what was heard, from tm (the run's failures only while this app still has them)
      tmJson<{ items?: { uuid: string; heard?: boolean; hint?: boolean | null }[] }>(["listen", slug, "--json"]).then(
        (raw) => {
          const items = raw.items ?? [];
          const heard = items.filter((it) => it.heard).length;
          if (!heard || items.some((it) => it.hint != null) || listening.get(slug)?.running || sessions.stopping) return;
          const failed = (listening.get(slug)?.failed ?? []).filter((x) => !items.some((it) => it.uuid === x.uuid && it.heard));
          again(slug, heardText(slug, heard, failed), { kind: "listen-done", step: "listen" });
        },
        () => {}, // the page will show what is there
      );
    } else if (f.step === "music" && !f.songs && !f.script) again(slug, MUSIC_NEXT, { kind: "start", step: "music" });
    else if (f.flow < 2) return; // a montaje from before: no messages of the user's approvals
    else if (f.step === "guion" && !f.script) again(slug, GUION_NEXT, { kind: "start", step: "guion" });
    else if (f.step === "guion" && commentWaiting(feed, "guion")) {
      // the user's last comment on the script, with no ready from Claude since: the page still waits on it
      const last = feed.findLast((i) => i.kind === "albert" && i.step === "guion");
      if (last) approvalAgain(slug, guionComment(last.text), { kind: "guion-comment", step: "guion" });
    } else if (f.step === "board" && f.approvals.guion) {
      const since = Date.parse(f.approvals.guion);
      const ready = feed.some((i) => i.kind === "ready" && i.step === "board" && Date.parse(i.at) > since);
      if (!ready) approvalAgain(slug, GUION_OK, { kind: "guion-ok", step: "guion" });
    } else if (f.step === "draft") {
      // a render the file says is running is read by tm first (it saves `failed` for one whose process died)
      if (renderOnDisk(slug, "draft")?.st.state !== "running") draftAgain(slug, f);
      else
        void checkRenders(slug).then(() => {
          const now = factsOrNull(slug);
          if (now && !sessions.stopping) draftAgain(slug, now);
        });
    }
  };

  /**
   * Borrador's part of `stepAgain`, with tm's reading of the render: nothing while a draft renders (Claude is at it);
   * with no version, why the render failed, else the style's approval again; with one, the user's request again while
   * the next version isn't in, or to review the last one he hasn't said `ready` on.
   */
  const draftAgain = (slug: string, f: Facts) => {
    const file = renderOnDisk(slug, "draft")?.st;
    if (f.step !== "draft") return;
    if (file?.state === "running") {
      unheard.set(slug, `${slug}/${String(file.pid)}/${String(file.started)}`); // its end will say it
      return;
    }
    if (!f.renders.versions && file?.state === "failed") {
      // no draft because its render failed (maybe while the app was closed): why, and to render it again
      approvalAgain(slug, draftFailed(slug, file.error), { kind: "draft-failed", step: "draft" });
    } else if (!f.renders.versions) {
      // no draft yet: the style's title, from tm (the montaje's theme as tm saved it)
      tmJson<StyleView>(["style", slug, "--json"]).then(
        (view) => {
          const now = factsOrNull(slug);
          if (sessions.stopping || now?.step !== "draft" || now.renders.versions) return; // a draft came in meanwhile
          approvalAgain(slug, styleOk(slug, styleTitle(view)), { kind: "style-ok", step: "style" });
        },
        () => {}, // the page will show where it is
      );
    } else {
      // the user asked for changes and the next version isn't in: their request again, from the comments tm saved (the
      // ones they sent with the current version); else the last version, if Claude hasn't reviewed it
      tmJson<DraftRaw>(["draft", slug, "--json"]).then(
        (view) => {
          const n = view.current;
          if (sessions.stopping || !n || factsOrNull(slug)?.step !== "draft") return;
          if (renderOnDisk(slug, "draft")?.st.state === "running") return; // one began meanwhile
          if (view.waiting) {
            const sent = sentWith(view.comments, n);
            if (sent.length) approvalAgain(slug, draftChanges(slug, n, sent), { kind: "draft-changes", step: "draft" });
            return;
          }
          const at = view.versions?.at(-1)?.at;
          if (typeof at === "string" && !draftReviewed(readState(slug).feed, at)) {
            approvalAgain(slug, draftReview(n), { kind: "draft-review", step: "draft" });
          }
        },
        () => {}, // the page will show where it is
      );
    }
  };

  /** `nudge` false: the wake of a message that already tells Claude what to do next (it alone goes). */
  const openSession = (slug: string, nudge = true) => {
    if (readState(slug).draft?.notice) {
      const state = updateState(slug, (s) => void (s.draft && delete s.draft.notice));
      hub.broadcast({ type: "draft", slug, draft: state.draft });
    }
    const fresh = sessions.info(slug).state === "off" || sessions.info(slug).state === "dead";
    sessions.open(slug);
    watchSummary(slug);
    // A new launch (or a resumed one) whose Claude stopped halfway gets its start message again, decided by what is
    // saved: once per launch, never to a Claude that is up (busy or not). One a dead session never delivered goes.
    if (!fresh) return;
    const { draft, started, feed } = readState(slug);
    let f: Facts | null;
    try {
      f = facts(slug);
    } catch {
      return; // half-written: tm is at it
    }
    if (draft && !started && !f?.assets) {
      // no material yet: looking for it again, from the user's words
      const meta = { kind: "start", step: "nuevo" };
      hub.dropQueued(slug, meta);
      hub.toSession(slug, draft.in ? otherText(draft, slug) : startText(draft.text, slug), meta);
    } else if (started && f?.assets && !f.approved && !f.proposed && !feed.some((i) => i.kind === "ready" && i.step === "material")) {
      // started, and nothing proposed yet: the material again, from the kind, length and musts tm saved
      const meta = { kind: "start", step: "material" };
      hub.dropQueued(slug, meta);
      hub.toSession(slug, beginText(lengthWhat(f.kind, f.seconds, f.format), f.musts, draft?.in), meta);
    } else if (nudge && f) {
      stepAgain(slug, f, feed);
    }
  };

  /**
   * A message for Claude opens its session if there is none (it waits in the hub's queue until Claude can hear it).
   * `nudge` false: the message says what comes next, so no step message is rebuilt next to it.
   */
  const wake = (slug: string, nudge = true) => {
    const { state } = sessions.info(slug);
    if (state === "off" || state === "dead") openSession(slug, nudge);
  };

  // Inicio by collection, deleting, «Otro montaje», the overlap question, tm free, the sessions and the repaso
  const collections = collectionRoutes({
    hub, sessions, run, unwatch, watchSummary, openSession: (slug) => openSession(slug), wake, serial, freeSlug, drafts, readBody,
    fail: (status, message) => new HttpError(status, message),
  });
  // a montaje's name, «Exportar» and «Importar un montaje»
  const transfer = transferRoutes({
    hub,
    sessions,
    run,
    wake,
    serial,
    readBody,
    hasProject: (slug) => existsSync(join(projectDir(slug), "project.json")),
    markStarted: (slug, at) => void updateState(slug, (s) => void (s.started ??= at)),
    fail: (status, message) => new HttpError(status, message),
  });

  const bridgeTool = (slug: string, name: string, args: Record<string, any>): string => {
    const step = str(args.step);
    switch (name) {
      case "status":
        addFeed(slug, { kind: "status", text: String(args.text ?? "") });
        return "ok";
      case "ask": {
        const options: Ask["options"] = Array.isArray(args.options) ? args.options : [];
        const ask: Ask = { id: id("a", 3), step: step ?? "", question: String(args.question ?? ""), options, at: "" };
        if (Number.isInteger(args.recommended)) ask.recommended = args.recommended;
        if (str(args.why)) ask.why = args.why;
        if (Array.isArray(args.evidence)) ask.evidence = args.evidence.map(String);
        ask.at = new Date().toISOString();
        // a newer ask for the same step replaces the older ones
        const withdrawn: string[] = [];
        updateState(slug, (s) => {
          s.pending = s.pending.filter((a) => a.step !== ask.step || (withdrawn.push(a.id), false));
          s.pending.push(ask);
        });
        for (const ask_id of withdrawn) hub.broadcast({ type: "ask-done", slug, ask_id });
        hub.broadcast({ type: "ask", slug, ask });
        return `ask_id=${ask.id}` + (withdrawn.length ? `\n(retiradas: ${withdrawn.join(", ")})` : "");
      }
      case "ready":
        addFeed(slug, { kind: "ready", text: String(args.what ?? ""), step, ...(str(args.path) ? { path: args.path } : {}) });
        return "ok";
      case "reply":
        addFeed(slug, { kind: "reply", text: String(args.text ?? "") });
        return "ok";
      case "done":
        addFeed(slug, { kind: "ready", text: "hecho", step });
        return "ok";
      default:
        throw new HttpError(400, `herramienta desconocida: ${name}`);
    }
  };

  const serveStatic = (res: ServerResponse, pathname: string) => {
    const file = resolve(DIST, `.${pathname}`);
    if (file !== DIST && !file.startsWith(DIST + sep)) return empty(res, 404);
    const index = join(DIST, "index.html");
    const target = existsSync(file) && statSync(file).isFile() ? file : index;
    if (!existsSync(target)) {
      return void res
        .writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-cache" })
        .end("La web no está construida: ejecuta «npm run build» en app/.\n");
    }
    res.writeHead(200, {
      "content-type": STATIC_TYPES[extname(target)] ?? "application/octet-stream",
      "cache-control": staticCache(target.slice(DIST.length + 1)),
    });
    void pipeline(createReadStream(target), res).catch(() => {});
  };

  /**
   * Salir and the signals: every page hears `quit` first (so none reopens a session), then the sessions stop and the
   * server closes either way. Once begun, opening and sending answer 503 (`sessions.stopping`).
   */
  let shuttingDown: Promise<void> | undefined;
  /** `close`: it was Salir, and the pages close their windows (a restart's signal leaves them open, saying so). */
  const shutdown = (close = false) =>
    (shuttingDown ??= (async () => {
      hub.broadcast(close ? { type: "quit", close } : { type: "quit" });
      for (const kill of [...listeners]) kill(); // before the sessions: no Whisper left behind
      try {
        await sessions.stopAll();
      } finally {
        hub.closeAll();
        server.close();
      }
    })());

  // the last window closed: Montajes stops after a moment, as with Salir
  let seenPage = false;
  let idle: NodeJS.Timeout | undefined;
  /**
   * What would die with it: Claude at work, the videos being listened to (Whisper), an app change or «Guardar en Fotos»
   * under way. A draft's watcher doesn't count: the render goes on by itself, and the next start reads how it ended.
   */
  const atWork = () =>
    queues.size > 0 ||
    [...listening.values()].some((l) => l.running) ||
    montajeSlugs().some((slug) => {
      const info = sessions.info(slug);
      return info.busy || info.state === "starting";
    });
  const waitIdle = () => {
    clearTimeout(idle);
    idle = setTimeout(() => {
      idle = undefined;
      if (atWork()) waitIdle(); // asked again a moment later, until it is done
      else void shutdown(); // once begun (Salir meanwhile), the same shutdown
    }, opts.idleQuitMs).unref();
  };
  hub.onPages((open) => {
    if (opts.idleQuitMs == null || shuttingDown) return;
    if (open > 0) {
      seenPage = true;
      clearTimeout(idle);
      idle = undefined;
    } else if (seenPage) waitIdle();
  });

  /** Answers first (closing that connection once sent), then shuts down. */
  const quit = async (res: ServerResponse) => {
    res.writeHead(200, { "content-type": "application/json", connection: "close" }).end(JSON.stringify({ ok: true }));
    await shutdown(true);
  };

  /** A message for Claude about a step: wakes its session, then queues it. */
  const tell = (slug: string, text: string, kind: string, step: string) => {
    wake(slug, false);
    hub.toSession(slug, text, { kind, step });
  };

  const mustsView = (slug: string) => tmCall<Record<string, any>>(["must", slug, "--json"]).then((raw) => withMedia(raw, ["thumb", "original"]));
  const listenView = (raw: Record<string, any>, slug: string) => ({
    ...withMedia(raw, ["thumb", "original"]),
    listening: listening.get(slug) ?? null,
  });
  /**
   * Música: the songs (`tm music list`) and, under `audio`, the montaje's other audios (`tm audio ls`: a closing theme,
   * an effect), or null when tm can't say.
   */
  const musicView = async (slug: string) => {
    const [raw, audio] = await Promise.all([
      tmCall<Record<string, any>>(["music", "list", slug, "--json"]),
      tmJson<Record<string, any>>(["audio", "ls", slug, "--json"]).catch(() => null),
    ]);
    return { ...withMedia(raw, ["file", "image"]), audio };
  };
  const guionView = (slug: string) => tmCall<Record<string, any>>(["guion", slug, "--json"]).then(guionForWeb);
  const styleView = (slug: string) => tmCall<StyleView>(["style", slug, "--json"]);
  const draftRaw = (slug: string) => tmCall<DraftRaw>(["draft", slug, "--json"]);
  /** `tm draft --json` for the web: each version's file and every lane thumb as `/media` URLs. */
  const draftView = (slug: string) =>
    draftRaw(slug).then((raw) => ({
      ...raw,
      versions: (raw.versions ?? []).map((v) => ({
        ...v,
        path: media(v.path),
        lanes: v.lanes && { ...v.lanes, shots: (v.lanes.shots ?? []).map((s) => ({ ...s, thumb: media(s.thumb) })) },
      })),
    }));
  const finalRaw = (slug: string) => tmCall<FinalRaw>(["final", slug, "--json"]);
  /**
   * `tm final --json` for the web: its file as a `/media` URL, the name the user gave the montaje (null for one from
   * before), its kind and target length (`target_seconds`: tm's `seconds` is the video's own) and the resolution it
   * renders at.
   */
  const finalView = async (slug: string) => {
    const raw = await finalRaw(slug);
    const f = factsOrNull(slug);
    return {
      ...raw,
      path: media(raw.path),
      name: readState(slug).draft?.text ?? null,
      kind: f?.kind ?? null,
      target_seconds: f && Number.isFinite(f.seconds) ? f.seconds : null,
      resolution: f?.resolution ?? "1080p",
    };
  };
  /**
   * The final as it is now, for Fotos and the Finder (on any step): a finished render whose file is there, none
   * running. Its path always comes from tm's renders, never from the page.
   */
  const finishedFinal = async (slug: string) => {
    const view = await finalRaw(slug);
    if (view.status?.state === "running") throw new HttpError(409, RENDERING_FINAL);
    if (!view.path || !view.exists || !view.at) throw new HttpError(409, NO_FINAL);
    return view as FinalRaw & { path: string; at: string };
  };
  /**
   * The final in the background (`tm render --background`: its own process, which outlives the app), and a
   * `tm render-status --wait` beside it, detached too: it saves `failed` if the render dies, and the watcher tells the
   * pages. tm refuses while one is running.
   */
  const launchFinal = async (slug: string) => {
    watchSummary(slug);
    await tmText(["render", slug, "final", "--background"]);
    tmDetached(["render-status", slug, "final", "--wait"]);
  };

  /** The ask the user's answer settles: gone from app.json, and every tab drops its card (one answer per ask). */
  const settle = (slug: string, askId: string | undefined) => {
    if (!askId) return;
    updateState(slug, (s) => void (s.pending = s.pending.filter((a) => a.id !== askId)));
    hub.broadcast({ type: "ask-done", slug, ask_id: askId });
  };

  /** `tm story --listen`: one process for every video, its progress read from the lines it prints. */
  const startListening = (slug: string, wanted: { uuid: string; why: string }[]) => {
    const state: Listening = { done: 0, total: wanted.length, failed: [], running: true };
    listening.set(slug, state);
    const seen = new Set<string>();
    const progress = () => hub.broadcast({ type: "listen", slug, done: state.done, total: state.total, running: state.running });
    const line = (text: string) => {
      const m = text.match(/^(\S+) (?:ya escuchado|escuchado|no se pudo escuchar)(?::\s*(.*))?/);
      const item = m && wanted.find((w) => w.uuid.startsWith(m[1]));
      if (!m || !item || seen.has(item.uuid)) return;
      seen.add(item.uuid);
      state.done += 1;
      if (text.startsWith(`${m[1]} no se pudo escuchar`)) state.failed.push({ uuid: item.uuid, why: item.why, reason: m[2]?.trim() || "se cortó" });
      progress();
    };
    const run = tmStream(["story", slug, "--listen", ...wanted.map((w) => w.uuid)], line);
    let killed = false;
    const handle = () => {
      killed = true;
      run.kill();
    };
    listeners.add(handle);
    run.done
      .then(({ code, stderr }) => {
        // a tm that died before saying anything about some videos: those failed too
        if (code !== 0) {
          const last = stderr.split("\n").map((l) => l.trim()).filter(Boolean).pop() ?? "se cortó";
          for (const w of wanted) if (!seen.has(w.uuid)) state.failed.push({ uuid: w.uuid, why: w.why, reason: last });
        }
        state.done = state.total;
      })
      .catch((e) => {
        process.stderr.write(`listen ${slug}: ${e instanceof Error ? e.message : String(e)}\n`);
      })
      .finally(() => {
        listeners.delete(handle);
        state.running = false;
        progress(); // always a last event, with running:false
        if (killed || sessions.stopping) return;
        tell(slug, heardText(slug, state.total - state.failed.length, state.failed), "listen-done", "listen");
      });
  };

  /** Final's buttons. Nothing goes to Claude from here. */
  const finalRoute = async (res: ServerResponse, slug: string, action: string) => {
    if (action === "final/render") {
      // «Renderizar el final» / «Volver a renderizar»: on Final, in any flow (Marruecos has none yet), and on a
      // finished montaje whose final is gone or never finished (one that is there stays); never while Fotos is
      // importing the file a new render would replace
      const importing = () => {
        if (queues.has(`photos:${slug}`)) throw new HttpError(409, "Espera a que termine de guardarse en Fotos.");
      };
      importing();
      await serial(slug, async () => {
        if (renderOnDisk(slug, "draft")?.st.state === "running") throw new HttpError(409, RENDERING_DRAFT);
        const f = factsOrNull(slug);
        if (f && f.step === "done") {
          const now = await finalRaw(slug);
          if (now.path && now.exists && now.at) throw new HttpError(409, CLOSED);
        } else if (f && f.step !== "final") throw new HttpError(409, CLOSED);
        importing();
        await launchFinal(slug);
      });
      return json(res, 200, await finalView(slug));
    }
    if (action === "final/photos") {
      // one import at a time, in its own queue: Fotos may sit on a dialog for minutes, and the montaje's changes
      // (and the watcher, which waits for them) go on meanwhile
      await serial(`photos:${slug}`, async () => {
        const view = await finishedFinal(slug); // read in turn: a second tap sees the first one's mark
        if (view.saved && view.saved.at === view.at) throw new HttpError(409, IN_PHOTOS);
        let imported: number;
        try {
          imported = await importToPhotos(view.path, run);
        } catch (e) {
          const { message, detail } = photosFailure(e);
          throw new HttpError(502, message, detail);
        }
        if (!imported) {
          throw new HttpError(409, "Fotos no ha importado nada. Si te ha avisado de que ya lo tenías, no hace falta guardarlo otra vez.");
        }
        await tmRun(["final", slug, "--saved", `--at=${view.at}`]).catch((e: unknown) => {
          throw new HttpError(500, `Ya está en Fotos, pero no he podido apuntarlo: ${e instanceof Error ? e.message : String(e)}`);
        });
      });
      return json(res, 200, await finalView(slug));
    }
    // final/finder
    const view = await finishedFinal(slug);
    try {
      await revealInFinder(view.path, run);
    } catch (e) {
      throw new HttpError(502, "No he podido mostrarlo en el Finder.", e instanceof Error ? e.message : String(e));
    }
    return empty(res);
  };

  /**
   * «Otros audios» on Música: one added (`music/audio`), changed (`music/audio/set`: where and how it sounds) or removed
   * (`music/audio/rm`), through `tm audio`, while the storyboard is open. Every page gets the new storyboard (the shots
   * over a closing theme count its bars), and Claude hears it: the shots over it are his to fit.
   */
  const audioRoute = async (res: ServerResponse, slug: string, action: string, body: Record<string, any>) => {
    const { id, n, at, bar, mode, transition } = body;
    // what the page sees, as the shot routes send it: the shot at `at` (add, `uuid` or `uuid+pair`) or the audio's
    // song id (set, rm)
    const seen = action === "music/audio" ? expectOf(body) : body.expect;
    if (action !== "music/audio" && seen !== undefined && !(typeof seen === "string" && /^\S{1,64}$/.test(seen))) {
      throw new HttpError(400, "expect no válido");
    }
    const guard = seen !== undefined ? [`--expect=${seen}`] : [];
    if (mode !== undefined && mode !== "replace" && mode !== "over") throw new HttpError(400, "mode no válido");
    if (transition !== undefined && transition !== "cut" && transition !== "crossfade") throw new HttpError(400, "transition no válida");
    if (bar !== undefined && !(Number.isInteger(bar) && bar >= 0)) throw new HttpError(400, "bar no válido");
    if (at !== undefined && !count(at)) throw new HttpError(400, "at no válido");
    const where = at !== undefined ? [`--at=${at}${bar ? `:${bar}` : ""}`] : [];
    const how = [...(mode ? [`--mode=${mode}`] : []), ...(transition ? [`--transition=${transition}`] : [])];
    let args: string[];
    if (action === "music/audio") {
      if (typeof id !== "string" || !id.trim() || at === undefined) throw new HttpError(400, "id o at no válidos");
      args = ["add", ...where, ...how, ...guard, "--", slug, id];
    } else if (action === "music/audio/set") {
      if (!count(n) || (!where.length && !how.length)) throw new HttpError(400, "n o cambios no válidos");
      args = ["set", ...where, ...how, ...guard, "--", slug, String(n)];
    } else if (action === "music/audio/rm") {
      if (!count(n)) throw new HttpError(400, "n no válido");
      args = ["rm", ...guard, "--", slug, String(n)];
    } else return empty(res, 405);
    let gone: AudioItem | null = null;
    const view = await serial(slug, async () => {
      boardOpen(slug); // in turn: an approval just before it closed the storyboard
      if (action === "music/audio/rm") gone = ((await musicView(slug)).audio?.items ?? []).find((x: AudioItem) => x.n === n) ?? null;
      await applied(slug, () => tmText(["audio", ...args]));
      return musicView(slug);
    });
    readBoard(slug, true).then((b) => emit(slug, b), () => {});
    const items: AudioItem[] = view.audio?.items ?? [];
    const item = action === "music/audio" ? items.at(-1) : action === "music/audio/set" ? items.find((x) => x.n === n) : gone;
    tell(slug, audioSaid(action, item ?? null), "music-audio", "music");
    return json(res, 200, view);
  };

  /** The step the user reopened is this one (read from project.json): its approval is its «Listo». */
  const isOpen = (slug: string, step: string) => factsOrNull(slug)?.reopened === step;

  /**
   * «Volver a abrir»: tm reopens the step (nothing is deleted; the later steps that depend on it lose their approval and
   * are left to review), never while a render runs; Claude hears it in one sentence.
   */
  const reopenStep = async (slug: string, step: string) => {
    const out = await serial(slug, async () => {
      if (rendering(slug)) throw new HttpError(409, RENDERING_REOPEN);
      return applied(slug, () => tmCall<{ step: string; review?: string[] }>(["reopen", slug, step, "--json"]));
    });
    tell(slug, reopenSaid(step, out.review ?? []), "reopen", step);
  };

  /**
   * «Listo»: the reopened step approved again through tm's own approval (`tm approve`), which closes it, moves out the
   * shots whose material left the selection and says what changed since it opened. As each step's approval does: the
   * material's frees what no longer goes in, the draft's renders the final. Claude hears what changed and goes over the
   * steps left to review; `edits`, the storyboard changes the page still holds, go ahead of it.
   */
  const listo = async (slug: string, edits?: string[]) => {
    const out = await serial(slug, async () => {
      const f = factsOrNull(slug);
      const step = f?.reopened;
      if (!f || !step) throw new HttpError(409, "No hay ningún paso abierto de nuevo.");
      if (step === "listen" && listening.get(slug)?.running) throw new HttpError(409, "Aún estoy escuchando.");
      if (step === "draft" && f.renders.draft && !draftReviewed(readState(slug).feed, f.renders.draft)) throw new HttpError(409, REVIEWING);
      const r = await applied(slug, () => tmCall<{ listo: Listo | null }>(["approve", slug, step, "--json"]));
      if (step === "draft") {
        await launchFinal(slug).catch((e: unknown) => {
          process.stderr.write(`render final ${slug}: ${e instanceof Error ? e.message : String(e)}\n`);
        });
      }
      return r.listo ?? { step, review: [], changes: {} };
    });
    if (out.step === "material") {
      readBoard(slug, true).then((b) => emit(slug, b), () => {}); // shots may have gone to «Fuera»
      await collections.freeMaterial(slug);
    }
    // the nudge held while the step was open: «Listo» left the montaje on Qué escuchar with nothing proposed
    const f = factsOrNull(slug);
    const text = listoSaid(out) + (f?.step === "listen" && !f.listen ? ` Sigue ${listenNext(slug)}` : "");
    tell(slug, edits?.length ? `${editsBlock(slug, edits)}\n\n${text}` : text, "listo", out.step);
    return out;
  };

  /** POST reopen {step} and reopen/done («Listo»): the summary afterwards, for the page that asked. */
  const reopenRoute = async (req: IncomingMessage, res: ServerResponse, slug: string, action: string) => {
    const body = await readBody(req);
    if (action === "reopen") {
      const step = str(body.step);
      if (!step) throw new HttpError(400, "step no válido");
      if (!REOPEN_LABELS[step]) {
        if (["nuevo", "final", "done"].includes(step)) throw new HttpError(409, "Ese paso no se puede volver a abrir.");
        throw new HttpError(400, "step no válido");
      }
      await reopenStep(slug, step);
    } else await listo(slug, editsOf(body.edits, false));
    return json(res, 200, { summary: await status(slug) });
  };

  const stepRoute = async (req: IncomingMessage, res: ServerResponse, slug: string, action: string) => {
    if (req.method === "GET") {
      if (action === "musts") return json(res, 200, await mustsView(slug));
      if (action === "listen") return json(res, 200, listenView(await tmCall(["listen", slug, "--json"]), slug));
      if (action === "music") return json(res, 200, await musicView(slug));
      if (action === "guion") return json(res, 200, await guionView(slug));
      if (action === "style") return json(res, 200, await styleView(slug));
      if (action === "draft") return json(res, 200, await draftView(slug));
      if (action === "final") return json(res, 200, await finalView(slug));
      return empty(res, 405);
    }
    if (req.method !== "POST" || ["musts", "listen", "music", "guion", "draft", "final"].includes(action)) return empty(res, 405);
    if (sessions.stopping) throw new HttpError(503, "Montajes se está cerrando.");
    if (action.startsWith("final/")) return finalRoute(res, slug, action); // by the render, not the step
    if (action === "reopen" || action === "reopen/done") return reopenRoute(req, res, slug, action);
    // musts/… → must; guion/…, board/ok, style, style/… and draft/… → their own step
    const own = action.startsWith("musts/") ? "must" : action.split("/")[0];
    // other audios sit on the storyboard's shots: open while the storyboard is (Música itself closed long before)
    if (action.startsWith("music/audio")) boardOpen(slug);
    else if (own === "draft") draftOpen(slug);
    else atStep(slug, own);
    const body = await readBody(req);

    if (action === "draft/comment") {
      // a comment at an instant of a version (or none): saved, nothing to Claude until the user asks for the changes
      const { version, t } = body;
      if (!count(version)) throw new HttpError(400, "version no válida");
      if (t !== undefined && t !== null && !(typeof t === "number" && Number.isFinite(t) && t >= 0)) throw new HttpError(400, "t no válido");
      const text = oneLine(str(body.text) ?? "", COMMENT_MAX);
      if (!text) throw new HttpError(400, "text no válido");
      const at = typeof t === "number" ? ["--t", String(t)] : [];
      await serial(slug, async () => {
        draftOpen(slug); // in turn: an approval just before it closed the draft
        await applied(slug, () => tmText(["comment", slug, "add", "--version", String(version), ...at, "--", text]));
      });
      return json(res, 200, await draftView(slug));
    }
    if (action === "draft/changes") {
      if (body.text !== undefined && body.text !== null && typeof body.text !== "string") throw new HttpError(400, "text no válido");
      const text = oneLine(str(body.text) ?? "", COMMENT_MAX);
      await serial(slug, async () => {
        draftOpen(slug);
        // the next version on its way: what he asks now would land on a version Claude is replacing
        if (renderOnDisk(slug, "draft")?.st.state === "running") throw new HttpError(409, RENDERING_NEXT);
        const view = await draftRaw(slug);
        const n = view.current;
        if (!n) throw new HttpError(409, "Todavía no hay ningún borrador.");
        // his unsent comments (on this version, or left on an older one), and his text as one more, without an instant
        const unsent: Pick<DraftComment, "id" | "version" | "t" | "text">[] = (view.comments ?? []).filter((c) => c.by === "albert" && c.version <= n && !c.sent);
        if (text) {
          const out = (await applied(slug, () => tmText(["comment", slug, "add", "--version", String(n), "--", text]))).trim();
          if (!/^\d+$/.test(out)) throw new Error(`tm comment add no ha dado el id del comentario: «${out}»`);
          unsent.push({ id: Number(out), version: n, t: null, text });
        }
        if (!unsent.length && view.waiting) {
          // nothing new while Claude owes the next version: his last request again, from the comments tm saved
          const sent = sentWith(view.comments, n);
          if (sent.length) return tell(slug, draftChanges(slug, n, sent), "draft-changes", "draft");
        }
        if (!unsent.length) throw new HttpError(400, "No hay ningún comentario que mandar.");
        await applied(slug, () => tmText(["comment", slug, "sent", ...unsent.map((c) => String(c.id))]));
        tell(slug, draftChanges(slug, n, unsent), "draft-changes", "draft");
      });
      return json(res, 200, await draftView(slug));
    }
    // the reopened step's own approval is its «Listo» (one path: what changed goes to Claude, not the first time's words)
    if (action === "draft/ok" && isOpen(slug, "draft")) {
      await listo(slug);
      settle(slug, str(body.ask_id));
      return json(res, 200, await draftView(slug));
    }
    if (action === "draft/ok") {
      const n = await serial(slug, async () => {
        draftOpen(slug); // in turn: a double tap approves (and tells Claude) once
        const f = factsOrNull(slug);
        // Claude reviews each version (and says ready) before the user can approve it
        if (f?.renders.draft && !draftReviewed(readState(slug).feed, f.renders.draft)) throw new HttpError(409, REVIEWING);
        const n = f?.renders.versions ?? 0; // before the approval: the version the user saw
        await tmText(["approve", slug, "draft"]);
        // approved: a launch that fails is no reason to undo it (Final offers «Renderizar el final»)
        await launchFinal(slug).catch((e: unknown) => {
          process.stderr.write(`render final ${slug}: ${e instanceof Error ? e.message : String(e)}\n`);
        });
        return n;
      });
      settle(slug, str(body.ask_id));
      tell(slug, draftOk(n), "draft-ok", "draft");
      return json(res, 200, await draftView(slug));
    }

    if (action === "guion/ok" || action === "board/ok" || action === "style/ok") {
      // the storyboard changes the page still holds go ahead of the approval, in the same message (as in send); at
      // Estilo the storyboard is approved, so none go
      const edits = own === "style" ? undefined : editsOf(body.edits, false);
      if (isOpen(slug, own)) {
        await listo(slug, edits);
        settle(slug, str(body.ask_id));
        if (own === "guion") return json(res, 200, await guionView(slug));
        if (own === "style") return json(res, 200, await styleView(slug));
        return json(res, 200, { summary: await status(slug) });
      }
      const text = await serial(slug, async () => {
        atStep(slug, own); // in turn: a double tap approves (and tells Claude) once
        // the theme's title, as tm has it, before it is approved
        const title = own === "style" ? styleTitle(await tmCall<StyleView>(["style", slug, "--json"])) : "";
        await tmText(["approve", slug, own]);
        return own === "guion" ? GUION_OK : own === "board" ? BOARD_OK : styleOk(slug, title);
      });
      settle(slug, str(body.ask_id));
      tell(slug, edits ? `${editsBlock(slug, edits)}\n\n${text}` : text, `${own}-ok`, own);
      // approved and told: what the page shows next (a failed read doesn't undo either)
      if (own === "guion") return json(res, 200, await guionView(slug));
      if (own === "style") return json(res, 200, await styleView(slug));
      return json(res, 200, { summary: await status(slug) });
    }
    if (action === "guion/comment") {
      const text = oneLine(str(body.text) ?? "", COMMENT_MAX);
      if (!text) throw new HttpError(400, "text no válido");
      await serial(slug, async () => {
        atStep(slug, own); // in turn: an approval just before it closed the script
        // in Conversación, and what the page goes by for «Se lo he pedido a Claude» (`commentWaiting`)
        addFeed(slug, { kind: "albert", text, step: "guion" });
        tell(slug, guionComment(text), "guion-comment", "guion");
      });
      return empty(res);
    }
    if (action === "style") {
      // a theme: tm rebuilds the timeline with it; the new board for the page that asked and for every page, as a
      // length or a move does (nothing to Claude: his next `tm edit` keeps it once approved)
      if (typeof body.name !== "string" || !body.name.trim()) throw new HttpError(400, "name no válido");
      const name = body.name;
      const out = await serial(slug, async () => {
        atStep(slug, own);
        const out = await applied(slug, () => tmCall<{ said: string; board: Board }>(["style", slug, "--json", "--", name]));
        return { said: out.said, board: emit(slug, forWeb(out.board)) };
      });
      return json(res, 200, out);
    }

    if (action === "musts/ok" && isOpen(slug, "must")) {
      await listo(slug);
      return json(res, 200, await mustsView(slug));
    }
    if (action === "musts/ok") {
      const view = await serial(slug, async () => {
        atStep(slug, own); // in turn: a double tap confirms (and tells Claude) once
        await tmText(["must", slug, "--ok"]);
        return mustsView(slug);
      });
      const missing = (view.items as { text: string; found?: boolean }[]).filter((m) => m.found === false).map((m) => oneLine(m.text, SAY_MAX));
      tell(slug, `${who()} confirma los imprescindibles.${missing.length ? ` Faltan por encontrar: ${quoted(missing)}.` : ""}`, "musts-ok", "must");
      return json(res, 200, view);
    }
    if (action === "musts/add") {
      const text = oneLine(str(body.text) ?? "", MUST_MAX); // tm cuts at 200 too
      if (!text) throw new HttpError(400, "text no válido");
      const view = await serial(slug, async () => {
        atStep(slug, own);
        await tmText(["must", slug, `--add=${text}`]);
        return mustsView(slug);
      });
      tell(
        slug,
        `${who()} añade un imprescindible: «${text}». Búscalo en el material, relee la lista con \`tm must ${slug} --json\` y guárdala entera con \`tm must ${slug} archivo --searched\`.`,
        "musts-add",
        "must",
      );
      return json(res, 200, view);
    }

    if (action === "musts/remove" || action === "musts/reject") {
      // n: the must's place in the list, from 0, as tm's reading gives it; text: what the page shows there, so tm refuses
      // if Claude saved another list meanwhile and row n is another must
      const { n, text } = body;
      if (!(typeof n === "number" && Number.isInteger(n) && n >= 0)) throw new HttpError(400, "n no válido");
      if (typeof text !== "string" || !text) throw new HttpError(400, "text no válido");
      if (body.hint !== undefined && body.hint !== null && typeof body.hint !== "string") throw new HttpError(400, "hint no válido");
      const hint = oneLine(str(body.hint) ?? "", MUST_MAX);
      const remove = action === "musts/remove";
      const at = [String(n), `--expect=${text}`];
      const left = await serial(slug, async () => {
        atStep(slug, own);
        const out = await tmText(["must", slug, ...(remove ? ["--remove", ...at] : ["--reject", ...at, ...(hint ? [`--hint=${hint}`] : [])])]);
        return /quedan 0$/.test(out.trim()) ? 0 : null;
      });
      // told before the read: tm has already changed, so a failed read must not leave Claude unaware.
      // A removal says nothing (Claude rereads before saving; tm refuses a save that brings it back), unless none are
      // left: tm's step skips to Qué escuchar and nobody else would tell him.
      // with Imprescindibles (or Material) reopened, tm's step stays there and Qué escuchar keeps what it had: nothing to
      // go on to until «Listo»
      const open = isOpen(slug, "must") || isOpen(slug, "material");
      if (remove && left === 0 && !open) tell(slug, `${who()} ha quitado todos los imprescindibles. Sigue ${listenNext(slug)}`, "musts-remove", "must");
      if (!remove) {
        tell(
          slug,
          `${who()} dice que lo que encontraste para «${oneLine(text, SAY_MAX)}» no es. ${hint ? `Su pista: «${hint}».` : "Búscalo otra vez."} Relee la lista con \`tm must ${slug} --json\` (en \`rejected\`, los que ya descartó: ninguno de esos) y guárdala entera con \`tm must ${slug} archivo --searched\`.`,
          "musts-reject",
          "must",
        );
      }
      return json(res, 200, await mustsView(slug));
    }

    if (action === "listen/go") {
      const { uuids } = body;
      if (!Array.isArray(uuids) || !uuids.length || !uuids.every((u) => typeof u === "string" && UUID.test(u))) {
        throw new HttpError(400, "uuids no válidos");
      }
      if (listening.get(slug)?.running) throw new HttpError(409, "Ya estoy escuchando.");
      const before = listening.get(slug);
      listening.set(slug, { done: 0, total: uuids.length, failed: [], running: true }); // held while the proposal is read
      try {
        const proposal = await tmCall<{ items?: { uuid: string; why?: string }[] }>(["listen", slug, "--json"]);
        const known = new Map((proposal.items ?? []).map((it) => [it.uuid, it.why ?? ""]));
        const wanted = [...new Set(uuids as string[])];
        if (!wanted.every((u) => known.has(u))) throw new HttpError(400, "uuids que no se propusieron");
        if (sessions.stopping) throw new HttpError(503, "Montajes se está cerrando.");
        startListening(slug, wanted.map((uuid) => ({ uuid, why: known.get(uuid) ?? "" })));
      } catch (e) {
        if (before) listening.set(slug, before);
        else listening.delete(slug);
        throw e;
      }
      return json(res, 202, { total: listening.get(slug)!.total });
    }
    if (action === "listen/sound") {
      if (typeof body.uuid !== "string" || !UUID.test(body.uuid) || typeof body.use !== "boolean") throw new HttpError(400, "uuid o use no válidos");
      const raw = await serial(slug, () => {
        atStep(slug, own);
        return tmCall<Record<string, any>>(["listen", slug, body.use ? "--sound" : "--mute", body.uuid, "--json"]);
      });
      return json(res, 200, listenView(raw, slug));
    }
    if (action === "listen/ok" || action === "listen/skip") {
      if (listening.get(slug)?.running) throw new HttpError(409, "Aún estoy escuchando.");
      if (isOpen(slug, "listen")) {
        await listo(slug);
        return json(res, 200, listenView(await tmCall(["listen", slug, "--json"]), slug));
      }
      const raw = await serial(slug, () => {
        atStep(slug, own);
        return tmCall<Record<string, any>>(["listen", slug, "--ok", "--json"]);
      });
      if (action === "listen/skip") {
        // «Seguir» with nothing proposed to listen to, or «No escuchar ninguno»
        const nothing = raw.proposed === true && !(raw.items ?? []).length;
        tell(slug, nothing ? who() + " sigue: no hay nada que escuchar." : who() + " prefiere no escuchar ningún vídeo.", "listen-skip", "listen");
      } else {
        const heard = ((raw.items ?? []) as { why?: string; use_sound?: boolean }[]).filter((it) => it.use_sound).map((it) => oneLine(it.why ?? "", SAY_MAX));
        tell(slug, `${who()} da por buena la escucha: ${heard.length ? `se oye ${quoted(heard)}` : "no se oye ninguno"}.`, "listen-ok", "listen");
      }
      return json(res, 200, listenView(raw, slug));
    }

    if (action === "music/choose") {
      if (typeof body.id !== "string" || !body.id.trim()) throw new HttpError(400, "id no válido");
      const id = body.id;
      const view = await serial(slug, async () => {
        atStep(slug, own);
        await tmText(["music", "choose", slug, "--", id]);
        return musicView(slug);
      });
      const title = (view.items as { id: string; title: string }[]).find((m) => m.id === id)?.title ?? id;
      // reopened, the song is one of the user's changes: Claude redoes nothing until «Listo» (it tells him what
      // changed)
      const wait = isOpen(slug, "music") ? " Música está abierta de nuevo: no rehagas nada hasta que pulse «Listo»." : "";
      tell(slug, `${who()} elige «${oneLine(title, SAY_MAX)}».${wait}`, "music-choose", "music");
      return json(res, 200, view);
    }
    if (action.startsWith("music/audio")) return audioRoute(res, slug, action, body);
    // music/more: the button waits, across reloads, until Claude adds a song (`songAsked`: how many there were)
    const text = oneLine(str(body.text) ?? "", SAY_MAX);
    const songs = await tmCall<{ items?: unknown }>(["music", "list", slug, "--json"]).then((v) => v.items, () => undefined);
    if (Array.isArray(songs)) updateState(slug, (s) => void (s.songAsked = songs.length));
    tell(slug, text ? `${who()} quiere otra canción: «${text}».` : who() + " quiere ver otra canción.", "music-more", "music");
    return empty(res);
  };

  const route = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    let pathname: string;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      throw new HttpError(400, "ruta no válida");
    }
    const { method } = req;
    if (!sameOrigin(req)) return empty(res, 403);
    if (method === "GET" && pathname === "/health") {
      return void res.writeHead(200, { "content-type": "text/plain" }).end("ok");
    }
    if (method === "GET" && pathname === "/" && url.searchParams.has("t")) {
      if (!tokenMatches(url.searchParams.get("t") ?? "", token)) return empty(res, 403);
      res.writeHead(302, {
        // it lasts (400 days, the longest Chrome keeps one): the installed app keeps it, and the token is the same
        // at every start (main.ts)
        "set-cookie": `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=34560000`,
        location: "/",
      });
      return void res.end();
    }
    if (method === "GET" && INSTALL_FILES[pathname]) {
      return void pipeline(
        createReadStream(join(PUBLIC, pathname.slice(1))),
        res.writeHead(200, { "content-type": INSTALL_FILES[pathname], "cache-control": "no-cache" }),
      ).catch(() => {});
    }
    if (!authorized(req, pathname, token)) {
      if (method === "GET" && pathname === "/" && String(req.headers.accept ?? "").includes("text/html")) {
        return void res.writeHead(403, { "content-type": "text/html; charset=utf-8" }).end(NO_COOKIE_PAGE);
      }
      return empty(res, 403);
    }
    // the page the service worker keeps for when the server is down: how to start it, with this repo's path
    if (method === "GET" && pathname === "/offline.html") {
      const page = readFileSync(join(PUBLIC, "offline.html"), "utf8")
        .replace("{{LOGO}}", readFileSync(join(PUBLIC, "logo.svg"), "utf8"))
        .replace("{{COMMAND}}", escapeHtml(startCommand()));
      return void res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" }).end(page);
    }

    if (method === "GET" && pathname === "/api/events") return hub.attachWeb(res);
    if (method === "GET" && pathname === "/media") return serveMedia(req, res, url.searchParams.get("p"));
    if (await collections.route(req, res, method ?? "", pathname)) return;
    if (await transfer.route(req, res, method ?? "", pathname, url)) return;
    if (method === "GET" && pathname === "/api/montajes") {
      const list = await tmJson<{ slug: string; title?: string | null }[]>(["list", "--json"]);
      const started = drafts().map(({ slug, at: _, ...d }) => ({ slug, draft: true, ...d, step: "nuevo" }));
      return json(
        res,
        200,
        [...started, ...list].map((m) => {
          if ("draft" in m) return m;
          let pending = 0;
          let extra = {};
          try {
            if (SLUG.test(m.slug)) {
              const state = readState(m.slug);
              pending = state.pending.length;
              // its name (tm's title; the user's words for one without it), and whether they pressed «Empezar»
              // and why it stopped, when Claude never brought the material in (the project made, empty)
              const { draft, started } = state;
              extra = { ...(draft && !("title" in m && m.title) ? { title: draft.text } : {}), ...(started ? { started } : {}), ...(draft?.notice ? { notice: draft.notice } : {}) };
            }
          } catch {
            // unreadable app.json: shown as nothing pending
          }
          return { ...m, pending, ...extra };
        }),
      );
    }
    if (method === "POST" && pathname === "/api/montajes") {
      if (sessions.stopping) throw new HttpError(503, "Montajes se está cerrando.");
      const text = oneLine(str((await readBody(req)).text) ?? "", TEXT_MAX);
      if (!text) throw new HttpError(400, "text no válido");
      const slug = freeSlug(text);
      updateState(slug, (s) => void (s.draft = { text, at: new Date().toISOString() }));
      openSession(slug); // sends the start message
      return json(res, 200, { slug });
    }
    if (method === "DELETE") {
      const d = pathname.match(/^\/api\/montajes\/([^/]+)$/);
      if (!d) return empty(res, 405);
      const slug = slugOf(d[1]);
      const refused = () => new HttpError(409, "Solo se pueden descartar los montajes que se quedaron sin material.");
      let f: Facts | null;
      try {
        f = facts(slug);
      } catch {
        throw refused(); // can't tell what is in it: kept
      }
      const state = readState(slug);
      if (!state.draft) throw f ? refused() : new HttpError(404, `el montaje ${slug} no existe`);
      if (state.started || f?.assets) throw refused();
      await sessions.stop(slug); // its Claude may still be writing in the folder
      unwatch(slug);
      hub.dropQueued(slug, {}); // a new montaje with the same words gets this slug: none of these are for it
      rmSync(projectDir(slug), { recursive: true, force: true });
      hub.broadcast({ type: "removed", slug });
      return empty(res);
    }
    if (method === "POST" && pathname === "/api/quit") return quit(res);

    const steps = url.pathname.match(
      /^\/api\/montajes\/([^/]+)\/(musts|musts\/ok|musts\/add|musts\/remove|musts\/reject|listen|listen\/go|listen\/sound|listen\/ok|listen\/skip|music|music\/choose|music\/more|music\/audio|music\/audio\/set|music\/audio\/rm|guion|guion\/ok|guion\/comment|board\/ok|style|style\/ok|draft|draft\/comment|draft\/changes|draft\/ok|final|final\/render|final\/photos|final\/finder|reopen|reopen\/done)$/,
    );
    if (steps) {
      const slug = mustExist(slugOf(decodeURIComponent(steps[1])));
      return stepRoute(req, res, slug, steps[2]);
    }

    const n = url.pathname.match(/^\/api\/montajes\/([^/]+)\/(source|set|start|pantry|pantry\/ok|pantry\/fill)$/);
    if (n) {
      const slug = mustExist(slugOf(decodeURIComponent(n[1])));
      const action = n[2];
      if (action === "pantry" && method === "GET") {
        const shown = pantryView(url.searchParams.get("day"), url.searchParams.get("limit"), url.searchParams.get("only"));
        return json(res, 200, pantryForWeb(await tmCall(["pantry", slug, "--json", ...shown])));
      }
      if (method !== "POST") return empty(res, 405);
      if (action !== "source" && action !== "set" && action !== "pantry" && sessions.stopping) throw new HttpError(503, "Montajes se está cerrando.");
      const body = await readBody(req);
      if (action === "source") {
        const { from, to } = body;
        if (typeof from !== "string" || typeof to !== "string" || !DAY.test(from) || !DAY.test(to)) {
          throw new HttpError(400, "from o to no válidos");
        }
        return json(
          res,
          200,
          await serial(slug, async () => {
            const said = (await tmText(["source", slug, "--from", from, "--to", to], { timeoutMs: 600_000 })).trim();
            return { said, summary: await status(slug) };
          }),
        );
      }
      if (action === "set") {
        // «Hazlo de 40 s» or the Tráiler/Resumen switch: only the kind and length, nothing to Claude (the pantry's
        // numbers follow them)
        const { seconds, kind } = body;
        if (seconds !== undefined && (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0 || seconds > 36_000)) {
          throw new HttpError(400, "seconds no válido");
        }
        if (kind !== undefined && kind !== "trailer" && kind !== "summary") throw new HttpError(400, "kind no válido");
        if (seconds === undefined && kind === undefined) throw new HttpError(400, "kind o seconds no válidos");
        const args = [...(kind ? ["--kind", kind as string] : []), ...(seconds !== undefined ? ["--seconds", String(seconds)] : [])];
        return json(
          res,
          200,
          await serial(slug, async () => {
            notApproved(slug);
            const said = (await tmText(["set", slug, ...args])).trim();
            return { said, summary: await status(slug) };
          }),
        );
      }
      if (action === "start") {
        const { kind, seconds } = body;
        if (kind !== "trailer" && kind !== "summary" && kind !== "other") throw new HttpError(400, "kind no válido");
        if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0 || seconds > 36_000) {
          throw new HttpError(400, "seconds no válido");
        }
        if (body.musts !== undefined && !(Array.isArray(body.musts) && body.musts.every((x) => typeof x === "string"))) {
          throw new HttpError(400, "musts no válidos");
        }
        // the video's shape: chosen here, with the kind, and fixed from then on (`tm set` refuses it later)
        const format = body.format ?? "horizontal";
        if (format !== "horizontal" && format !== "vertical") throw new HttpError(400, "format no válido");
        const musts = ((body.musts ?? []) as string[])
          .flatMap((x) => x.split("\n"))
          .map((x) => oneLine(x, MUST_MAX))
          .filter(Boolean)
          .slice(0, MUSTS_MAX);
        // a second «Empezar» (another tab, a double tap) would tell Claude to start the material again
        // (or an older montaje, whose material is settled or which has a script)
        const already = () => {
          if (readState(slug).started || approved(slug)) throw new HttpError(409, "Ya has empezado este montaje.");
        };
        already();
        // tm knows two kinds, and Claude reads the kind as the montaje's style: «Otra duración» is a trailer under
        // two minutes, a summary from there on. Claude hears what tm saved, so a rebuilt message says the same.
        const saved = kind === "other" ? (seconds < 120 ? "trailer" : "summary") : kind;
        // checked again in turn, and recorded before the turn ends: two starts at once can't both pass
        const started = await serial(slug, async () => {
          already();
          await tmText(["set", slug, "--kind", saved, "--seconds", String(seconds), ...(body.format !== undefined ? ["--format", format] : [])]);
          const file = join(projectDir(slug), "musts.json");
          writeFileSync(file, JSON.stringify(musts.map((text) => ({ text }))));
          try {
            await tmText(["must", slug, file]).catch((e: unknown) => {
              const why = (e instanceof Error ? e.message : String(e)).replace(/\.$/, "");
              throw new HttpError(409, `Guardé el tipo y la duración, pero no los imprescindibles: ${why}. Vuelve a pulsar Empezar.`);
            });
          } finally {
            rmSync(file, { force: true });
          }
          // the pages show Material from now on
          return updateState(slug, (s) => void (s.started ??= new Date().toISOString())).started;
        });
        hub.broadcast({ type: "started", slug, started });
        // queued before the wake: a launch now replaces it with the same message rebuilt from tm, never a second one
        hub.toSession(slug, beginText(lengthWhat(saved, seconds, format), musts, readState(slug).draft?.in), { kind: "start", step: "material" });
        wake(slug);
        return empty(res);
      }
      if (action === "pantry") {
        const orders = PANTRY_ORDERS.filter((k) => body[k] !== undefined);
        const [order, ...more] = orders;
        const list = order && body[order];
        if (!order || more.length || !Array.isArray(list) || !list.length || !list.every((u) => typeof u === "string" && /^[\w][\w.-]*$/.test(u))) {
          throw new HttpError(400, "una orden (add, remove, sure o unsure) con una lista de uuids");
        }
        return json(res, 200, await changePantry(slug, [`--${order}`, ...list], pantryView(body.day, body.limit, body.only)));
      }
      if (action === "pantry/ok" && isOpen(slug, "material")) {
        await listo(slug); // «Usar esta selección» with Material reopened is its «Listo»
        return json(res, 200, pantryForWeb(await tmCall(["pantry", slug, "--json", ...pantryView(body.day, body.limit, body.only)])));
      }
      if (action === "pantry/ok") {
        // the page's own view (its day and limit), not every thumbnail of the trip
        const view = await changePantry(slug, ["--ok"], pantryView(body.day, body.limit, body.only));
        await collections.freeMaterial(slug); // before Claude hears of it: he never works on files about to go
        // without musts, tm skips Imprescindibles (half-written: the musts are the step that usually follows)
        const next = factsOrNull(slug)?.step;
        wake(slug, false);
        hub.toSession(
          slug,
          `${who()} da por buena la despensa: ${view.count} elementos (${view.sure} sí o sí) para ${view.fit} planos. Mírala con \`tm pantry ${slug} --json\` y sigue ${next === "listen" ? listenNext(slug) : mustsNext(slug)}`,
          { kind: "pantry-ok", step: "material" },
        );
        return json(res, 200, view);
      }
      // pantry/fill: Claude completes it (the target comes from tm's own fit)
      notApproved(slug);
      const { fit, count } = await tmCall<{ fit: unknown; count: unknown }>(["pantry", slug, "--json"]);
      if (typeof fit !== "number" || !Number.isFinite(fit)) throw new HttpError(400, "No sé cuánto material hace falta todavía.");
      // the button waits, across reloads, until Claude changes the count
      if (typeof count === "number") updateState(slug, (s) => void (s.fillAsked = count));
      wake(slug);
      hub.toSession(
        slug,
        `Completa la despensa con lo mejor del resto hasta unos ${Math.round(3 * fit)} elementos, sin quitar nada de lo que ${who()} ha dejado, y avísame con \`ready\` en el paso \`material\`.`,
        { kind: "pantry-fill", step: "material" },
      );
      return empty(res);
    }

    const b = url.pathname.match(
      /^\/api\/montajes\/([^/]+)\/(board|board\/bars|board\/move|board\/remove|board\/replace|board\/add|board\/undo-room|board\/window|board\/sound|board\/slow|board\/unmust|board\/group|board\/ungroup|board\/fit|preview|edits)$/,
    );
    if (b) {
      const slug = mustExist(slugOf(decodeURIComponent(b[1])));
      const action = b[2];
      if (action === "board" || action === "preview") {
        if (method !== "GET") return empty(res, 405);
        if (action === "board") return json(res, 200, await openBoard(slug));
        return json(res, 200, previewForWeb(await tmCall(["props", slug, "--preview", "--json"])));
      }
      if (method !== "POST") return empty(res, 405);
      if (action === "edits" && sessions.stopping) throw new HttpError(503, "Montajes se está cerrando.");
      const body = await readBody(req);
      if (action === "board/bars") {
        // bars: 0.5 Muy corto, 1 Corto, 2 Normal, 3 Largo; or exact: «Otro», a whole number of bars (1–64); or intro:
        // «Hasta que entra el ritmo» (shot 1; tm keeps it as that choice)
        // or end: «Hasta el final de la canción» (the last shot)
        const { n, bars, exact, intro, end } = body;
        if (end !== undefined) {
          if (!count(n) || end !== true || bars !== undefined || exact !== undefined || intro !== undefined) {
            throw new HttpError(400, "n o end no válidos");
          }
          return json(res, 200, await changeShot(slug, [String(n), "--to-end"], expectOf(body)));
        }
        if (intro !== undefined) {
          if (!count(n) || intro !== true || bars !== undefined || exact !== undefined) throw new HttpError(400, "n o intro no válidos");
          return json(res, 200, await changeShot(slug, [String(n), "--intro"], expectOf(body)));
        }
        if (exact !== undefined) {
          if (!count(n) || bars !== undefined || !Number.isInteger(exact) || exact < 1 || exact > 64) {
            throw new HttpError(400, "n o exact no válidos");
          }
          return json(res, 200, await changeShot(slug, [String(n), "--bars-exact", String(exact)], expectOf(body)));
        }
        if (!count(n) || ![0.25, 0.5, 1, 2, 3].includes(bars)) throw new HttpError(400, "n o bars no válidos");
        return json(res, 200, await changeShot(slug, [String(n), "--bars", String(bars)], expectOf(body)));
      }
      if (action === "board/move") {
        const part = body.part;
        if (!count(body.from) || !count(body.to) || (part !== undefined && typeof part !== "string")) {
          throw new HttpError(400, "from, to o part no válidos");
        }
        // `--part=…` in one argument: a title that starts with «-» is not read as an option
        const args = [String(body.from), "--to", String(body.to), ...(part !== undefined ? [`--part=${part}`] : [])];
        return json(res, 200, await changeShot(slug, args, expectOf(body)));
      }
      // «Fuera del montaje»: a shot out, swapped for an item of the pantry, or an item in (`--opt=value`: never an option)
      if (action === "board/remove") {
        if (!count(body.n)) throw new HttpError(400, "n no válido");
        return json(res, 200, await changeShot(slug, [String(body.n), "--remove"], expectOf(body)));
      }
      if (action === "board/replace") {
        if (!count(body.n) || !uuidKey(body.uuid)) throw new HttpError(400, "n o uuid no válidos");
        return json(res, 200, await changeShot(slug, [String(body.n), `--replace=${body.uuid}`], expectOf(body)));
      }
      if (action === "board/add") {
        const { uuid, part, to } = body;
        if (!uuidKey(uuid) || (part !== undefined && typeof part !== "string") || (to !== undefined && !count(to))) {
          throw new HttpError(400, "uuid, part o to no válidos");
        }
        const args = [`--add=${uuid}`, ...(part !== undefined ? [`--part=${part}`] : []), ...(to !== undefined ? ["--to", String(to)] : [])];
        return json(res, 200, await changeShot(slug, args, expectOf(body)));
      }
      // «Deshacer» of an add, a longer shot or an ungroup that made room: undone, and the others get their lengths back
      if (action === "board/undo-room") return json(res, 200, await changeShot(slug, ["--undo-room"]));
      // a video's window slides along its clip: same length and speed, from `start`
      if (action === "board/window") {
        const { n, start } = body;
        if (!count(n) || typeof start !== "number" || !Number.isFinite(start) || start < 0) {
          throw new HttpError(400, "n o start no válidos");
        }
        return json(res, 200, await changeShot(slug, [String(n), `--window-start=${start}`], expectOf(body)));
      }
      // a slow-motion clip (100 fps or more) slow, at the montage's fps over its own, or at normal speed
      if (action === "board/slow") {
        const { n, on } = body;
        if (!count(n) || typeof on !== "boolean") throw new HttpError(400, "n u on no válidos");
        return json(res, 200, await changeShot(slug, [String(n), "--slow", on ? "on" : "off", ...sideOf(body)], expectOf(body)));
      }
      // the shot's ★ off: its musts leave the list (as «Quitar» in Imprescindibles), and it can go out or be swapped
      if (action === "board/unmust") {
        if (!count(body.n)) throw new HttpError(400, "n no válido");
        return json(res, 200, await changeShot(slug, [String(body.n), "--unmust"], expectOf(body)));
      }
      // a video's own sound, on (back to its level) or off
      if (action === "board/sound") {
        const { n, on } = body;
        if (!count(n) || typeof on !== "boolean") throw new HttpError(400, "n u on no válidos");
        return json(res, 200, await changeShot(slug, [String(n), "--sound", on ? "on" : "off", ...sideOf(body)], expectOf(body)));
      }
      // two single photos side by side in one shot, with the one on `side` (expect: «a+b», the two the page sees)
      if (action === "board/group") {
        const { n, side } = body;
        if (!count(n) || (side !== "left" && side !== "right")) throw new HttpError(400, "n o side no válidos");
        return json(res, 200, await changeShot(slug, [String(n), "--group", side], expectOf(body)));
      }
      // a shot of two photos, back to two shots
      if (action === "board/ungroup") {
        if (!count(body.n)) throw new HttpError(400, "n no válido");
        return json(res, 200, await changeShot(slug, [String(body.n), "--ungroup"], expectOf(body)));
      }
      // «Que dure lo que la canción»: the target to the whole song (or back, with undo)
      if (action === "board/fit") {
        if (body.undo !== undefined && typeof body.undo !== "boolean") throw new HttpError(400, "undo no válido");
        return json(res, 200, await changeFit(slug, body.undo === true));
      }
      // edits: the page's batch of storyboard changes, as one message; with `ask`, Claude reviews them before
      // touching anything
      const lines = editsOf(body.lines, true)!;
      boardOpen(slug); // once the user approved the storyboard, it is Claude's: no changes of theirs to report
      wake(slug);
      hub.toSession(slug, editsBlock(slug, lines, body.ask === true), { kind: "edited", step: "board" });
      return empty(res);
    }

    const m = url.pathname.match(/^\/api\/montajes\/([^/]+)(?:\/(open|send|stop|permission|screen))?$/);
    if (m) {
      const slug = slugOf(decodeURIComponent(m[1]));
      const action = m[2];
      if (method === "GET" && !action) {
        // a draft has no project to summarize yet
        const summary = known(slug) && !existsSync(join(projectDir(slug), "project.json")) ? null : await status(slug).catch((e: Error) => {
          throw /no existe/.test(e.message) ? new HttpError(404, e.message) : e;
        });
        const app = readState(slug);
        // `title`: its name, tm's (Claude's or the user's), else the words the user started it with (older montajes
        // have none)
        const title = (summary as { title?: string | null } | null)?.title || app.draft?.text;
        return json(res, 200, { summary, ...(title ? { title } : {}), app, session: sessions.info(slug), perms: hub.perms(slug) });
      }
      if (action === "screen") {
        if (method !== "GET") return empty(res, 405);
        known(slug);
        const snapshot = sessions.screen(slug);
        if (!snapshot) throw new HttpError(404, "Claude no está en marcha.");
        return json(res, 200, snapshot);
      }
      if (method !== "POST" || !action) return empty(res, 405);
      known(slug);
      // a launch now would outlive the shutdown; a message would be written to the feed and never reach Claude
      if (sessions.stopping && (action === "open" || action === "send")) throw new HttpError(503, "Montajes se está cerrando.");
      const body = await readBody(req);
      if (action === "open") {
        // tm's reading of a render the file says is running goes first: Borrador's message waits for it
        const project = existsSync(join(projectDir(slug), "project.json"));
        if (project) void checkRenders(slug);
        openSession(slug);
        if (project) void prepareBoard(slug); // a draft has no board to read
        return empty(res);
      }
      if (action === "send") {
        const kind = str(body.kind);
        const text = str(body.text);
        if (!kind || !SEND_KINDS.includes(kind) || text === undefined) throw new HttpError(400, "kind o text no válidos");
        // the storyboard changes the page still holds go ahead of their words, in the same message (one turn)
        // (none once the user approved the storyboard: it is Claude's; their words still go)
        const edits = boardApproved(slug) ? undefined : editsOf(body.edits, false);
        const askId = str(body.ask_id);
        const step = str(body.step);
        addFeed(slug, { kind: "albert", text });
        settle(slug, askId);
        wake(slug);
        const content = edits ? `${editsBlock(slug, edits)}\n\n${text}` : text;
        hub.toSession(slug, content, { kind, ...(step ? { step } : {}), ...(askId ? { ask_id: askId } : {}) });
        return empty(res);
      }
      if (action === "stop") {
        // only when it goes out now: queued (no bridge, or Claude still starting), it would stop the session as
        // soon as it opens
        if (hub.deliverable(slug)) hub.toSession(slug, STOP_TEXT, { kind: "stop" });
        sessions.interrupt(slug);
        return empty(res);
      }
      const requestId = str(body.request_id);
      if (!requestId || (body.behavior !== "allow" && body.behavior !== "deny")) {
        throw new HttpError(400, "request_id o behavior no válidos");
      }
      if (!hub.answerPerm(slug, requestId, body.behavior)) {
        throw new HttpError(409, "no hay sesión conectada o esa petición ya no está pendiente");
      }
      return empty(res);
    }

    if (method === "GET" && pathname === "/bridge/stream") {
      return hub.attachBridge(slugOf(url.searchParams.get("slug")), res);
    }
    if (method === "POST" && pathname === "/bridge/tool") {
      const body = await readBody(req);
      const slug = known(slugOf(body.slug));
      const args = typeof body.args === "object" && body.args !== null ? body.args : {};
      const text = bridgeTool(slug, String(body.name), args);
      collections.noted(slug, String(body.name), args);
      return json(res, 200, { text });
    }
    if (method === "POST" && pathname === "/bridge/permission-request") {
      const body = await readBody(req);
      const slug = slugOf(body.slug);
      const requestId = str(body.request_id);
      if (!requestId) throw new HttpError(400, "request_id no válido");
      hub.addPerm(slug, {
        request_id: requestId,
        tool_name: String(body.tool_name ?? ""),
        description: String(body.description ?? ""),
        input_preview: String(body.input_preview ?? ""),
      });
      return empty(res);
    }

    if (method === "GET" && !/^\/(api|bridge|media)(\/|$)/.test(pathname)) return serveStatic(res, pathname);
    return empty(res, 404);
  };

  const server = http.createServer((req, res) => {
    route(req, res).catch((e: unknown) => {
      if (res.headersSent) return void res.destroy();
      const status = e instanceof HttpError ? e.status : 500;
      const detail = e instanceof HttpError && e.detail ? { detail: e.detail } : {};
      json(res, status, { error: e instanceof Error ? e.message : String(e), ...detail });
    });
  });
  server.on("close", () => {
    for (const slug of [...watchers.keys()]) unwatch(slug);
    hub.closeAll();
  });
  return { server, hub, shutdown: () => shutdown() };
}
