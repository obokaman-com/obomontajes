// The storyboard's logic, without React: what the screen shows and the changes it makes before the server answers.
// Every time comes from the board (`seconds`, `t_in`, `t_out`, `beats`: tm's real beat grid), never from `song.bpm`.
import { isNotice } from "../server/board.ts";

/** A shot of `tm board --json` (tm/board.py), its thumb already a `/media` URL. */
/** A text card on black (tm's `EditItem.card`): Claude writes it; the page shows it, it doesn't edit it. */
export type TextCard = { text: string };

/** One side of a pair with a video (tm/board.py `_sides`): what a video shows on its card, per side. */
export type PairSide = {
  kind: "photo" | "video";
  uuid: string;
  speed: number | null;
  slowmo: { on: boolean; speed: number } | null;
  src_in: number | null;
  src_out: number | null;
  clip_s: number | null;
  /** Its own sound is the one heard: at most one side of a pair. */
  sound: boolean;
};

export type Shot = {
  n: number;
  /** A card or a black has no picture of the pantry: its tm `key` («card-…», «black-…»), sent as `--expect`. */
  uuid: string;
  kind: "photo" | "video" | "pair" | "card" | "black";
  /** The step (0.5 Muy corto, 1 Corto, 2 Normal, 3 Largo); before the first rounding, tm's old value (null or real bars). */
  bars: number | null;
  beats: number | null;
  seconds: number;
  t_in: number;
  t_out: number;
  /** The title of the part this shot opens, if it opens one. */
  act: string | null;
  hero: boolean;
  must: boolean;
  thumb: string | null;
  /** A pair's second photo (tm/board.py). */
  pair_uuid?: string | null;
  pair_thumb?: string | null;
  /** A pair the user made: the length its second photo gets back when ungrouped (tm's `pair_was`); null: the pair's. */
  pair_bars?: number | null;
  /** A pair with a video: left and right, each with its switches (absent on a pair of photos). */
  sides?: PairSide[] | null;
  why: string | null;
  shot: string | null;
  footage_s: number | null;
  speed: number | null;
  /** A slow-motion clip (100 fps or more, no ramp): slow (`speed`, the montage's fps over the clip's) or not. */
  slowmo?: { on: boolean; speed: number } | null;
  hold_s: number | null;
  max_bars: number | null;
  /** Its length in whole bars (null if it isn't: Muy corto with a slow song is half a bar). */
  bars_exact?: number | null;
  /** «…»: the most bars it can take (what its video fills and what's left of the song; never less than now). */
  max_exact?: number | null;
  /** What its video alone fills, in whole bars (null on photos: no footage limit). */
  clip_bars?: number | null;
  /** Shot 1 lasts «Hasta que entra el ritmo» because the user chose it (tm keeps the choice), not by a matching length. */
  intro?: boolean;
  /** The last shot lasts «Hasta el final de la canción» (tm's `set_end`): from its cut to where the song stops
   * sounding, whatever its bars; its seconds are `seconds`. */
  end?: boolean;
  /** A video's own sound (0 without it); null on photos. */
  natural_audio?: number | null;
  /** Videos: how long the whole clip is, and the part of it this shot uses with its current length (tm/board.py). */
  clip_s?: number | null;
  src_in?: number | null;
  src_out?: number | null;
  /** How this shot comes in (the style picks it by position): cut, crossfade, dip or whip. */
  transition?: string;
  /** What sounds under it (tm's): bars in a Corto there, and a bar's seconds. Over a «replace» they are the theme's. */
  unit?: number | null;
  bar_s?: number | null;
  /** Over a «replace»: the theme's title, and why there's no XXS there (XXS is half a bar of the montage's song). */
  theme?: string | null;
  xxs_block?: string | null;
  /** After the song ends (`music_out`) and before a theme comes in: nothing sounds, it lasts seconds, not bars. */
  silent?: boolean;
  card?: TextCard | null;
};

/** A quiet or intense stretch of the song; with other audios, also one per audio («replace», «over»: tm.board._song). */
export type Section = { label: string; start: number; end: number; kind: "high" | "calm" | "replace" | "over" | "silence"; id?: string; title?: string };
export type Song = {
  title: string;
  bpm: number;
  bpb: number;
  offset: number;
  duration: number;
  sections: Section[];
  drop: number | null;
};

/** An item of the pantry that no shot uses («Fuera del montaje»), its thumb a `/media` URL. */
export type Unused = {
  uuid: string;
  kind: "photo" | "video";
  thumb: string | null;
  created: string;
  duration: number | null;
  /** What it is, in a line of the director's script (its description, or its clip's starred stretch). */
  what?: string | null;
  /** A clip: the part «Añadir» would use (the script's starred stretch), in seconds of the clip. */
  window?: [number, number] | null;
  /** A downloaded clip's file (`/media`): it plays in the big view. */
  original?: string | null;
};

export type Board = {
  /** Who uses the app (their name in the settings): the local «why» of a shot they change, as tm writes it. */
  by?: string;
  /** When the server read it (only goes up): the store drops a board older than the one it has. */
  seq?: number;
  ready: boolean;
  missing: string | null;
  needs_normalize: boolean;
  shots: Shot[];
  parts: { title: string; first: number }[];
  song: Song | null;
  total_s: number | null;
  target_s: number;
  overflow_s: number;
  warnings: string[];
  /** What besides the shots changes the preview: style, title, subtitle, opening. */
  look?: { style: string; title: string | null; subtitle: string | null; opening: string } | null;
  /** Only on the GET that rounded the montaje on this open: the change, for Claude. */
  said?: string;
  /** The same GET: the seconds each shot whose length changed had before, by its number then. */
  before?: Record<string, number>;
  /** «Que dure lo que la canción»: the whole song from where the montage starts, a bar, and the target before the
   * fit (null: not fitted). */
  song_fit?: { song_s: number; bar_s: number; was: number | null } | null;
  /** The song has no beat at the start: the bars until it comes in, for shot 1 (tm's `intro`). */
  intro?: { bars: number; seconds: number } | null;
  /** «Hasta el final de la canción» for the last shot: how long it would last and, if it can't, why (null: it starts
   * on the song's last beat or later). */
  end?: { seconds: number; block: string | null } | null;
  /** The automatic rounding on this open was refused: tm's sentence. */
  refused?: string;
  /** «Fuera del montaje»: what the pantry has and no shot uses, by time. */
  unused?: Unused[];
  /** Muy muy corto with this song: its steps (half a bar: 0.25, or 0.5 when Corto is one bar), its seconds, and why
   * it isn't offered (null when it is). */
  xxs?: { bars: number; seconds: number; block: string | null } | null;
  /** Bars in a Corto with this song (1, or 2 when the bar is short): tm's, so nothing guesses it from beats. */
  unit?: number | null;
};

const LABELS = ["Corto", "Normal", "Largo"] as const;
export type Length = "Muy muy corto" | "Muy corto" | (typeof LABELS)[number];

/** Muy corto is half a Corto (`bars` 0.5, tm's `VERY_SHORT`). */
export const VERY_SHORT = 0.5;
const STEPS = [VERY_SHORT, 1, 2, 3];

/** On the buttons: XS, S, M, L (the full names stay everywhere else). */
const SHORT: Record<number, string> = { 0.5: "XS", 1: "S", 2: "M", 3: "L" };
export const short = (bars: number): string => SHORT[bars] ?? "…";

export const label = (bars: number): Length => (bars === VERY_SHORT ? "Muy corto" : LABELS[Math.min(3, Math.max(1, bars)) - 1]);

/** A named length for this board: its steps, full name and short one. */
export type Step = { bars: number; label: Length; short: string };

/** The named lengths in order: XXS (Muy muy corto, half a bar: tm's `half_bar`, 0.25 or 0.5 steps), XS, S, M, L. With a
 * slow song XXS and XS are both 0.5 steps: there 0.5 is XXS, and XS is never on (`veryShortBlock`). */
export function lengthSteps(b: Board, s?: Shot): Step[] {
  const xxs = s?.theme ? 0.5 / shotUnit(b, s) : (b.xxs?.bars ?? 0.5 / (cortoBars(b) ?? 1));
  return [{ bars: xxs, label: "Muy muy corto", short: "XXS" }, ...STEPS.map((k) => ({ bars: k, label: label(k), short: short(k) }))];
}

/** Why there's no Muy muy corto with this song (tm's: too fast for a TV, or a bar with no middle), or null. */
export const xxsBlock = (b: Board, s?: Shot): string | null =>
  s?.xxs_block ?? (b.xxs ? b.xxs.block : "Con esta canción no hay Muy muy corto.");

/** Bars in a Corto where `s` plays: the theme's over a «replace» (tm's `unit` on the shot), else the song's. */
export const shotUnit = (b: Board, s?: Shot): number => s?.unit ?? cortoBars(b) ?? 1;

/** Shot length `now` is this step (0.5 on a slow song is XXS, not XS). */
const isStep = (b: Board, k: Step, now: number | null | undefined, s?: Shot): boolean =>
  now === k.bars && !(k.short === "XS" && lengthSteps(b, s)[0].bars === VERY_SHORT);

/** «½ compás», «1 compás», «4 compases» (no-break spaces: a legend tile never wraps inside one). */
export const barsText = (bars: number): string =>
  bars === 0.5 ? "½\u00a0compás" : `${bars}\u00a0${bars === 1 ? "compás" : "compases"}`;

/** Bars in a Corto with this song (1, or 2 when the bar is short): tm's `unit`; on a board without it, from a shot's
 * own beats; null before the rounding. */
export function cortoBars(b: Board): number | null {
  if (b.unit) return b.unit;
  const bpb = b.song?.bpb;
  const ref = b.shots.find((s) => s.beats && s.bars);
  return bpb && ref ? Math.max(1, Math.round(ref.beats! / (ref.bars! * bpb))) : null;
}

/** Why there's no Muy corto with this song (Corto is a single bar: half of it would cut inside the bar), or null. */
export const veryShortBlock = (b: Board, s?: Shot): string | null =>
  shotUnit(b, s) % 2
    ? s?.theme
      ? `Con «${s.theme}» Corto es un solo compás: no hay Muy corto.`
      : "Con esta canción Corto es un solo compás: no hay Muy corto."
    : null;

/** Seconds the Spanish way, without «,0»: 6 → «6», 3.24 → «3,2» (as tm's `_secs`). */
export const secs = (x: number): string => x.toFixed(1).replace(".", ",").replace(/,0$/, "");

/** «2:57». */
export function clock(s: number): string {
  const t = Math.max(0, Math.floor(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
}

/**
 * The line by «Dura»: «La canción entera dura 3:41 · Ajustar a la canción» when the song and the target differ by more
 * than a bar; once fitted, «Ajustado a la canción · Volver a 3:00». Null otherwise.
 */
export function songFit(b: Board): { text: string; action: string; undo: boolean } | null {
  const f = b.song_fit;
  if (!f || b.needs_normalize) return null;
  if (f.was != null) return { text: "Ajustado a la canción", action: `Volver a ${clock(f.was)}`, undo: true };
  if (Math.abs(f.song_s - b.target_s) <= f.bar_s) return null;
  return { text: `La canción entera dura ${clock(f.song_s)}`, action: "Ajustar a la canción", undo: false };
}

/** The target fitted to the song (or back) until the server answers. */
export function songFitLocal(b: Board, undo: boolean): Board {
  const f = b.song_fit;
  if (!f) return b;
  return undo
    ? { ...b, target_s: f.was ?? b.target_s, song_fit: { ...f, was: null } }
    : { ...b, target_s: f.song_s, song_fit: { ...f, was: f.was ?? b.target_s } };
}

/** How the montage compares with the length the user asked for. */
export function targetNote(total: number, target: number): string {
  const diff = total - target;
  if (Math.abs(diff) < 0.5) return `Justo los ${clock(target)} que querías.`;
  return diff > 0
    ? `Te pasas ${secs(diff)} s de los ${clock(target)} que querías. Puedes dejarlo así.`
    : `Te faltan ${secs(-diff)} s para los ${clock(target)} que querías. Puedes dejarlo así.`;
}

/** The box under «Dura»: amber when the song ends before the montage. */
export function fitLine(b: Board): { warn: boolean; text: string } {
  if (b.overflow_s > 0.05) {
    return {
      warn: true,
      text: `La canción se acaba ${secs(b.overflow_s)} s antes que el montaje: acorta algún plano.`,
    };
  }
  return { warn: false, text: targetNote(b.total_s ?? 0, b.target_s) };
}

/**
 * What a board's preview depends on: order, lengths, times, how each clip fills its shot, its picture, its transition,
 * and the style and titles. A board event that repeats it fetches nothing.
 */
export const timing = (b: Board) =>
  `${b.total_s}|${JSON.stringify(b.look ?? null)}|${b.shots
    .map((s) => [s.uuid, s.bars, s.t_in, s.t_out, s.speed, s.hold_s, s.footage_s, s.thumb, s.transition, s.src_in, s.natural_audio].join(":"))
    .join(",")}`;

/** Why the storyboard can't be approved yet (the montage runs past the song), or null. */
export const approveBlock = (b: Board): string | null => (b.overflow_s > 0.05 ? fitLine(b).text : null);

/** The sentence under the lengths when the first rounding was refused: the user can't fix it from here. */
export const refusedNote = (why: string): string => `${why.trim()} Pídele a Claude que lo revise.`;

/** «34 planos al ritmo de «Ya Rayah»»: the song title after the dash. */
export function titleOf(b: Board): string {
  const n = b.shots.length;
  const planos = `${n} ${n === 1 ? "plano" : "planos"}`;
  if (!b.song) return planos;
  return `${planos} al ritmo de «${b.song.title.split("–").pop()!.trim()}»`;
}

/** The notice after the first open rounded `count` shots to a different length. */
export const roundedNote = (count: number): string =>
  "He redondeado cada plano a Corto, Normal o Largo de esta canción. " +
  (count === 1
    ? "Un plano ha cambiado un poco de duración: lleva su duración de antes en ámbar."
    : `${count} planos han cambiado un poco de duración: llevan su duración de antes en ámbar.`);

/** A key per card (`uuid@turn`): a clip can appear twice in a montaje, so its uuid alone isn't enough. */
export function shotKeys(shots: Shot[]): string[] {
  const seen = new Map<string, number>();
  return shots.map((s) => {
    const k = seen.get(s.uuid) ?? 0;
    seen.set(s.uuid, k + 1);
    return `${s.uuid}@${k}`;
  });
}

/** Made room: the shots of `after` (by their number there) that are shorter than they were in `before`. */
export function shortenedBy(before: Board, after: Board): number[] {
  const was = new Map(shotKeys(before.shots).map((k, i) => [k, before.shots[i].bars ?? 0]));
  const keys = shotKeys(after.shots);
  return after.shots.filter((s, i) => (s.bars ?? 0) < (was.get(keys[i]) ?? 0)).map((s) => s.n);
}

/** A notice (`what`, without its full stop) and, where tm made room for it, which shots got shorter. */
export function roomToast(what: string, shorter: number[]): string {
  if (!shorter.length) return `${what}.`;
  const list = shorter.map((k) => `el ${k}`);
  const names = list.length === 1 ? list[0] : `${list.slice(0, -1).join(", ")} y ${list.at(-1)}`;
  return `${what}; para hacerle sitio, ${names} ${shorter.length === 1 ? "es más corto" : "son más cortos"}.`;
}

/** What decides where things are on the page: the cards and «Fuera», in order. A new board with another layout while
 * a shot is flying ends the flight (`flight.settle`); the same layout again (the echo of the change) doesn't. */
export const layoutOf = (b: Board): string => `${shotKeys(b.shots).join(" ")} | ${(b.unused ?? []).map((u) => u.uuid).join(" ")}`;

/** The rounding's old seconds by card key, so they follow a shot that moves (the server names them by number). */
export function beforeOf(b: Board, before: Record<string, number> | undefined): Record<string, number> {
  const keys = shotKeys(b.shots);
  const out: Record<string, number> = {};
  for (const [n, seconds] of Object.entries(before ?? {})) {
    const key = keys[Number(n) - 1];
    if (key) out[key] = seconds;
  }
  return out;
}

export type Row = { part?: string; seconds: number; shots: Shot[] };

/** The grid's rows: each part (its header) with its shots and seconds. Shots before the first part have none. */
export function rows(b: Board): Row[] {
  const out: Row[] = [];
  for (const s of b.shots) {
    const last = out.at(-1);
    if (!last || s.act) out.push({ ...(s.act ? { part: s.act } : {}), seconds: 0, shots: [] });
    const row = out.at(-1)!;
    row.shots.push(s);
    row.seconds += s.seconds;
  }
  for (const r of out) r.seconds = round(r.seconds);
  return out;
}

const round = (x: number, k = 1000) => Math.round(x * k) / k;

/** The part each shot is in (the last `act` up to it). */
export const partsOf = (shots: Shot[]): (string | null)[] => {
  let current: string | null = null;
  return shots.map((s) => (current = s.act ?? current));
};

/** Shots renumbered and laid one after another with their own seconds (until the server answers with the real grid). */
function retime(b: Board, shots: Shot[]): Board {
  let t = 0;
  const out = shots.map((s, i) => {
    const next = { ...s, n: i + 1, t_in: round(t), t_out: round(t + s.seconds) };
    t += s.seconds;
    return next;
  });
  const total = round(t);
  const song = b.song && b.total_s != null ? b.total_s - b.overflow_s : null;
  return {
    ...b,
    shots: out,
    total_s: total,
    overflow_s: song == null ? b.overflow_s : Math.max(0, round(total - song)),
  };
}

/**
 * Shot `from` to position `to` (both from 1), as `tm shot --to` does it: the card joins the part of the place it lands
 * in (landing on a part's first place makes it its head); a moved head hands its title to the next shot of its part;
 * at the boundary between two parts, `part` says which.
 */
export function moveLocal(b: Board, from: number, to: number, part?: string): Board {
  const items = b.shots.map((s) => ({ ...s }));
  const [moved] = items.splice(from - 1, 1);
  if (!moved) return b;
  if (moved.act) {
    const next = items[from - 1];
    if (next && !next.act) next.act = moved.act;
    moved.act = null;
  }
  const t = Math.min(Math.max(0, to - 1), items.length);
  const head = items[t]?.act ?? null;
  if (head && (part === undefined || part === head)) {
    moved.act = head;
    items[t].act = null;
  }
  items.splice(t, 0, moved);
  return retime(b, items);
}

// ---- «Fuera del montaje»: a shot out, swapped, or an item in (as `tm shot --remove/--replace/--add` do it) ----

/** What a shot uses, as Fuera tiles (a pair: both photos). */
function itemsOf(s: Shot): Unused[] {
  const one = (uuid: string, thumb: string | null): Unused => ({
    uuid,
    kind: s.kind === "video" ? "video" : "photo",
    thumb,
    created: "",
    duration: s.kind === "video" ? (s.clip_s ?? null) : null,
  });
  return [one(s.uuid, s.thumb), ...(s.kind === "pair" && s.pair_uuid ? [one(s.pair_uuid, s.pair_thumb ?? null)] : [])];
}

const fresh = (x: Unused) => ({
  uuid: x.uuid,
  kind: x.kind,
  thumb: x.thumb,
  pair_uuid: null,
  pair_thumb: null,
  must: false,
  hero: false,
  shot: null,
  footage_s: null,
  speed: null,
  hold_s: null,
  clip_s: null,
  src_in: null,
  src_out: null,
});

/** Shot `n` swapped for `x` of Fuera: same place, part and length; the old one goes to Fuera. */
export function replaceLocal(b: Board, n: number, x: Unused): Board {
  const old = b.shots[n - 1];
  if (!old) return b;
  const shots = b.shots.map((s) => (s.n === n ? { ...s, ...fresh(x), hero: s.hero, why: `Cambiado por ${b.by ?? "ti"}` } : s));
  return { ...b, shots, unused: [...(b.unused ?? []).filter((u) => u.uuid !== x.uuid), ...itemsOf(old)] };
}

/** `x` of Fuera into the edit at position `to`, in Corto, with the parts' rule of `moveLocal`. */
export function addLocal(b: Board, x: Unused, to: number, part?: string): Board {
  const items = b.shots.map((s) => ({ ...s }));
  const ref = b.shots.find((s) => s.bars && s.bars >= 1);
  const seconds = ref ? round(ref.seconds / ref.bars!) : 2;
  const added: Shot = { ...shotFrom(x), bars: 1, beats: ref?.beats ? round(ref.beats / ref.bars!) : null, seconds, why: `Añadido por ${b.by ?? "ti"}` };
  const t = Math.min(Math.max(0, to - 1), items.length);
  const head = items[t]?.act ?? null;
  if (head && (part === undefined || part === head)) {
    added.act = head;
    items[t].act = null;
  }
  items.splice(t, 0, added);
  return { ...retime(b, items), unused: (b.unused ?? []).filter((u) => u.uuid !== x.uuid) };
}

const shotFrom = (x: Unused): Shot => ({
  ...fresh(x),
  n: 0,
  bars: 1,
  beats: null,
  seconds: 0,
  t_in: 0,
  t_out: 0,
  act: null,
  why: null,
  max_bars: null,
});

/** Why a shot can't be taken out or swapped (null: it can): a must, and the last shot left. */
export function shotActions(b: Board, s: Shot): { remove: string | null; replace: string | null } {
  if (s.must) {
    return { remove: "Es imprescindible: quítale la ★ para poder quitarlo.", replace: "Es imprescindible: quítale la ★ para poder cambiarlo." };
  }
  const remove = b.shots.length <= 1 ? "Es el único plano del montaje." : null;
  if (s.kind === "card" || s.kind === "black") {
    return { remove, replace: s.kind === "card" ? "Es una tarjeta: su texto lo cambia Claude." : "Es un negro: no tiene foto." };
  }
  return { remove, replace: null };
}

/** Shot `n` to Corto/Normal/Largo: its seconds scale with its own steps (the real grid comes with the answer). */
export function setBarsLocal(b: Board, n: number, bars: number, intro = false): Board {
  // everything that says its length moves with it: the ruler reads `bars_exact` first, so a stale one would show the
  // old length until the server's board came (the flicker of a click on the ruler)
  // in bars where the shot plays: a theme's over a «replace» (tm's per-shot `unit`)
  const wholeOf = (s: Shot) => bars * shotUnit(b, s);
  const scale = (s: Shot, x: number) => (s.bars ? round((x / s.bars) * bars) : x);
  return retime(
    b,
    b.shots.map((s) =>
      s.n === n
        ? {
            ...s,
            bars,
            bars_exact: Number.isInteger(wholeOf(s)) ? wholeOf(s) : null,
            beats: s.beats == null ? s.beats : scale(s, s.beats),
            // until the end of the song its seconds weren't its bars': from a bar's seconds
            seconds: s.end ? round((s.bar_s ?? 0) * wholeOf(s)) : scale(s, s.seconds),
            intro,
            end: false,
          }
        : s,
    ),
  );
}

export type LengthOption = {
  bars: number;
  /** The full name (aria-label, tooltip) and the button's («S»). */
  label: Length;
  short: string;
  aria: string;
  text: string;
  selected: boolean;
  disabled: boolean;
  title?: string;
};

/** The selector's options, one list a selector renders as it likes: Muy muy corto, Muy corto, Corto, Normal and Largo
 * for one shot, with seconds from its own (`seconds / bars × k`), which one it is on, and which ones it can't take and
 * why. */
export function lengthOptions(b: Board, s: Shot): LengthOption[] {
  const now = s.bars;
  if (b.needs_normalize || !now) {
    // not rounded yet (the rounding was refused): tm takes no length change until it is
    const title = b.refused ?? "Primero hay que redondear las duraciones.";
    return lengthSteps(b, s).map(({ bars, label, short }) => ({ bars, label, short, aria: label, text: "", selected: false, disabled: true, title }));
  }
  const half = veryShortBlock(b, s);
  // a step's seconds: the shot's own (its steps are where it plays, the theme's over a «replace»), as the render times it
  const perStep = s.seconds / now;
  return lengthSteps(b, s).map((step) => {
    const k = step.bars;
    const on = isStep(b, step, now, s);
    const noClip = s.max_bars != null && k > s.max_bars && k > now;
    const grows = b.overflow_s > 0.05 && k > now;
    const block = step.short === "XXS" ? xxsBlock(b, s) : step.short === "XS" ? half : null;
    const title = block && !on
      ? block
      : noClip
        ? `El vídeo solo da para ${secs(s.footage_s ?? 0)} s`
        : grows
          ? "La canción ya no da para más"
          : undefined;
    const text = noClip ? "no da" : `${secs(perStep * k)} s`;
    return {
      bars: k,
      label: step.label,
      short: step.short,
      aria: `${step.label}, ${text}`,
      text,
      selected: on,
      disabled: !!title,
      ...(title ? { title } : {}),
    };
  });
}

// ---- «…»: any whole number of bars. The board keeps steps of Corto (`bars` = whole bars ÷ Corto's bars) ----

const whole = (b: Board, s: Shot): number | null =>
  s.bars_exact ?? (s.bars ? Math.round(s.bars * shotUnit(b, s)) : null);

/** `k` whole bars, in steps where `s` plays (what tm keeps as `bars`; the theme's over a «replace»). */
export const wholeSteps = (b: Board, k: number, s?: Shot): number => k / shotUnit(b, s);

/** «Hasta que entra el ritmo» on the card, under the ruler (the «…» menu has it too, but there Albert didn't find it):
 * where the stepper offers it, with its seconds, and selected once it is what the user chose. */
export function introChip(b: Board, s: Shot): { bars: number; text: string; on: boolean } | null {
  if (b.needs_normalize) return null;
  const intro = stepper(b, s).intro;
  return intro ? { bars: intro.bars, text: `Hasta que entra el ritmo · ${secs(intro.seconds)} s`, on: s.intro === true } : null;
}

/** «Hasta el final de la canción» on the last shot's card, under the ruler (like the intro's chip) and in its «…»:
 * where tm offers it, with its seconds; `block` when its video doesn't last that long. */
export function endChip(b: Board, s: Shot): { seconds: number; text: string; on: boolean; block: string | null } | null {
  if (b.needs_normalize || !b.end || s.n !== b.shots.length) return null;
  const seconds = s.end ? s.seconds : b.end.seconds;
  return { seconds, text: `Hasta el final de la canción · ${secs(seconds)} s`, on: s.end === true, block: s.end ? null : b.end.block };
}

/** The last shot to the end of the song until the server answers: its seconds from tm's offer. */
export function endLocal(b: Board, n: number): Board {
  if (!b.end) return b;
  const seconds = b.end.seconds;
  return retime(b, b.shots.map((s) => (s.n === n ? { ...s, seconds, end: true, intro: false } : s)));
}

/** The stepper «…» opens: 1 bar up to `max_exact`; on shot 1, the bars until the beat comes in, if they fit. */
export function stepper(b: Board, s: Shot) {
  const value = whole(b, s) ?? 1;
  const max = Math.max(value, s.max_exact ?? value);
  const intro = s.n === 1 && b.intro && b.intro.bars <= max ? b.intro : null;
  return { min: 1, max, value, intro };
}

// ---- A clip's own sound ----

/** The sound toggle on a video's card: «Con su sonido» when on, a muted speaker when off; null on photos. */
export function soundChip(s: Shot): { on: boolean; label: string; title: string } | null {
  if (s.kind !== "video") return null;
  const level = s.natural_audio ?? 0;
  return level > 0
    ? { on: true, label: "Con su sonido", title: `Con su sonido (al ${Math.round(level * 100)} %). Pulsa para quitarlo` }
    : { on: false, label: "", title: "Sin su sonido, solo la música. Pulsa para oírlo" };
}

/** A slow-motion clip's switch: slow at its speed, or «×1». Null on any other shot. */
export function slowChip(s: Shot): { on: boolean; label: string; title: string } | null {
  if (s.kind !== "video" || !s.slowmo) return null;
  // as a fraction where there is one (120 fps: ×¼, 240: ×⅛), as the speed menus of Photos and iMovie say it
  const fraction: Record<string, string> = { "0.5": "½", "0.25": "¼", "0.125": "⅛" };
  const x = fraction[String(s.slowmo.speed)] ? `×${fraction[String(s.slowmo.speed)]}` : speedText(s.slowmo.speed);
  return s.slowmo.on
    ? { on: true, label: x, title: `A cámara lenta (${x}). Pulsa para verlo a velocidad normal` }
    : { on: false, label: "×1", title: `A velocidad normal. Pulsa para verlo a cámara lenta (${x})` };
}

/** Shot `n` slow (at its speed, without its sound) or at normal speed until the server answers (`tm shot N --slow`);
 * on a pair, the video on `side`. */
export function slowLocal(b: Board, n: number, on: boolean, side?: Side): Board {
  if (side) {
    const k = side === "left" ? 0 : 1;
    return onSide(b, n, k, (x) =>
      x.slowmo ? { ...x, speed: on ? x.slowmo.speed : 1, sound: on ? false : x.sound, slowmo: { ...x.slowmo, on } } : x);
  }
  return {
    ...b,
    shots: b.shots.map((s) =>
      s.n === n && s.slowmo
        ? { ...s, speed: on ? s.slowmo.speed : 1, natural_audio: on ? 0 : s.natural_audio, slowmo: { ...s.slowmo, on } }
        : s,
    ),
  };
}

/** Shot `n`'s side `k` changed by `f` (a pair with a video). */
const onSide = (b: Board, n: number, k: number, f: (x: PairSide) => PairSide): Board => ({
  ...b,
  shots: b.shots.map((s) => (s.n === n && s.sides ? { ...s, sides: s.sides.map((x, i) => (i === k ? f(x) : x)) } : s)),
});

/** A pair's side `k` (0 left, 1 right): its sound switch, as `soundChip`; while the other side sounds, unavailable
 * (`blocked`: why, as tm says it). Null on a photo side or a shot that isn't a pair with a video. */
export function sideSoundChip(s: Shot, k: number): { on: boolean; label: string; title: string; blocked: string | null } | null {
  const x = s.sides?.[k];
  if (!x || x.kind !== "video") return null;
  if (x.sound) return { on: true, label: "Con su sonido", title: "Con su sonido. Pulsa para quitarlo", blocked: null };
  if (s.sides?.[1 - k]?.sound) {
    const why = `Ya suena el vídeo de la ${k === 0 ? "derecha" : "izquierda"}: quítale antes su sonido.`;
    return { on: false, label: "", title: why, blocked: why };
  }
  return { on: false, label: "", title: "Sin su sonido, solo la música. Pulsa para oírlo", blocked: null };
}

/** A pair's side `k`: its slow-motion switch, as a single clip's (`slowChip`). */
export function sideSlowChip(s: Shot, k: number): { on: boolean; label: string; title: string } | null {
  const x = s.sides?.[k];
  return x && x.kind === "video" && x.slowmo ? slowChip({ ...s, kind: "video", slowmo: x.slowmo }) : null;
}

/** Shot `n` without its ★ until the server answers, as tm will leave it (`tm shot N --unmust`). */
export function unmustLocal(b: Board, n: number): Board {
  return { ...b, shots: b.shots.map((s) => (s.n === n ? { ...s, must: false } : s)) };
}

/** Shot `n` with or without its sound until the server answers (on: its level, or 0,8 as tm does); on a pair, the
 * video on `side`. */
export function soundLocal(b: Board, n: number, on: boolean, side?: Side): Board {
  if (side) return onSide(b, n, side === "left" ? 0 : 1, (x) => ({ ...x, sound: on }));
  return {
    ...b,
    shots: b.shots.map((s) => (s.n === n ? { ...s, natural_audio: on ? s.natural_audio || 0.8 : 0 } : s)),
  };
}

// ---- The shot the page sees: tm changes nothing if its number now holds another (`tm shot --expect`) ----

/** A shot as tm's `--expect` names it: its uuid, and a pair's second photo («a+b»). */
export const shotKey = (s: Shot): string => s.uuid + (s.pair_uuid ? `+${s.pair_uuid}` : "");

// ---- Two photos in one shot (a pair), and back: `tm shot N --group left|right` and `--ungroup` ----

export type Side = "left" | "right";

/** A half of a pair as the user sees it: left or right; in a vertical montage, top or bottom (tm says left/right). */
export const halfName = (side: Side, tall: boolean): string =>
  tall ? (side === "left" ? "arriba" : "abajo") : side === "left" ? "izquierda" : "derecha";

/** An entry of the «…» menu's first section: what it does, why it can't (as tm says it, worked out here from the
 * board), the result in small (the pair's two pictures), the cards it joins (for the ring) and the call for tm. */
export type Regroup = {
  action: "group" | "ungroup";
  side?: Side;
  label: string;
  blocked: boolean;
  /** The second line: what it gives, or why not. */
  note: string;
  thumbs: [string | null, string | null];
  cards: string[];
  n: number;
  /** Grouping: the two photos the page sees together, left first («a+b», tm's `group_expect`); ungrouping: the pair. */
  expect: string;
};

/** A shot's length by name («S»), or its seconds when it isn't a named one. */
const lengthName = (b: Board, s: Shot): string =>
  lengthOptions(b, s).find((o) => o.selected)?.short ?? `${secs(s.seconds)} s`;

/** «Desagrupar»'s second line: each with the pair's length, or (a pair the user made) the second with its own again. */
function splitNote(b: Board, s: Shot): string {
  const first = lengthName(b, s);
  const own = s.pair_bars;
  const second = own != null && s.bars ? lengthName(b, { ...s, bars: own, seconds: (s.seconds / s.bars) * own }) : first;
  return second === first ? `Dos planos seguidos, cada uno en ${first}` : `Dos planos seguidos, en ${first} y ${second}`;
}

/** «dos fotos», «una foto y un vídeo» o «dos vídeos», as tm's `_two`. */
const two = (kinds: string[]): string =>
  ["dos fotos", "una foto y un vídeo", "dos vídeos"][kinds.filter((k) => k === "video").length];

/** What a pair holds: its sides' kinds (a pair of photos has none). */
const pairKinds = (s: Shot): string[] => s.sides?.map((x) => x.kind) ?? ["photo", "photo"];

/** Why shot `n` (from 1) can't be in a pair, as tm's `_single`: a card, a black, or a pair already. */
const notSingle = (b: Board, n: number): string | null => {
  const s = b.shots[n - 1];
  if (s.kind === "card" || s.kind === "black") return `El plano ${n} es ${s.kind === "card" ? "una tarjeta" : "un negro"}.`;
  return s.kind === "pair" || s.pair_uuid ? `El plano ${n} ya tiene ${two(pairKinds(s))}.` : null;
};

/** The first section of a shot's «…»: on a single photo, grouping with the one on each side (tm's `group_refusal`,
 * the same reasons in the same order); on a pair, «Desagrupar»; on a video, nothing. */
export function regroupOptions(b: Board, s: Shot): Regroup[] {
  const keys = shotKeys(b.shots).map((k) => `card:${k}`);
  const n = s.n;
  if (s.kind === "pair" && s.pair_uuid) {
    return [{
      action: "ungroup", label: "Desagrupar", blocked: !!b.needs_normalize,
      note: b.needs_normalize ? "Primero hay que redondear las duraciones." : splitNote(b, s),
      thumbs: [s.thumb, s.pair_thumb ?? null], cards: [keys[n - 1]], n, expect: shotKey(s),
    }];
  }
  if (s.kind !== "photo" && s.kind !== "video") return [];
  const parts = partsOf(b.shots);
  return (["left", "right"] as const).map((side) => {
    const m = n + (side === "left" ? -1 : 1);
    const label = `Agrupar con la de la ${side === "left" ? "izquierda" : "derecha"}`;
    const there = m >= 1 && m <= b.shots.length;
    const why = !there
      ? `El plano ${n} no tiene ningún plano a la ${side === "left" ? "izquierda" : "derecha"}.`
      : notSingle(b, m) ?? (parts[m - 1] !== parts[n - 1] ? `El plano ${m} es de otra parte.` : null)
        ?? (b.needs_normalize ? "Primero hay que redondear las duraciones." : null);
    const [lo, hi] = [Math.min(n, m), Math.max(n, m)];
    const left = b.shots[lo - 1];
    const right = b.shots[hi - 1];
    return {
      action: "group" as const, side, label, blocked: !!why,
      note: why ?? `Un plano con ${left.kind === "photo" && right.kind === "photo" ? "las dos fotos" : two([left.kind, right.kind])}, en ${lengthName(b, left)}`,
      thumbs: there ? [left.thumb, right.thumb] : [s.thumb, null],
      cards: there ? [keys[lo - 1], keys[hi - 1]] : [keys[n - 1]],
      n, expect: there ? `${left.uuid}+${right.uuid}` : shotKey(s),
    };
  });
}

/** «Deshacer» after `r` on `before`: the pair back to two (at the left one's place), or the two back to a pair. */
export function regroupUndo(r: Regroup, before: Board): { action: "group" | "ungroup"; n: number; side?: Side; expect: string } {
  if (r.action === "ungroup") return { action: "group", n: r.n, side: "right", expect: r.expect };
  const lo = r.side === "left" ? r.n - 1 : r.n;
  return { action: "ungroup", n: lo, expect: `${before.shots[lo - 1].uuid}+${before.shots[lo].uuid}` };
}

/** The notice: what it became and how much shorter or longer the montage is now. */
export function regroupToast(r: Regroup, before: Board, after: Board): string {
  const d = secs(Math.abs((after.total_s ?? 0) - (before.total_s ?? 0)));
  if (r.action === "ungroup") return `Dos planos · el montaje dura ${d} s más`;
  const n = r.side === "left" ? r.n - 1 : r.n;
  const pair = after.shots[n - 1];
  return `Plano ${n} con ${two(pair ? pairKinds(pair) : ["photo", "photo"])} · el montaje dura ${d} s menos`;
}

/** For an add at `to`: the shot there now, or the last one when it goes at the end. */
export const addExpect = (b: Board, to: number): string | undefined => {
  const at = b.shots[Math.min(to, b.shots.length) - 1];
  return at ? shotKey(at) : undefined;
};

/** «Añadir» from «Fuera»: no place (tm puts it by its capture time), and the last shot the page sees as `--expect`. */
export const addAuto = (b: Board): { expect?: string } => {
  const last = b.shots.at(-1);
  return last ? { expect: shotKey(last) } : {};
};

/** A popover opened on `s` is stale: its number holds another shot in `b` (Claude saved, or a change landed). */
export const shotGone = (b: Board, s: Shot): boolean => {
  const now = b.shots[s.n - 1];
  return !now || shotKey(now) !== shotKey(s);
};

/** «0:14»; over an hour, «1:02:03». */
export function fmtClip(s: number): string {
  const t = Math.max(0, Math.round(s));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** tm's sentence when a card or a black would leave the silence between the song and the theme. */
export const QUIET_ONLY = "Un cartel o un negro solo puede ir en el silencio entre la canción y el tema.";

/** Why moving shot `from` to `to` (both from 1) can't be done here (null: it can, or it's tm's to say): a card or a
 * black stays in the silence, the run of `silent` shots it is in. */
export function quietOnly(b: Board, from: number, to: number): string | null {
  const s = b.shots[from - 1];
  if (!s || (s.kind !== "card" && s.kind !== "black")) return null;
  const quiet = b.shots.filter((x) => x.silent).map((x) => x.n);
  if (!quiet.length) return QUIET_ONLY;
  return to >= Math.min(...quiet) && to <= Math.max(...quiet) ? null : QUIET_ONLY;
}

/** A shot in the silence after the song: its seconds, read, not offered (Claude sets them: `seconds`). */
export const silentLength = (s: Shot): string | null => (s.silent ? `${secs(s.seconds)} s` : null);

/** What the card's picture shows: a pair's two photos side by side, any other shot its own thumb. */
export const pictures = (s: Shot): string[] =>
  s.kind === "card" || s.kind === "black" ? [] :
  [s.thumb, s.kind === "pair" ? s.pair_thumb : null].filter((x): x is string => !!x);

/** The part of the whole clip a video shot uses, in percent (0–100) of the range bar; null for photos. */
export function clipRange(s: Shot): { in: number; out: number } | null {
  if (s.kind !== "video" || !s.clip_s || s.clip_s <= 0 || s.src_in == null || s.src_out == null) return null;
  const pct = (x: number) => Math.min(100, Math.max(0, (x / s.clip_s!) * 100));
  const lo = pct(s.src_in);
  return { in: lo, out: Math.max(lo, pct(s.src_out)) };
}

// ---- Sliding a video's window along its clip (the «slip» edit): same length and speed, another part of the clip ----

/** Steps of a drag, and of ←/→ on the bar. */
const SLIDE_STEP = 0.05;
export const NUDGE_S = 0.5;

/** The window's start kept inside the clip (0 … clip − its length), in steps of 0,05 s; null for a photo. */
function clampStart(s: Shot, start: number): number | null {
  if (s.kind !== "video" || !s.clip_s || s.src_in == null || s.src_out == null) return null;
  const top = Math.max(0, s.clip_s - (s.src_out - s.src_in));
  return round(Math.min(top, Math.max(0, Math.round(start / SLIDE_STEP) * SLIDE_STEP)));
}

/** Where the window starts after a drag of `dx` px on a bar `width` px wide (the whole clip), from `from`. */
export const slideStart = (s: Shot, from: number, dx: number, width: number): number | null =>
  clampStart(s, from + (dx / (width || 1)) * (s.clip_s ?? 0));

/** ←/→ on the focused bar: half a second earlier (−1) or later (1). */
export const nudge = (s: Shot, from: number, dir: -1 | 1): number => clampStart(s, from + dir * NUDGE_S) ?? from;

/** «0:41–0:45»: the clip time the window covers. */
export const windowText = (start: number, length: number): string => `${fmtClip(start)}–${fmtClip(start + length)}`;

/** Shot `n`'s window from `start`, same length (the server answers with the rest). */
export function slideLocal(b: Board, n: number, start: number): Board {
  return {
    ...b,
    shots: b.shots.map((s) =>
      s.n === n && s.src_in != null && s.src_out != null ? { ...s, src_in: start, src_out: round(start + s.src_out - s.src_in) } : s,
    ),
  };
}

/** «Usa de 0:03 a 0:08 de 0:14», plus the freeze sentence if the clip runs out; "" for photos. */
export function clipText(s: Shot): string {
  if (s.kind !== "video" || s.clip_s == null || s.src_in == null || s.src_out == null) return "";
  const used = `Usa de ${fmtClip(s.src_in)} a ${fmtClip(s.src_out)} de ${fmtClip(s.clip_s)}`;
  return [used, freezeText(s)].filter(Boolean).join(". ");
}

const speedText = (x: number) => `×${(Math.round(x * 100) / 100).toString().replace(".", ",")}`;

/** A frozen end under 0,05 s is a frame or two: not worth a chip. */
const frozen = (s: Shot): boolean => (s.hold_s ?? 0) > 0.05;

const freezeText = (s: Shot): string =>
  frozen(s) ? `Se congela el final: el vídeo solo da para ${secs(s.footage_s ?? s.seconds - s.hold_s!)} s` : "";

export type Badge = {
  kind: "must" | "photo" | "pair" | "video" | "slow" | "fast" | "hold" | "before";
  /** The visible text, if any («0:14», «×0,5», «antes 3,1 s»). */
  label: string;
  /** The full sentence: the tooltip and the accessible name. */
  title: string;
};

/**
 * What a card says about its shot, in the order the chips show it: ★, the media chip (photo or pair; for a video, slow or fast, a frozen end, then
 * its length), and `before` (the length the first rounding changed) until the user reads the notice.
 */
export function badges(s: Shot, before?: number): Badge[] {
  const out: Badge[] = [];
  if (s.kind === "card" || s.kind === "black") return out;
  if (s.must) out.push({ kind: "must", label: "", title: "No puede faltar" });
  if (s.kind === "photo") out.push({ kind: "photo", label: "", title: "Foto" });
  if (s.kind === "pair") out.push({ kind: "pair", label: "", title: "Dos fotos" });
  if (s.kind === "video") {
    if (s.slowmo) {
      // a slow-motion clip: its own switch says it (`slowChip`)
    } else if (s.speed != null && s.speed < 0.97) {
      out.push({ kind: "slow", label: speedText(s.speed), title: `Cámara lenta ${speedText(s.speed)}` });
    } else if (s.speed != null && s.speed > 1.03) {
      out.push({ kind: "fast", label: speedText(s.speed), title: `Acelerado ${speedText(s.speed)}` });
    }
    if (frozen(s)) out.push({ kind: "hold", label: "", title: freezeText(s) });
    if (s.clip_s != null) {
      out.push({ kind: "video", label: fmtClip(s.clip_s), title: `Vídeo de ${fmtClip(s.clip_s)}` });
    }
  }
  if (before != null) out.push({ kind: "before", label: `antes ${secs(before)} s`, title: `Antes duraba ${secs(before)} s` });
  return out;
}

export type Strip = {
  /** Seconds the strip spans: the montage (past the song end too). */
  span: number;
  sections: { a: number; b: number; kind: "high" | "calm" | "silence" | "gone" }[];
  shots: { n: number; a: number; b: number }[];
};

/**
 * The song's quiet and intense stretches up to `end` (seconds of the montage), neighbours of a kind merged. The list
 * may also carry one stretch per other audio (kind «replace» or «over», with its `id` and `title`: `tm.board._song`),
 * which is not a quiet or intense stretch and is left out here.
 */
export function songSpans(sections: Section[], end: number): { a: number; b: number; kind: "high" | "calm" | "silence" }[] {
  const out: { a: number; b: number; kind: "high" | "calm" | "silence" }[] = [];
  // the silence after the song (`music_out`) in its place among them (tm sends it after the song's)
  for (const x of [...sections].sort((p, q) => p.start - q.start)) {
    if (x.kind !== "high" && x.kind !== "calm" && x.kind !== "silence") continue;
    const a = Math.max(0, x.start);
    const e = Math.min(end, x.end);
    if (e <= a) continue;
    const last = out.at(-1);
    if (last && last.kind === x.kind) last.b = e;
    else out.push({ a, b: e, kind: x.kind });
  }
  return out;
}

/** A stretch's name under the song (the storyboard's strip and Borrador's lane). */
export const spanLabel = (kind: Section["kind"]): string =>
  kind === "high" ? "Intensa" : kind === "silence" ? "Silencio" : "Tranquila";

/** A stretch's name is shown only where it fits: 56 px of the strip's width. */
export const labelFits = (a: number, b: number, span: number, width: number): boolean => ((b - a) / (span || 1)) * width >= 56;

/** The song strip: quiet / intense stretches (neighbours of a kind merged), what runs past the song, and the shots. */
export function songStrip(b: Board): Strip {
  const total = b.total_s ?? b.shots.at(-1)?.t_out ?? 0;
  const songEnd = Math.max(0, total - b.overflow_s);
  const sections: Strip["sections"] = songSpans(b.song?.sections ?? [], songEnd);
  if (b.overflow_s > 0.05) sections.push({ a: songEnd, b: total, kind: "gone" });
  return { span: total, sections, shots: b.shots.map((s) => ({ n: s.n, a: s.t_in, b: s.t_out })) };
}

export type Tempo = { perMinute: number; bar: number; steps: (Step & { seconds: number })[] };

/**
 * Beats per minute and a bar's seconds from the board's own grid (all its beats over its seconds; `song.bpm` is the
 * estimator's and drifts on real songs), and what Corto, Normal and Largo are in bars and seconds.
 */
export function tempo(b: Board): Tempo | null {
  const bpb = b.song?.bpb;
  // the song's own shots: those that start before a closing theme takes over (they count the theme's beats)
  const takeover = Math.min(Infinity, ...(b.song?.sections ?? []).filter((x) => x.kind === "replace").map((x) => x.start));
  const own = b.shots.filter((s) => s.t_in < takeover - 0.01);
  const beats = own.reduce((n, s) => n + (s.beats ?? 0), 0);
  const seconds = own.reduce((n, s) => n + (s.beats ? s.seconds : 0), 0);
  const ref = own.find((s) => s.beats && s.bars);
  if (!bpb || !beats || !seconds || !ref) return null;
  const beat = seconds / beats;
  const unit = cortoBars(b) ?? 1;
  return {
    perMinute: Math.round(60 / beat),
    bar: round(beat * bpb, 100),
    // Muy muy corto and Muy corto only where they are offered; `bars` here are whole bars (½ for XXS)
    steps: lengthSteps(b)
      .filter((k) => (k.short === "XXS" ? !xxsBlock(b) : k.short !== "XS" || !veryShortBlock(b)))
      .map((k) => ({
        label: k.label,
        short: k.short,
        bars: k.bars * unit,
        seconds: round(k.bars * unit * bpb * beat, 100),
      })),
  };
}

/**
 * The shot that sounds at `frame`: the last one that has begun (past the end, the last one). In frames, as the props
 * place each shot (`round(t_in × fps)`, tm/render.py).
 */
export function playingShot(b: Board, frame: number, fps: number): Shot | undefined {
  return b.shots.findLast((s) => Math.round(s.t_in * fps) <= frame) ?? b.shots[0];
}

/** `shot` of `from` in `to`: the same uuid, and the same turn of it when a clip appears more than once. */
export function sameShotIn(from: Board, shot: Shot, to: Board): Shot | undefined {
  const turn = from.shots.filter((s) => s.uuid === shot.uuid).indexOf(shot);
  return to.shots.filter((s) => s.uuid === shot.uuid)[turn];
}

/** tm's one-time notices among a change's warnings (a shot lowered because its video can't fill it). */
export const notices = (warnings: string[]): string[] => warnings.filter(isNotice);

/** What an XXS throws off (tm's `xxs_issues`): later cuts half a bar off, or an XXS opening or closing the montage. */
const XXS_WARNING = /^(Desde el plano \d+ los cortes caen a mitad de compás|Un XXS no abre ni cierra un montaje|«.+» entra a mitad de compás de la canción)/;

/** The warnings shown by the board: the notices, and what an XXS throws off. The rest are notes for Claude. */
export const boardWarnings = (warnings: string[]): string[] => warnings.filter((w) => isNotice(w) || XXS_WARNING.test(w));

// ---- Changes Claude hasn't heard about: kept by the page, per montaje, and sent in one batch ----

export type Pending = {
  items: { text: string; uuid?: string }[];
  /** Each shot's length when its first line went in: back there, the line goes. */
  start: Record<string, number>;
};

export const emptyPending = (): Pending => ({ items: [], start: {} });

/** What `addLength` collapses a shot's lines by: its uuid, or its card (`uuid@turn`) when the clip is used twice, so
 * one use's lines never swallow the other's. */
export function lengthKey(b: Board, shot: Shot): string {
  if (b.shots.filter((s) => s.uuid === shot.uuid).length === 1) return shot.uuid;
  return shotKeys(b.shots)[b.shots.indexOf(shot)] ?? shot.uuid;
}

/** A shot's new length: only its last line stays, and none once it is back where the list found it. */
export function addLength(p: Pending, uuid: string, from: number, to: number, text: string): Pending {
  const start = p.start[uuid] ?? from;
  const items = p.items.filter((i) => i.uuid !== uuid);
  if (to !== start && text) items.push({ text, uuid });
  return { items, start: { ...p.start, [uuid]: start } };
}

/** Moves: in order, every one (moving a shot back and forth is two changes). */
export function addLines(p: Pending, lines: string[]): Pending {
  return { ...p, items: [...p.items, ...lines.filter((t) => t.trim()).map((text) => ({ text }))] };
}

/** The rounding and tm's notices: once (another answer may repeat a notice already on the list). */
export function addOnce(p: Pending, lines: string[]): Pending {
  return addLines(
    p,
    [...new Set(lines)].filter((t) => !p.items.some((i) => i.text === t)),
  );
}

export const pendingLines = (p: Pending): string[] => p.items.map((i) => i.text);

/** After Claude got `sent`: what came in meanwhile stays; a shot with no line left starts again from where it is. */
export function dropSent(p: Pending, sent: string[]): Pending {
  const left = [...sent];
  const items = p.items.filter((i) => {
    const k = left.indexOf(i.text);
    if (k < 0) return true;
    left.splice(k, 1); // as many copies as were sent: the same move made again meanwhile stays
    return false;
  });
  const start = Object.fromEntries(Object.entries(p.start).filter(([uuid]) => items.some((i) => i.uuid === uuid)));
  return { items, start };
}

const pendingKey = (slug: string) => `tm-edits:${slug}`;

export function readPending(
  slug: string,
  storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage,
): Pending {
  try {
    const raw = JSON.parse(storage?.getItem(pendingKey(slug)) ?? "null");
    if (raw && Array.isArray(raw.items) && raw.items.every((i: { text?: unknown }) => typeof i?.text === "string")) {
      return { items: raw.items, start: raw.start && typeof raw.start === "object" ? raw.start : {} };
    }
  } catch {
    // broken or blocked: nothing pending
  }
  return emptyPending();
}

export function writePending(
  slug: string,
  p: Pending,
  storage: Pick<Storage, "setItem"> | undefined = globalThis.localStorage,
): void {
  try {
    storage?.setItem(pendingKey(slug), JSON.stringify(p));
  } catch {
    // private mode or full: the list lives until the page closes
  }
}
