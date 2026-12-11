// «Volver a abrir» and «Listo»: what Claude hears, in plain Spanish, from what tm says (tm/reopen.py). Pure.
import { who } from "./who.ts";
import { oneLine } from "./board.ts";

/** The steps the user can reopen, by tm's name, as the rail names them. */
export const REOPEN_LABELS: Record<string, string> = {
  material: "Material",
  must: "Imprescindibles",
  listen: "Qué escuchar",
  music: "Música",
  guion: "Guion",
  board: "Storyboard",
  style: "Estilo",
  draft: "Borrador",
};

/** A later step inside a sentence: «el guion», «el storyboard». */
const NAMED: Record<string, string> = {
  must: "los imprescindibles",
  listen: "lo que se escucha",
  music: "la canción",
  guion: "el guion",
  board: "el storyboard",
  style: "el estilo",
  draft: "el borrador",
};

/** «a», «a y b», «a, b y c». */
export const andList = (xs: string[]): string => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} y ${xs.at(-1)}`);

/** «el guion y el storyboard». */
export const reviewNames = (review: string[]): string => andList(review.map((s) => NAMED[s] ?? s));

/** What Claude hears when the user reopens a step: «Albert ha vuelto a abrir Material; el guion y el storyboard quedan a revisar cuando termine.» */
export function reopenSaid(step: string, review: string[]): string {
  const label = REOPEN_LABELS[step] ?? step;
  // as the skill says: what the user asks inside the open step, as always
  if (!review.length) return `${who()} ha vuelto a abrir ${label}; nada queda a revisar. Lo que pida mientras, como siempre.`;
  return `${who()} ha vuelto a abrir ${label}; ${reviewNames(review)} ${review.length === 1 ? "queda" : "quedan"} a revisar cuando termine.`;
}

type Thing = { uuid: string; kind: string; what: string };
/** `tm approve --json`'s `listo`: the step that closed, what changed since it opened, and what is left to review. */
export type Listo = {
  step: string;
  review: string[];
  changes: {
    added?: (Thing | string)[];
    /** `shots`: the shots that used it, by their number before anything left. */
    removed?: ((Thing & { shots?: number[] }) | string)[];
    /** Shots that left the montage, by their number before anything left, and what they showed. */
    out?: { n: number; what: string }[];
    /** Pairs that lost one photo and stay with the other. */
    single?: { n: number; gone: string; left: string }[];
    /** Shots that use removed material and couldn't change (★, the only shot), with tm's reason. */
    stayed?: { n: number; what?: string; why: string }[];
    musts?: string[];
    sounds?: { what: string; on: boolean }[];
    song?: { from: string | null; to: string };
    window?: { from: number[] | null; to: number[] | null };
    edited?: boolean;
    shots?: { from: number; to: number };
    style?: { from: string | null; to: string | null };
    versions?: { from: number; to: number };
  };
};

const SHOWN = 8;
const WHAT_MAX = 120;
const q = (s: string | null | undefined) => `«${oneLine(s ?? "", WHAT_MAX)}»`;
const noun = (kind: string) => (kind === "video" ? "vídeo" : "foto");
const clock = (t: number) => `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, "0")}`;
const span = (w: number[] | null | undefined) => (w && w.length === 2 ? `${clock(w[0])}–${clock(w[1])}` : "la entera");
/** At most SHOWN of them, then «y N más». */
const some = (lines: string[]) => (lines.length > SHOWN ? [...lines.slice(0, SHOWN), `y ${lines.length - SHOWN} más`] : lines);

/**
 * The concrete summary of what changed while the step was open, a line each: «+1 foto: «la tarta»», «sale del montaje
 * el plano 23: «la ola»», «canción nueva: «…»». Every shot that left, changed or stayed is named; only the plain
 * additions and removals are cut to «y N más». Empty when nothing changed.
 */
export function listoLines(l: Listo): string[] {
  const c = l.changes ?? {};
  if (l.step === "material") {
    const added = (c.added ?? []).map((x) => (typeof x === "string" ? `+1: ${q(x)}` : `+1 ${noun(x.kind)}: ${q(x.what)}`));
    const shots = [
      ...(c.out ?? []).map((o) => ({ n: o.n, line: `sale del montaje el plano ${o.n}: ${q(o.what)}` })),
      ...(c.single ?? []).map((o) => ({ n: o.n, line: `el plano ${o.n} se queda con una foto, ${q(o.left)}: sale ${q(o.gone)}` })),
      ...(c.stayed ?? []).map((o) => ({
        n: o.n,
        line: `el plano ${o.n} se queda aunque usa material quitado de la selección${o.what ? ` (${q(o.what)})` : ""}: ${oneLine(o.why, WHAT_MAX)}`,
      })),
    ]
      .sort((a, b) => a.n - b.n)
      .map((o) => o.line);
    const loose = (c.removed ?? [])
      .filter((x) => typeof x === "string" || !x.shots?.length)
      .map((x) => (typeof x === "string" ? `quitado ${q(x)}` : `−1 ${noun(x.kind)}: ${q(x.what)}`));
    const musts = (c.musts ?? []).map((t) => `el imprescindible ${q(t)} ya no está en la selección`);
    return [...some(added), ...shots, ...some(loose), ...musts];
  }
  if (l.step === "must") {
    return [
      ...(c.added ?? []).map((t) => `imprescindible nuevo: ${q(typeof t === "string" ? t : t.what)}`),
      ...(c.removed ?? []).map((t) => `quitado el imprescindible ${q(typeof t === "string" ? t : t.what)}`),
    ];
  }
  if (l.step === "listen") return some((c.sounds ?? []).map((s) => `${s.on ? "ahora se oye" : "ya no se oye"} ${q(s.what)}`));
  if (l.step === "music") {
    if (c.song) return [`canción nueva: ${q(c.song.to)}${c.song.from ? ` (antes ${q(c.song.from)})` : ""}`];
    if (c.window) return [`otro tramo de la canción: ${span(c.window.to)} (antes ${span(c.window.from)})`];
    return [];
  }
  if (l.step === "guion" || l.step === "board") {
    const lines: string[] = [];
    if (c.shots && c.shots.from !== c.shots.to) lines.push(`ahora hay ${c.shots.to} planos (antes ${c.shots.from})`);
    else if (c.edited) lines.push(l.step === "guion" ? "el guion ha cambiado" : "el storyboard ha cambiado");
    return lines;
  }
  if (l.step === "style" && c.style) return [`estilo nuevo: ${q(c.style.to)}${c.style.from ? ` (antes ${q(c.style.from)})` : ""}`];
  if (l.step === "draft" && c.versions) return [`borrador nuevo: la v${c.versions.to}`];
  return [];
}

/**
 * What Claude hears when the user presses «Listo»: what changed, what to do about it, and the steps to go over again.
 */
export function listoSaid(l: Listo): string {
  const label = REOPEN_LABELS[l.step] ?? l.step;
  const lines = listoLines(l);
  const c = l.changes ?? {};
  const parts = [`${who()} ha terminado con ${label} («Listo»). ${lines.length ? `Cambios: ${lines.join("; ")}.` : "No ha cambiado nada."}`];
  if (c.out?.length) {
    parts.push(`Propón qué poner en el sitio de ${c.out.length === 1 ? "ese plano" : "esos planos"} (los números son los de antes de quitarlos).`);
  }
  if (c.stayed?.length) parts.push("Los planos que usan material quitado y siguen en el storyboard: decide con " + who() + " qué hacer con ellos.");
  if (c.musts?.length) parts.push("Pregúntale qué hacer con los imprescindibles que ya no están en la selección.");
  if (l.step === "must" && c.added?.length) {
    parts.push("Busca en el material los imprescindibles nuevos que no hayas encontrado y guarda la lista entera con `tm must … --searched`, como siempre.");
  }
  const review = l.review ?? [];
  // Claude presents the guion and the storyboard again; the style is the user's to approve, and the draft comes after
  // it
  const ready = review.filter((s) => s === "guion" || s === "board");
  if (ready.length) parts.push(`Repasa en orden ${reviewNames(ready)} y preséntaselo otra vez, cada uno con su \`ready\`, como la primera vez.`);
  if (review.includes("style")) parts.push("El estilo lo vuelve a aprobar " + who() + " en su pantalla; el borrador viene después, como siempre.");
  else if (review.includes("draft")) {
    parts.push("Haz un borrador nuevo como siempre (renderízalo, revísalo y avísale con `ready` en el paso `draft`).");
  }
  if (!review.length && l.step === "draft") parts.push("La app renderiza el final; no lo lances tú.");
  return parts.join(" ");
}
