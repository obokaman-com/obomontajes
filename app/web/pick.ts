// Material's selection, as in Gmail and Google Photos: a checkbox per tile, Shift+click for a range, a drag that paints,
// and a filter over the whole montaje (tm's `--only`). The pure parts; Material.tsx wires them to the pointer.
import { type PantryDay, type PantryItem, type PantryView, setItem } from "./pantry.ts";

export type Filter = "all" | "in" | "out";

/** The filter's three counts, from tm's numbers for the whole montaje (not from the tiles loaded). */
export const filterCounts = (v: PantryView): Record<Filter, number> => ({ all: v.total, in: v.count, out: v.total - v.count });

/** Whether a tile passes the filter now (undecided is out). */
export const passes = (it: PantryItem, f: Filter): boolean => f === "all" || (it.pantry === true) === (f === "in");

/** A day's «+N»: what passes the filter there (tm's `matching`) and isn't on screen yet. */
export const moreOf = (day: PantryDay, f: Filter): number =>
  Math.max(0, (day.matching ?? day.total) - day.items.filter((i) => passes(i, f)).length);

/**
 * A change on screen under a filter, with each day's `matching` (tm's count of what passes) moved by as many tiles as
 * started or stopped passing: «+N» = matching − tiles passing stays as it was, and no tile shifts, until tm answers.
 * Under «Todas» everything passes and nothing moves.
 */
export function follow(prev: PantryView, next: PantryView, f: Filter): PantryView {
  if (f === "all") return next;
  const before = new Map(prev.days.map((d) => [d.day, d.items.filter((i) => passes(i, f)).length]));
  return {
    ...next,
    days: next.days.map((d) => {
      const was = before.get(d.day);
      if (was === undefined || d.matching === undefined) return d;
      const delta = d.items.filter((i) => passes(i, f)).length - was;
      return delta ? { ...d, matching: Math.max(0, d.matching + delta) } : d;
    }),
  };
}

/** A day's tiles on screen and its «+N», for the columns and rows its grid has now (`rowSlice` over `moreOf`). */
export function daySlice(day: PantryDay, f: Filter, fit: { cols: number; rows: number }, whole = false): { items: PantryItem[]; more: number } {
  const s = rowSlice({ ...fit, loaded: day.items.length, total: day.items.length + moreOf(day, f), whole });
  return { items: day.items.slice(0, s.shown), more: s.more };
}

/** Shift+click: the tiles from the anchor to the one clicked, both included, in the order shown; no anchor shown, only it. */
export function between(order: string[], anchor: string | null, target: string): string[] {
  const a = anchor === null ? -1 : order.indexOf(anchor);
  const b = order.indexOf(target);
  if (a < 0 || b < 0) return [target];
  return order.slice(Math.min(a, b), Math.max(a, b) + 1);
}

const find = (view: PantryView, uuid: string): PantryItem | undefined => {
  for (const d of view.days) for (const i of d.items) if (i.uuid === uuid) return i;
  return undefined;
};

/** Of these tiles, the ones a paint (or a range) to `inside` would change. */
export const paintable = (view: PantryView, uuids: string[], inside: boolean): string[] =>
  uuids.filter((u) => {
    const it = find(view, u);
    return !!it && (it.pantry === true) !== inside;
  });

/** Several tiles in or out at once, with the counts and the verdict following. Out also takes the star off, as tm does. */
export function setMany(view: PantryView, uuids: string[], inside: boolean): PantryView {
  let v = view;
  for (const u of uuids) {
    const it = find(v, u);
    if (it) v = setItem(v, u, inside ? { pantry: true, sure: it.sure } : { pantry: false, sure: false });
  }
  return v;
}

/** A refused range or drag: each tile back as it was in `before`. */
export function restoreMany(view: PantryView, uuids: string[], before: PantryView): PantryView {
  let v = view;
  for (const u of uuids) {
    const was = find(before, u);
    if (was) v = setItem(v, u, { pantry: was.pantry, sure: was.sure });
  }
  return v;
}

/**
 * A new read under a filter, with the tiles the user changed since they chose it (`stay`) kept where they were: tm leaves out
 * what no longer passes, but it must not vanish under their pointer. Each goes back in its day by time, with its flags as on
 * screen; a day tm left out (nothing passes there now) comes back with only those.
 */
export function keepShown(local: PantryView, read: PantryView, stay: ReadonlySet<string>): PantryView {
  if (!stay.size) return read;
  const days = new Map(read.days.map((d) => [d.day, d]));
  let changed = false;
  for (const d of local.days) {
    const kept = d.items.filter((i) => stay.has(i.uuid));
    if (!kept.length) continue;
    const r = days.get(d.day);
    const have = new Set(r?.items.map((i) => i.uuid));
    const missing = kept.filter((i) => !have.has(i.uuid));
    if (!missing.length) continue;
    changed = true;
    const items = [...(r?.items ?? []), ...missing].sort((a, b) => (a.created ?? "").localeCompare(b.created ?? ""));
    days.set(d.day, r ? { ...r, items } : { ...d, matching: 0, items });
  }
  if (!changed) return read;
  return { ...read, days: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)) };
}

type Point = { x: number; y: number };

/** The points from `a` (excluded) to `b` (included) every `step` pixels: a fast drag passes over every tile between. */
export function along(a: Point, b: Point, step: number): Point[] {
  const dist = Math.hypot(b.x - a.x, b.y - a.y);
  const n = Math.max(1, Math.ceil(dist / step));
  const out: Point[] = [];
  for (let k = 1; k < n; k++) {
    const t = (k * step) / dist;
    out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  }
  out.push(b);
  return out;
}

/** How many columns the grid laid out, from its computed `grid-template-columns` («78px 78px 78px»). */
export const gridCols = (template: string): number => (template && template !== "none" ? template.trim().split(/\s+/).length : 0);

/**
 * A day's first tiles: exactly `rows` full rows of `cols`. When the day (under the filter) has more than fit, every slot
 * but the last and «+N» in it, N the rest; when it all fits, all of it. `loaded` is what tm sent, `total` all there is.
 * Opened whole, or before the grid is measured (`cols` 0), everything loaded.
 */
export function rowSlice(o: { cols: number; rows: number; loaded: number; total: number; whole?: boolean }): { shown: number; more: number } {
  const total = Math.max(o.total, o.loaded);
  if (o.whole) return { shown: o.loaded, more: 0 };
  if (o.cols <= 0) return { shown: o.loaded, more: total - o.loaded };
  const slots = o.cols * o.rows;
  if (total <= slots && o.loaded === total) return { shown: total, more: 0 };
  const shown = Math.min(o.loaded, slots - 1);
  return { shown, more: total - shown };
}

/** What a drag needs from the page. `on` is the window: its events arrive whatever is under the pointer. */
export type DragHost = {
  on: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  /** Whether a tile on screen is in now (undefined: not on screen). */
  inside: (uuid: string) => boolean | undefined;
  /** The tile under a point, if any. */
  under: (p: Point) => string | null;
  /** Puts these tiles in (or out) on screen; answers the ones that changed. */
  paint: (uuids: string[], inside: boolean) => string[];
  /** It became a drag (the page holds its reads until the end). */
  started?: () => void;
  /** The pointer moved while painting (auto-scroll near the edges). */
  moved?: (p: Point) => void;
  /** Once, at the end: what it changed, to which state, and whether it was abandoned (to undo). */
  ended: (changed: string[], inside: boolean, abandon: boolean) => void;
  /** Once, when it stops listening: after `ended`, or after a press that never became a drag. */
  gone?: () => void;
};

type PointerLike = Event & { pointerId?: number; clientX?: number; clientY?: number };

/**
 * A press on a checkbox, followed on the window rather than on the checkbox itself: the checkbox can leave the DOM
 * mid-drag (its day's columns change) and its pointer capture with it, and the release can land on a picture. It ends
 * once, on release, cancel or a lost capture, and then listens no more. `repaint` paints under the last point again
 * (after an auto-scroll).
 */
export function startDrag(host: DragHost, down: { pointerId: number; touch: boolean; x: number; y: number }, from: string) {
  const g = { touch: down.touch, x0: down.x, y0: down.y, started: false };
  let value = true;
  let last: Point = { x: down.x, y: down.y };
  const changed = new Set<string>();
  const TYPES = { pointermove: "move", pointerup: "up", pointercancel: "cancel", lostpointercapture: "up" } as const;
  const paintAt = (points: Point[]) => {
    const uuids = [...new Set(points.map((p) => host.under(p)).filter((u): u is string => !!u))];
    for (const u of host.paint(uuids, value)) changed.add(u);
  };
  const detach = () => {
    for (const t of Object.keys(TYPES)) host.on.removeEventListener(t, listen);
    host.gone?.();
  };
  const finish = (abandon: boolean) => {
    for (const t of Object.keys(TYPES)) host.on.removeEventListener(t, listen);
    host.ended([...changed], value, abandon);
    host.gone?.();
  };
  function listen(ev: Event) {
    const e = ev as PointerLike;
    if (e.pointerId !== down.pointerId) return;
    const type = TYPES[ev.type as keyof typeof TYPES];
    const at = { x: e.clientX ?? last.x, y: e.clientY ?? last.y };
    switch (pickStep(g, { type, ...at })) {
      case "start":
        if (host.inside(from) === undefined) return detach();
        g.started = true;
        value = !host.inside(from);
        host.started?.();
        for (const u of host.paint([from], value)) changed.add(u);
        paintAt(along({ x: g.x0, y: g.y0 }, at, 16));
        last = at;
        host.moved?.(at);
        break;
      case "paint":
        paintAt(along(last, at, 16));
        last = at;
        host.moved?.(at);
        break;
      case "end":
        return finish(false);
      case "abandon":
        return finish(true);
      case "click":
      case "ignore":
        if (type === "up" || type === "cancel") detach();
    }
  }
  for (const t of Object.keys(TYPES)) host.on.addEventListener(t, listen);
  return {
    repaint: () => g.started && paintAt([last]),
    get last() {
      return last;
    },
  };
}

/** How far a press moves before it is a drag (steps.ts's scrub uses the same). */
const SLOP = 6;

/**
 * A press on a checkbox, one pointer event at a time (as `scrubStep` in steps.ts): «click» when it never moved (the
 * checkbox's own click toggles it), «start» once a mouse has moved a few pixels any way, or a finger sideways or down
 * (up is the page scrolling), then «paint» on each move, «end» on release and «abandon» if the browser takes it back.
 */
export function pickStep(
  g: { touch: boolean; x0: number; y0: number; started: boolean },
  e: { type: "down" | "move" | "up" | "cancel"; x: number; y: number },
): "wait" | "start" | "paint" | "end" | "click" | "abandon" | "ignore" {
  if (e.type === "cancel") return g.started ? "abandon" : "ignore";
  if (e.type === "up") return g.started ? "end" : "click";
  if (g.started) return e.type === "move" ? "paint" : "wait";
  if (e.type === "down") return "wait";
  const dx = e.x - g.x0;
  const dy = e.y - g.y0;
  if (!g.touch) return Math.hypot(dx, dy) >= SLOP ? "start" : "wait";
  const sideways = Math.abs(dx) >= SLOP && Math.abs(dx) > Math.abs(dy);
  const down = dy >= SLOP && dy > Math.abs(dx);
  return sideways || down ? "start" : "wait";
}
