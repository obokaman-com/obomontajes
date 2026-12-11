import { describe, expect, test } from "vitest";
import type { PantryDay, PantryItem, PantryView } from "../pantry.ts";
import { star, toggle } from "../pantry.ts";
import { type DragHost, type Filter, along, between, daySlice, filterCounts, follow, gridCols, keepShown, moreOf, paintable, passes, pickStep, restoreMany, rowSlice, setMany, startDrag } from "../pick.ts";

const it_ = (uuid: string, pantry: boolean | null, sure = false): PantryItem => ({
  uuid,
  kind: "photo",
  thumb: null,
  pantry,
  sure,
  group: null,
  best: false,
  duration: null,
});

const day = (d: string, items: PantryItem[], over: Partial<PantryDay> = {}): PantryDay => ({
  day: d,
  total: items.length,
  count: items.filter((i) => i.pantry === true).length,
  matching: items.length,
  items,
  ...over,
});

const view = (): PantryView => ({
  kind: "trailer",
  target_s: 60,
  fit: 2,
  total: 30,
  photos: 30,
  videos: 0,
  count: 3,
  sure: 1,
  verdict: "short",
  ok: false,
  days: [
    day("2026-09-24", [it_("A", true, true), it_("B", true), it_("C", false), it_("D", null)], { total: 25, matching: 25 }),
    day("2026-09-25", [it_("E", false), it_("F", true)], { total: 5, count: 1, matching: 5 }),
  ],
});

const flags = (v: PantryView) => Object.fromEntries(v.days.flatMap((d) => d.items).map((i) => [i.uuid, [i.pantry, i.sure]]));

describe("Shift-click: the tiles between two, in the order shown", () => {
  const order = ["A", "B", "C", "D", "E", "F"];
  test("forwards and backwards, both ends included, across days", () => {
    expect(between(order, "B", "E")).toEqual(["B", "C", "D", "E"]);
    expect(between(order, "E", "B")).toEqual(["B", "C", "D", "E"]);
    expect(between(order, "C", "C")).toEqual(["C"]);
  });
  test("an anchor no longer shown (or none) is only the tile clicked", () => {
    expect(between(order, "Z", "D")).toEqual(["D"]);
    expect(between(order, null, "D")).toEqual(["D"]);
  });
});

describe("many at once: in or out, with the counts and the verdict", () => {
  test("in: the counts of each day and of all follow; stars stay", () => {
    const v = setMany(view(), ["A", "C", "D", "E"], true);
    expect(flags(v)).toMatchObject({ A: [true, true], C: [true, false], D: [true, false], E: [true, false] });
    expect(v.count).toBe(6);
    expect(v.days.map((d) => d.count)).toEqual([4, 2]);
    expect(v.verdict).toBe("plenty");
  });
  test("out: unchecking also takes the star off", () => {
    const v = setMany(view(), ["A", "B", "F"], false);
    expect(flags(v)).toMatchObject({ A: [false, false], B: [false, false], F: [false, false] });
    expect(v.count).toBe(0);
    expect(v.sure).toBe(0);
  });
  test("a refusal puts each back as it was", () => {
    const before = view();
    const v = restoreMany(setMany(before, ["A", "C", "E"], false), ["A", "C", "E"], before);
    expect(flags(v)).toEqual(flags(before));
    expect(v.count).toBe(before.count);
  });
});

describe("the check and the star are one: the star means in, out means no star", () => {
  test("turning the star on checks the item", () => {
    expect(flags(star(view(), "C")).C).toEqual([true, true]);
    expect(flags(star(view(), "D")).D).toEqual([true, true]);
  });
  test("turning the star off leaves it checked", () => {
    expect(flags(star(view(), "A")).A).toEqual([true, false]);
  });
  test("unchecking takes the star off; checking again does not bring it back", () => {
    const out = toggle(view(), "A");
    expect(flags(out).A).toEqual([false, false]);
    expect(flags(toggle(out, "A")).A).toEqual([true, false]);
  });
});

describe("painting with a drag", () => {
  test("only the tiles not already in the state of the first one change", () => {
    expect(paintable(view(), ["B", "C", "D", "Z"], true)).toEqual(["C", "D"]);
    expect(paintable(view(), ["A", "C", "D"], false)).toEqual(["A"]);
  });
  test("the points between two pointer positions, so a fast move skips no tile", () => {
    expect(along({ x: 0, y: 0 }, { x: 40, y: 0 }, 16)).toEqual([
      { x: 16, y: 0 },
      { x: 32, y: 0 },
      { x: 40, y: 0 },
    ]);
    expect(along({ x: 5, y: 5 }, { x: 5, y: 5 }, 16)).toEqual([{ x: 5, y: 5 }]);
  });
});

describe("the press on a checkbox: click, or the start of a drag", () => {
  const g = (touch: boolean, started = false) => ({ touch, x0: 100, y0: 100, started });
  test("a mouse paints once it has moved a few pixels any way; a press and release is a click", () => {
    expect(pickStep(g(false), { type: "down", x: 100, y: 100 })).toBe("wait");
    expect(pickStep(g(false), { type: "move", x: 102, y: 101 })).toBe("wait");
    expect(pickStep(g(false), { type: "move", x: 100, y: 92 })).toBe("start");
    expect(pickStep(g(false), { type: "up", x: 100, y: 100 })).toBe("click");
  });
  test("a finger paints sideways or downwards; upwards is the page scrolling", () => {
    expect(pickStep(g(true), { type: "move", x: 110, y: 102 })).toBe("start");
    expect(pickStep(g(true), { type: "move", x: 90, y: 101 })).toBe("start");
    expect(pickStep(g(true), { type: "move", x: 102, y: 112 })).toBe("start");
    expect(pickStep(g(true), { type: "move", x: 101, y: 88 })).toBe("wait");
    expect(pickStep(g(true), { type: "up", x: 100, y: 100 })).toBe("click");
  });
  test("once painting: moves paint, release ends, a cancel undoes", () => {
    expect(pickStep(g(true, true), { type: "move", x: 300, y: 100 })).toBe("paint");
    expect(pickStep(g(false, true), { type: "up", x: 300, y: 100 })).toBe("end");
    expect(pickStep(g(false, true), { type: "cancel", x: 0, y: 0 })).toBe("abandon");
    expect(pickStep(g(false), { type: "cancel", x: 0, y: 0 })).toBe("ignore");
  });
});

describe("the filter: Todas · Seleccionadas · Sin seleccionar", () => {
  test("the counts are the whole montaje's, not the tiles loaded", () => {
    expect(filterCounts(view())).toEqual({ all: 30, in: 3, out: 27 });
  });
  test("what passes each filter", () => {
    expect(passes(it_("x", true), "in")).toBe(true);
    expect(passes(it_("x", null), "in")).toBe(false);
    expect(passes(it_("x", null), "out")).toBe(true);
    expect(passes(it_("x", false), "all")).toBe(true);
  });
  test("«+N»: what passes the filter on that day and isn't loaded (tm says how many pass)", () => {
    const v = view();
    expect(moreOf(v.days[0], "all")).toBe(21);
    // «Seleccionadas», 3 of 25 on that day, all loaded
    const sel = day("d", [it_("A", true), it_("B", true), it_("G", true)], { total: 25, count: 3, matching: 3 });
    expect(moreOf(sel, "in")).toBe(0);
    // one unchecked under «Seleccionadas» stays on screen and tm now says 2 pass: still nothing more to load
    const after = { ...sel, count: 2, matching: 2, items: [it_("A", false), it_("B", true), it_("G", true)] };
    expect(moreOf(after, "in")).toBe(0);
    // «Sin seleccionar»: 10 loaded of 22
    const out = day("d", Array.from({ length: 10 }, (_, k) => it_(`o${k}`, false)), { total: 25, count: 3, matching: 22 });
    expect(moreOf(out, "out")).toBe(12);
  });
});

describe("each day's first tiles fill whole rows: one on a desktop, two on a phone", () => {
  test("the columns the grid laid out", () => {
    expect(gridCols("78px 78px 78px 78px 78px")).toBe(5);
    expect(gridCols("none")).toBe(0);
    expect(gridCols("")).toBe(0);
  });
  test("more than fits: every slot but the last, and «+N» there with the rest", () => {
    expect(rowSlice({ cols: 11, rows: 1, loaded: 24, total: 40 })).toEqual({ shown: 10, more: 30 });
    expect(rowSlice({ cols: 4, rows: 2, loaded: 24, total: 25 })).toEqual({ shown: 7, more: 18 });
  });
  test("all of it fits: every tile, no «+N»", () => {
    expect(rowSlice({ cols: 11, rows: 1, loaded: 11, total: 11 })).toEqual({ shown: 11, more: 0 });
    expect(rowSlice({ cols: 4, rows: 2, loaded: 3, total: 3 })).toEqual({ shown: 3, more: 0 });
  });
  test("a row wider than what was loaded still ends in «+N» for what tm has not sent", () => {
    expect(rowSlice({ cols: 30, rows: 1, loaded: 24, total: 26 })).toEqual({ shown: 24, more: 2 });
  });
  test("a day opened whole, or not measured yet, shows everything loaded", () => {
    expect(rowSlice({ cols: 4, rows: 2, loaded: 25, total: 25, whole: true })).toEqual({ shown: 25, more: 0 });
    expect(rowSlice({ cols: 0, rows: 1, loaded: 24, total: 40 })).toEqual({ shown: 24, more: 16 });
  });
});

describe("a tile changed under a filter stays until the filter changes, even through a new read", () => {
  const withTime = (uuid: string, pantry: boolean, hh: number): PantryItem => ({ ...it_(uuid, pantry), created: `2026-09-24T${String(hh).padStart(2, "0")}:00:00` });
  test("the new read gets it back in its place by time, with its own flags", () => {
    const local: PantryView = { ...view(), days: [day("2026-09-24", [withTime("A", true, 9), withTime("B", false, 10), withTime("C", true, 11)])] };
    const read: PantryView = { ...view(), days: [day("2026-09-24", [withTime("A", true, 9), withTime("C", true, 11)], { matching: 2 })] };
    const kept = keepShown(local, read, new Set(["B"]));
    expect(kept.days[0].items.map((i) => [i.uuid, i.pantry])).toEqual([
      ["A", true],
      ["B", false],
      ["C", true],
    ]);
    expect(kept.days[0].matching).toBe(2);
  });
  test("a day the read leaves out (nothing passes any more) comes back with only those tiles", () => {
    const local: PantryView = { ...view(), days: [day("2026-09-24", [withTime("B", false, 10)], { total: 25, count: 2 })] };
    const read: PantryView = { ...view(), days: [] };
    const kept = keepShown(local, read, new Set(["B"]));
    expect(kept.days.map((d) => [d.day, d.matching, d.items.map((i) => i.uuid)])).toEqual([["2026-09-24", 0, ["B"]]]);
  });
  test("nothing kept: the read as it came", () => {
    const read: PantryView = { ...view(), days: [] };
    expect(keepShown(view(), read, new Set())).toBe(read);
  });
});

describe("under a filter, a change on screen moves nothing until tm answers", () => {
  const inDay = (n: number, over: Partial<PantryDay> = {}) =>
    day("2026-09-23", Array.from({ length: n }, (_, k) => it_(`p${k}`, true)), { total: 25, count: n, matching: n, ...over });
  const viewOf = (d: PantryDay): PantryView => ({ ...view(), count: d.count, days: [d] });
  const after = (v: PantryView, uuids: string[], inside: boolean, f: Filter) => follow(v, setMany(v, uuids, inside), f);
  const slice = (v: PantryView, f: Filter, cols: number, rows: number) => {
    const s = daySlice(v.days[0], f, { cols, rows });
    return [s.items.length, s.more];
  };

  test("11 of 11 at 1440: unchecking the last keeps 11 tiles and no «+N»", () => {
    const v = viewOf(inDay(11));
    expect(slice(v, "in", 11, 1)).toEqual([11, 0]);
    const u = after(v, ["p10"], false, "in");
    expect(slice(u, "in", 11, 1)).toEqual([11, 0]);
    expect(u.days[0].matching).toBe(10);
  });
  test("8 of 8 on a phone (4 × 2): still 8", () => {
    const v = viewOf(inDay(8));
    expect(slice(v, "in", 4, 2)).toEqual([8, 0]);
    expect(slice(after(v, ["p7", "p3"], false, "in"), "in", 4, 2)).toEqual([8, 0]);
  });
  test("5 tiles: no phantom «+1»", () => {
    const v = viewOf(inDay(5));
    expect(slice(after(v, ["p0"], false, "in"), "in", 11, 1)).toEqual([5, 0]);
  });
  test("a day with more: «+N» keeps its number; checking under «Sin seleccionar» too", () => {
    const out = day("2026-09-23", Array.from({ length: 24 }, (_, k) => it_(`o${k}`, false)), { total: 25, count: 1, matching: 24 });
    const v = viewOf(out);
    expect(slice(v, "out", 11, 1)).toEqual([10, 14]);
    expect(slice(after(v, ["o2", "o4"], true, "out"), "out", 11, 1)).toEqual([10, 14]);
  });
  test("a refusal puts tm's number back; under «Todas» nothing moves", () => {
    const v = viewOf(inDay(11));
    const u = after(v, ["p10"], false, "in");
    expect(follow(u, restoreMany(u, ["p10"], v), "in").days[0].matching).toBe(11);
    expect(after(v, ["p10"], false, "all").days[0].matching).toBe(11);
  });
  test("opened whole, everything", () => {
    const s = daySlice(inDay(11), "in", { cols: 4, rows: 2 }, true);
    expect([s.items.length, s.more]).toEqual([11, 0]);
  });
});

describe("a drag ends on release wherever it happens, even if its first checkbox is gone", () => {
  // the window: events reach it whatever element is under the pointer, or after the captured one left the DOM
  const ev = (type: string, x: number, y: number, pointerId = 1) => Object.assign(new Event(type), { pointerId, clientX: x, clientY: y });
  const host = (state: Record<string, boolean>) => {
    const on = new EventTarget();
    const log = { painted: [] as string[], ended: [] as { changed: string[]; value: boolean; abandon: boolean }[], started: 0, gone: 0 };
    const h: DragHost = {
      on,
      inside: (u) => state[u],
      // tiles 40 px wide in a row: x 0–39 is a, 40–79 b, 80–119 c, 120–159 d
      under: (p) => ["a", "b", "c", "d"][Math.floor(p.x / 40)] ?? null,
      paint: (uuids, value) => {
        const c = uuids.filter((u) => state[u] !== value);
        for (const u of c) state[u] = value;
        log.painted.push(...c);
        return c;
      },
      started: () => log.started++,
      ended: (changed, value, abandon) => log.ended.push({ changed, value, abandon }),
      gone: () => log.gone++,
    };
    return { on, h, log };
  };

  test("press, move over three tiles, the first unmounts (capture lost at the document), release: sent once", () => {
    const { on, h, log } = host({ a: false, b: false, c: true, d: false });
    startDrag(h, { pointerId: 1, touch: false, x: 10, y: 10 }, "a");
    on.dispatchEvent(ev("pointermove", 50, 11));
    on.dispatchEvent(ev("pointermove", 130, 12));
    expect(log.started).toBe(1);
    expect(log.painted).toEqual(["a", "b", "d"]);
    on.dispatchEvent(ev("lostpointercapture", 130, 12));
    on.dispatchEvent(ev("pointerup", 130, 12));
    expect(log.ended).toEqual([{ changed: ["a", "b", "d"], value: true, abandon: false }]);
    // nothing more after the end: no painting without a button, no second send
    on.dispatchEvent(ev("pointermove", 90, 12));
    on.dispatchEvent(ev("pointerup", 90, 12));
    expect(log.painted).toEqual(["a", "b", "d"]);
    expect(log.ended).toHaveLength(1);
    expect(log.gone).toBe(1);
  });
  test("released over a picture (not a checkbox): ends and sends", () => {
    const { on, h, log } = host({ a: true, b: true, c: true, d: true });
    startDrag(h, { pointerId: 7, touch: false, x: 150, y: 10 }, "d");
    on.dispatchEvent(ev("pointermove", 100, 10, 7));
    on.dispatchEvent(ev("pointermove", 60, 10, 7));
    on.dispatchEvent(ev("pointerup", 60, 10, 7));
    expect(log.ended).toEqual([{ changed: ["d", "c", "b"], value: false, abandon: false }]);
  });
  test("another pointer's events are not this drag's", () => {
    const { on, h, log } = host({ a: false, b: false, c: false, d: false });
    startDrag(h, { pointerId: 1, touch: false, x: 10, y: 10 }, "a");
    on.dispatchEvent(ev("pointermove", 90, 10, 2));
    on.dispatchEvent(ev("pointerup", 90, 10, 2));
    expect(log.started).toBe(0);
    expect(log.ended).toHaveLength(0);
  });
  test("a cancel undoes; a press without a move is the checkbox's own click", () => {
    const one = host({ a: false, b: false, c: false, d: false });
    startDrag(one.h, { pointerId: 3, touch: true, x: 10, y: 10 }, "a");
    one.on.dispatchEvent(ev("pointermove", 60, 11, 3));
    one.on.dispatchEvent(ev("pointercancel", 60, 11, 3));
    expect(one.log.ended).toEqual([{ changed: ["a", "b"], value: true, abandon: true }]);
    const two = host({ a: false, b: false, c: false, d: false });
    startDrag(two.h, { pointerId: 4, touch: false, x: 10, y: 10 }, "a");
    two.on.dispatchEvent(ev("pointerup", 10, 10, 4));
    two.on.dispatchEvent(ev("pointermove", 90, 10, 4));
    expect(two.log.started).toBe(0);
    expect(two.log.ended).toHaveLength(0);
    expect(two.log.gone).toBe(1); // the page can start another
  });
});
