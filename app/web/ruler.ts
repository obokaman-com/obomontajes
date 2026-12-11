// A card's length as «compases a la vista»: one block per bar, the first bar split into XXS (½) and XS (1), then bars
// 2…8 and a last «+». Pure: every value comes from the board (`lengthOptions`, `unit`, `max_exact`, `clip_bars`), so
// the component only draws it. As in a DAW's region (Logic, Ableton): what you see is how many bars the shot lasts.
import { type Board, type Shot, barsText, lengthOptions, secs, shotUnit, xxsBlock } from "./board.ts";

/** The blocks' bars, in whole bars: ½ (XXS), 1, 2…8. The «+» comes after them. */
export const ROW = [0.5, 1, 2, 3, 4, 5, 6, 7, 8];
const LAST = ROW.at(-1)!;
/** Blocks drawn, «+» included: the pointer's grid. */
export const COLUMNS = ROW.length + 1;

export type Block = {
  /** The whole bars a press here sets (the «+»: one past the row, or past the shot when it is longer). */
  whole: number;
  more: boolean;
  /** The short name under it («XXS», «S»…), or "". */
  label: string;
  /** The «+» block's text: «+», or «+N» when the shot runs past the row. */
  text: string;
  filled: boolean;
  current: boolean;
  /** Past what the clip's footage gives: dashed. */
  out: boolean;
  /** An XXS this song doesn't have: dimmed. */
  blocked: boolean;
  disabled: boolean;
  /** Its full name and length, or why it can't be chosen. */
  title: string;
};

export type Ruler = {
  /** Whole bars now (½ for XXS); null before the rounding. */
  value: number | null;
  /** «S», «10c», «XXS», or «Hasta que entra el ritmo». */
  name: string;
  /** «3,7 s · 2 compases». */
  line: string;
  /** The slider's aria-valuetext: «S · 2 compases · 3,7 s». */
  valuetext: string;
  /** The most it can take (clip and song); the least is XXS or one bar. */
  min: number;
  max: number;
  blocks: Block[];
  /** Why nothing can be chosen (not rounded yet), or null. */
  frozen: string | null;
};

const unitOf = (b: Board, s: Shot) => shotUnit(b, s);

/** «½ compás», «2 compases», with plain spaces: the line has room and never wraps. */
const plainBars = (whole: number): string => barsText(whole).split(String.fromCharCode(160)).join(" ");

/** The shot's length in whole bars (½ for XXS), from the board's own values. */
export function valueOf(b: Board, s: Shot): number | null {
  if (b.needs_normalize || !s.bars) return null;
  return s.bars_exact ?? s.bars * unitOf(b, s);
}

/** The named lengths this song offers, in whole bars: XXS, XS (on a fast song), S, M, L. On a slow song half a Corto is
 * XXS, so XS never shows. */
function named(b: Board, s: Shot) {
  const u = unitOf(b, s);
  const seen = new Set<number>();
  return lengthOptions(b, s)
    .map((o) => ({ ...o, whole: o.bars * u }))
    .filter((o) => {
      if (seen.has(o.whole)) return false; // XS on a slow song is XXS's half bar: the first (XXS) names it
      seen.add(o.whole);
      return true;
    });
}

/** Seconds of `whole` bars, from the shot's own seconds per bar (as `lengthOptions` does; its bars are where it
 * plays, the theme's over a «replace»); tm's bar there (`bar_s`) when it has no length yet. */
const secondsOf = (b: Board, s: Shot, whole: number): number =>
  s.bars && !s.end ? (s.seconds / (s.bars * unitOf(b, s))) * whole : (s.bar_s ?? 0) * whole;

const nameOf = (b: Board, s: Shot, whole: number): string => named(b, s).find((o) => o.whole === whole)?.short ?? `${whole}c`;
const fullName = (b: Board, s: Shot, whole: number): string => named(b, s).find((o) => o.whole === whole)?.label ?? plainBars(whole);

/** The most it can take: what its clip and the song give (`max_exact`, never less than now); while the montage runs past
 * the song, nothing longer than now. */
function top(b: Board, s: Shot, now: number): number {
  if (b.overflow_s > 0.05) return now;
  return Math.max(now, s.max_exact ?? now);
}

/** The least: XXS, or one bar when there is no XXS where it plays (a kept XXS stays where it is). */
const bottom = (b: Board, s: Shot, now: number | null): number => (xxsBlock(b, s) && now !== 0.5 ? 1 : 0.5);

/** Whether `whole` bars can be chosen for this shot (the current length always can: it is where it is). */
function choosable(b: Board, s: Shot, whole: number): boolean {
  const now = valueOf(b, s);
  if (now == null) return false;
  if (whole === now) return true;
  return whole >= bottom(b, s, now) && whole <= top(b, s, now);
}

export function ruler(b: Board, s: Shot): Ruler {
  const now = valueOf(b, s);
  const frozen = now == null ? (lengthOptions(b, s)[0]?.title ?? "Primero hay que redondear las duraciones.") : null;
  const names = named(b, s);
  const isIntro = now != null && s.n === 1 && s.intro === true; // chosen as that (tm keeps it), not a matching length
  const isEnd = now != null && s.end === true; // «Hasta el final de la canción»: its seconds, not its bars'
  const seconds = now == null ? 0 : isEnd ? s.seconds : secondsOf(b, s, now);
  const name = now == null ? "" : isIntro ? "Hasta que entra el ritmo" : isEnd ? "Hasta el final de la canción" : nameOf(b, s, now);
  const line = now == null ? "" : isEnd ? `${secs(seconds)} s` : `${secs(seconds)} s · ${plainBars(now)}`;
  const clip = s.kind === "video" ? (s.clip_bars ?? null) : null;
  const max = now == null ? 0 : top(b, s, now);
  const block = (whole: number, more: boolean): Block => {
    const o = names.find((x) => x.whole === whole);
    const out = clip != null && whole > clip && whole !== now;
    const blocked = whole === 0.5 && !!xxsBlock(b, s) && now !== 0.5;
    const ok = !frozen && choosable(b, s, whole);
    const why = frozen
      ? frozen
      : blocked
        ? xxsBlock(b, s)!
        : out
          ? `El vídeo solo da para ${secs(s.footage_s ?? 0)} s`
          : !ok
            ? "La canción ya no da para más"
            : `${more ? "Un compás más" : (o?.label ?? fullName(b, s, whole))} · ${secs(secondsOf(b, s, whole))} s`;
    const past = now != null && now > LAST;
    return {
      whole,
      more,
      label: more ? "" : (o?.short ?? ""),
      text: more ? (past ? `+${now! - LAST}` : "+") : "",
      filled: now != null && !isEnd && (more ? past : whole <= now),
      current: now != null && !isEnd && (more ? past : whole === now),
      out,
      blocked,
      disabled: !ok,
      title: why,
    };
  };
  const blocks = [...ROW.map((w) => block(w, false)), block(plusOf(now), true)];
  const valuetext = now == null ? (frozen ?? "") : isEnd ? `${name} · ${secs(seconds)} s` : `${name} · ${plainBars(now)} · ${secs(seconds)} s`;
  // until the end, any block is a new length, the one of its bars too: `value` null
  return { value: isEnd ? null : now, name, line, valuetext, min: now == null ? 0 : bottom(b, s, now), max, blocks, frozen };
}

/** What a length of `whole` bars asks tm: a named one as today (`--bars` in steps of Corto), any other whole number of
 * bars as «Otro» (`--bars-exact`). */
export function callFor(b: Board, s: Shot, whole: number): { bars: number } | { exact: number } {
  const o = named(b, s).find((x) => x.whole === whole);
  return o ? { bars: o.bars } : { exact: whole };
}

/** ←/→ (`dir`): one bar; between XXS and XS (or S), half a bar; never past what it can take, and a blocked XXS is
 * skipped. */
export function step(b: Board, s: Shot, from: number, dir: -1 | 1): number {
  const now = valueOf(b, s) ?? from;
  const to = dir > 0 ? (from < 1 ? 1 : Math.floor(from) + 1) : from <= 1 ? 0.5 : Math.ceil(from) - 1;
  return clampTo(b, s, now, to);
}

/** Shift+←/→: to the next named length (XXS, XS, S, M, L) this song offers and the shot can take. */
export function jump(b: Board, s: Shot, from: number, dir: -1 | 1): number {
  const now = valueOf(b, s) ?? from;
  const stops = named(b, s)
    .map((o) => o.whole)
    .filter((w) => choosable(b, s, w));
  const next = dir > 0 ? stops.find((w) => w > from) : stops.findLast((w) => w < from);
  return next ?? clampTo(b, s, now, from);
}

/** Home and End: the least (XXS, or one bar) and the most it can take. */
export const ends = (b: Board, s: Shot): [number, number] => {
  const now = valueOf(b, s) ?? 1;
  return [bottom(b, s, now), top(b, s, now)];
};

function clampTo(b: Board, s: Shot, now: number, to: number): number {
  return Math.min(top(b, s, now), Math.max(bottom(b, s, now), to));
}

/** The block under `x` px on a row `width` px wide (the «+» is the last column). */
export const blockAt = (x: number, width: number): number => Math.min(COLUMNS - 1, Math.max(0, Math.floor((x / (width || 1)) * COLUMNS)));

/** «+»: one bar more than now (from half a bar, one bar). */
const plusOf = (now: number | null): number => (now == null ? LAST + 1 : now < 1 ? 1 : Math.floor(now) + 1);

/** What a press or a drag on block `i` sets: its bars, or null on a block that can't be chosen (it does nothing). */
export function pickAt(b: Board, s: Shot, i: number): number | null {
  const now = valueOf(b, s);
  const want = i < ROW.length ? ROW[i] : plusOf(now);
  return choosable(b, s, want) ? want : null;
}

/** The shot as if it lasted `whole` bars (what the ruler shows while a drag or the keys are on their way): its steps,
 * whole bars and seconds from its own seconds per bar. Nothing is saved. */
export function asLength(b: Board, s: Shot, whole: number): Shot {
  const u = unitOf(b, s);
  return { ...s, bars: whole / u, bars_exact: Number.isInteger(whole) ? whole : null, seconds: secondsOf(b, s, whole), intro: false, end: false };
}
