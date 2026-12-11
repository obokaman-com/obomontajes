// Claude's panel, hanging from his avatar: when the avatar's dot lights, and what each step shows on the page
// and what goes to the panel instead.
import { type Ask, type FeedItem, type Perm, type Summary, approvalFor, isStepClosed } from "./store.ts";

/** Claude's own words to the user: a reply, a ready (not the «hecho» that closes a step) or a question. */
const isNews = (f: FeedItem) => (f.kind === "reply" || f.kind === "ready") && !isStepClosed(f);

const later = (a: string | null, b: string) => (a === null || Date.parse(b) > Date.parse(a) ? b : a);

/** When the newest reply, ready or pending question arrived; null when Claude has said none. */
export function newestNews(feed: FeedItem[], pending: Ask[]): string | null {
  let at: string | null = null;
  for (const f of feed) if (isNews(f)) at = later(at, f.at);
  for (const a of pending) at = later(at, a.at);
  return at;
}

/** The amber dot: something from Claude newer than the last time the panel was open (`seenAt`, null if never). */
export function unseen(feed: FeedItem[], pending: Ask[], seenAt: string | null): boolean {
  const at = newestNews(feed, pending);
  if (at === null) return false;
  return seenAt === null || Date.parse(at) > Date.parse(seenAt);
}

/**
 * The avatar's dot: while the panel is closed, a question or permission request waiting in it (seen or not: it waits
 * for the user), an error its status line shows, or news they haven't seen. `perms` and `asks` are the ones the panel
 * holds (`panelCards`).
 */
export function dotOn(m: {
  open: boolean;
  perms: Perm[];
  asks: Ask[];
  feed: FeedItem[];
  pending: Ask[];
  seenAt: string | null;
  error?: boolean;
}): boolean {
  return !m.open && (!!m.error || m.perms.length > 0 || m.asks.length > 0 || unseen(m.feed, m.pending, m.seenAt));
}

export const panelKey = (slug: string) => `tm-panel:${slug}`;

/** When the user last had the panel open on this montaje (localStorage may be missing or blocked). */
export function readPanelSeen(slug: string, storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage): string | null {
  try {
    return storage?.getItem(panelKey(slug)) ?? null;
  } catch {
    return null;
  }
}

export function writePanelSeen(slug: string, at: string, storage: Pick<Storage, "setItem"> | undefined = globalThis.localStorage): void {
  try {
    storage?.setItem(panelKey(slug), at);
  } catch {
    // private mode or full: the dot just stays until the next opening
  }
}

/** A screen of its own, or the step's cards. */
export type Screen = "nuevo" | "material" | "must" | "listen" | "music" | "guion" | "storyboard" | "style" | "draft" | "final" | "cards";

/** The steps whose screen has the engine step's own name. */
const OWN_SCREEN = new Set<string>(["must", "listen", "music", "guion", "style", "draft", "final"]);

/**
 * The user pressed «Empezar» (`at`, saved by the server in app.json), or the montaje is past the material: one from
 * before these screens never had the button. `step` null: a draft, no project yet.
 */
export const started = (step: string | null, at: string | undefined): boolean =>
  !!at || (step !== null && step !== "nuevo" && step !== "material");

/**
 * What the page shows: the screen asked for in the address, else the current step's own screen, else its cards.
 * The engine says `material` as soon as the photos are in; the page stays on Nuevo montaje until the user starts.
 */
export function stepScreen(m: { step: string | null; shots: number; started: boolean }, asked?: Exclude<Screen, "cards">): Screen {
  if (asked) return asked;
  if (m.step === null || m.step === "nuevo") return "nuevo";
  if (m.step === "material") return m.started ? "material" : "nuevo";
  if (OWN_SCREEN.has(m.step)) return m.step as "must" | "listen" | "music" | "guion" | "style" | "draft" | "final";
  // a finished montaje: its final, to watch, save in Fotos or find
  if (m.step === "done") return "final";
  if (m.step === "board" && m.shots > 0) return "storyboard";
  return "cards";
}

type Pendings = { perms: Perm[]; pending: Ask[]; feed: FeedItem[]; answered?: string; summary?: Pick<Summary, "flow"> | null };

/** The cards on the page: on a step without a screen, its permission requests, questions and the ready to approve. */
export function pageCards(m: Pendings, screen: Screen): { perms: Perm[]; asks: Ask[]; ready?: FeedItem; nothing: boolean } {
  if (screen !== "cards") return { perms: [], asks: [], nothing: false };
  const id = approvalFor(m);
  const ready = id ? m.feed.find((f) => f.id === id) : undefined;
  return { perms: m.perms, asks: m.pending, ...(ready ? { ready } : {}), nothing: !m.perms.length && !m.pending.length && !ready };
}

/** The cards in Claude's panel: on a screen of its own, the questions and permission requests the page doesn't show. */
export function panelCards(m: Pendings, screen: Screen): { perms: Perm[]; asks: Ask[] } {
  return screen === "cards" ? { perms: [], asks: [] } : { perms: m.perms, asks: m.pending };
}
