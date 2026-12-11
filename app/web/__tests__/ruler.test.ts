import { describe, expect, test } from "vitest";
import { type Board, type Shot, setBarsLocal } from "../board.ts";
import { asLength, blockAt, callFor, jump, pickAt, ruler, step } from "../ruler.ts";

const shot = (over: Partial<Shot> = {}): Shot => ({
  n: 2,
  uuid: "u2",
  kind: "photo",
  bars: 1,
  beats: 8,
  seconds: 3.7,
  t_in: 0,
  t_out: 3.7,
  act: null,
  hero: false,
  must: false,
  thumb: null,
  why: null,
  shot: null,
  footage_s: null,
  speed: null,
  hold_s: null,
  max_bars: 3,
  bars_exact: 2,
  max_exact: 40,
  clip_bars: null,
  ...over,
});

/** 130 bpm in 4/4: a bar is 1,85 s, so Corto is two bars (`unit` 2), and XXS is offered (0.25 steps). */
const fast = (s: Shot, over: Partial<Board> = {}): Board => ({
  ready: true,
  missing: null,
  needs_normalize: false,
  shots: [s],
  parts: [],
  song: { title: "x", bpm: 130, bpb: 4, offset: 0, duration: 60, sections: [], drop: null },
  total_s: s.seconds,
  target_s: 60,
  overflow_s: 0,
  warnings: [],
  unit: 2,
  xxs: { bars: 0.25, seconds: 0.9, block: null },
  ...over,
});

const look = (b: Board, s: Shot) => ruler(b, s).blocks.map((x) => [x.label, x.filled, x.current, x.out, x.disabled]);

describe("the ruler: one block a bar, XXS and XS splitting the first, then 2…8 and «+»", () => {
  test("S on a fast song: «S», «3,7 s · 2 compases», the first three blocks filled, the ring on bar 2", () => {
    const s = shot();
    const r = ruler(fast(s), s);
    expect([r.name, r.line, r.value, r.valuetext]).toEqual(["S", "3,7 s · 2 compases", 2, "S · 2 compases · 3,7 s"]);
    expect(r.blocks.map((x) => x.whole)).toEqual([0.5, 1, 2, 3, 4, 5, 6, 7, 8, 3]); // «+»: one bar more than now
    expect(look(fast(s), s)).toEqual([
      ["XXS", true, false, false, false],
      ["XS", true, false, false, false],
      ["S", true, true, false, false],
      ["", false, false, false, false],
      ["M", false, false, false, false],
      ["", false, false, false, false],
      ["L", false, false, false, false],
      ["", false, false, false, false],
      ["", false, false, false, false],
      ["", false, false, false, false],
    ]);
    expect(r.blocks.at(-1)).toMatchObject({ more: true, text: "+" });
  });

  test("on a slow song (Corto one bar) the one-bar block is S, then M and L: no XS", () => {
    const s = shot({ bars: 2, beats: 8, seconds: 4, bars_exact: 2 });
    const b = fast(s, { unit: 1, xxs: { bars: 0.5, seconds: 1, block: null } });
    expect(ruler(b, s).blocks.map((x) => x.label)).toEqual(["XXS", "S", "M", "L", "", "", "", "", "", ""]);
    expect(ruler(b, s).name).toBe("M");
  });

  test("XXS: «XXS», «0,9 s · ½ compás», only its block filled and ringed", () => {
    const s = shot({ bars: 0.25, beats: 2, seconds: 0.9, bars_exact: null });
    const r = ruler(fast(s), s);
    expect([r.name, r.line, r.value]).toEqual(["XXS", "0,9 s · ½ compás", 0.5]);
    expect(r.blocks.filter((x) => x.filled).map((x) => x.whole)).toEqual([0.5]);
    expect(r.blocks.filter((x) => x.current).map((x) => x.whole)).toEqual([0.5]);
  });

  test("a 10-bar clip: «10c», all eight filled, the last block «+2» filled and ringed", () => {
    const s = shot({ kind: "video", bars: 5, beats: 40, seconds: 18.5, bars_exact: 10, clip_bars: 22, max_exact: 22 });
    const r = ruler(fast(s), s);
    expect([r.name, r.line]).toEqual(["10c", "18,5 s · 10 compases"]);
    expect(r.blocks.slice(0, 9).every((x) => x.filled && !x.current)).toBe(true);
    expect(r.blocks.at(-1)).toMatchObject({ more: true, text: "+2", filled: true, current: true, whole: 11 });
  });

  test("past what the clip's footage gives: dashed and not choosable, with the why; a photo has no such limit", () => {
    const s = shot({ kind: "video", footage_s: 9.4, clip_bars: 5, max_exact: 5 });
    const r = ruler(fast(s), s);
    expect(r.blocks.filter((x) => x.out).map((x) => x.whole)).toEqual([6, 7, 8]); // «+» (3) still fits
    expect(r.blocks.find((x) => x.whole === 6)).toMatchObject({ disabled: true, title: "El vídeo solo da para 9,4 s" });
    expect(r.max).toBe(5);
    const photo = shot({ max_exact: 40 });
    expect(ruler(fast(photo), photo).blocks.some((x) => x.out)).toBe(false);
  });

  test("the song's limit: not dashed, but not choosable either", () => {
    const s = shot({ max_exact: 3 });
    const r = ruler(fast(s), s);
    expect(r.blocks.filter((x) => x.disabled).map((x) => [x.whole, x.out, x.title])).toEqual([
      [4, false, "La canción ya no da para más"],
      [5, false, "La canción ya no da para más"],
      [6, false, "La canción ya no da para más"],
      [7, false, "La canción ya no da para más"],
      [8, false, "La canción ya no da para más"],
    ]);
  });

  test("a blocked XXS is dimmed with tm's why; the rest still works", () => {
    const why = "Con esta canción medio compás dura 0,75 s: demasiado rápido para verlo en la tele.";
    const s = shot();
    const r = ruler(fast(s, { xxs: { bars: 0.25, seconds: 0.75, block: why } }), s);
    expect(r.blocks[0]).toMatchObject({ label: "XXS", disabled: true, blocked: true, title: why });
    expect(r.blocks[1].disabled).toBe(false);
  });

  test("not rounded yet: nothing can be chosen, and the line says nothing", () => {
    const s = shot({ bars: null, bars_exact: null });
    const r = ruler(fast(s, { needs_normalize: true }), s);
    expect(r.blocks.every((x) => x.disabled)).toBe(true);
    expect([r.name, r.line, r.value]).toEqual(["", "", null]);
  });

  test("«Hasta que entra el ritmo» on shot 1: the line says so and the blocks show its bars", () => {
    const s = shot({ n: 1, bars: 3.5, beats: 28, seconds: 13.6, bars_exact: 7, intro: true });
    const r = ruler(fast(s, { intro: { bars: 7, seconds: 13.6 } }), s);
    expect([r.name, r.line, r.value]).toEqual(["Hasta que entra el ritmo", "13,6 s · 7 compases", 7]);
    expect(r.valuetext).toBe("Hasta que entra el ritmo · 7 compases · 13,6 s");
  });

  test("«Hasta el final de la canción»: the line says its seconds, no block is lit, and its own bars can be picked", () => {
    const s = shot({ n: 1, bars: 1, beats: 8, seconds: 7.2, bars_exact: 2, end: true, bar_s: 1.85 });
    const r = ruler(fast(s), s);
    expect([r.name, r.line, r.value]).toEqual(["Hasta el final de la canción", "7,2 s", null]);
    expect(r.valuetext).toBe("Hasta el final de la canción · 7,2 s");
    expect(r.blocks.some((x) => x.filled || x.current)).toBe(false);
    expect(asLength(fast(s), s, 2)).toMatchObject({ end: false, seconds: 3.7 });
  });

  test("only when it was chosen: the same bars set by hand keep their own name, and a drag reads the length", () => {
    const b = (s: Shot) => fast(s, { intro: { bars: 2, seconds: 3.7 } });
    const s = shot({ n: 1, bars: 1, beats: 8, seconds: 3.7, bars_exact: 2 });
    expect(ruler(b(s), s).name).toBe("S");
    const chosen = { ...s, intro: true };
    expect(ruler(b(chosen), chosen).name).toBe("Hasta que entra el ritmo");
    expect(ruler(b(chosen), asLength(b(chosen), chosen, 4)).name).toBe("M");
  });
});

describe("the ruler's engine calls: named lengths as today (--bars), the rest as whole bars (--bars-exact)", () => {
  const s = shot();
  const b = fast(s);
  test("fast song", () => {
    expect([0.5, 1, 2, 4, 6, 3, 9].map((w) => callFor(b, s, w))).toEqual([
      { bars: 0.25 },
      { bars: 0.5 },
      { bars: 1 },
      { bars: 2 },
      { bars: 3 },
      { exact: 3 },
      { exact: 9 },
    ]);
  });
  test("slow song: half a bar is XXS (0.5 steps), one bar is Corto", () => {
    const slow = fast(s, { unit: 1, xxs: { bars: 0.5, seconds: 1, block: null } });
    expect([0.5, 1, 3, 4].map((w) => callFor(slow, s, w))).toEqual([{ bars: 0.5 }, { bars: 1 }, { bars: 3 }, { exact: 4 }]);
  });
});

describe("the ruler from the keyboard and the pointer", () => {
  const s = shot({ max_exact: 12 });
  const b = fast(s);
  test("←/→: a bar; half a bar between XXS and XS; never past the limit", () => {
    expect([step(b, s, 2, 1), step(b, s, 2, -1), step(b, s, 1, -1), step(b, s, 0.5, 1), step(b, s, 0.5, -1), step(b, s, 12, 1)]).toEqual([
      3, 1, 0.5, 1, 0.5, 12,
    ]);
  });
  test("a blocked XXS is skipped", () => {
    const blocked = fast(s, { xxs: { bars: 0.25, seconds: 0.75, block: "no" } });
    expect(step(blocked, s, 1, -1)).toBe(1);
    expect(jump(blocked, s, 2, -1)).toBe(1);
  });
  test("Shift+←/→: between XXS, XS, S, M and L; past L, back to L", () => {
    expect([jump(b, s, 2, 1), jump(b, s, 4, 1), jump(b, s, 6, 1), jump(b, s, 3, -1), jump(b, s, 10, -1), jump(b, s, 1, -1)]).toEqual([
      4, 6, 6, 2, 6, 0.5,
    ]);
  });
  test("a press on the row: the block under it; a block that can't be chosen gives nothing", () => {
    expect([0, 9, 25, 99, 100, 120].map((x) => blockAt(x, 100))).toEqual([0, 0, 2, 9, 9, 9]);
    const clip = shot({ kind: "video", clip_bars: 4, max_exact: 4 });
    expect([0, 2, 6, 9].map((i) => pickAt(fast(clip), clip, i))).toEqual([0.5, 2, null, 3]);
    const blocked = fast(s, { xxs: { bars: 0.25, seconds: 0.75, block: "no" } });
    expect(pickAt(blocked, s, 0)).toBe(null);
  });

  test("«+» is one bar more than now", () => {
    expect(pickAt(b, s, 9)).toBe(3); // a 2-bar shot: 3, not 9
    const r = ruler(b, s);
    expect([r.blocks[9].whole, r.blocks[9].text, r.blocks[9].title]).toEqual([3, "+", "Un compás más · 5,6 s"]);
    const xxs = shot({ bars: 0.25, beats: 2, seconds: 0.9, bars_exact: null, max_exact: 12 });
    expect(pickAt(fast(xxs), xxs, 9)).toBe(1);
    const long = shot({ bars: 5, beats: 40, seconds: 18.5, bars_exact: 10, max_exact: 12 });
    expect([pickAt(fast(long), long, 9), ruler(fast(long), long).blocks[9].text]).toEqual([11, "+2"]);
    const full = shot({ max_exact: 2 });
    expect(pickAt(fast(full), full, 9)).toBe(null); // the song can't take one more
  });
});

describe("a length set on the ruler shows at once and stays (no flicker back to the old one)", () => {
  test("the optimistic board already reads the new length: whole bars and beats move with the steps", () => {
    const s = shot({ bars: 2, beats: 16, seconds: 7.4, bars_exact: 4 }); // M on a fast song
    const b = fast(s);
    const m = setBarsLocal(b, 2, 3); // L: 6 bars
    expect([ruler(m, m.shots[0]).value, ruler(m, m.shots[0]).name, m.shots[0].bars_exact, m.shots[0].beats]).toEqual([6, "L", 6, 24]);
    const half = setBarsLocal(b, 2, 0.25); // XXS: half a bar, not whole
    expect([ruler(half, half.shots[0]).value, half.shots[0].bars_exact, half.shots[0].beats]).toEqual([0.5, null, 2]);
  });
});

describe("while dragging, the ruler reads the length under the finger", () => {
  test("asLength: the shot as if it had `whole` bars (name, seconds and blocks); nothing saved", () => {
    const s = shot();
    const b = fast(s);
    expect([ruler(b, asLength(b, s, 4)).name, ruler(b, asLength(b, s, 4)).line]).toEqual(["M", "7,4 s · 4 compases"]);
    expect(ruler(b, asLength(b, s, 0.5)).name).toBe("XXS");
    expect(ruler(b, asLength(b, s, 3)).blocks.filter((x) => x.current).map((x) => x.whole)).toEqual([3]);
  });
});
