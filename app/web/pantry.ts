import { lengthText } from "./steps.ts";
// The pantry (despensa) and the words of Nuevo montaje and Material: tm's view in, what the screens show out.
// `fit` always comes from tm (`round(target_s / 4)` with Python's rounding): never computed here.

export type PantryItem = {
  uuid: string;
  kind: "photo" | "video";
  thumb: string | null;
  /** true inside, false out, null undecided (out). */
  pantry: boolean | null;
  sure: boolean;
  group: string | null;
  best: boolean;
  duration: number | null;
  /** When and where (Fotos' place), for the big view. */
  created?: string | null;
  place?: string | null;
  /** A downloaded video's file as a `/media` URL (never a photo's original). */
  original?: string | null;
};

/** `total` and `count` are the whole day's; `matching`, how many of it pass the filter asked (tm's `--only`). */
export type PantryDay = { day: string; total: number; count: number; matching?: number; items: PantryItem[] };

export type Verdict = "short" | "just" | "plenty";

/** `tm pantry --json` through the server (thumbs as /media URLs). */
export type PantryView = {
  kind: string;
  target_s: number;
  fit: number;
  total: number;
  photos: number;
  videos: number;
  count: number;
  sure: number;
  verdict: Verdict;
  ok: boolean;
  days: PantryDay[];
};

/** `summary.material` (tm/summary.py). */
export type Material = {
  videos: number;
  downloaded: number;
  described_videos: number;
  photos: number;
  grouped: number;
  described_photos: number;
  musts: number;
  musts_found: number;
  pantry: number;
  sure: number;
  ok: boolean;
  places: string[];
  date_from: string;
  date_to: string;
  days?: [string, string][]; // loose days (tm source --days), as from–to ranges; empty: one range from date_from to date_to
};

/** tm's own rule (pantry._verdict). */
export const verdictOf = (count: number, fit: number): Verdict => (count < 2 * fit ? "short" : count < 3 * fit ? "just" : "plenty");

/** «60 s», «3 min»: whole minutes from two on read in minutes. */
const length = (seconds: number) => (seconds >= 120 && seconds % 60 === 0 ? `${seconds / 60} min` : `${seconds} s`);

/** «un tráiler de 60 s», «un resumen de 3 min», or «un vídeo de N s» for any other length. */
export function whatFor(kind: string, target: number): string {
  const s = Math.round(target);
  if (kind === "trailer") return `un tráiler de ${length(s)}`;
  if (kind === "summary" && s >= 120 && s % 60 === 0) return `un resumen de ${length(s)}`;
  return `un vídeo de ${s} s`;
}

export function verdictText(view: PantryView): { tone: "amber" | "text" | "sea"; text: string } {
  const what = whatFor(view.kind, view.target_s);
  const n = view.fit;
  if (view.verdict === "plenty") {
    return { tone: "sea", text: `De sobra para ${what}: caben unos ${n} planos y con ${view.count} puedo quedarme con los mejores.` };
  }
  if (view.verdict === "just") return { tone: "text", text: `Justo para ${what}: caben unos ${n} planos y entrará casi todo lo que hay.` };
  return { tone: "amber", text: `Se queda corto para ${what}: caben unos ${n} planos y para elegir bien conviene tener al menos ${2 * n}.` };
}

/** «Hazlo de 40 s»: two thirds of the length. */
export function shorter(target: number): { seconds: number; label: string } {
  const seconds = Math.round((target * 2) / 3);
  return { seconds, label: `Hazlo de ${length(seconds)}` };
}

/** Where the meter's mark goes, in % of its width: Corto 0–2× what fits, Justo 2–3×, De sobra 3–6×. */
export const gaugeAt = (count: number, fit: number): number => (fit > 0 ? Math.min(100, (count / fit / 6) * 100) : 100);

const find = (view: PantryView, uuid: string): PantryItem | undefined => {
  for (const d of view.days) for (const i of d.items) if (i.uuid === uuid) return i;
  return undefined;
};

/** The item with these flags, the counts and the verdict following (what `tm pantry` will answer). */
export function setItem(view: PantryView, uuid: string, next: { pantry: boolean | null; sure: boolean }): PantryView {
  const item = find(view, uuid);
  if (!item) return view;
  const dc = (next.pantry === true ? 1 : 0) - (item.pantry === true ? 1 : 0);
  const ds = (next.sure ? 1 : 0) - (item.sure ? 1 : 0);
  const count = view.count + dc;
  return {
    ...view,
    count,
    sure: view.sure + ds,
    verdict: verdictOf(count, view.fit),
    days: view.days.map((d) =>
      d.items.includes(item)
        ? { ...d, count: d.count + dc, items: d.items.map((i) => (i === item ? { ...i, pantry: next.pantry, sure: next.sure } : i)) }
        : d,
    ),
  };
}

/** A tap on the thumbnail: out if it was in (and without its star), in otherwise. */
export function toggle(view: PantryView, uuid: string): PantryView {
  const item = find(view, uuid);
  if (!item) return view;
  return setItem(view, uuid, item.pantry === true ? { pantry: false, sure: false } : { pantry: true, sure: item.sure });
}

/** A tap on the star: «sí o sí» always means inside; taking it off leaves the item in. */
export function star(view: PantryView, uuid: string): PantryView {
  const item = find(view, uuid);
  if (!item) return view;
  return setItem(view, uuid, item.sure ? { pantry: item.pantry, sure: false } : { pantry: true, sure: true });
}

/** The order for the server, read before the tap is applied. */
export function orderFor(view: PantryView, uuid: string, tap: "toggle" | "star"): "add" | "remove" | "sure" | "unsure" {
  const item = find(view, uuid);
  if (tap === "star") return item?.sure ? "unsure" : "sure";
  return item?.pantry === true ? "remove" : "add";
}

/** Undoes a refused tap: the item back as it was in `before`. */
export function restore(view: PantryView, uuid: string, before: PantryView): PantryView {
  const was = find(before, uuid);
  return was ? setItem(view, uuid, { pantry: was.pantry, sure: was.sure }) : view;
}

/**
 * tm's answer to a tap over what is on screen: its numbers and flags, the thumbnails where they are. (Under a filter,
 * tm's list leaves out what no longer passes, so a thumbnail the user takes out would leave the screen under their pointer.)
 */
export function merge(local: PantryView, server: PantryView): PantryView {
  const flags = new Map<string, PantryItem>();
  for (const d of server.days) for (const i of d.items) flags.set(i.uuid, i);
  const byDay = new Map(server.days.map((d) => [d.day, d]));
  const kept = new Set(local.days.map((d) => d.day));
  const days = [
    ...local.days.map((d) => {
      const s = byDay.get(d.day);
      return {
        ...d,
        total: s?.total ?? d.total,
        count: s?.count ?? d.count,
        // a day missing from tm's answer has nothing left that passes the filter (its own counts are already right here)
        matching: s ? s.matching : 0,
        items: d.items.map((i) => {
          const f = flags.get(i.uuid);
          return f ? { ...i, pantry: f.pantry, sure: f.sure } : i;
        }),
      };
    }),
    ...server.days.filter((d) => !kept.has(d.day)),
  ].sort((a, b) => a.day.localeCompare(b.day));
  return { ...server, days };
}

/** Up to `n` thumbnails, one from each day in turn. */
export function sample(view: PantryView, n: number): PantryItem[] {
  const out: PantryItem[] = [];
  for (let k = 0; out.length < n; k++) {
    const row = view.days.map((d) => d.items[k]).filter((i): i is PantryItem => !!i);
    if (!row.length) break;
    out.push(...row.slice(0, n - out.length));
  }
  return out;
}

/** What the «+N más» tile says: found and not among the thumbnails shown (no tile at 0). */
export const moreCount = (found: number, shown: number): number => Math.max(0, found - shown);

/** The server's limit for a montaje's length (http.ts, `start`). */
const MAX_SECONDS = 36_000;

/** «Otra duración»: the seconds the user wrote («45», «12,5»), or null when the server would refuse them. */
export function parseSeconds(text: string): number | null {
  const t = text.trim().replace(",", ".");
  // «1.200» is a thousand two hundred to a Spanish reader, never 1,2 s: a point before three digits is refused
  if (!/^\d+(\.\d+)?$/.test(t) || /^\d+\.\d{3}$/.test(text.trim())) return null;
  const n = Number(t);
  return n > 0 && n <= MAX_SECONDS ? n : null;
}

/** «Otra duración» on its card: «3 min 20 s» from two minutes up (as the header, `kindLabel`), «90 segundos» as written. */
export function secondsText(text: string): string {
  const n = parseSeconds(text);
  return n !== null && n >= 120 ? lengthText(n) : `${text.trim()} segundos`;
}

const DAYS = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

/** "2026-09-24" read at local noon (a day of tm's, never shifted by the time zone). */
const parse = (day: string) => new Date(`${day}T12:00:00`);

/** «Jueves 24». */
export function dayTitle(day: string): string {
  const d = parse(day);
  return `${DAYS[d.getDay()]} ${d.getDate()}`;
}

/** «jueves 24 de septiembre de 2026». */
export function longDay(day: string): string {
  const d = parse(day);
  return `${DAYS[d.getDay()].toLowerCase()} ${d.getDate()} de ${MONTHS[d.getMonth()]} de ${d.getFullYear()}`;
}

/** «del 23 al 29 de septiembre de 2026», «del 30 de septiembre al 2 de octubre de 2026», «del 23 de septiembre de 2026». */
export function dateRange(from: string, to: string): string {
  const a = parse(from);
  const b = parse(to);
  const full = (d: Date) => `${d.getDate()} de ${MONTHS[d.getMonth()]} de ${d.getFullYear()}`;
  if (from === to) return `del ${full(a)}`;
  if (a.getFullYear() !== b.getFullYear()) return `del ${full(a)} al ${full(b)}`;
  if (a.getMonth() !== b.getMonth()) return `del ${a.getDate()} de ${MONTHS[a.getMonth()]} al ${full(b)}`;
  return `del ${a.getDate()} al ${full(b)}`;
}

type Dates = Pick<Material, "date_from" | "date_to" | "days">;
const DAY_MS = 86_400_000;
const span = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS) + 1;

/** How many days the material comes from: the loose ones, or the whole range. */
export function dayCount(m: Dates): number {
  return m.days?.length ? m.days.reduce((n, [a, b]) => n + span(a, b), 0) : span(m.date_from, m.date_to);
}

/** «del 23 al 29 de septiembre de 2026»; loose days, «de 9 días sueltos, entre 2016 y 2026». */
export function foundDates(m: Dates): string {
  if (!m.days?.length) return dateRange(m.date_from, m.date_to);
  const [a, b] = [m.date_from.slice(0, 4), m.date_to.slice(0, 4)];
  return `de ${dayCount(m)} días sueltos${a === b ? ` de ${a}` : `, entre ${a} y ${b}`}`;
}

/** «Marrakech, Agafay y Esauira»; «e» before an /i/ sound («Menorca e Ibiza»). */
export function placesText(places: string[]): string {
  if (places.length < 2) return places[0] ?? "";
  const last = places.at(-1)!;
  const and = /^h?i(?![aeouáéóú])/i.test(last) ? "e" : "y";
  return `${places.slice(0, -1).join(", ")} ${and} ${last}`;
}

/** The four tasks of the material, each with how many are done. */
export function taskRows(m: Material): { label: string; done: number; total: number }[] {
  return [
    { label: "Descargar los vídeos de iCloud", done: m.downloaded, total: m.videos },
    { label: "Describir cada vídeo, segundo a segundo", done: m.described_videos, total: m.videos },
    { label: "Agrupar las fotos casi iguales", done: m.grouped, total: m.photos },
    { label: "Buscar lo que no puede faltar", done: m.musts_found, total: m.musts },
  ];
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The four tasks done, as one line («Lo he visto todo: 30 vídeos y 90 fotos»); null while any is unfinished. */
export function seenAll(m: Material): string | null {
  if (taskRows(m).some((t) => t.done < t.total)) return null;
  const what = [...(m.videos ? [count(m.videos, "vídeo", "vídeos")] : []), ...(m.photos ? [count(m.photos, "foto", "fotos")] : [])];
  return `Lo he visto todo${what.length ? `: ${what.join(" y ")}` : ""}`;
}
