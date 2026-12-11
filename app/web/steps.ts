// Imprescindibles, Qué escuchar, Música, Guion, Storyboard, Estilo, Borrador and Final: what tm's readings say, in
// the user's words. Pure: the screens only draw it.
import { type Song as BoardSong, songSpans, spanLabel } from "./board.ts";
import { draftReviewed } from "../server/board.ts";
import { REOPEN_LABELS, reviewNames } from "../server/reopen.ts";
import { type FeedItem, kindLabel, nameOf } from "./store.ts";

/** One must-have as `tm must --json` gives it (thumb already a `/media` URL). */
export type MustItem = {
  text: string;
  note?: string | null;
  uuid?: string | null;
  kind?: "photo" | "video" | null;
  thumb: string | null;
  duration: number | null;
  window?: [number, number] | null;
  found: boolean;
  /** What the user said it isn't («No es este»): Claude doesn't pick those again. */
  rejected?: string[];
  /** For the big view: when, where, and a downloaded video's file (`/media`). */
  created?: string | null;
  place?: string | null;
  original?: string | null;
};
export type MustsView = { searched: boolean; ok: boolean; items: MustItem[] };

export type Said = { start: number; end: number; text: string };
export type ListenItem = {
  uuid: string;
  why: string;
  thumb: string | null;
  duration: number | null;
  heard: boolean;
  said: Said[];
  /** What is shown: the user's decision, else Claude's hint, else off. */
  use: boolean;
  use_sound: boolean | null;
  hint: boolean | null;
  /** For the big view: when, where, and the downloaded video's file (`/media`). */
  created?: string | null;
  place?: string | null;
  original?: string | null;
};
/** The server's memory of the last listening (null: none since it started). */
export type Listening = { done: number; total: number; failed: { uuid: string; why: string; reason: string }[]; running: boolean };
export type ListenView = { proposed: boolean; ok: boolean; items: ListenItem[]; listening: Listening | null };

export type Song = {
  id: string;
  title: string;
  reason: string;
  status: string;
  bpm: number | null;
  window: [number, number];
  window_s: number;
  /** The energy inside the stretch, 0–1. */
  env: number[];
  file: string | null;
  duration: number | null;
  image: string | null;
};
export type MusicView = { chosen: string | null; favorite: string | null; items: Song[]; audio?: AudioView | null };

export type AudioMode = "replace" | "over";
export type AudioTransition = "cut" | "crossfade";
/** How an audio comes in until the user picks: a theme that replaces the song fades in, an effect over it cuts. */
export const audioTransition = (mode: AudioMode): AudioTransition => (mode === "over" ? "cut" : "crossfade");
/** One of the montaje's other audios (`tm audio ls --json`): where it starts, how, and what it spans (null: silent). */
export type AudioItem = {
  n: number;
  id: string;
  title: string;
  window: [number, number];
  at: { shot: number; bar?: number };
  mode: AudioMode;
  transition: AudioTransition;
  gain: number;
  span: [number, number] | null;
  problem: string | null;
};
/** «Otros audios»: the items, the songs that can be added, and the shots and parts to place them on. */
export type AudioView = {
  items: AudioItem[];
  songs: { id: string; title: string; duration: number }[];
  shots: number;
  parts: { title: string; first: number }[];
  fixed: boolean;
  /** Each shot as the app names it (`uuid` or `uuid+pair`): what an add says it sees at `at`. */
  keys: string[];
};

/** «desde el plano 31», «desde el plano 31 y 2 compases». */
export const audioFrom = (at: AudioItem["at"]): string =>
  `desde el plano ${at.shot}` + (at.bar ? ` y ${at.bar} ${at.bar > 1 ? "compases" : "compás"}` : "");

/** A screen takes decisions only on its own step and until the user has answered it; otherwise it shows what was decided. */
export const live = (step: string | null, own: "must" | "listen" | "music", ok: boolean): boolean => step === own && !ok;

/** «20 s», «1 min 33 s», «2 min». */
export function lengthText(seconds: number): string {
  const s = Math.round(seconds);
  if (s < 60) return `${s} s`;
  const rest = s % 60;
  return rest ? `${Math.floor(s / 60)} min ${rest} s` : `${s / 60} min`;
}

/** «0:04», «1:33». */
export const clock = (seconds: number): string => {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** Where Claude found it: «Vídeo de 1 min 33 s, del 0:04 al 1:33», «Foto», «Sin encontrar»; its note after a comma. */
export function whereText(item: MustItem): string {
  let where: string;
  if (!item.found) where = "Sin encontrar";
  else if (item.kind === "photo") where = "Foto";
  else {
    where = typeof item.duration === "number" ? `Vídeo de ${lengthText(item.duration)}` : "Vídeo";
    if (item.window) where += `, del ${clock(item.window[0])} al ${clock(item.window[1])}`;
  }
  const note = item.note?.trim();
  return note ? `${where}, ${note}` : where;
}

/** A «¿Quitar…?» or a hint field open on row n, for the must the user saw there. */
export type MustAsking = { n: number; what: "remove" | "reject"; text: string };

/** The open question, if its row still holds that must (and, for «No es este», still has a find); null otherwise. */
export function stillAsking(asking: MustAsking | null, items: MustItem[]): MustAsking | null {
  const m = asking && items[asking.n];
  if (!asking || !m || m.text !== asking.text) return null;
  return asking.what === "reject" && !m.found ? null : asking;
}

export function mustsTitle(view: MustsView): string {
  const total = view.items.length;
  if (!total) return "No me pediste nada en concreto";
  if (!view.searched) return "Todavía estoy buscándolos";
  const found = view.items.filter((m) => m.found).length;
  if (total === 1) return found ? "Lo he encontrado" : "No lo he encontrado";
  return found === total ? "Los he encontrado todos" : `He encontrado ${found} de ${total}`;
}

/**
 * - `waiting`: Claude hasn't proposed yet;
 * - `empty`: nothing worth hearing;
 * - `before`: the user picks which to hear;
 * - `running`: listening now;
 * - `after`: something was heard (saved: a reload keeps it) or a run ended, even if every video failed.
 */
export type ListenStage = "waiting" | "empty" | "before" | "running" | "after";

export function listenStage(view: ListenView): ListenStage {
  if (view.listening?.running) return "running";
  if (!view.proposed) return "waiting";
  if (!view.items.length) return "empty";
  if (view.items.some((it) => it.heard) || view.listening) return "after";
  return "before";
}

/** `locked`: the step is behind, so with nothing heard, it says so. `old`: a montaje from before this step. */
export function listenTitle(view: ListenView, locked = false, old = false): string {
  if (old) return "Este montaje es de antes de este paso";
  if (locked && !view.items.some((it) => it.heard)) return "No he escuchado ningún vídeo";
  if (!view.proposed) return "Estoy mirando qué hace falta escuchar";
  if (!view.items.length) return "No he visto nada que haga falta escuchar";
  return "En estos vídeos parece que se dice algo que importa";
}

/** What is said in a video, its phrases joined, in latin quotes; "" when nothing was understood. */
export function saidText(said: Said[]): string {
  const text = said
    .map((s) => s.text.trim())
    .filter(Boolean)
    .join(" ");
  return text ? `«${text}»` : "";
}

export const goLabel = (n: number): string => (n === 1 ? "Escuchar este" : `Escuchar estos ${n}`);

/**
 * After a run, the proposed videos still not heard: failed, switched off, or proposed later. tm skips the heard ones;
 * a video with no sound is left out, it would fail again.
 */
export function missing(view: ListenView): string[] {
  const silent = new Set((view.listening?.failed ?? []).filter((f) => failText(f.reason).quiet).map((f) => f.uuid));
  return view.items.filter((it) => !it.heard && !silent.has(it.uuid)).map((it) => it.uuid);
}

export const againLabel = (n: number): string => (n === 1 ? "Escuchar el que falta" : `Escuchar los ${n} que faltan`);

/**
 * Why a video couldn't be heard, in the user's words (tm's own reason goes in the tooltip). `quiet`: not a problem to
 * fix, the video simply has no sound.
 */
export function failText(reason: string): { text: string; quiet: boolean } {
  if (/vac[ií]o|empty|no audio|no tiene audio/i.test(reason)) return { text: "Este vídeo no tiene sonido", quiet: true };
  if (/^falta el original/i.test(reason.trim())) return { text: "No lo tengo descargado", quiet: false };
  return { text: "No he podido oírlo", quiet: false };
}

export type RunSlot = "heard" | "now" | "queued";

/**
 * While listening, where each row is. tm goes through the videos in the proposal's order: of the ones neither heard
 * nor failed (and not switched off here), the first `total - done` are this run's, the first of them in progress.
 */
export function runSlots(view: ListenView, off: ReadonlySet<string> = new Set()): Map<string, RunSlot> {
  const out = new Map<string, RunSlot>();
  const run = view.listening;
  if (!run?.running) return out;
  const failed = new Set(run.failed.map((f) => f.uuid));
  const todo = Math.max(0, run.total - run.done);
  let left = todo;
  for (const it of view.items) {
    if (it.heard) out.set(it.uuid, "heard");
    else if (!failed.has(it.uuid) && !off.has(it.uuid) && left > 0) {
      out.set(it.uuid, left === todo ? "now" : "queued");
      left--;
    }
  }
  return out;
}

const WORDS = ["", "Una", "Dos", "Tres", "Cuatro", "Cinco", "Seis"];

/** «Tres canciones para lo que se ve»: the number in words from one to six. */
export function songsTitle(n: number): string {
  const count = WORDS[n] ?? String(n);
  return `${count} ${n === 1 ? "canción" : "canciones"} para lo que se ve`;
}

/** «128 ppm, el tramo que usaría dura 42 s». */
export function songFacts(song: Song): string {
  const stretch = `el tramo que usaría dura ${lengthText(song.window_s)}`;
  return typeof song.bpm === "number" ? `${Math.round(song.bpm)} ppm, ${stretch}` : stretch.charAt(0).toUpperCase() + stretch.slice(1);
}

/** The next song `delta` away, going round. */
export const carousel = (i: number, n: number, delta: number): number => (n > 0 ? (((i + delta) % n) + n) % n : 0);

/** The carousel opens on the chosen song, else on Claude's favourite. */
export function startSong(view: MusicView): number {
  const at = (id: string | null) => (id ? view.items.findIndex((s) => s.id === id) : -1);
  const chosen = at(view.chosen);
  if (chosen >= 0) return chosen;
  return Math.max(0, at(view.favorite));
}

/**
 * One of the motif's shots in `tm guion --json` (thumb already a `/media` URL; caption: the shot's why; `n`: its number
 * in the montage, null if it is no shot of it).
 */
export type GuionShot = { uuid: string; n?: number | null; thumb: string | null; caption: string | null };
/**
 * A part of the story; `link` joins it to the next one («por eso», «pero»), null on the last. `start` and `seconds`:
 * where it starts on the storyboard's timeline and how long it lasts; null with no timeline (absent from a tm before).
 */
export type GuionPart = {
  title: string | null;
  music: string | null;
  what: string | null;
  link: string | null;
  thumb: string | null;
  start?: number | null;
  seconds?: number | null;
};
/** `tm guion --json`: with no `edit` yet, `{idea: null, parts: [], motif: null, shots: 0, total_s: null}`. */
export type GuionView = {
  idea: string | null;
  parts: GuionPart[];
  motif: { text: string | null; from: GuionShot | null; to: GuionShot | null } | null;
  shots: number;
  /** How long the montage lasts on the storyboard's timeline; null without one. */
  total_s?: number | null;
  approved: boolean;
};
/** `tm style --json`: the theme chosen and the ones there are, with the mockup's titles and lines. */
export type StyleView = { style: string | null; styles: { name: string; title: string; line: string }[]; approved: boolean };

/** Claude's words as a line of their own: the first letter up. */
export const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** How hard a part of the song hits, 1 (calm) to 4 (the drop): what colours its dot and its piece of the band. */
export type Energy = 1 | 2 | 3 | 4;
// the words of the scale, by how a word starts (tranquila/tranquilo, estallido/estalla); accents and case don't count
const ENERGY: [RegExp, Energy][] = [
  [/^(tranquil|intro)/, 1],
  [/^(respiro|final|cierre)/, 2],
  [/^subid/, 3],
  [/^(golpe|estall|fiesta)/, 4],
];
/**
 * A part's energy from its music role («Parte tranquila», «El golpe»): the first word of the scale in it decides
 * («Respiro y segundo golpe» is a respiro, «Fiesta final» a fiesta); none, level 2.
 */
export function energy(role: string | null): Energy {
  const words = (role ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[^\p{L}]+/u);
  for (const w of words) {
    const hit = ENERGY.find(([re]) => re.test(w));
    if (hit) return hit[1];
  }
  return 2;
}

/** A part on the song band: which part (its index in `parts`), where it starts and how wide it is (in % of the montage). */
export type BandSegment = { part: number; left: number; width: number; energy: Energy; label: string };
/**
 * The song band over the Guion: a segment a placed part, at its start and as wide as its seconds (in % of the
 * montage: with every part placed, the widths add up to 100), in time order, its colour from the energy, and its title
 * «¡Nos vamos! · El golpe · 0:16–1:00». A part tm couldn't place (no shot opens it) has no segment; time the spine
 * doesn't name stays a gap. Null with no timeline or no part placed.
 */
export function songBand(parts: GuionPart[], total: number | null | undefined): { total: number; segments: BandSegment[] } | null {
  if (!total || total <= 0) return null;
  const segments: BandSegment[] = [];
  parts.forEach((p, i) => {
    if (p.start == null || p.seconds == null) return;
    const role = p.music?.trim();
    segments.push({
      part: i,
      left: (p.start / total) * 100,
      width: (p.seconds / total) * 100,
      energy: energy(p.music),
      label: `${p.title?.trim() || `Parte ${i + 1}`}${role ? ` · ${role}` : ""} · ${clock(p.start)}–${clock(p.start + p.seconds)}`,
    });
  });
  if (!segments.length) return null;
  return { total, segments: segments.sort((a, b) => a.left - b.left) };
}

// the connectives the skill's links open with, longest first; any other link stands apart by its first word
const CONNECTIVES = ["y entonces", "hasta que", "así que", "por eso", "pero"];
/**
 * The link between two parts with its connective apart («por eso» · «, cuando…»), or else its first word: the page
 * sets it upright and bold. The rest keeps its own spacing and punctuation.
 */
export function linkLead(link: string | null): [string, string] | null {
  const t = link?.trim();
  if (!t) return null;
  const low = t.toLowerCase();
  const hit = CONNECTIVES.find((c) => low.startsWith(c) && !/\p{L}/u.test(t.charAt(c.length)));
  const n = hit ? hit.length : t.search(/\s|$/);
  return [t.slice(0, n), t.slice(n)];
}

/** Claude has written the script: tm's read of a montaje with no `edit` has nothing in it. */
export const guionWritten = (v: GuionView): boolean => v.shots > 0 || v.parts.length > 0 || !!v.idea?.trim();

/** The motif has something to show: its words, or one of the shots where it is sown or reaped. */
export const motifShown = (m: GuionView["motif"]): boolean => !!m && (!!m.text?.trim() || !!m.from || !!m.to);

/**
 * Guion and Estilo take decisions only on their own step, on a montaje of these steps (`flow` 2), until tm has saved
 * the approval. A montaje from before shows what there is.
 */
export const stepOpen = (s: { step: string | null; flow?: number }, own: "guion" | "style", approved: boolean): boolean =>
  (s.flow ?? 0) >= 2 && s.step === own && !approved;

/**
 * Guion's «Aprobar» waits while the user's comment is with a live Claude: approving now would approve the script they
 * just asked to change. Not with Claude off (nobody would change it), nor once the user chose «Aprobar sin esperar».
 */
export const guionWaits = (asked: boolean, claudeLive: boolean, noWait: boolean): boolean => asked && claudeLive && !noWait;

/**
 * The storyboard's approval:
 * - `old`: a montaje from before (`flow` 0), as it always was;
 * - `early`: opened from the rail before the script is approved: nothing to approve yet;
 * - `reviewing`: Claude's session is live and his `ready` on board after the script's approval hasn't come;
 * - `open`: the user can approve it;
 * - `locked`: approved; it plays, nothing moves.
 */
export type BoardMode = "old" | "early" | "reviewing" | "open" | "locked";

export function boardMode(m: {
  summary: { step: string; flow?: number; approved?: Partial<Record<string, string>>; reopened?: string | null } | null;
  feed: Pick<FeedItem, "kind" | "step" | "at">[];
  claudeLive: boolean;
}): BoardMode {
  const s = m.summary;
  if (!s || (s.flow ?? 0) < 2) return "old";
  if (s.approved?.board) return "locked";
  if (s.reopened === "board") return "open"; // reopened by the user: theirs to change, and «Listo» approves it
  const since = s.approved?.guion;
  if (s.step !== "board" || !since) return "early";
  // the server's nudge after a restart follows the same rule: a ready on board later than the script's approval
  const reviewed = m.feed.some((f) => f.kind === "ready" && f.step === "board" && Date.parse(f.at) > Date.parse(since));
  return m.claudeLive && !reviewed ? "reviewing" : "open";
}

/** A render's status as tm writes it (`render-<quality>.json`, `tm render-status --json`). */
export type RenderStatus = {
  state: "running" | "done" | "failed";
  phase: "preparing" | "rendering";
  /** The last «Rendered N/T» seen; null until the first. */
  frame: number | null;
  frames: number | null;
  error: string | null;
  pid?: number;
  pgid?: number | null;
  started?: string;
  ended?: string | null;
  path?: string;
  at?: string | null;
  /** «nativo» o «remotion»: con qué se está renderizando (`tm.config.render_engine`). */
  engine?: "nativo" | "remotion" | null;
  /** Lo que dijo tm al rehacerlo con Remotion porque el render nativo falló; null si no. */
  fallback?: string | null;
};

/** A version's lanes, as tm saved them with its render (thumbs as `/media` URLs). */
export type Lanes = {
  duration: number;
  shots: { n: number; t_in: number; t_out: number; thumb: string | null }[];
  song: BoardSong | null;
};
export type DraftVersion = { version: number; path: string; at: string; rev: number | null; lanes: Lanes | null; exists: boolean };
export type DraftComment = {
  id: number;
  version: number;
  /** The instant in the version (seconds); null: about the whole of it. */
  t: number | null;
  text: string;
  by: "albert" | "claude";
  at: string;
  /** The user's: gone to Claude with «Pedir cambios». Claude's notes are sent from the start. */
  sent: boolean;
  /** The version that was the last when it went (one left on an older version goes with the next request). */
  sent_in?: number;
  reply: string | null;
  resolved_in: number | null;
};
/** `tm draft --json` (each version's file and lane thumbs as `/media` URLs). */
export type DraftView = {
  versions: DraftVersion[];
  comments: DraftComment[];
  current: number | null;
  approved: string | null;
  status: RenderStatus | null;
  /** The user asked for changes on the current version and Claude hasn't brought the next one. */
  waiting: boolean;
};

/** `tm final --json` plus what the server adds: the file as a `/media` URL, its name, kind, length and resolution. */
export type FinalView = {
  path: string | null;
  exists: boolean;
  bytes: number | null;
  width: number | null;
  height: number | null;
  seconds: number | null;
  at: string | null;
  saved: { at: string; saved: string } | null;
  status: RenderStatus | null;
  approved_at: string | null;
  name: string | null;
  kind: string | null;
  target_seconds: number | null;
  resolution?: string;
};

/** «00:11,04» (`digits` 2) or «00:11,0» (1): never ahead of the video. */
export function timecode(t: number, digits: 1 | 2 = 2): string {
  const k = digits === 1 ? 10 : 100;
  const units = Math.floor(Math.max(0, t) * k + 1e-6);
  const s = Math.floor(units / k);
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${pad(Math.floor(s / 60))}:${pad(s % 60)},${pad(units % k, digits)}`;
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;
/** Where an instant falls on the lanes, in % of their width. */
const at = (t: number, duration: number) => round3(Math.min(100, Math.max(0, (t / duration) * 100)));

/** Planos: each shot's picture from its start, as wide as it lasts (in %). */
export function laneShots(l: Lanes): { n: number; thumb: string | null; left: number; width: number }[] {
  if (!(l.duration > 0)) return [];
  return l.shots.map((s) => ({ n: s.n, thumb: s.thumb, left: at(s.t_in, l.duration), width: round3(at(s.t_out, l.duration) - at(s.t_in, l.duration)) }));
}

/** Canción: its quiet and intense stretches over the montage (in %), named as in the storyboard. */
export function laneSong(l: Lanes): { left: number; width: number; kind: "high" | "calm" | "silence"; label: string }[] {
  if (!l.song || !(l.duration > 0)) return [];
  return songSpans(l.song.sections, l.duration).map((x) => ({
    left: at(x.a, l.duration),
    width: round3(at(x.b, l.duration) - at(x.a, l.duration)),
    kind: x.kind,
    label: spanLabel(x.kind),
  }));
}

/** Claude answered it: applied in a later version, or with his reason not to. */
export const isResolved = (c: DraftComment): boolean => c.resolved_in !== null || c.reply !== null;

/**
 * A note Claude left on the draft (a question for the user), not one of the user's changes: it never waits on Claude.
 */
export const isQuestion = (c: DraftComment): boolean => c.by === "claude" && !isResolved(c);

/**
 * Comentarios: a pin for each comment of this version with an instant: amber while Claude owes it, mint once
 * resolved, «note» for Claude's own questions.
 */
export function lanePins(comments: DraftComment[], version: number, duration: number): { id: number; left: number; kind: "open" | "done" | "note"; t: number }[] {
  if (!(duration > 0)) return [];
  return comments
    .filter((c): c is DraftComment & { t: number } => c.version === version && typeof c.t === "number")
    .map((c) => ({ id: c.id, left: at(c.t, duration), kind: isQuestion(c) ? "note" : isResolved(c) ? "done" : "open", t: c.t }));
}

/** «2 pendientes, 1 resuelto», «1 pregunta, 2 resueltos»: only what there is; Claude's questions apart. */
export function commentsLine(comments: DraftComment[]): string {
  const questions = comments.filter(isQuestion).length;
  const done = comments.filter(isResolved).length;
  const open = comments.length - questions - done;
  const parts = [
    questions && `${questions} ${questions === 1 ? "pregunta" : "preguntas"}`,
    open && `${open} ${open === 1 ? "pendiente" : "pendientes"}`,
    done && `${done} ${done === 1 ? "resuelto" : "resueltos"}`,
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : "Sin comentarios";
}

export const authorOf = (c: DraftComment): string => (c.by === "albert" ? "Tú" : "Claude");
export const replyBy = (c: DraftComment): string => (c.resolved_in !== null ? `Claude, resuelto en v${c.resolved_in}` : "Claude");

/**
 * What «Pedir cambios» sends: the user's comments not sent yet, on the current version or left on an older one (the
 * server sends the same).
 */
export const toSend = (comments: DraftComment[], current: number | null): number[] =>
  current === null ? [] : comments.filter((c) => c.by === "albert" && c.version <= current && !c.sent).map((c) => c.id);

/** The user's comment from an older version that goes with this version's request (unsent on the last one, or sent with it). */
const olderFor = (c: DraftComment, chosen: number, current: number | null) =>
  c.by === "albert" && c.version < chosen && (c.sent ? (c.sent_in ?? c.version) === chosen : chosen === current);

/**
 * A version's thread: its own comments in the order they happen in the video (the ones about the whole of it at the
 * end), then the user's from an older version that go with its request, oldest first. Their instants are on that
 * version.
 */
export function thread(comments: DraftComment[], chosen: number, current: number | null): DraftComment[] {
  const own = comments.filter((c) => c.version === chosen).sort((a, b) => (a.t ?? Infinity) - (b.t ?? Infinity) || a.id - b.id);
  return [...own, ...comments.filter((c) => olderFor(c, chosen, current)).sort((a, b) => a.id - b.id)];
}

/** The tag of an older version's comment in another version's thread: «En la v1, sin enviar», «De la v1»; else null. */
export const olderTag = (c: DraftComment, chosen: number): string | null =>
  c.version < chosen ? (c.sent ? `De la v${c.version}` : `En la v${c.version}, sin enviar`) : null;

/**
 * Borrador takes comments and an approval only on its step, on a montaje of these steps (`flow` 2), until tm has saved
 * the approval (the server's `draftOpen`). A montaje from before shows its draft.
 */
export const draftOpen = (s: { step: string | null; flow?: number }, v: Pick<DraftView, "approved">): boolean =>
  (s.flow ?? 0) >= 2 && s.step === "draft" && !v.approved;

const NEXT = "Claude está haciendo la versión siguiente…";
export const REVIEWING = "Claude lo está revisando…";
const NEXT_FAILED = "La versión que pediste no se ha podido renderizar: Claude tiene que volver a hacerla";

/**
 * Why «Aprobar borrador» is off (what tm or the server would refuse), or null: until Claude says `ready` on the draft
 * after its last version (`feed`), he is still reviewing it. tm's other refusal comes back as its sentence.
 */
export function approveBlock(
  v: Pick<DraftView, "waiting" | "status" | "current" | "versions">,
  chosen: number | null,
  feed: Pick<FeedItem, "kind" | "step" | "at">[],
): string | null {
  if (v.status?.state === "running") return NEXT;
  if (v.waiting) return v.status?.state === "failed" ? NEXT_FAILED : NEXT;
  if (chosen !== v.current) return "Este no es el último borrador";
  const last = v.versions.at(-1);
  if (last && !draftReviewed(feed, last.at)) return REVIEWING;
  return null;
}

/** Why «Pedir cambios» is off: the next version renders (what the user asks now would land on the one it replaces). */
export const changesBlock = (status: Pick<RenderStatus, "state"> | null): string | null =>
  status?.state === "running" ? "Claude está renderizando la versión siguiente: espera a que termine para pedir más cambios." : null;

/**
 * The instant a comment is about: where the video was at its first letter, kept while the user writes even if the
 * video moves on; none once the field is empty again.
 */
export const anchorFor = (before: string, after: string, anchor: number | null, now: number): number | null =>
  !after ? null : !before ? now : anchor;

/**
 * What «Pedir cambios» does, in order: the words still in the field are saved first (as one more comment, at its
 * instant) and everything unsent goes; with nothing unsent, Claude's last request again while he owes the next
 * version; else a field to say it in words.
 */
export function changesPlan(text: string, v: Pick<DraftView, "comments" | "current" | "waiting">): ("save" | "send" | "ask")[] {
  if (text.trim()) return ["save", "send"];
  if (toSend(v.comments, v.current).length || v.waiting) return ["send"];
  return ["ask"];
}

/** The render as the screen shows it: an event newer than its own read (`base`: the count when it began), else the read's. */
export const newestStatus = <S extends { n: number }>(news: S | undefined, base: number, own: RenderStatus | null): S | RenderStatus | null =>
  news && news.n > base ? news : own;

/** Where a pointer at `x` falls on a scrub surface from `left`, `width` wide: its instant, inside the video. */
export function timeAt(x: number, left: number, width: number, duration: number): number {
  if (!(width > 0) || !(duration > 0)) return 0;
  return Math.round(Math.min(duration - 0.01, Math.max(0, ((x - left) / width) * duration)) * 1000) / 1000;
}

/** A scrub slider's keys: ←/→ (and ↑/↓) a second, ⇧ five; PageUp/PageDown ten; Home/End. Null: not its key. */
export function scrubKey(e: { key: string; shiftKey: boolean }, t: number, duration: number): number | null {
  if (!(duration > 0)) return null;
  const end = Math.max(0, duration - 0.05);
  const step = e.shiftKey ? 5 : 1;
  const by: Record<string, number> = { ArrowRight: step, ArrowUp: step, ArrowLeft: -step, ArrowDown: -step, PageUp: 10, PageDown: -10 };
  if (e.key === "Home") return 0;
  if (e.key === "End") return end;
  if (!(e.key in by)) return null;
  return Math.round(Math.min(end, Math.max(0, t + by[e.key])) * 1000) / 1000;
}

/** A video's control bar: always while paused or scrubbing; while playing, until the pointer has been still a while. */
export const barShown = (s: { playing: boolean; idle: boolean; scrubbing: boolean }): boolean => !s.playing || !s.idle || s.scrubbing;

/** How far a finger goes sideways before a press on a scrub surface becomes a drag (less is a tap or a scroll). */
const SLOP = 6;

/**
 * What a pointer event on a scrub surface (the lanes, the strip, the video's bar) does, given its press (`x0`, `y0`),
 * whether it is a finger and whether the drag `started`:
 * - a mouse starts on the press (it seeks there), as any player does;
 * - a finger waits: the page may be scrolling (the lanes and the strip let vertical pans through). It starts once it
 *   has moved sideways past a few pixels, more than up or down; lifted without that, it is a tap (one seek, there);
 * - a cancel (the browser took the touch to scroll) abandons a drag that started: its time and play state come back.
 */
export function scrubStep(
  g: { touch: boolean; x0: number; y0: number; started: boolean },
  e: { type: "down" | "move" | "up" | "cancel"; x: number; y: number },
): "start" | "seek" | "wait" | "end" | "tap" | "abandon" | "ignore" {
  if (e.type === "cancel") return g.started ? "abandon" : "ignore";
  if (e.type === "up") return g.started ? "end" : g.touch ? "tap" : "ignore";
  if (g.started) return e.type === "move" ? "seek" : "wait";
  if (e.type === "down") return g.touch ? "wait" : "start";
  const dx = Math.abs(e.x - g.x0);
  return dx >= SLOP && dx > Math.abs(e.y - g.y0) ? "start" : "wait";
}

/**
 * What Enter does in a message field: it sends; with ⇧ or ⌥ it breaks the line (Messages, Slack, Claude.ai). A word
 * still being composed with an input method keeps the key.
 */
export function enterKey(e: { key: string; shiftKey: boolean; altKey: boolean; isComposing: boolean }): "send" | "newline" | null {
  if (e.key !== "Enter" || e.isComposing) return null;
  return e.shiftKey || e.altKey ? "newline" : "send";
}

/** What a key does to a video: play/pause on the page itself; ←/→ a second back or on (⇧: five) anywhere but a field. */
export function playKey(
  e: { key: string; shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean },
  on: "page" | "player" | "field" | "other",
): { toggle: true } | { by: number } | null {
  if (e.altKey || e.ctrlKey || e.metaKey || on === "field") return null;
  // inside a player (its play or full-screen button, or the player gone full screen), Space plays and pauses too
  if (e.key === " ") return on === "page" || on === "player" ? { toggle: true } : null;
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") return { by: (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 5 : 1) };
  return null;
}

/** A render under way: «Fotograma 120 de 900» with its share done, else its phase (and no share: the bar just moves). */
export function renderProgress(st: Pick<RenderStatus, "phase" | "frame" | "frames" | "fallback">): { text: string; pct: number | null } {
  // rehecho con Remotion: tarda unas seis veces más que el nativo, y que se sepa por qué
  const why = st.fallback ? " · con Remotion, más lento: el render nativo falló" : "";
  if (st.frames && st.frames > 0 && st.frame !== null && st.frame !== undefined) {
    const n = Math.min(st.frame, st.frames);
    return { text: `Fotograma ${n} de ${st.frames}${why}`, pct: n / st.frames };
  }
  return { text: (st.phase === "preparing" ? "Preparando los planos…" : "Renderizando…") + why, pct: null };
}

export type RenderQuality = "draft" | "final";
const NAME: Record<RenderQuality, string> = { draft: "el borrador", final: "el final" };

/** The render of a montaje that is running now (the draft first), from the `render` events; null when none. */
export function activeRender<S extends RenderStatus>(renders: Partial<Record<RenderQuality, S>> | undefined): { quality: RenderQuality; status: S } | null {
  for (const quality of ["draft", "final"] as const) {
    const status = renders?.[quality];
    if (status?.state === "running") return { quality, status };
  }
  return null;
}

/** The top bar's pill: «Renderizando el borrador 34 %»; with no frame count yet, the phase. */
export function renderPill(r: { quality: RenderQuality; status: Pick<RenderStatus, "phase" | "frame" | "frames"> }): string {
  const p = renderProgress(r.status);
  const base = `Renderizando ${NAME[r.quality]}`;
  if (p.pct !== null) return `${base} ${Math.round(p.pct * 100)} %`;
  return r.status.phase === "preparing" ? `${base} · preparando los planos` : base;
}

/** Why «Renderizar el final» is off while a draft renders (the sentence tm and the server say too), or null. */
export const finalBlock = (draft: Pick<RenderStatus, "state"> | undefined): string | null =>
  draft?.state === "running" ? "Claude está renderizando un borrador: espera a que termine." : null;

/** Borrador shows the render going on instead of a video: when it is open and has none yet, or on an old montaje. */
export const showsRunning = (v: { open: boolean; versions: number; running: boolean }): boolean =>
  v.running && (v.open ? v.versions === 0 : true);

/** Why a render failed, in the user's words; tm's own text (with the log's tail) goes in the tooltip. */
export function renderFailure(error: string | null | undefined): string {
  const first = (error ?? "").split("\n")[0].trim();
  if (!first) return "El render ha fallado.";
  if (first.startsWith("El render se cortó")) return "El render se cortó antes de acabar.";
  if (first.startsWith("Remotion falló")) return "Remotion no ha podido hacer el vídeo.";
  if (first.startsWith("El render se paró")) return "El render se paró antes de acabar.";
  if (first.startsWith("El vídeo quedó en")) return "El vídeo está hecho, pero no he podido apuntarlo en el montaje.";
  const line = capital(first.length > 160 ? `${first.slice(0, 159)}…` : first);
  return /[.…!?]$/.test(line) ? line : `${line}.`;
}

export type FinalStage = "running" | "failed" | "ready" | "none";

/**
 * - `running`: a render under way;
 * - `failed`: the last render failed (newer than the finished final, if there is one);
 * - `ready`: a finished final whose file is there;
 * - `none`: no final and nothing rendering (Marruecos, or a launch that got lost).
 */
export function finalStage(v: Pick<FinalView, "path" | "exists" | "at" | "status">): FinalStage {
  const ready = !!v.path && v.exists && !!v.at;
  const st = v.status;
  if (st?.state === "running") return "running";
  // NaN either side (no start, an unreadable time) counts as newer: the failure shows
  if (st?.state === "failed" && (!ready || !(Date.parse(st.started ?? "") <= Date.parse(v.at ?? "")))) return "failed";
  return ready ? "ready" : "none";
}

const resolutionLabel = (r?: string) => (r === "4k" ? "4K" : "1080p");

export function finalTitle(stage: FinalStage, v: Pick<FinalView, "name" | "resolution">, slug = ""): string {
  if (stage === "running") return `Renderizando en ${resolutionLabel(v.resolution)}`;
  if (stage === "ready") return `${nameOf(slug, v.name ?? undefined)} está listo`;
  if (stage === "failed") return "El final no se ha podido renderizar";
  return "Falta renderizar el final";
}

/** «Costa Brava, tráiler de 60 s, 1920×1080, 48 MB»: the montage's length, else the video's own. */
export function finalLine(v: FinalView, slug = ""): string {
  const seconds = v.target_seconds ?? (typeof v.seconds === "number" ? Math.round(v.seconds) : undefined);
  const kind = kindLabel(v.kind ?? undefined, seconds);
  return [
    nameOf(slug, v.name ?? undefined),
    kind && kind.charAt(0).toLowerCase() + kind.slice(1),
    v.width && v.height ? `${v.width}×${v.height}` : "",
    typeof v.bytes === "number" ? `${Math.round(v.bytes / 1e6)} MB` : "",
  ]
    .filter(Boolean)
    .join(", ");
}

/** This very render is in Fotos (a new render of the same file is not). */
export const savedHere = (v: Pick<FinalView, "saved" | "at">): boolean => !!v.saved && v.saved.at === v.at;

/** «el 8 de diciembre». */
export function savedOn(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : `el ${d.toLocaleDateString("es-ES", { day: "numeric", month: "long" })}`;
}

// ---- «Volver a abrir» (tm/reopen.py: the dependency map lives there; tm's summary says what each reopen does) ----

/** A later step in «¿Volver a abrir…?», as tm plans it: whether it keeps its approval, and what is in it. */
export type ReopenRow = {
  step: string;
  keep: boolean;
  facts: { musts?: number; videos?: number; sounds?: number; title?: string | null; parts?: number; shots?: number; version?: number };
};
/** tm's `reopen` in the summary: each step the user can reopen now, with its later steps that have work. */
export type ReopenPlan = Partial<Record<string, ReopenRow[]>>;
type ReopenState = { reopen?: ReopenPlan; reopened?: string | null; review?: string[] };

/** «Volver a abrir» is offered on a step tm says the user can reopen now (none open, passed or approved), never while a render runs. */
export const reopenOffered = (s: ReopenState | null | undefined, step: string, rendering: boolean): boolean =>
  !rendering && !s?.reopened && step in REOPEN_LABELS && !!s?.reopen?.[step];

/** What the user will be able to change once it is open. */
const CAN: Record<string, string> = {
  material: "Podrás añadir y quitar fotos y vídeos.",
  must: "Podrás añadir y quitar imprescindibles.",
  listen: "Podrás elegir otra vez qué vídeos se oyen.",
  music: "Podrás elegir otra canción u otro tramo.",
  guion: "Podrás comentar el guion y aprobarlo otra vez.",
  board: "Podrás cambiar los planos, su orden y sus duraciones.",
  style: "Podrás elegir otro estilo.",
  draft: "Podrás comentar el borrador y pedir cambios.",
};
/** What the reopened step brings to the ones that depend on it: «con la selección nueva». */
const WITH: Record<string, string> = {
  material: "con la selección nueva",
  must: "con los imprescindibles nuevos",
  listen: "con lo que se oiga",
  music: "con la canción que elijas",
  guion: "con el guion nuevo",
  board: "con el storyboard nuevo",
  style: "con el estilo nuevo",
};

/** What happens to one later step, in the user's words, from what is in it: «Los 55 planos se quedan». */
export function reopenRowText(from: string, r: ReopenRow): string {
  const f = r.facts ?? {};
  const fromMaterial = from === "material";
  if (r.step === "must") {
    const n = f.musts ?? 0;
    if (n === 1) return `El imprescindible se queda.${fromMaterial ? " Si lo quitas de la selección, Claude te lo pregunta." : ""}`;
    return `Los ${n} se quedan.${fromMaterial ? " Si quitas uno de la selección, Claude te lo pregunta." : ""}`;
  }
  if (r.step === "listen") {
    const n = f.sounds ?? 0;
    return `Se queda como lo dejaste: ${n === 0 ? "no se oye ningún vídeo" : n === 1 ? "un vídeo se oye" : `${n} vídeos se oyen`}.`;
  }
  if (r.step === "music") return f.title ? `«${f.title}»: la misma canción y el mismo tramo.` : "La misma canción y el mismo tramo.";
  const how = WITH[from] ?? "";
  if (r.keep) return "Se queda como está.";
  if (r.step === "guion") return `Claude lo revisa ${how} y te enseña lo que cambie.`;
  if (r.step === "board") {
    const n = f.shots ?? 0;
    const kept = n === 1 ? "El plano se queda." : `Los ${n} planos se quedan.`;
    if (fromMaterial) {
      return n === 1
        ? `${kept} Si quitas de la selección lo que usa, sale del montaje, y Claude te propone qué poner en su sitio.`
        : `${kept} Los que usen algo que quites de la selección salen del montaje, y Claude te propone qué poner en su sitio.`;
    }
    if (from === "music") return `${kept} Se ajustan a la canción que elijas y Claude te los enseña otra vez.`;
    return `${kept} Claude los repasa ${how} y te los enseña otra vez.`;
  }
  if (r.step === "style") return f.title ? `Se queda «${f.title}»; lo apruebas otra vez cuando llegues.` : "Lo apruebas otra vez cuando llegues.";
  if (r.step === "draft") return f.version ? `La v${f.version} se queda; Claude hace otra versión ${how}.` : `Claude hace otra versión ${how}.`;
  return "";
}

export type SheetRow = { step: string; label: string; text: string; tag: "keep" | "review" };

/** «¿Volver a abrir Material?»: what the user can change, a row per later step with work, and the confirm button's words. */
export function reopenSheet(s: ReopenState | null | undefined, step: string): { title: string; line: string; rows: SheetRow[]; confirm: string } {
  const label = REOPEN_LABELS[step] ?? step;
  const rows: SheetRow[] = (s?.reopen?.[step] ?? []).map((r) => ({
    step: r.step,
    label: REOPEN_LABELS[r.step] ?? r.step,
    tag: r.keep ? "keep" : "review",
    text: reopenRowText(step, r),
  }));
  const later = rows.some((r) => r.tag === "review") ? ": lo que va detrás queda a revisar, y Claude lo repasa cuando termines." : ".";
  return { title: `¿Volver a abrir ${label}?`, line: `${CAN[step] ?? ""} Nada de lo que ya está hecho se borra${later}`, rows, confirm: `Volver a abrir ${label}` };
}

/** The banner while a step is open: «Material, abierto de nuevo.» and what waits for it. Null with none open. */
export function reopenBanner(s: ReopenState | null | undefined): { lead: string; rest: string } | null {
  if (!s?.reopened) return null;
  const review = s.review ?? [];
  const rest = review.length
    ? `Cambia lo que quieras; ${reviewNames(review)} ${review.length === 1 ? "espera" : "esperan"} a que termines.`
    : "Cambia lo que quieras y pulsa «Listo» cuando termines.";
  return { lead: `${REOPEN_LABELS[s.reopened] ?? s.reopened}, abierto de nuevo.`, rest };
}
