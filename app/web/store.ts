// All the web's logic: server events and local actions in, view state out. Components only render it.
import type { Perm, SessionInfo } from "../server/hub.ts";
import type { Ask, Draft, FeedItem } from "../server/state.ts";
import type { Board } from "./board.ts";
import type { Material, Verdict } from "./pantry.ts";
import type { RenderStatus, ReopenPlan } from "./steps.ts";

export type { Ask, Draft, FeedItem, Perm, SessionInfo };

/** The video's shape: 16:9 or 9:16 (Instagram stories). */
export type Format = "horizontal" | "vertical";

/** `tm status --json` (tm/summary.py). */
export type Summary = {
  slug: string;
  /** Its name (`tm title`: Claude's, or the user's rename); null for a montaje without one (its draft's words stand in). */
  title?: string | null;
  kind: string;
  target_seconds: number;
  /** The video's shape, chosen with «Empezar» (optional: a tm from before vertical montages doesn't say it). */
  format?: Format;
  step: string;
  photos: number;
  videos: number;
  music: string | null;
  shots: number;
  duration: number | null;
  renders: { quality: string | null; path: string | null; at: string | null }[];
  cover: string | null;
  /** Other pictures for when another montaje of the same trip already shows the cover (tm/summary.py `_covers`). */
  covers?: string[];
  updated: string | null;
  /** The user confirmed the must-haves / the listening (optional: a tm from before milestone 4 doesn't say it). */
  musts_ok?: boolean;
  listen_ok?: boolean;
  /** The material and its tasks (optional: a tm from before milestone 3 doesn't say it). */
  material?: Material;
  /** 0: a montaje from before Guion, Storyboard and Estilo had approvals (optional: a tm from before milestone 5). */
  flow?: number;
  /** When the user approved each of those steps (ISO; tm saves it). */
  approved?: { guion?: string; board?: string; style?: string; draft?: string };
  /**
   * «Volver a abrir» (tm/reopen.py; optional: a tm from before doesn't say it): how far the montaje got (`step` is the
   * reopened step while one is open), the step open, the ones left to review and, with none open, what reopening each
   * step it can would do.
   */
  reached?: string;
  reopened?: string | null;
  review?: string[];
  reopen?: ReopenPlan;
};

/** A montaje the user asked for whose project Claude has not created yet; `in`: its collection («Otro montaje»). */
export type DraftRow = { slug: string; draft: true; text: string; at: string; step: "nuevo"; notice?: string; in?: string };

/**
 * A montaje's row: its name (what the user wrote, if they started it from the app), when they pressed «Empezar», and
 * why its Claude stopped when it brought no material in (the project made, empty). From the collections' list, also
 * what its folder takes (without the shared material) and when Claude reviewed what was learned.
 */
export type SummaryRow = Summary & { title?: string | null; started?: string; notice?: string; bytes?: number; folder?: string; repaso?: string };

/** A collection on Inicio (tm collections): its folder and size, and which montajes are in it (their rows are in `list`). */
export type CollectionMeta = { id: string; title: string; legacy: boolean; folder: string; cover: string | null; bytes: number; slugs: string[] };

/** GET /api/collections: tm's collections with their montajes' rows, and the drafts that are in none yet. */
export type CollectionsData = {
  collections: (Omit<CollectionMeta, "slugs"> & { montajes: Row[] })[];
  drafts: Row[];
};

/**
 * GET /api/sessions: one per Claude session that exists, awake (`starting`, `ready`) or asleep (`off`, `dead`: a
 * conversation saved, no process). `ready`: the last ready the user hasn't answered; `status`: Claude's last status.
 */
export type SessionRow = {
  slug: string;
  state: SessionInfo["state"];
  busy: boolean;
  pending: number;
  ready: { id: string; step: string | null } | null;
  status: string | null;
  title?: string;
  project: boolean;
};

/** A row of GET /api/montajes: a summary, a draft, or the error of a montaje tm can't read. */
export type Row = (SummaryRow | DraftRow | { slug: string; error: string }) & { pending: number };

export const isDraft = (r: Row): r is DraftRow & { pending: number } => "draft" in r && r.draft === true;

/** GET /api/montajes/:slug. A draft has no summary yet. */
export type Detail = {
  summary: Summary | null;
  app: { session: string | null; pending: Ask[]; feed: FeedItem[]; draft?: Draft; started?: string; fillAsked?: number; songAsked?: number; freed?: number };
  session: SessionInfo;
  perms: Perm[];
};

/** The light `pantry` event: the page re-reads its own days. `n` grows with each one. */
export type PantryNews = { count: number; sure: number; verdict: Verdict; ok: boolean; n: number };

/** The `listen` event: how the listening goes; the page re-reads what was heard. `n` grows with each one. */
export type ListenNews = { done: number; total: number; running: boolean; n: number };

/** A `render` event: the status file of the draft's or the final's render as it changed. `n` grows with each one. */
export type RenderNews = RenderStatus & { n: number };

export type MontajeView = {
  /** Null while it is a draft: Claude is still looking for the material. */
  summary: Summary | null;
  /** What the user wrote to start it (and why its Claude stopped, if it did). */
  draft?: Draft;
  /** When the user pressed «Empezar». */
  started?: string;
  /** How many were in the pantry when the user asked Claude to complete it. */
  fillAsked?: number;
  /** How many songs there were when the user asked Claude for another. */
  songAsked?: number;
  /** What `tm free` removed once the user approved the material (bytes). */
  freed?: number;
  pantry?: PantryNews;
  listening?: ListenNews;
  session: SessionInfo;
  pending: Ask[];
  perms: Perm[];
  feed: FeedItem[];
  /** The user sent something while Claude was busy: it will see it when it finishes. */
  queued: boolean;
  /**
   * The `ready` item the user just approved or asked changes on: no buttons under it while their message comes back.
   */
  answered?: string;
  /** The storyboard as the server last sent it (GET, a change's answer or a `board` event). */
  board?: Board;
};

/** A montaje's draft and final renders as the last `render` events told them. */
export type MontajeRenders = { draft?: RenderNews; final?: RenderNews };

export type ViewState = {
  list: Row[] | null;
  montajes: Record<string, MontajeView>;
  /**
   * Every montaje's renders by slug, kept apart from the montaje's own reading: the event the server sends when it
   * opens can come before that reading, and the top bar and Inicio need them without the montaje on screen.
   */
  renders: Record<string, MontajeRenders>;
  /** Inicio's collections (the montajes' rows are `list`). */
  collections: CollectionMeta[] | null;
  /** Claude's sessions, for Inicio's group of Clawds. */
  sessions: SessionRow[] | null;
  /** Bumped by every event that changes the sessions or the collections: Inicio reads them again. */
  ticks: { sessions: number; collections: number };
  /** The app has shut down (Salir here or in another tab, or a signal): this tab is over. */
  quit?: boolean;
  /** It was Salir (here or in another window): the window closes if the browser lets it (nav.ts). */
  closing?: boolean;
  /** The server refuses this tab's token: it restarted, with a new one, since the tab was opened. */
  stale?: boolean;
};

export type ServerEvent =
  | { type: "state"; slug: string; session: SessionInfo }
  | { type: "feed"; slug: string; item: FeedItem }
  | { type: "ask"; slug: string; ask: Ask }
  | { type: "ask-done"; slug: string; ask_id: string }
  | { type: "perm"; slug: string; perm: Perm }
  | { type: "perm-done"; slug: string; request_id: string }
  | { type: "summary"; slug: string; summary: Summary }
  | { type: "board"; slug: string; board: Board }
  | { type: "draft"; slug: string; draft: Draft }
  | { type: "started"; slug: string; started: string }
  | { type: "removed"; slug: string }
  | { type: "pantry"; slug: string; count: number; sure: number; verdict: Verdict; ok: boolean }
  | { type: "listen"; slug: string; done: number; total: number; running: boolean }
  | ({ type: "render"; slug: string; quality: "draft" | "final" } & RenderStatus)
  | { type: "freed"; slug: string; bytes: number }
  | { type: "collections" }
  | { type: "quit"; close?: boolean };

export type SendKind = "answer" | "approve" | "changes" | "message";

export type LocalAction =
  | { type: "stale"; stale: boolean }
  | { type: "list"; rows: Row[] }
  | { type: "collections-list"; data: CollectionsData }
  | { type: "sessions"; rows: SessionRow[] }
  | { type: "loaded"; slug: string; detail: Detail }
  | { type: "sent"; slug: string; kind: SendKind; ask_id?: string };

export type Action = ServerEvent | LocalAction;

export const initialState: ViewState = { list: null, montajes: {}, renders: {}, collections: null, sessions: null, ticks: { sessions: 0, collections: 0 } };

/** Events after which Claude's sessions on Inicio may have changed. */
const SESSION_NEWS = new Set(["state", "feed", "ask", "ask-done", "removed", "summary"]);

const addOnce = <T>(list: T[], item: T, key: (x: T) => string): T[] =>
  list.some((x) => key(x) === key(item)) ? list : [...list, item];

const updateRow = (list: Row[] | null, slug: string, fn: (r: Row) => Row): Row[] | null =>
  list && list.map((r) => (r.slug === slug ? fn(r) : r));

export function reduce(state: ViewState, ev: Action): ViewState {
  const next = reduceOne(state, ev);
  if (ev.type === "collections") return { ...next, ticks: { ...next.ticks, collections: next.ticks.collections + 1 } };
  return SESSION_NEWS.has(ev.type) ? { ...next, ticks: { ...next.ticks, sessions: next.ticks.sessions + 1 } } : next;
}

function reduceOne(state: ViewState, ev: Action): ViewState {
  if (ev.type === "quit") return { ...state, quit: true, closing: state.closing || ev.close === true };
  if (ev.type === "stale") return !!state.stale === ev.stale ? state : { ...state, stale: ev.stale };
  if (ev.type === "list") return { ...state, list: ev.rows };
  if (ev.type === "collections") return state;
  if (ev.type === "sessions") return { ...state, sessions: ev.rows };
  if (ev.type === "collections-list") {
    const { collections, drafts } = ev.data;
    return {
      ...state,
      list: [...drafts, ...collections.flatMap((c) => c.montajes)],
      collections: collections.map(({ montajes, ...c }) => ({ ...c, slugs: montajes.map((m) => m.slug) })),
    };
  }
  if (ev.type === "loaded") {
    const { summary, app, session, perms } = ev.detail;
    const { board } = state.montajes[ev.slug] ?? {};
    const view = {
      summary,
      session,
      pending: app.pending,
      perms,
      feed: app.feed,
      queued: false,
      ...(app.draft ? { draft: app.draft } : {}),
      ...(app.started ? { started: app.started } : {}),
      ...(app.fillAsked !== undefined ? { fillAsked: app.fillAsked } : {}),
      ...(app.songAsked !== undefined ? { songAsked: app.songAsked } : {}),
      ...(app.freed !== undefined ? { freed: app.freed } : {}),
      ...(board ? { board } : {}),
    };
    return { ...state, montajes: { ...state.montajes, [ev.slug]: view } };
  }
  if (ev.type === "removed") {
    const { [ev.slug]: _, ...montajes } = state.montajes;
    const { [ev.slug]: __, ...renders } = state.renders;
    return { ...state, list: state.list && state.list.filter((r) => r.slug !== ev.slug), montajes, renders };
  }

  // kept for every montaje: the screens tell a newer event from their own read by its count
  if (ev.type === "render") {
    const { type: _, slug: __, quality, ...st } = ev;
    const mine = state.renders[ev.slug] ?? {};
    return { ...state, renders: { ...state.renders, [ev.slug]: { ...mine, [quality]: { ...st, n: (mine[quality]?.n ?? 0) + 1 } } } };
  }

  const m = state.montajes[ev.slug];
  const isPending = (id: string) => !!m?.pending.some((a) => a.id === id);

  // the home list follows asks, answers and summaries of every montaje; repeats don't count twice
  let list = state.list;
  if (ev.type === "ask" && !isPending(ev.ask.id)) list = updateRow(list, ev.slug, (r) => ({ ...r, pending: r.pending + 1 }));
  if ((ev.type === "sent" || ev.type === "ask-done") && ev.ask_id && isPending(ev.ask_id)) {
    list = updateRow(list, ev.slug, (r) => ({ ...r, pending: Math.max(0, r.pending - 1) }));
  }
  // a draft's row becomes the montaje's once Claude creates it, named with what the user wrote
  if (ev.type === "summary") {
    list = updateRow(list, ev.slug, (r) => {
      // tm's name for it wins; without one, what the row had (the user's words)
      const title = ev.summary.title || (isDraft(r) ? r.text : "title" in r ? r.title : undefined);
      const started = "started" in r ? r.started : undefined;
      const notice = "notice" in r ? r.notice : undefined;
      // what the collections' list said of it (its size, the repaso) stays until the list is read again
      const kept = isDraft(r) || "error" in r ? {} : { ...(r.bytes !== undefined ? { bytes: r.bytes } : {}), ...(r.folder ? { folder: r.folder } : {}), ...(r.repaso ? { repaso: r.repaso } : {}) };
      return { ...ev.summary, pending: r.pending, ...(title ? { title } : {}), ...(started ? { started } : {}), ...(notice ? { notice } : {}), ...kept };
    });
  }
  if (ev.type === "started") list = updateRow(list, ev.slug, (r) => (isDraft(r) || "error" in r ? r : { ...r, started: ev.started }));
  if (ev.type === "draft") {
    list = updateRow(list, ev.slug, (r) => {
      if (isDraft(r)) return { ...r, ...ev.draft, ...(ev.draft.notice ? {} : { notice: undefined }) };
      if ("error" in r) return r;
      // a project made but left empty: its row says why too
      const { notice: _, ...rest } = r;
      return ev.draft.notice ? { ...rest, notice: ev.draft.notice } : rest;
    });
  }

  if (!m) return list === state.list ? state : { ...state, list };
  const next = ((): MontajeView => {
    switch (ev.type) {
      case "state":
        return { ...m, session: ev.session, queued: m.queued && ev.session.busy };
      case "feed":
        return { ...m, feed: addOnce(m.feed, ev.item, (f) => f.id) };
      case "ask":
        return { ...m, pending: addOnce(m.pending, ev.ask, (a) => a.id) };
      case "ask-done":
        return { ...m, pending: m.pending.filter((a) => a.id !== ev.ask_id) };
      case "perm":
        return { ...m, perms: addOnce(m.perms, ev.perm, (p) => p.request_id) };
      case "perm-done":
        return { ...m, perms: m.perms.filter((p) => p.request_id !== ev.request_id) };
      case "summary":
        return { ...m, summary: ev.summary };
      case "board":
        // one read before the board shown (the server's `seq`) arrived late: it would flash the old state back
        if (ev.board.seq != null && m.board?.seq != null && ev.board.seq < m.board.seq) return m;
        return { ...m, board: ev.board };
      case "draft":
        return { ...m, draft: ev.draft };
      case "started":
        return { ...m, started: ev.started };
      case "pantry":
        return { ...m, pantry: { count: ev.count, sure: ev.sure, verdict: ev.verdict, ok: ev.ok, n: (m.pantry?.n ?? 0) + 1 } };
      case "listen":
        return { ...m, listening: { done: ev.done, total: ev.total, running: ev.running, n: (m.listening?.n ?? 0) + 1 } };
      case "freed":
        return { ...m, freed: ev.bytes };
      case "sent":
        return {
          ...m,
          pending: ev.ask_id ? m.pending.filter((a) => a.id !== ev.ask_id) : m.pending,
          queued: m.session.busy,
          ...(ev.kind === "approve" || ev.kind === "changes" ? { answered: approvable(m.feed) } : {}),
        };
    }
  })();
  return { ...state, list, montajes: { ...state.montajes, [ev.slug]: next } };
}

export type StatusLine = { text: string; error?: string; tail?: string; retry: boolean };

/** The line at the top of the montaje: what Claude is doing, or why it isn't there (and what its screen last showed). */
export function statusLine(m: MontajeView): StatusLine {
  const { state, error, tail } = m.session;
  if (state === "starting") return { text: "Arrancando Claude…", retry: false };
  if (state === "dead") {
    return { text: "Claude no está en marcha", ...(error ? { error } : {}), ...(tail ? { tail } : {}), retry: true };
  }
  if (state === "off") return { text: "Claude no está en marcha", retry: true };
  const last = m.feed.findLast((f) => f.kind === "status");
  return { text: last?.text ?? "Claude está listo", retry: false };
}

export type ClawdState = "news" | "seen" | "off" | "starting";

export type ClawdSays = {
  /** Id of the newest status item (none while there is none, or when the session isn't running). */
  id?: string;
  text: string;
  at?: string;
  /** The status message before the newest one. */
  previous?: { text: string; at: string };
  state: ClawdState;
  retry: boolean;
};

/** What Clawd tells the user: the newest status message (and the one before), or why Claude isn't there. `news` = not seen yet. */
export function clawdSays(m: MontajeView, seenId?: string | null): ClawdSays {
  const line = statusLine(m);
  if (m.session.state === "starting") return { text: line.text, state: "starting", retry: false };
  if (m.session.state === "dead" || m.session.state === "off") return { text: line.text, state: "off", retry: true };
  const statuses = m.feed.filter((f) => f.kind === "status");
  const last = statuses.at(-1);
  if (!last) return { text: line.text, state: "seen", retry: false };
  const before = statuses.at(-2);
  return {
    id: last.id,
    text: last.text,
    at: last.at,
    ...(before ? { previous: { text: before.text, at: before.at } } : {}),
    state: last.id === seenId ? "seen" : "news",
    retry: false,
  };
}

const seenKey = (slug: string) => `tm-seen:${slug}`;

/** The id of the last Claude message the user has seen in this montaje (localStorage may be missing or blocked). */
export function readSeen(slug: string, storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage): string | null {
  try {
    return storage?.getItem(seenKey(slug)) ?? null;
  } catch {
    return null;
  }
}

export function writeSeen(slug: string, id: string, storage: Pick<Storage, "setItem"> | undefined = globalThis.localStorage): void {
  try {
    storage?.setItem(seenKey(slug), id);
  } catch {
    // private mode or full: it only means the next visit sees the message as new
  }
}

/** «hace 20 s», «hace 5 min», or the clock time («15:00») once it is over an hour old. */
export function ago(at: string, now: number = Date.now()): string {
  const t = Date.parse(at);
  if (Number.isNaN(t)) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return `hace ${s} s`;
  if (s < 3600) return `hace ${Math.floor(s / 60)} min`;
  return new Date(t).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
}

/** Claude is working on something: show «Claude está pensando…» at the end of the thread. */
export const isThinking = (m: Pick<MontajeView, "session">): boolean => m.session.state === "ready" && m.session.busy;

export const STEPS = [
  "Nuevo montaje",
  "Material",
  "Imprescindibles",
  "Qué escuchar",
  "Música",
  "Guion",
  "Storyboard",
  "Estilo",
  "Borrador",
  "Final",
] as const;

/** Engine step (`summary.step`) → app step. */
const ENGINE_STEP: Record<string, (typeof STEPS)[number]> = {
  nuevo: "Nuevo montaje",
  material: "Material",
  must: "Imprescindibles",
  listen: "Qué escuchar",
  music: "Música",
  guion: "Guion",
  board: "Storyboard",
  style: "Estilo",
  draft: "Borrador",
  final: "Final",
  done: "Final",
};

/** `review`: «a revisar», after the user reopened a step before it (only there when true). */
export type RailStep = { label: string; done: boolean; now: boolean; review?: boolean };

/**
 * The rail at `step`. With a step reopened, `reached` is how far the montaje got: the steps passed before it keep their
 * tick, the reopened one is the current one, and the ones in `review` are marked «a revisar» instead of done.
 */
export function rail(step: string, at: { reached?: string | null; review?: string[] } = {}): RailStep[] {
  const index = (s: string) => STEPS.indexOf(ENGINE_STEP[s] ?? "Nuevo montaje");
  const current = index(step);
  const far = at.reached ? Math.max(current, index(at.reached)) : current;
  const review = new Set((at.review ?? []).map((s) => ENGINE_STEP[s]));
  return STEPS.map((label, i) => ({
    label,
    done: !review.has(label) && (i < current || step === "done" || at.reached === "done" || (i < far && i !== current)),
    now: i === current,
    ...(review.has(label) ? { review: true } : {}),
  }));
}

/** The montaje is at this app step or past it (a montaje from before these steps has passed them all). */
export function reached(step: string, label: (typeof STEPS)[number]): boolean {
  const now = step === "done" ? STEPS.length - 1 : STEPS.indexOf(ENGINE_STEP[step] ?? "Nuevo montaje");
  return STEPS.indexOf(label) <= now;
}

export const stepLabel = (step: string): string => (step === "done" ? "terminado" : (ENGINE_STEP[step] ?? step));

/** The bridge's `done` tool arrives as a `ready` item «hecho» with no path (server/http.ts): a closed step, nothing to look at. */
export const isStepClosed = (f: FeedItem): boolean => f.kind === "ready" && f.text === "hecho" && !f.path;

/**
 * Id of the last `ready` item, while the user hasn't written anything after it: it gets «Aprobar» / «Pedir cambios».
 * None once Claude has closed the step.
 */
export function approvable(feed: FeedItem[]): string | undefined {
  for (let i = feed.length - 1; i >= 0; i--) {
    if (feed[i].kind === "albert" || isStepClosed(feed[i])) return undefined;
    if (feed[i].kind === "ready") return feed[i].id;
  }
  return undefined;
}

/**
 * Steps whose `ready` the user answers on their own screen: «Empezar» (nuevo), «Usar esta selección» (material),
 * «Confirmar» (must), «Seguir» or «No escuchar ninguno» (listen), «Elegir esta canción» (music).
 */
const OWN_ANSWER = new Set(["nuevo", "material", "must", "listen", "music"]);
/**
 * And, on a montaje of these steps (`flow` 2), «Aprobar el guion» (guion), «Aprobar el storyboard» (board),
 * «Renderizar el borrador» (style) and «Aprobar borrador» (draft). A montaje from before approves them with the generic
 * «Aprobar», as it always did.
 */
const OWN_APPROVAL = new Set(["guion", "board", "style", "draft"]);

/**
 * The `ready` item that gets «Aprobar» / «Pedir cambios» on this montaje's screen, if any. Not one of a step with its
 * own answer: an «Aprobado» would skip what that answer saves (`started`, `tm pantry --ok`, `tm approve`…).
 */
export function approvalFor(m: Pick<MontajeView, "feed" | "answered"> & { summary?: Pick<Summary, "flow"> | null }): string | undefined {
  const id = approvable(m.feed);
  if (id === m.answered) return undefined;
  const step = m.feed.find((f) => f.id === id)?.step;
  if (!step) return id;
  if (OWN_ANSWER.has(step)) return undefined;
  return OWN_APPROVAL.has(step) && (m.summary?.flow ?? 0) >= 2 ? undefined : id;
}

/**
 * The last `ready`, while it waits for the user (amber): until they answer it, or for a step with its own screen, until
 * what that screen saves is there.
 */
export function waitingFor(m: Pick<MontajeView, "feed" | "answered" | "started" | "summary">): string | undefined {
  const id = approvable(m.feed);
  if (!id || id === m.answered) return undefined;
  const step = m.feed.find((f) => f.id === id)?.step;
  if (step === "nuevo" && m.started) return undefined;
  if (step === "material" && m.summary?.material?.ok) return undefined;
  if (step === "must" && m.summary?.musts_ok) return undefined;
  if (step === "listen" && m.summary?.listen_ok) return undefined;
  if (step === "music" && m.summary?.music) return undefined;
  if ((step === "guion" || step === "board" || step === "style" || step === "draft") && m.summary?.approved?.[step]) return undefined;
  return id;
}

/**
 * A montaje's name: its title (Claude's, or the user's rename), else what the user wrote to start it, else its slug
 * made readable («marruecos-resumen» → «Marruecos resumen»).
 */
export function nameOf(slug: string, title?: string | null): string {
  if (title?.trim()) return title.trim();
  const words = slug.replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const KINDS: Record<string, string> = { trailer: "Tráiler", summary: "Resumen" };

/** «Tráiler de 60 s», «Resumen de 3 min», «Tráiler de 3 min 20 s»: from two minutes up, in minutes. */
export function kindLabel(kind?: string, target?: number): string {
  if (!kind || typeof target !== "number" || !Number.isFinite(target)) return "";
  const seconds = Math.round(target);
  const [min, sec] = [Math.floor(seconds / 60), seconds % 60];
  const length = seconds < 120 ? `${seconds} s` : sec ? `${min} min ${sec} s` : `${min} min`;
  return `${KINDS[kind] ?? kind} de ${length}`;
}

export const mediaUrl = (path: string): string => `/media?p=${encodeURIComponent(path)}`;

/** Which edges of a scrolling box hide content beyond them (drives the soft fade at the thread's top and bottom). */
export const scrollEdges = (
  el: { scrollTop: number; scrollHeight: number; clientHeight: number },
  slack = 2,
): { top: boolean; bottom: boolean } => ({
  top: el.scrollTop > slack,
  bottom: el.scrollHeight - el.scrollTop - el.clientHeight > slack,
});
