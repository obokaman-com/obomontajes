import { started } from "./panel.ts";
import { activeRender } from "./steps.ts";
import {
  type CollectionMeta,
  type RenderNews,
  type Row,
  type SessionRow,
  type SummaryRow,
  STEPS,
  isDraft,
  kindLabel,
  nameOf,
  stepLabel,
  waitingFor,
} from "./store.ts";

/** `wait`: the user has something to answer; `busy`: Claude is at it; `ok`: finished. */
export type Tone = "" | "wait" | "busy" | "ok";
export type Card = {
  slug: string;
  name: string;
  /** «Tráiler de 60 s», or nothing for a montaje still being looked for. */
  kind: string;
  cover: string | null;
  state: { text: string; tone: Tone };
  /** Claude stopped before bringing the material in: the card offers to discard it. */
  stopped: boolean;
  broken: boolean;
};

const isSummary = (r: Row): r is SummaryRow & { pending: number } => !("error" in r) && !isDraft(r);
const asks = (n: number) => (n === 1 ? "Claude te ha dejado una pregunta" : `Claude te ha dejado ${n} preguntas`);
const noticeOf = (r: Row) => (isDraft(r) || isSummary(r) ? r.notice : undefined);

type Renders = Record<string, { draft?: RenderNews; final?: RenderNews } | undefined>;

function stateOf(r: Row, renders: Renders): Card["state"] {
  const notice = noticeOf(r);
  if (notice) return { text: notice, tone: "wait" };
  const going = activeRender(renders[r.slug]);
  if (going && !isDraft(r) && !("error" in r) && r.pending === 0) {
    return { text: going.quality === "draft" ? "Renderizando el borrador" : "Renderizando el final", tone: "busy" };
  }
  // «Otro montaje»: the material is there already
  if (isDraft(r)) return { text: r.in ? "Claude está preparando el montaje…" : "Claude está buscando el material…", tone: "busy" };
  if ("error" in r) return { text: `No se puede leer este montaje: ${r.error}`, tone: "" };
  if (r.pending > 0) return { text: asks(r.pending), tone: "wait" };
  if (r.step === "done") return { text: "Terminado", tone: "ok" };
  // the engine says Material as soon as the photos are in; the page waits for «Empezar»
  if (!started(r.step, r.started)) return { text: "Sin empezar", tone: "" };
  const label = stepLabel(r.step);
  const n = STEPS.indexOf(label as (typeof STEPS)[number]);
  return { text: n < 0 ? label : `Paso ${n + 1} de ${STEPS.length}: ${label}`, tone: "" };
}

/**
 * Inicio is one grid: what waits for the user (or for Claude to bring the material) first, the rest in the list's own
 * order. Each card says where its montaje is in words, and montajes of the same trip show different pictures when
 * they have them.
 */
export function cards(rows: Row[], renders: Renders = {}): Card[] {
  const waits = (r: Row) => ["wait", "busy"].includes(stateOf(r, renders).tone);
  const ordered = [...rows.filter(waits), ...rows.filter((r) => !waits(r))];
  const used = new Set<string>();
  return ordered.map((r) => {
    const s = isSummary(r) ? r : null;
    const options = s ? (s.covers?.length ? s.covers : s.cover ? [s.cover] : []) : [];
    const cover = options.find((p) => !used.has(p)) ?? options[0] ?? null;
    if (cover) used.add(cover);
    return {
      slug: r.slug,
      name: isDraft(r) ? r.text : s ? nameOf(r.slug, s.title) : r.slug,
      kind: s ? kindLabel(s.kind, s.target_seconds) : "",
      cover,
      state: stateOf(r, renders),
      stopped: !!noticeOf(r),
      broken: "error" in r,
    };
  });
}

/** «9,2 GB», «240 MB», «12 KB»: decimal units and a comma, as the Finder writes them. */
export function bytesText(n: number): string {
  const [unit, size] = n >= 1e9 ? (["GB", 1e9] as const) : n >= 1e6 ? (["MB", 1e6] as const) : (["KB", 1e3] as const);
  return `${(n / size).toLocaleString("es-ES", { maximumFractionDigits: unit === "GB" ? 1 : 0, useGrouping: false })} ${unit}`;
}

/** The second step of a delete: what goes, and what stays. */
export const deleteText = (name: string, bytes: number) => `Se borra todo lo de ${name}: ${bytesText(bytes)}. Lo que guardaste en Fotos se queda.`;

/**
 * A montaje inside a collection card: its card, its own size (its folder, without the shared material), and whether
 * its delete offers the repaso first (finished, and never reviewed).
 */
export type MontajeLine = Card & { bytes: number | null; repaso: boolean; draft: boolean };

/**
 * A card of Inicio: a collection (tm collections) with its montajes, or (`own`) a montaje in no collection yet: a new
 * one still being looked for, or one the list hasn't caught. `single`: one montaje, named after it, like before.
 */
export type CollectionCard = {
  id: string;
  title: string;
  cover: string | null;
  bytes: number;
  legacy: boolean;
  single: boolean;
  own: boolean;
  montajes: MontajeLine[];
};

const lineOf = (c: Card, r: Row): MontajeLine => {
  const s = isSummary(r) ? r : null;
  return { ...c, bytes: s?.bytes ?? null, repaso: !!s && s.step === "done" && !s.repaso, draft: isDraft(r) };
};

/**
 * Inicio's cards: each collection with its montajes in `cards()`'s order (what waits first), the collections with
 * something waiting first. Montajes the collections don't list get a card of their own, where `cards()` puts them.
 */
export function collectionCards(collections: CollectionMeta[], rows: Row[], renders: Renders = {}): CollectionCard[] {
  const bySlug = new Map(rows.map((r) => [r.slug, r]));
  const home = new Map<string, CollectionMeta>();
  for (const c of collections) for (const slug of c.slugs) home.set(slug, c);
  const out: CollectionCard[] = [];
  const made = new Map<string, CollectionCard>();
  for (const card of cards(rows, renders)) {
    const line = lineOf(card, bySlug.get(card.slug)!);
    const c = home.get(card.slug);
    if (!c) {
      out.push({ id: card.slug, title: card.name, cover: card.cover, bytes: line.bytes ?? 0, legacy: false, single: true, own: true, montajes: [line] });
      continue;
    }
    const had = made.get(c.id);
    if (had) {
      had.montajes.push(line);
      had.single = false;
      continue;
    }
    const fresh = { id: c.id, title: c.title, cover: c.cover, bytes: c.bytes, legacy: c.legacy, single: true, own: false, montajes: [line] };
    made.set(c.id, fresh);
    out.push(fresh);
  }
  // one montaje: named after it and with its own picture, like the card it was before collections
  return out.map((c) => (c.single && !c.own ? { ...c, title: c.montajes[0].name, cover: c.montajes[0].cover ?? c.cover } : c));
}

/**
 * What a «Borrar» takes: a montaje (`m`) or, without it, the whole collection. tm counts only the montajes with a
 * project, so the last real one takes the collection with it, its material and the «Otro montaje» in progress: its
 * delete is the collection's, with the collection's size, and says so (`also`).
 */
export type Removal = { name: string; bytes: number; collection: boolean; repaso: boolean; also: string | null };
export function removalOf(card: CollectionCard, m?: MontajeLine): Removal {
  const drafts = card.montajes.filter((x) => x.draft).length;
  const also =
    drafts === 0 ? null : drafts === 1 ? "También se va el montaje nuevo que Claude está preparando." : `También se van los ${drafts} montajes nuevos que Claude está preparando.`;
  if (m && card.montajes.filter((x) => !x.draft).length > 1) return { name: m.name, bytes: m.bytes ?? 0, collection: false, repaso: m.repaso, also: null };
  return { name: card.title, bytes: card.bytes, collection: true, repaso: !!m?.repaso, also };
}

/**
 * An entry of a «…» menu on Inicio. Every action of a card lives there, one way only (Apple HIG, «Menus» and «Context
 * menus»: text only, the same in every menu; the destructive one red, last and asked again).
 */
export type MenuItem = { id: "rename" | "other" | "export" | "finder" | "delete"; label: string; danger?: boolean };

const RENAME: MenuItem = { id: "rename", label: "Renombrar" };
const OTHER: MenuItem = { id: "other", label: "Nuevo montaje con este material…" };
const EXPORT: MenuItem = { id: "export", label: "Exportar para otro Mac" };
const FINDER: MenuItem = { id: "finder", label: "Mostrar en el Finder" };

/**
 * A card's «…». One montaje: its own actions and its collection's, in one menu. Several: the collection's (each montaje
 * has its own, `rowMenu`). A new montaje Claude is still looking for, or one no collection lists yet: none. One that
 * can't be read can't be renamed or exported either.
 */
export function cardMenu(card: CollectionCard): MenuItem[] {
  if (card.own) return [];
  const other = card.legacy ? [] : [OTHER];
  const single = card.single ? card.montajes[0] : null;
  if (single && !single.draft && !single.broken) return [RENAME, ...other, EXPORT, FINDER, { id: "delete", label: "Borrar…", danger: true }];
  return [...other, FINDER, { id: "delete", label: single ? "Borrar…" : `Borrar los ${card.montajes.length} montajes…`, danger: true }];
}

/** A montaje's «…» inside a card with several; one Claude is still making has none, one that can't be read only delete. */
export function rowMenu(m: MontajeLine): MenuItem[] {
  const del: MenuItem = { id: "delete", label: "Borrar…", danger: true };
  return m.draft ? [] : m.broken ? [del] : [RENAME, EXPORT, del];
}

/** The line under a title: «Resumen de 3 min · 6 GB», «2 montajes · 13,9 GB»; with `m`, that montaje's own. */
export function metaText(card: CollectionCard, m?: MontajeLine): string {
  const size = (n: number | null) => (n ? bytesText(n) : "");
  const parts = m
    ? [m.kind, size(m.bytes)]
    : card.single
      ? [card.montajes[0].kind, size(card.own ? card.montajes[0].bytes : card.bytes)]
      : [`${card.montajes.length} montajes`, size(card.bytes)];
  return parts.filter(Boolean).join(" · ");
}

/** Clawd's mood on Inicio: working (moving), idle (still), asleep («zZz»); `waits` adds the amber dot. */
export type Agent = { slug: string; name: string; mood: "work" | "idle" | "sleep"; waits: boolean; text: string; canSleep: boolean };

/**
 * Claude's sessions for Inicio's group of Clawds: what waits for the user first, then working, idle, asleep. A ready
 * waits for them as it does on the montaje (`waitingFor`): until what its own screen saves is there.
 */
export function agents(sessions: SessionRow[], rows: Row[]): Agent[] {
  const bySlug = new Map(rows.map((r) => [r.slug, r]));
  const list = sessions.map((s): Agent => {
    const r = bySlug.get(s.slug);
    const summary = r && isSummary(r) ? r : null;
    const awake = s.state === "starting" || s.state === "ready";
    const feed = s.ready ? [{ id: s.ready.id, kind: "ready" as const, text: "", at: "", ...(s.ready.step ? { step: s.ready.step } : {}) }] : [];
    const waits = s.pending > 0 || !!waitingFor({ feed, started: summary?.started, summary });
    const mood: Agent["mood"] = !awake ? "sleep" : s.state === "starting" || s.busy ? "work" : "idle";
    let text = "En reposo";
    if (waits) text = "Te espera";
    else if (mood === "sleep") text = "Dormida: se despierta al abrir el montaje";
    else if (s.state === "starting") text = "Arrancando";
    else if (mood === "work") text = s.status ? `Trabajando: ${s.status}` : "Trabajando";
    const name = r && isDraft(r) ? r.text : nameOf(s.slug, summary?.title ?? s.title);
    return { slug: s.slug, name, mood, waits, text, canSleep: s.state === "ready" && !s.busy && s.project };
  });
  const rank = (a: Agent) => (a.waits ? 0 : a.mood === "work" ? 1 : a.mood === "idle" ? 2 : 3);
  return list
    .map((a, i) => ({ a, i }))
    .sort((x, y) => rank(x.a) - rank(y.a) || x.i - y.i)
    .map(({ a }) => a);
}

/** The top bar shows four Clawds at most, and «+N» for the rest. */
export const groupOf = (list: Agent[], max = 4) => ({ shown: list.slice(0, max), more: Math.max(0, list.length - max) });

// ---- The montaje's name, «Exportar» and «Importar un montaje» ----

/** As tm keeps it (`tm title`): at most this many characters. */
export const NAME_MAX = 40;

/**
 * What the inline name field does with what the user typed: trimmed, never empty, at most NAME_MAX characters (tm says the
 * same, and also refuses a name another montaje has). `same`: nothing changed, so nothing is sent.
 */
export function nameCheck(text: string, was: string): { title: string; same: boolean } | { error: string } {
  const title = text.split(/\s+/).filter(Boolean).join(" ");
  if (!title) return { error: "El nombre no puede quedar vacío." };
  if (title.length > NAME_MAX) return { error: `El nombre puede tener como mucho ${NAME_MAX} caracteres.` };
  return { title, same: title === was.trim() };
}

/** A key in the name field: Enter saves, Escape cancels, anything else types. */
export const nameKey = (key: string, composing = false): "save" | "cancel" | null =>
  composing ? null : key === "Enter" ? "save" : key === "Escape" ? "cancel" : null;

/** The inline name field: shown as text, or being edited (`busy` while the server saves it). */
export type NameState = { editing: boolean; text: string; error: string; busy: boolean };
export type NameEvent =
  | { type: "open" }
  | { type: "type"; text: string }
  | { type: "key"; key: string; composing?: boolean }
  | { type: "blur" }
  | { type: "saved" }
  | { type: "refused"; error: string };
export const NAME_CLOSED: NameState = { editing: false, text: "", error: "", busy: false };

/**
 * What the name field does: a click opens it with the name; Enter or leaving it saves (`save`: the name to send; an
 * unchanged one just closes); Escape cancels; a refusal keeps it open with the sentence until the user fixes it or cancels.
 * Leaving it after Escape, or while it saves, does nothing.
 */
export function nameStep(s: NameState, ev: NameEvent, was: string): { state: NameState; save?: string } {
  if (ev.type === "open") return { state: { editing: true, text: was, error: "", busy: false } };
  if (ev.type === "saved") return { state: NAME_CLOSED };
  if (ev.type === "refused") return { state: { ...s, busy: false, error: ev.error } };
  if (!s.editing || s.busy) return { state: s };
  if (ev.type === "type") return { state: { ...s, text: ev.text, error: "" } };
  const what = ev.type === "blur" ? "save" : nameKey(ev.key, ev.composing);
  if (what === "cancel") return { state: NAME_CLOSED };
  if (what !== "save") return { state: s };
  const got = nameCheck(s.text, was);
  if ("error" in got) return { state: { ...s, error: got.error } };
  if (got.same) return { state: NAME_CLOSED };
  return { state: { ...s, busy: true, error: "" }, save: got.title };
}

/** What `tm import` refuses too: the page says it before sending anything. */
export const NOT_MONTAJE = "Ese archivo no es un montaje: tiene que acabar en .montaje.";
export const isMontajeFile = (name: string) => /\.montaje$/i.test(name);

/** What «Exportar» says once the file is in Downloads (and shown in the Finder). */
export const exportSaid = (name: string) => `Guardado en Descargas: «${name}».`;

/** What `POST /api/import` answers (`tm import --json`). */
export type Imported = {
  slug: string;
  title: string;
  step: string;
  total: number;
  found: number;
  missing_items: { uuid: string; filename: string | null; created: string | null }[];
  missing_songs: { id: string; title: string; chosen: boolean }[];
};

/** «Importado «Marruecos con amigos»: 96 de 96 fotos y vídeos encontrados; falta 1 canción por descargar.» */
export function importSaid(r: Imported): string {
  const songs = r.missing_songs.length;
  const missing = songs === 0 ? "" : songs === 1 ? "; falta 1 canción por descargar" : `; faltan ${songs} canciones por descargar`;
  return `Importado «${r.title}»: ${r.found} de ${r.total} fotos y vídeos encontrados${missing}.`;
}

/** «2026-06-14T09:44:47+02:00» → «14/06/2026 09:44:47»: the clock where it was taken, as Fotos shows it. */
export function shotTime(iso: string | null): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(iso ?? "");
  return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}:${m[6]}` : (iso ?? "");
}

/** The items this Mac's library doesn't have, by name and date; then the songs left to download. */
export const importMissing = (r: Imported): string[] => [
  ...r.missing_items.map((m) => `${m.filename ?? m.uuid} · ${shotTime(m.created)}`),
  ...r.missing_songs.map((s) => `Canción «${s.title}»${s.chosen ? " (la elegida)" : ""}: sin descargar`),
];
