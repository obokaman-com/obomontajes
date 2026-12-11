/**
 * The storyboard as the web gets it: `tm board --json` with every media path turned into a `/media` URL. The server
 * keeps none of it: `tm` owns the project, and the page keeps the list of changes Claude hasn't heard about yet
 * (`edits`), which it sends in one batch.
 */
import { who } from "./who.ts";
import type { FeedItem } from "./state.ts";

export type Shot = { n: number; uuid: string; bars: number | null; thumb: string | null } & Record<string, unknown>;

export type Board = {
  ready: boolean;
  missing: string | null;
  needs_normalize: boolean;
  shots: Shot[];
  warnings: string[];
  /** Only from GET board: why the first rounding to Corto/Normal/Largo could not be done (the board is as it was). */
  refused?: string;
} & Record<string, unknown>;

/** What `tm board <slug> normalize --json` prints: `from` is null or the old (real) bars, `to` the new step. */
export type Normalized = { changed: { n: number; from: number | null; to: number }[]; board: Board };

const LABELS: Record<number, string> = { 0.5: "Muy corto", 1: "Corto", 2: "Normal", 3: "Largo" };
const editsHeader = () =>
  "Mientras tanto, " + who() + " ha tocado el storyboard (solo para que lo sepas; el montaje ya está guardado así):";
const EDITS_ASK = "¿Qué te parece? Si ves algo que no funciona, dímelo antes de tocarlo.";
const EDITS_MAX = 15;
const EDIT_CHARS = 300;

const MEDIA_PREFIX = "/media?p=";
export const mediaUrl = (p: string) => `${MEDIA_PREFIX}${encodeURIComponent(p)}`;
/** A path as a `/media` URL; null, "" and what already is one stay as they are. */
export const media = (p: unknown) => (typeof p === "string" && p && !p.startsWith(MEDIA_PREFIX) ? mediaUrl(p) : p);

let lastSeq = 0;
/** When a board was read, as a number that only goes up (milliseconds, so it keeps going up after a restart). */
const nextSeq = (): number => (lastSeq = Math.max(Date.now(), lastSeq + 1));

/** A board straight from `tm`, ready for the web: thumbs (a pair's second one too) as `/media` URLs, and `seq`, when
 * it was read: a page drops a board older than the one it shows (a late one would flash the old state back). */
export function forWeb(raw: Board): Board {
  return {
    ...raw,
    seq: typeof raw.seq === "number" ? raw.seq : nextSeq(), // a board already for the web keeps when it was read
    shots: (raw.shots ?? []).map((s) => ({
      ...s,
      thumb: media(s.thumb) as string | null,
      ...("pair_thumb" in s ? { pair_thumb: media(s.pair_thumb) } : {}),
    })),
    // «Fuera»'s tiles: the thumb, and a video's file for the big view
    ...(Array.isArray(raw.unused)
      ? { unused: raw.unused.map((x: Record<string, unknown>) => ({ ...x, thumb: media(x.thumb), ...("original" in x ? { original: media(x.original) } : {}) })) }
      : {}),
    warnings: raw.warnings ?? [],
  };
}

/**
 * `tm props --preview --json` for the Player: the song and every shot's file (and its pair's) as `/media` URLs, and no
 * `mediaBase` (one place builds the URLs: here).
 */
export function previewForWeb(props: Record<string, any>): Record<string, any> {
  const { mediaBase: _, ...rest } = props;
  return {
    ...rest,
    audio: media(rest.audio),
    // other audios (a closing theme, an effect): each stretch's song as a `/media` URL too
    ...(Array.isArray(rest.tracks) ? { tracks: rest.tracks.map((t: Record<string, unknown>) => ({ ...t, file: media(t.file) })) } : {}),
    items: (rest.items ?? []).map((it: Record<string, unknown>) => ({
      ...it,
      file: media(it.file),
      ...("pair_file" in it ? { pair_file: media(it.pair_file) } : {}),
    })),
  };
}

/**
 * The sentence of a one-time notice from `tm`: a shot lowered because its video can't fill it (`tm.board.lowered`:
 * «El plano 7 pasa a Normal: con la canción nueva, el vídeo no da para Largo.»). The only place the server depends on tm's
 * wording; a test runs it against what `lowered` really prints.
 */
export const NOTICE = /^El plano \d+ pasa a (Muy corto|Corto|Normal|Largo): /;

/** `tm` hands each notice out once, to the first JSON board read, so a board read the server replaces passes them on. */
export const isNotice = (w: string) => NOTICE.test(w);

/** `to` with the one-time notices of `from` that it lacks, first (as `tm` puts them, ahead of the lint). */
export function carryNotices(from: Board, to: Board): Board {
  const lost = from.warnings.filter((w) => isNotice(w) && !to.warnings.includes(w));
  return lost.length ? { ...to, warnings: [...lost, ...to.warnings] } : to;
}

/** The status line after the first normalize: «He redondeado la duración de 5 planos a Corto, Normal o Largo.» */
export const roundedText = (count: number) =>
  `He redondeado la duración de ${count} ${count === 1 ? "plano" : "planos"} a Corto, Normal o Largo.`;

/** A shot the first rounding really changed: its new step and the seconds it lasted before. */
export type Rounded = { n: number; to: number; before: number };

/** Shorter or longer than this, a shot's length changed; less is the rounding of `seconds` itself. */
const SAME_LENGTH = 0.05;

/**
 * The shots whose length the first rounding changed, comparing each shot's seconds before and after (`changed` from tm
 * only says which shots got a step: one that had none but already lasted that long doesn't count).
 */
export function roundedShots(first: Board, rounded: Board): Rounded[] {
  const was = new Map(first.shots.map((s) => [s.n, s]));
  return rounded.shots.flatMap((s) => {
    const a = was.get(s.n);
    const before = a?.uuid === s.uuid ? a.seconds : undefined;
    if (typeof before !== "number" || typeof s.seconds !== "number" || typeof s.bars !== "number") return [];
    return Math.abs(s.seconds - before) > SAME_LENGTH ? [{ n: s.n, to: s.bars, before }] : [];
  });
}

/**
 * The same change as a line for Claude: shot by shot up to three («Duraciones redondeadas a Corto, Normal o Largo:
 * plano 1 a Normal, plano 4 a Corto.»), and past that the count alone (`roundedText`).
 */
export const roundedSaid = (rounded: Rounded[]) =>
  rounded.length > 3
    ? roundedText(rounded.length)
    : `Duraciones redondeadas a Corto, Normal o Largo: ${rounded.map((c) => `plano ${c.n} a ${LABELS[c.to] ?? c.to}`).join(", ")}.`;

/** One change as a list line: whitespace and newlines as single spaces, at most 300 characters. */
export const oneLine = (text: string, max: number) =>
  Array.from(text.replace(/[«»]/g, '"').replace(/\s+/g, " ").trim()).slice(0, max).join("").trim(); // by code points
export const editLine = (line: string) => oneLine(line, EDIT_CHARS);

/**
 * The user's storyboard changes for Claude, as one block: at most 15 lines (each one line, see `editLine`), then how
 * many more and where to see them.
 */
export function editsBlock(slug: string, lines: string[], ask = false): string {
  const shown = lines.slice(0, EDITS_MAX).map((l) => `- ${editLine(l)}`);
  if (lines.length > EDITS_MAX) {
    shown.push(`- y ${lines.length - EDITS_MAX} cambios más (tm board ${slug} para verlo entero)`);
  }
  return [editsHeader(), ...shown, ...(ask ? ["", EDITS_ASK] : [])].join("\n");
}

/**
 * `tm pantry --json` for the web: every item's thumb, and a downloaded video's original, as `/media` URLs (`fit`,
 * `verdict`… stay as tm says them).
 */
export function pantryForWeb(raw: Record<string, any>): Record<string, any> {
  return {
    ...raw,
    days: (raw.days ?? []).map((d: Record<string, any>) => ({
      ...d,
      items: (d.items ?? []).map((it: Record<string, unknown>) => ({ ...it, thumb: media(it.thumb), original: media(it.original) })),
    })),
  };
}

/**
 * The user commented on this step's screen (Guion's «Comentar») and Claude has not said `ready` on it since: the
 * feed's last `albert` item of the step comes after its last `ready`. Shared with the web («Se lo he pedido a Claude»).
 */
/**
 * Claude reviewed the draft's last version: a `ready` of his on the step `draft` came after that version's render
 * (`at`, UTC ISO as tm saves it). Until then the user can't approve it. Shared with the web («Claude lo está
 * revisando…»).
 */
export const draftReviewed = (feed: Pick<FeedItem, "kind" | "step" | "at">[], at: string): boolean => {
  const since = Date.parse(at);
  return feed.some((i) => i.kind === "ready" && i.step === "draft" && Date.parse(i.at) > since);
};

export function commentWaiting(feed: Pick<FeedItem, "kind" | "step">[], step: string): boolean {
  for (let i = feed.length - 1; i >= 0; i--) {
    if (feed[i].step !== step) continue;
    if (feed[i].kind === "ready") return false;
    if (feed[i].kind === "albert") return true;
  }
  return false;
}
