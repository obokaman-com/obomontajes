import { describe, expect, test } from "vitest";
import { type Board, type Shot, lengthOptions, setBarsLocal, stepper, wholeSteps } from "../board.ts";
import { callFor, pickAt, ruler } from "../ruler.ts";

// Disney with «The Avengers» from shot 37: the montage's song is fast (Corto is two bars, `unit` 2) and the theme slow
// (Corto is one of its bars). Shot 37 lasts 7 steps of the theme: 7 bars of 2,01 s, 28 beats. tm says so per shot.
const XXS_BLOCK =
  "El plano 37 suena sobre «The Avengers», que sustituye a la canción: Muy muy corto es medio compás de la canción del montaje, y ahí no hay. Dale otro largo o déjalo antes del tema.";
const theme: Shot = {
  n: 37,
  uuid: "u37",
  kind: "photo",
  bars: 7,
  beats: 28,
  seconds: 14.06,
  t_in: 157,
  t_out: 171.06,
  act: "Final",
  hero: false,
  must: false,
  thumb: null,
  why: null,
  shot: null,
  footage_s: null,
  speed: null,
  hold_s: null,
  max_bars: 3,
  bars_exact: 7,
  max_exact: 7,
  clip_bars: null,
  unit: 1,
  bar_s: 2.0086,
  theme: "The Avengers",
  xxs_block: XXS_BLOCK,
};
const board = (s: Shot): Board => ({
  ready: true,
  missing: null,
  needs_normalize: false,
  shots: [s],
  parts: [],
  song: { title: "Disney", bpm: 130, bpb: 4, offset: 0, duration: 200, sections: [], drop: null },
  total_s: 171.06,
  target_s: 180,
  overflow_s: 0,
  warnings: [],
  unit: 2,
  xxs: { bars: 0.25, seconds: 0.9, block: null },
});

describe("a shot over a «replace» counts the theme's bars, as tm does", () => {
  test("the ruler reads 7 bars of the theme, not 14 of the song", () => {
    const r = ruler(board(theme), theme);
    expect([r.value, r.name, r.line]).toEqual([7, "7c", "14,1 s · 7 compases"]);
    expect(r.max).toBe(7);
  });

  test("XXS is off there, with tm's reason; XS is off too (on a slow theme Corto is one bar)", () => {
    const r = ruler(board(theme), theme);
    const xxs = r.blocks[0];
    expect([xxs.blocked, xxs.disabled, xxs.title]).toEqual([true, true, XXS_BLOCK]);
    const opts = lengthOptions(board(theme), theme);
    expect(opts.find((o) => o.short === "XXS")).toMatchObject({ disabled: true, title: XXS_BLOCK });
    expect(opts.find((o) => o.short === "XS")?.disabled).toBe(true);
  });

  test("a block sets the theme's bars: S is one theme step, 3 bars is 3 steps; seconds from the theme's bar", () => {
    const s = { ...theme, bars: 2, bars_exact: 2, beats: 8, seconds: 4.02, max_exact: 7 };
    const b = board(s);
    expect(callFor(b, s, 1)).toEqual({ bars: 1 });
    expect(callFor(b, s, 3)).toEqual({ bars: 3 });
    expect(pickAt(b, s, 1)).toBe(1);
    expect(wholeSteps(b, 3, s)).toBe(3);
    const opts = lengthOptions(b, s);
    expect(opts.find((o) => o.short === "S")).toMatchObject({ text: "2 s", disabled: false });
    expect(opts.find((o) => o.short === "L")).toMatchObject({ text: "6 s" });
  });

  test("«…» opens on the theme's bars", () => {
    expect(stepper(board(theme), theme)).toMatchObject({ value: 7, max: 7 });
  });
});

describe("seconds come from the shot's own length, as before", () => {
  test("on the montage's song, a bar's median (`bar_s`) doesn't move the labels by a tenth", () => {
    // S of 2 bars lasting 3,7 s: 1,85 s a bar here, while the song's median bar is 1,84 s
    const s: Shot = { ...theme, n: 2, bars: 1, beats: 8, seconds: 3.7, bars_exact: 2, max_exact: 40, unit: 2, bar_s: 1.84, theme: null, xxs_block: null };
    const b = board(s);
    expect(lengthOptions(b, s).find((o) => o.short === "L")?.text).toBe("11,1 s");
    expect(ruler(b, s).line).toBe("3,7 s · 2 compases");
    expect(ruler(b, s).blocks[8].title).toBe("8 compases · 14,8 s");
  });

  test("over a theme too: shot 37 lasts 14,06 s for 7 bars", () => {
    const r = ruler(board(theme), theme);
    expect(r.line).toBe("14,1 s · 7 compases");
  });
});

describe("the length shown before the server answers", () => {
  test("over a theme, 3 steps are 3 of its bars (not 6 of the song's), with its beats and seconds", () => {
    const s = { ...theme, bars: 2, bars_exact: 2, beats: 8, seconds: 4.02 };
    const local = setBarsLocal(board(s), 37, 3).shots[0];
    expect([local.bars, local.bars_exact, local.beats, local.seconds]).toEqual([3, 3, 12, 6.03]);
    expect(ruler(board(local), local).line).toBe("6 s · 3 compases");
  });
});
