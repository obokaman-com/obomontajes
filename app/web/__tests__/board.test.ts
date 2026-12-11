import { describe, expect, test } from "vitest";
import {
  halfName,
  roomToast,
  shortenedBy,
  type Board,
  type PairSide,
  type Shot,
  type Unused,
  addLocal,
  replaceLocal,
  shotActions,
  unmustLocal,
  slideStart,
  nudge,
  windowText,
  slideLocal,
  stepper,
  endChip,
  endLocal,
  introChip,
  wholeSteps,
  slowChip,
  sideSoundChip,
  sideSlowChip,
  slowLocal,
  soundChip,
  soundLocal,
  songFit,
  songFitLocal,
  shotKey,
  barsText,
  shotGone,
  addExpect,
  addLength,
  timing,
  approveBlock,
  refusedNote,
  lengthKey,
  addLines,
  addOnce,
  beforeOf,
  shotKeys,
  layoutOf,
  clock,
  emptyPending,
  fitLine,
  label,
  lengthOptions,
  moveLocal,
  notices,
  pendingLines,
  dropSent,
  readPending,
  rows,
  roundedNote,
  setBarsLocal,
  songStrip,
  silentLength,
  quietOnly,
  spanLabel,
  targetNote,
  songSpans,
  tempo,
  titleOf,
  badges,
  clipRange,
  clipText,
  fmtClip,
  pictures,
  playingShot,
  sameShotIn,
  writePending,
  cortoBars,
  boardWarnings,
  addAuto,
  regroupOptions,
  regroupUndo,
  regroupToast,
} from "../board.ts";

const shot = (n: number, over: Partial<Shot> = {}): Shot => ({
  n,
  uuid: `u${n}`,
  kind: "photo",
  bars: 1,
  beats: 4,
  seconds: 2,
  t_in: (n - 1) * 2,
  t_out: n * 2,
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
  ...over,
});

/** 120 bpm in 4/4 (a beat is 0,5 s, a bar 2 s): Corto/Normal/Largo = 1/2/3 bars. */
const board = (shots: Shot[], over: Partial<Board> = {}): Board => {
  let t = 0;
  const timed = shots.map((s, i) => {
    const out = { ...s, n: i + 1, t_in: t, t_out: t + s.seconds };
    t += s.seconds;
    return out;
  });
  return {
    ready: true,
    missing: null,
    needs_normalize: false,
    shots: timed,
    parts: [],
    song: { title: "Rachid Taha – Ya Rayah", bpm: 100, bpb: 4, offset: 10, duration: t, sections: [], drop: null },
    total_s: t,
    target_s: 60,
    overflow_s: 0,
    warnings: [],
    ...over,
  };
};

describe("labels and notes", () => {
  test("label names the three lengths", () => {
    expect([1, 2, 3].map(label)).toEqual(["Corto", "Normal", "Largo"]);
  });

  test("clock", () => {
    expect(clock(42.4)).toBe("0:42");
    expect(clock(177)).toBe("2:57");
    expect(clock(-1)).toBe("0:00");
  });

  test("targetNote: over, under and right on", () => {
    expect(targetNote(66, 60)).toBe("Te pasas 6 s de los 1:00 que querías. Puedes dejarlo así.");
    expect(targetNote(55.8, 60)).toBe("Te faltan 4,2 s para los 1:00 que querías. Puedes dejarlo así.");
    expect(targetNote(60.3, 60)).toBe("Justo los 1:00 que querías.");
  });

  test("the fit line warns when the song ends first, otherwise it is the target note", () => {
    expect(fitLine(board([shot(1)], { overflow_s: 3.2 }))).toEqual({
      warn: true,
      text: "La canción se acaba 3,2 s antes que el montaje: acorta algún plano.",
    });
    expect(fitLine(board([shot(1, { seconds: 62 })]))).toEqual({
      warn: false,
      text: "Te pasas 2 s de los 1:00 que querías. Puedes dejarlo así.",
    });
  });

  test("the title names the song after the dash", () => {
    expect(titleOf(board([shot(1), shot(2)]))).toBe("2 planos al ritmo de «Ya Rayah»");
    expect(titleOf(board([shot(1)], { song: null }))).toBe("1 plano");
  });

  test("the rounding notice: how many shots changed length, and where their old length shows", () => {
    expect(roundedNote(2)).toBe(
      "He redondeado cada plano a Corto, Normal o Largo de esta canción. 2 planos han cambiado un poco de duración: llevan su duración de antes en ámbar.",
    );
    expect(roundedNote(1)).toBe(
      "He redondeado cada plano a Corto, Normal o Largo de esta canción. Un plano ha cambiado un poco de duración: lleva su duración de antes en ámbar.",
    );
  });

  test("a key per card: a clip used twice is two cards", () => {
    expect(shotKeys([shot(1, { uuid: "a" }), shot(2, { uuid: "b" }), shot(3, { uuid: "a" })])).toEqual([
      "a@0",
      "b@0",
      "a@1",
    ]);
  });

  test("where things are on the page: the cards and Fuera in order; a length or a word doesn't move anything", () => {
    const b = board([shot(1, { uuid: "a" }), shot(2, { uuid: "b" })], { unused: [{ uuid: "z", kind: "photo", thumb: null, created: "", duration: null }] });
    expect(layoutOf(b)).toBe("a@0 b@0 | z");
    expect(layoutOf({ ...b, shots: b.shots.map((s) => ({ ...s, bars: 2, why: "otro" })) })).toBe(layoutOf(b));
    expect(layoutOf({ ...b, shots: [...b.shots].reverse() })).not.toBe(layoutOf(b));
  });

  test("the old lengths follow their cards (the server names them by number, as they were then)", () => {
    const b = board([shot(1, { uuid: "a" }), shot(2, { uuid: "b" }), shot(3, { uuid: "a" })]);
    expect(beforeOf(b, { 1: 3.1, 3: 5 })).toEqual({ "a@0": 3.1, "a@1": 5 });
    expect(beforeOf(b, undefined)).toEqual({});
  });
});

describe("rows", () => {
  test("parts cut the grid; shots before the first part have none", () => {
    const b = board([shot(1), shot(2, { act: "Llegada" }), shot(3), shot(4, { act: "Cumbre", seconds: 4 })]);
    expect(rows(b).map((r) => [r.part, r.seconds, r.shots.map((s) => s.n)])).toEqual([
      [undefined, 2, [1]],
      ["Llegada", 4, [2, 3]],
      ["Cumbre", 4, [4]],
    ]);
  });
});

describe("local changes", () => {
  test("moveLocal reorders, renumbers and retimes", () => {
    const b = board([shot(1, { seconds: 2 }), shot(2, { seconds: 4 }), shot(3, { seconds: 6 })]);
    const m = moveLocal(b, 3, 1);
    expect(m.shots.map((s) => [s.uuid, s.n, s.t_in, s.t_out])).toEqual([
      ["u3", 1, 0, 6],
      ["u1", 2, 6, 8],
      ["u2", 3, 8, 12],
    ]);
    expect(b.shots[0].uuid).toBe("u1"); // the old board is untouched
  });

  test("moveLocal: a card dropped on a part's head becomes its head, and a moved head hands its title on", () => {
    const b = board([shot(1, { act: "A" }), shot(2), shot(3, { act: "B" }), shot(4)]);
    // shot 1 (head of A) onto shot 3 (head of B), from the left: lands after it, in B
    const m = moveLocal(b, 1, 3, "B");
    expect(m.shots.map((s) => [s.uuid, s.act])).toEqual([
      ["u2", "A"],
      ["u3", "B"],
      ["u1", null],
      ["u4", null],
    ]);
    // shot 4 onto shot 3 (head of B) from the right: lands before it and takes the head
    const back = moveLocal(b, 4, 3, "B");
    expect(back.shots.map((s) => [s.uuid, s.act])).toEqual([
      ["u1", "A"],
      ["u2", null],
      ["u4", "B"],
      ["u3", null],
    ]);
  });

  test("moveLocal at a boundary: the part it was dropped on wins", () => {
    const b = board([shot(1, { act: "A" }), shot(2), shot(3, { act: "B" }), shot(4)]);
    // shot 4 onto shot 2 (last of A), from the right: lands before shot 2... in A
    const m = moveLocal(b, 4, 2, "A");
    expect(m.shots.map((s) => [s.uuid, s.act])).toEqual([
      ["u1", "A"],
      ["u4", null],
      ["u2", null],
      ["u3", "B"],
    ]);
    // shot 1 onto shot 2 from the left: lands after it, still in A (shot 2 inherits the head)
    const n = moveLocal(b, 1, 2, "A");
    expect(n.shots.map((s) => [s.uuid, s.act])).toEqual([
      ["u2", "A"],
      ["u1", null],
      ["u3", "B"],
      ["u4", null],
    ]);
  });

  test("setBarsLocal scales the shot's own seconds and retimes the rest", () => {
    const b = board([shot(1, { bars: 2, seconds: 4.2 }), shot(2)]);
    const m = setBarsLocal(b, 1, 1);
    expect(m.shots.map((s) => [s.bars, s.seconds, s.t_in])).toEqual([
      [1, 2.1, 0],
      [1, 2, 2.1],
    ]);
    expect(m.total_s).toBeCloseTo(4.1);
  });

  test("setBarsLocal: «Hasta que entra el ritmo» only when that is what's chosen", () => {
    const b = board([shot(1, { bars: 2, seconds: 4.2, intro: true }), shot(2)]);
    expect(setBarsLocal(b, 1, 1).shots[0].intro).toBe(false);
    expect(setBarsLocal(b, 1, 3, true).shots[0].intro).toBe(true);
  });
});

describe("length options", () => {
  test("seconds of every option come from the shot's own seconds, never from bpm", () => {
    const b = board([shot(1, { bars: 2, seconds: 4.8 })]);
    expect(lengthOptions(b, b.shots[0]).map((o) => [o.label, o.text, o.selected, o.disabled])).toEqual([
      ["Muy muy corto", "1,2 s", false, true],
      ["Muy corto", "1,2 s", false, true],
      ["Corto", "2,4 s", false, false],
      ["Normal", "4,8 s", true, false],
      ["Largo", "7,2 s", false, false],
    ]);
  });

  test("«Muy corto», half a Corto, first: only when Corto is two bars (a fast song); otherwise disabled, with why", () => {
    const fast = board([shot(1, { bars: 1, beats: 8, seconds: 3.4 }), shot(2, { bars: 0.5, beats: 4, seconds: 1.7 })]);
    expect(lengthOptions(fast, fast.shots[0])[1]).toEqual({
      bars: 0.5,
      label: "Muy corto",
      short: "XS",
      aria: "Muy corto, 1,7 s",
      text: "1,7 s",
      selected: false,
      disabled: false,
    });
    expect(lengthOptions(fast, fast.shots[1]).map((o) => [o.label, o.text, o.selected])).toEqual([
      ["Muy muy corto", "0,8 s", false],
      ["Muy corto", "1,7 s", true],
      ["Corto", "3,4 s", false],
      ["Normal", "6,8 s", false],
      ["Largo", "10,2 s", false],
    ]);
    const slow = board([shot(1, { bars: 1, beats: 4, seconds: 2 })]);
    expect(lengthOptions(slow, slow.shots[0])[1]).toMatchObject({ disabled: true, title: "Con esta canción Corto es un solo compás: no hay Muy corto." });
    expect(label(0.5)).toBe("Muy corto");
  });

  test("past what the video fills: «no da», with why", () => {
    const b = board([shot(1, { kind: "video", bars: 1, seconds: 2, max_bars: 1, footage_s: 2.5 })]);
    const [, , , normal] = lengthOptions(b, b.shots[0]);
    expect(normal).toMatchObject({ disabled: true, text: "no da", title: "El vídeo solo da para 2,5 s" });
  });

  test("a montage not rounded yet takes no length, and says why", () => {
    const b = board([shot(1, { bars: null as unknown as number, seconds: 3.1 })], {
      needs_normalize: true,
      refused: "La canción se acaba antes.",
    });
    expect(lengthOptions(b, b.shots[0]).map((o) => [o.disabled, o.selected, o.text, o.title])).toEqual([
      [true, false, "", "La canción se acaba antes."],
      [true, false, "", "La canción se acaba antes."],
      [true, false, "", "La canción se acaba antes."],
      [true, false, "", "La canción se acaba antes."],
      [true, false, "", "La canción se acaba antes."],
    ]);
  });

  test("while the montage overflows, nothing grows", () => {
    const b = board([shot(1, { bars: 2, seconds: 4 })], { overflow_s: 1 });
    expect(lengthOptions(b, b.shots[0]).map((o) => [o.disabled, o.title])).toEqual([
      [true, "Con esta canción no hay Muy muy corto."],
      [true, "Con esta canción Corto es un solo compás: no hay Muy corto."],
      [false, undefined],
      [false, undefined],
      [true, "La canción ya no da para más"],
    ]);
  });
});

describe("what a card says about its shot", () => {
  const video = (over: Partial<Shot> = {}) =>
    shot(1, { kind: "video", speed: 1, hold_s: 0, clip_s: 14, src_in: 3, src_out: 8, footage_s: 11, ...over });

  test("pictures: a pair shows both photos, the rest their own one, none without a thumb", () => {
    expect(pictures(shot(1, { kind: "pair", thumb: "/a.jpg", pair_thumb: "/b.jpg" }))).toEqual(["/a.jpg", "/b.jpg"]);
    expect(pictures(shot(1, { kind: "pair", thumb: "/a.jpg", pair_thumb: null }))).toEqual(["/a.jpg"]);
    expect(pictures(shot(1, { thumb: "/a.jpg" }))).toEqual(["/a.jpg"]);
    expect(pictures(shot(1))).toEqual([]);
  });

  test("fmtClip", () => {
    expect(fmtClip(14)).toBe("0:14");
    expect(fmtClip(74.4)).toBe("1:14");
    expect(fmtClip(3723)).toBe("1:02:03");
  });

  test("clipRange: the used part in percent, even when it is the whole clip; none for photos", () => {
    const r = clipRange(video())!;
    expect(r.in).toBeCloseTo(21.43, 1);
    expect(r.out).toBeCloseTo(57.14, 1);
    expect(clipRange(video({ src_in: 0, src_out: 14 }))).toEqual({ in: 0, out: 100 });
    expect(clipRange(video({ src_out: 20 }))!.out).toBe(100);
    expect(clipRange(shot(1))).toBeNull();
    expect(clipRange(video({ clip_s: null }))).toBeNull();
  });

  test("clipText says the used part and the freeze", () => {
    expect(clipText(video())).toBe("Usa de 0:03 a 0:08 de 0:14");
    expect(clipText(video({ hold_s: 0.8, footage_s: 1.5 }))).toBe(
      "Usa de 0:03 a 0:08 de 0:14. Se congela el final: el vídeo solo da para 1,5 s",
    );
    expect(clipText(shot(1))).toBe("");
  });

  test("badges: photo, pair, video with its length, must", () => {
    expect(badges(shot(1))).toEqual([{ kind: "photo", label: "", title: "Foto" }]);
    expect(badges(shot(1, { kind: "pair" }))[0]).toMatchObject({ kind: "pair" });
    expect(badges(video())).toEqual([{ kind: "video", label: "0:14", title: "Vídeo de 0:14" }]);
    expect(badges(shot(1, { must: true }))[0]).toMatchObject({ kind: "must", title: "No puede faltar" });
  });

  test("slow, fast and frozen, with their titles; a hair off 1x says nothing", () => {
    expect(badges(video({ speed: 0.5 }))[0]).toEqual({ kind: "slow", label: "×0,5", title: "Cámara lenta ×0,5" });
    expect(badges(video({ speed: 1.5 }))[0]).toEqual({ kind: "fast", label: "×1,5", title: "Acelerado ×1,5" });
    expect(badges(video({ speed: 0.98 })).map((b) => b.kind)).toEqual(["video"]);
    expect(badges(video({ speed: 1.02 })).map((b) => b.kind)).toEqual(["video"]);
    expect(badges(video({ hold_s: 0.8, footage_s: 1.5 }))[0]).toMatchObject({
      kind: "hold",
      title: "Se congela el final: el vídeo solo da para 1,5 s",
    });
    // order: speed, frozen end, then the length
    expect(badges(video({ speed: 0.5, hold_s: 0.8, footage_s: 1.5 })).map((b) => b.kind)).toEqual([
      "slow",
      "hold",
      "video",
    ]);
    // a frame or two of freeze is no news
    expect(badges(video({ hold_s: 0.05 })).map((b) => b.kind)).toEqual(["video"]);
    expect(badges(video({ hold_s: 0.06 })).map((b) => b.kind)).toEqual(["hold", "video"]);
    expect(clipText(video({ hold_s: 0.03 }))).toBe("Usa de 0:03 a 0:08 de 0:14");
  });

  test("a video without a known length has no length chip (nor an empty one)", () => {
    expect(badges(video({ clip_s: null })).map((b) => b.kind)).toEqual([]);
    expect(badges(video({ clip_s: null, speed: 0.5 })).map((b) => b.kind)).toEqual(["slow"]);
  });

  test("«antes X s» comes last, until the notice is dismissed", () => {
    expect(badges(video(), 3.14).at(-1)).toEqual({ kind: "before", label: "antes 3,1 s", title: "Antes duraba 3,1 s" });
    expect(badges(video()).some((b) => b.kind === "before")).toBe(false);
  });
});

describe("song strip and tempo", () => {
  test("adjacent sections of a kind merge; past the song end is hatched; shot blocks on the montage's own time", () => {
    const b = board([shot(1, { seconds: 10 }), shot(2, { seconds: 10 })], {
      overflow_s: 4,
      song: {
        title: "x",
        bpm: 100,
        bpb: 4,
        offset: 0,
        duration: 20,
        drop: null,
        sections: [
          { label: "a", start: 0, end: 6, kind: "calm" },
          { label: "b", start: 6, end: 10, kind: "calm" },
          { label: "c", start: 10, end: 16, kind: "high" },
        ],
      },
    });
    const s = songStrip(b);
    expect(s.span).toBe(20);
    expect(s.sections).toEqual([
      { a: 0, b: 10, kind: "calm" },
      { a: 10, b: 16, kind: "high" },
      { a: 16, b: 20, kind: "gone" },
    ]);
    expect(s.shots).toEqual([
      { n: 1, a: 0, b: 10 },
      { n: 2, a: 10, b: 20 },
    ]);
  });

  test("a silence after the song (`music_out`) is a stretch of its own on the strip, named, and counts in the total", () => {
    const b = board(
      [
        shot(1, { seconds: 8 }),
        shot(2, { kind: "black", uuid: "", silent: true, bars: null, beats: null, seconds: 1 }),
        shot(3, { kind: "card", uuid: "", silent: true, bars: null, beats: null, seconds: 2.5,
          card: { text: "Los Vengadores volverán pronto…" } }),
        shot(4, { seconds: 8.5 }),
      ],
      {
        song: {
          title: "x", bpm: 120, bpb: 4, offset: 0, duration: 30, drop: null,
          sections: [
            { label: "a", start: 0, end: 8, kind: "calm" },
            { label: "Silencio", start: 8, end: 11.5, kind: "silence" },
            { label: "b", start: 11.5, end: 20, kind: "high" },
            { label: "Avengers", start: 11.5, end: 20, kind: "replace", id: "x", title: "Avengers" },
          ],
        },
      },
    );
    const s = songStrip(b);
    expect(s.span).toBe(20);
    expect(s.sections).toEqual([
      { a: 0, b: 8, kind: "calm" },
      { a: 8, b: 11.5, kind: "silence" },
      { a: 11.5, b: 20, kind: "high" },
    ]);
    expect(spanLabel("silence")).toBe("Silencio");
  });

  test("a silent shot tells its seconds (no bars); a card or a black has no picture and no media chip", () => {
    const card = shot(1, { kind: "card", uuid: "", silent: true, bars: null, beats: null, seconds: 2.5,
      card: { text: "Hasta pronto" } });
    expect(silentLength(card)).toBe("2,5 s");
    expect(silentLength(shot(2))).toBeNull();
    expect(pictures(card)).toEqual([]);
    expect(badges(card)).toEqual([]);
    expect(badges(shot(3, { kind: "black", uuid: "", silent: false }))).toEqual([]);
  });

  test("the ending as tm sends it (Disney, shots 53–58): two blacks and a card keep distinct keys, no swap, no pair", () => {
    const quiet = { uuid: "", silent: true, bars: null, beats: null, max_bars: null, transition: "cut" };
    const b = board([
      shot(1, { uuid: "C824D504", bars: 2, beats: 16, seconds: 7.4 }),
      shot(2, { ...quiet, uuid: "black-1a2b3c4d", kind: "black", seconds: 1 }),
      shot(3, { ...quiet, uuid: "card-0f9e8d7c", kind: "card", seconds: 3, card: { text: "Los Vengadores volverán pronto…" } }),
      shot(4, { ...quiet, uuid: "black-5e6f7a8b", kind: "black", seconds: 0.5 }),
      shot(5, { uuid: "318C91DE", bars: 1, beats: 4, seconds: 2.04 }),
      shot(6, { uuid: "531AA41C", bars: 7, beats: 28, seconds: 17.66 }),
    ]);
    const keys = shotKeys(b.shots);
    expect(new Set(keys).size).toBe(6);
    // tm's `key`: the `--expect` of a move or a remove, and a React key that follows the tile when it moves
    expect(keys.slice(1, 4)).toEqual(["black-1a2b3c4d@0", "card-0f9e8d7c@0", "black-5e6f7a8b@0"]);
    expect(shotKey(b.shots[2])).toBe("card-0f9e8d7c");
    expect(b.total_s).toBeCloseTo(31.6);
    expect(shotActions(b, b.shots[2])).toEqual({ remove: null, replace: "Es una tarjeta: su texto lo cambia Claude." });
    expect(shotActions(b, b.shots[1]).replace).toBe("Es un negro: no tiene foto.");
    expect(regroupOptions(b, b.shots[2])).toEqual([]);
    const next = regroupOptions(b, b.shots[0]).find((r) => r.action === "group" && r.side === "right")!;
    expect(next.blocked).toBe(true);
    expect(next.note).toBe("El plano 2 es un negro.");
    expect(tempo(b)?.perMinute).toBe(Math.round(60 / ((7.4 + 2.04 + 17.66) / 48))); // the silent ones count no beats
  });

  test("a card or a black only moves within the silence; the page says why, as tm does", () => {
    const quiet = { silent: true, bars: null, beats: null, max_bars: null };
    const b = board([
      shot(1),
      shot(2),
      shot(3, { ...quiet, uuid: "black-1a2b3c4d", kind: "black", seconds: 1 }),
      shot(4, { ...quiet, uuid: "card-0f9e8d7c", kind: "card", seconds: 3, card: { text: "Hasta pronto" } }),
      shot(5, { ...quiet, uuid: "black-5e6f7a8b", kind: "black", seconds: 0.5 }),
      shot(6),
    ]);
    const why = "Un cartel o un negro solo puede ir en el silencio entre la canción y el tema.";
    expect(quietOnly(b, 4, 3)).toBeNull();
    expect(quietOnly(b, 3, 5)).toBeNull();
    expect(quietOnly(b, 4, 1)).toBe(why);
    expect(quietOnly(b, 4, 2)).toBe(why);
    expect(quietOnly(b, 5, 6)).toBe(why);
    expect(quietOnly(b, 1, 6)).toBeNull(); // a photo: tm decides
  });

  test("tempo comes from the beat grid of the board, not from bpm", () => {
    // 24 beats in 12 s: 120 per minute (bpm says 100), a 4/4 bar lasts 2 s
    const b = board([
      shot(1, { bars: 1, beats: 4, seconds: 2 }),
      shot(2, { bars: 2, beats: 8, seconds: 4 }),
      shot(3, { bars: 3, beats: 12, seconds: 6 }),
    ]);
    expect(tempo(b)).toEqual({
      perMinute: 120,
      bar: 2,
      steps: [
        { label: "Corto", short: "S", bars: 1, seconds: 2 },
        { label: "Normal", short: "M", bars: 2, seconds: 4 },
        { label: "Largo", short: "L", bars: 3, seconds: 6 },
      ],
    });
  });

  test("with a closing theme that takes over, tempo is the song's: the shots over the theme don't count", () => {
    // the song at 120 (a bar of 2 s) for 6 s; then a theme at 90 (a bar of 2,67 s) from shot 3
    const b = board([shot(1, { beats: 4, seconds: 2 }), shot(2, { beats: 8, seconds: 4 }), shot(3, { beats: 4, seconds: 8 / 3 })]);
    b.song = {
      ...b.song!,
      sections: [
        { label: "Tranquila", start: 0, end: 6, kind: "calm" },
        { label: "Fanfarria", start: 6, end: 8.67, kind: "replace", id: "s2", title: "Fanfarria" },
      ],
    };
    expect(tempo(b)).toMatchObject({ perMinute: 120, bar: 2 });
    expect(songSpans(b.song!.sections, 8.67)).toEqual([{ a: 0, b: 6, kind: "calm" }]); // the theme is no quiet stretch
  });

  test("fast songs: a step is two bars, and Muy corto (one bar) comes first", () => {
    const b = board([shot(1, { bars: 1, beats: 8, seconds: 3.2 })]);
    expect(tempo(b)?.steps.map((s) => [s.label, s.bars, s.seconds])).toEqual([
      ["Muy corto", 1, 1.6],
      ["Corto", 2, 3.2],
      ["Normal", 4, 6.4],
      ["Largo", 6, 9.6],
    ]);
  });
});

describe("the preview's refetch key", () => {
  test("style, titles and transitions change it; a repeated board does not", () => {
    const shot = { n: 1, uuid: "a", bars: 2, t_in: 0, t_out: 4, transition: "cut", thumb: "/t" } as Shot;
    const b = { total_s: 4, shots: [shot], look: { style: "ritmo", title: "A", subtitle: null, opening: "title" } } as Board;
    expect(timing({ ...b })).toBe(timing(b));
    expect(timing({ ...b, look: { ...b.look!, style: "calido" } })).not.toBe(timing(b));
    expect(timing({ ...b, look: { ...b.look!, title: "B" } })).not.toBe(timing(b));
    expect(timing({ ...b, look: { ...b.look!, opening: "best_shot" } })).not.toBe(timing(b));
    expect(timing({ ...b, shots: [{ ...shot, transition: "whip" }] })).not.toBe(timing(b));
  });
});

describe("approving and a refused rounding", () => {
  test("a montage that runs past the song can't be approved, and the fit sentence says why", () => {
    const b = (overflow_s: number) => ({ overflow_s, total_s: 20, target_s: 18 }) as Board;
    expect(approveBlock(b(0))).toBeNull();
    expect(approveBlock(b(2))).toBe("La canción se acaba 2 s antes que el montaje: acorta algún plano.");
  });

  test("a refused first rounding sends the user to Claude", () => {
    expect(refusedNote("La canción se acaba 4 s antes que el montaje: acorta algún plano. ")).toBe(
      "La canción se acaba 4 s antes que el montaje: acorta algún plano. Pídele a Claude que lo revise.",
    );
  });
});

describe("pending changes", () => {
  test("a shot's lengths keep only the last; back where the list started, its line goes", () => {
    let p = emptyPending();
    p = addLength(p, "u4", 2, 1, "Plano 4 pasa a Corto (4 tiempos).");
    p = addLines(p, ["Plano 7 pasa a ser el 3."]);
    p = addLength(p, "u4", 1, 3, "Plano 4 pasa a Largo (12 tiempos).");
    expect(pendingLines(p)).toEqual(["Plano 7 pasa a ser el 3.", "Plano 4 pasa a Largo (12 tiempos)."]);
    p = addLength(p, "u4", 3, 2, "Plano 4 pasa a Normal (8 tiempos).");
    expect(pendingLines(p)).toEqual(["Plano 7 pasa a ser el 3."]);
  });

  test("a clip used twice keeps the lines of each use apart", () => {
    const shot = (n: number, uuid: string) => ({ n, uuid }) as Shot;
    const b = { shots: [shot(1, "a"), shot(2, "b"), shot(3, "a")] } as Board;
    expect(lengthKey(b, b.shots[1])).toBe("b");
    expect(lengthKey(b, b.shots[0])).toBe("a@0");
    expect(lengthKey(b, b.shots[2])).toBe("a@1");
    let p = addLength(emptyPending(), lengthKey(b, b.shots[0]), 2, 1, "Plano 1 pasa a Corto (4 tiempos).");
    p = addLength(p, lengthKey(b, b.shots[2]), 2, 3, "Plano 3 pasa a Largo (12 tiempos).");
    expect(pendingLines(p)).toEqual(["Plano 1 pasa a Corto (4 tiempos).", "Plano 3 pasa a Largo (12 tiempos)."]);
  });

  test("moves stay in order, each one (the same move twice is two); notices and the rounding once", () => {
    const notice = "El plano 5 pasa a Corto: con la canción nueva, el vídeo no da para Normal.";
    const rounded = "He redondeado la duración de 4 planos a Corto, Normal o Largo.";
    let p = addOnce(emptyPending(), [rounded]);
    p = addLines(p, ["Plano 1 pasa a ser el 2.", ""]);
    p = addOnce(addLines(p, ["Plano 2 pasa a ser el 1."]), [notice]);
    p = addOnce(addLines(p, ["Plano 1 pasa a ser el 2."]), [notice, rounded]);
    expect(pendingLines(p)).toEqual([
      rounded,
      "Plano 1 pasa a ser el 2.",
      "Plano 2 pasa a ser el 1.",
      notice,
      "Plano 1 pasa a ser el 2.",
    ]);
  });

  test("once sent, a move made again meanwhile stays (only as many copies as were sent go)", () => {
    let p = addLines(emptyPending(), ["Plano 1 pasa a ser el 2."]);
    const sent = pendingLines(p);
    p = addLines(p, ["Plano 2 pasa a ser el 1.", "Plano 1 pasa a ser el 2."]);
    expect(pendingLines(dropSent(p, sent))).toEqual(["Plano 2 pasa a ser el 1.", "Plano 1 pasa a ser el 2."]);
  });

  test("once sent, the list keeps only what came in meanwhile, and lengths start again from where they are", () => {
    let p = addLength(emptyPending(), "u4", 2, 1, "Plano 4 pasa a Corto (4 tiempos).");
    p = addLines(p, ["Plano 7 pasa a ser el 3."]);
    const sent = pendingLines(p);
    p = addLength(p, "u5", 1, 2, "Plano 5 pasa a Normal (8 tiempos).");
    p = dropSent(p, sent);
    expect(pendingLines(p)).toEqual(["Plano 5 pasa a Normal (8 tiempos)."]);
    // shot 4 was Corto when Claude heard of it: going back to Normal is a change again
    p = addLength(p, "u4", 1, 2, "Plano 4 pasa a Normal (8 tiempos).");
    expect(pendingLines(p)).toEqual(["Plano 5 pasa a Normal (8 tiempos).", "Plano 4 pasa a Normal (8 tiempos)."]);
  });

  test("only tm's lowered-shot notices count as changes", () => {
    expect(
      notices([
        "La canción se acaba 2 s antes que el montaje: acorta algún plano.",
        "El plano 5 pasa a Corto: con la canción nueva, el vídeo no da para Normal.",
      ]),
    ).toEqual(["El plano 5 pasa a Corto: con la canción nueva, el vídeo no da para Normal."]);
  });

  test("kept per montaje; a broken or missing store is an empty list", () => {
    const data = new Map<string, string>();
    const storage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    };
    const p = addLines(emptyPending(), ["Plano 1 pasa a ser el 2."]);
    writePending("a", p, storage);
    expect(readPending("a", storage)).toEqual(p);
    expect(readPending("b", storage)).toEqual(emptyPending());
    data.set("tm-edits:c", "{nope");
    expect(readPending("c", storage)).toEqual(emptyPending());
  });
});

describe("the shot that sounds", () => {
  const b = board([shot(1, { seconds: 2.4 }), shot(2, { seconds: 4.8 }), shot(3, { seconds: 2.4 })]);

  test("playingShot: the last one begun at that frame", () => {
    expect(playingShot(b, 0, 30)?.n).toBe(1);
    expect(playingShot(b, 71, 30)?.n).toBe(1); // 2,367 s
    expect(playingShot(b, 72, 30)?.n).toBe(2); // 2,4 s: its first frame
    expect(playingShot(b, 9999, 30)?.n).toBe(3); // past the end: the last
    expect(playingShot(board([]), 0, 30)).toBeUndefined();
  });

  test("playingShot counts in frames, as the Player starts each shot (2,38 s is frame 71)", () => {
    const c = board([shot(1, { seconds: 2.38 }), shot(2)]);
    expect(playingShot(c, 70, 30)?.n).toBe(1);
    expect(playingShot(c, 71, 30)?.n).toBe(2);
  });

  test("sameShotIn finds a shot again after a move, a repeated clip by its turn", () => {
    const twice = board([shot(1), shot(2, { uuid: "u1" }), shot(3)]);
    const moved = moveLocal(twice, 2, 3);
    expect(sameShotIn(twice, twice.shots[1], moved)?.n).toBe(3);
    expect(sameShotIn(twice, twice.shots[0], moved)?.n).toBe(1);
    expect(sameShotIn(twice, twice.shots[2], board([shot(1)]))).toBeUndefined();
  });
});

describe("«Fuera del montaje»", () => {
  const item = (uuid: string, over: Partial<Unused> = {}): Unused => ({
    uuid, kind: "photo", thumb: `/${uuid}.jpg`, created: "2026-09-12T10:00:00+02:00", duration: null, ...over,
  });

  test("replaceLocal: the item takes the shot's place, part and length; the old one goes to Fuera", () => {
    const b = board([shot(1, { act: "A", bars: 2, seconds: 4, thumb: "/u1.jpg", why: "abre" }), shot(2)], { by: "Albert", unused: [item("z"), item("w")] });
    const m = replaceLocal(b, 1, item("w", { kind: "video", duration: 12 }));
    const s = m.shots[0];
    expect([s.uuid, s.kind, s.thumb, s.act, s.bars, s.seconds, s.why]).toEqual(["w", "video", "/w.jpg", "A", 2, 4, "Cambiado por Albert"]);
    expect([s.clip_s, s.src_in, s.src_out, s.must]).toEqual([null, null, null, false]);
    expect(m.unused!.map((x) => x.uuid)).toEqual(["z", "u1"]);
  });

  test("addLocal: in Corto at the place it was dropped (a part's first place makes it its head), out of Fuera", () => {
    const b = board([shot(1, { act: "A" }), shot(2, { bars: 2, seconds: 4 }), shot(3, { act: "B" })], { by: "Albert", unused: [item("z"), item("w")] });
    const m = addLocal(b, item("z"), 3, "B");
    expect(m.shots.map((s) => [s.uuid, s.act, s.bars, s.seconds, s.why])).toEqual([
      ["u1", "A", 1, 2, null],
      ["u2", null, 2, 4, null],
      ["z", "B", 1, 2, "Añadido por Albert"],
      ["u3", null, 1, 2, null],
    ]);
    expect(m.unused!.map((x) => x.uuid)).toEqual(["w"]);
    expect(addLocal(b, item("w"), 4).shots.map((s) => s.uuid)).toEqual(["u1", "u2", "u3", "w"]);
  });

  test("shotActions: a must can't be taken out nor swapped, and the last shot can't be taken out", () => {
    const b = board([shot(1), shot(2, { must: true })]);
    expect(shotActions(b, b.shots[0])).toEqual({ remove: null, replace: null });
    expect(shotActions(b, b.shots[1])).toEqual({
      remove: "Es imprescindible: quítale la ★ para poder quitarlo.",
      replace: "Es imprescindible: quítale la ★ para poder cambiarlo.",
    });
    const off = unmustLocal(b, 2);
    expect(off.shots.map((s) => s.must)).toEqual([false, false]); // at once, before tm answers
    expect(shotActions(off, off.shots[1])).toEqual({ remove: null, replace: null });
    const one = board([shot(1)]);
    expect(shotActions(one, one.shots[0]).remove).toBe("Es el único plano del montaje.");
    expect(shotActions(one, one.shots[0]).replace).toBeNull();
  });
});

describe("sliding a video's window", () => {
  // a 14 s clip; the shot uses 3–8 (5 s)
  const v = shot(2, { kind: "video", speed: 1, hold_s: 0, clip_s: 14, src_in: 3, src_out: 8, footage_s: 11 });

  test("slideStart: the drag across the bar's width moves the start by that share of the clip, kept inside it", () => {
    expect(slideStart(v, 3, 50, 200)).toBe(6.5); // a quarter of the bar: a quarter of 14 s
    expect(slideStart(v, 3, -100, 200)).toBe(0); // not before the clip
    expect(slideStart(v, 3, 400, 200)).toBe(9); // nor past its end: 14 − 5
    expect(slideStart(v, 3, 1, 200)).toBe(3.05); // in steps of 0,05 s
    expect(slideStart(shot(1), 0, 50, 200)).toBeNull(); // a photo has no window
  });

  test("nudge: ←/→ move it by half a second, inside the clip", () => {
    expect(nudge(v, 3, 1)).toBe(3.5);
    expect(nudge(v, 3, -1)).toBe(2.5);
    expect(nudge(v, 0.2, -1)).toBe(0);
    expect(nudge(v, 8.8, 1)).toBe(9);
  });

  test("windowText and slideLocal: the clip time while dragging, and the board until the server answers", () => {
    expect(windowText(41.2, 4)).toBe("0:41–0:45");
    const b = board([shot(1), v]);
    const m = slideLocal(b, 2, 6);
    expect([m.shots[1].src_in, m.shots[1].src_out, m.shots[1].seconds]).toEqual([6, 11, v.seconds]);
    expect(m.shots[0]).toEqual(b.shots[0]);
  });

  test("the preview refetches when a window moves", () => {
    const b = board([shot(1), v]);
    expect(timing(slideLocal(b, 2, 6))).not.toBe(timing(b));
  });
});

describe("lengths: XS · S · M · L · …, and «…» for any whole number of bars", () => {
  const fast = board([shot(1, { bars: 1, beats: 8, seconds: 3.4 })]); // Corto = 2 bars

  test("short names on the buttons, the full ones for screen readers and the tooltip", () => {
    expect(lengthOptions(fast, fast.shots[0]).map((o) => [o.short, o.aria])).toEqual([
      ["XXS", "Muy muy corto, 0,8 s"],
      ["XS", "Muy corto, 1,7 s"],
      ["S", "Corto, 3,4 s"],
      ["M", "Normal, 6,8 s"],
      ["L", "Largo, 10,2 s"],
    ]);
  });

  test("the stepper: from 1 bar to what the clip and the song give", () => {
    const b = board([shot(1, { bars: 2, beats: 8, seconds: 4, bars_exact: 2, max_exact: 5 })]);
    expect(stepper(b, b.shots[0])).toEqual({ min: 1, max: 5, value: 2, intro: null });
    expect(wholeSteps(b, 7)).toBe(7); // what the board keeps: steps of Corto
    expect(wholeSteps(fast, 3)).toBe(1.5);
  });

  test("a beatless intro: shot 1 offers «Hasta que entra el ritmo», if it fits", () => {
    const intro = { bars: 7, seconds: 13.6 };
    const b = board([shot(1, { bars: 1, seconds: 2, bars_exact: 1, max_exact: 9 }), shot(2, { max_exact: 9 })], { intro });
    expect(stepper(b, b.shots[0]).intro).toEqual(intro);
    expect(stepper(b, b.shots[1]).intro).toBeNull();
    const short = board([shot(1, { bars: 1, seconds: 2, bars_exact: 1, max_exact: 3 })], { intro });
    expect(stepper(short, short.shots[0]).intro).toBeNull();
  });

  test("the card's chip: on shot 1 where it is offered, with its seconds; selected once chosen", () => {
    const intro = { bars: 9, seconds: 16.6 };
    const b = board([shot(1, { bars: 1, seconds: 2, bars_exact: 1, max_exact: 12 }), shot(2, { max_exact: 12 })], { intro });
    expect(introChip(b, b.shots[0])).toEqual({ bars: 9, text: "Hasta que entra el ritmo · 16,6 s", on: false });
    expect(introChip(b, { ...b.shots[0], intro: true })?.on).toBe(true);
    expect(introChip(b, b.shots[1])).toBeNull();
    expect(introChip({ ...b, intro: null }, b.shots[0])).toBeNull();
    expect(introChip({ ...b, needs_normalize: true }, b.shots[0])).toBeNull(); // nothing can be chosen before rounding
  });

  test("«Hasta el final de la canción»: only on the last shot, with tm's seconds; blocked when its video is short", () => {
    const b = board([shot(1), shot(2)], { end: { seconds: 6.5, block: null } });
    expect(endChip(b, b.shots[1])).toEqual({ seconds: 6.5, text: "Hasta el final de la canción · 6,5 s", on: false, block: null });
    expect(endChip(b, b.shots[0])).toBeNull();
    expect(endChip({ ...b, end: null }, b.shots[1])).toBeNull(); // it starts on the last beat or later
    expect(endChip({ ...b, needs_normalize: true }, b.shots[1])).toBeNull();
    const short = { ...b, end: { seconds: 6.5, block: "El vídeo solo da para 4 s" } };
    expect(endChip(short, b.shots[1])?.block).toBe("El vídeo solo da para 4 s");
  });

  test("endLocal: the last shot takes tm's seconds at once and is marked; a new length undoes it", () => {
    const b = board([shot(1), shot(2, { bar_s: 2 })], { end: { seconds: 6.5, block: null } });
    const e = endLocal(b, 2);
    expect([e.shots[1].seconds, e.shots[1].end, e.shots[1].t_out]).toEqual([6.5, true, 8.5]);
    expect(endChip(e, e.shots[1])?.on).toBe(true);
    const back = setBarsLocal(e, 2, 1);
    expect([back.shots[1].seconds, back.shots[1].end]).toEqual([2, false]);
  });
});

describe("a clip's own sound", () => {
  const v = (natural_audio: number) => shot(2, { kind: "video", speed: 1, hold_s: 0, clip_s: 14, src_in: 3, src_out: 8, natural_audio });

  test("soundChip: «Con su sonido» when on, a muted speaker when off, nothing on a photo", () => {
    expect(soundChip(v(0.6))).toEqual({ on: true, label: "Con su sonido", title: "Con su sonido (al 60 %). Pulsa para quitarlo" });
    expect(soundChip(v(0))).toEqual({ on: false, label: "", title: "Sin su sonido, solo la música. Pulsa para oírlo" });
    expect(soundChip(shot(1))).toBeNull();
  });

  test("soundLocal: off is 0, on keeps its level (or 0,8) until the server answers; the preview refetches", () => {
    const b = board([shot(1), v(0.6)]);
    const off = soundLocal(b, 2, false);
    expect(off.shots[1].natural_audio).toBe(0);
    expect(soundLocal(off, 2, true).shots[1].natural_audio).toBe(0.8);
    expect(soundLocal(b, 2, true).shots[1].natural_audio).toBe(0.6);
    expect(timing(off)).not.toBe(timing(b));
  });
});

describe("a pair with a video: each side has its own switches, and only one side sounds", () => {
  const side = (over: Partial<PairSide> = {}): PairSide => ({
    kind: "video", uuid: "v", speed: 1, slowmo: null, src_in: 1, src_out: 5, clip_s: 6, sound: false, ...over,
  });
  const photo: PairSide = { kind: "photo", uuid: "f", speed: null, slowmo: null, src_in: null, src_out: null, clip_s: null, sound: false };
  const pair = (left: PairSide, right: PairSide, natural_audio = 0) =>
    shot(2, { kind: "pair", uuid: left.uuid, pair_uuid: right.uuid, sides: [left, right], natural_audio: null, ...(natural_audio ? {} : {}) });

  test("sideSoundChip: on a video side, its switch; the other side's, unavailable while one sounds; none on a photo", () => {
    const s = pair(side({ uuid: "a" }), side({ uuid: "b", sound: true }));
    expect(sideSoundChip(s, 1)).toEqual({ on: true, label: "Con su sonido", title: "Con su sonido. Pulsa para quitarlo", blocked: null });
    expect(sideSoundChip(s, 0)).toEqual({
      on: false, label: "", title: "Ya suena el vídeo de la derecha: quítale antes su sonido.",
      blocked: "Ya suena el vídeo de la derecha: quítale antes su sonido.",
    });
    const quiet = pair(photo, side());
    expect(sideSoundChip(quiet, 0)).toBeNull();
    expect(sideSoundChip(quiet, 1)).toEqual({ on: false, label: "", title: "Sin su sonido, solo la música. Pulsa para oírlo", blocked: null });
    expect(sideSoundChip(shot(1), 0)).toBeNull(); // not a pair
  });

  test("sideSlowChip: a slow-motion side's switch, as a single clip's", () => {
    const s = pair(photo, side({ speed: 0.25, slowmo: { on: true, speed: 0.25 } }));
    expect(sideSlowChip(s, 1)).toEqual({ on: true, label: "×¼", title: "A cámara lenta (×¼). Pulsa para verlo a velocidad normal" });
    expect(sideSlowChip(s, 0)).toBeNull();
  });

  test("soundLocal and slowLocal on a side, until the server answers", () => {
    const b = board([shot(1), pair(side({ uuid: "a", slowmo: { on: false, speed: 0.25 } }), side({ uuid: "b" }))]);
    const on = soundLocal(b, 2, true, "right");
    expect(on.shots[1].sides!.map((x) => x.sound)).toEqual([false, true]);
    expect(soundLocal(on, 2, false, "right").shots[1].sides!.map((x) => x.sound)).toEqual([false, false]);
    const slow = slowLocal(b, 2, true, "left").shots[1].sides![0];
    expect([slow.speed, slow.slowmo?.on]).toEqual([0.25, true]);
  });

  test("a video groups like a photo, and the pair says what it holds", () => {
    const v = { kind: "video" as const, speed: 1, hold_s: 0, clip_s: 6, src_in: 1, src_out: 5 };
    const b = board([shot(1), shot(2, v), shot(3)]);
    const right = regroupOptions(b, b.shots[1]).find((r) => r.side === "right")!;
    expect([right.blocked, right.note]).toEqual([false, "Un plano con una foto y un vídeo, en S"]);
    const paired = board([shot(1, { kind: "pair", pair_uuid: "x", sides: [photo, side()] }), shot(2)]);
    const left = regroupOptions(paired, paired.shots[1]).find((r) => r.side === "left")!;
    expect(left.note).toBe("El plano 1 ya tiene una foto y un vídeo.");
    const after = board([shot(1), shot(2, { kind: "pair", pair_uuid: "u3", sides: [side(), photo] })]);
    expect(regroupToast(right, b, after)).toBe("Plano 2 con una foto y un vídeo · el montaje dura 2 s menos");
  });
});

describe("a slow-motion clip (120 or 240 fps): slow or at normal speed", () => {
  const v = (on: boolean, extra: Partial<Shot> = {}) =>
    shot(2, { kind: "video", speed: on ? 0.25 : 1, hold_s: 0, clip_s: 14, src_in: 3, src_out: 8, slowmo: { on, speed: 0.25 }, ...extra });

  test("slowChip: its speed when slow, «×1» when not, as fractions; nothing on a clip that isn't slow motion", () => {
    expect(slowChip(v(true))).toEqual({ on: true, label: "×¼", title: "A cámara lenta (×¼). Pulsa para verlo a velocidad normal" });
    expect(slowChip(v(false))).toEqual({ on: false, label: "×1", title: "A velocidad normal. Pulsa para verlo a cámara lenta (×¼)" });
    expect(slowChip(v(true, { slowmo: { on: true, speed: 0.125 } }))?.label).toBe("×⅛");
    expect(slowChip(v(true, { slowmo: { on: true, speed: 0.3 } }))?.label).toBe("×0,3"); // 100 fps: no fraction
    expect(slowChip(shot(1, { kind: "video", speed: 0.5 }))).toBeNull();
  });

  test("its speed is the switch's: no second «slow» chip among the media ones", () => {
    expect(badges(v(true)).map((b) => b.kind)).toEqual(["video"]);
    expect(badges(shot(1, { kind: "video", speed: 0.5 })).map((b) => b.kind)).toEqual(["slow"]); // Claude's own
  });

  test("slowLocal: its speed and, slow, without its sound, until the server answers", () => {
    const b = board([shot(1), v(false, { natural_audio: 0.6 })]);
    const on = slowLocal(b, 2, true);
    expect(on.shots[1]).toMatchObject({ speed: 0.25, natural_audio: 0, slowmo: { on: true, speed: 0.25 } });
    expect(slowLocal(on, 2, false).shots[1]).toMatchObject({ speed: 1, slowmo: { on: false, speed: 0.25 } });
    expect(timing(on)).not.toBe(timing(b));
  });
});

describe("«Que dure lo que la canción»", () => {
  const fit = (song_s: number, was: number | null = null) => ({ song_s, bar_s: 1.7, was });

  test("songFit: offered when the song and the target differ by more than a bar; once applied, the way back", () => {
    expect(songFit(board([shot(1)], { target_s: 180, song_fit: fit(221.4) }))).toEqual({
      text: "La canción entera dura 3:41",
      action: "Ajustar a la canción",
      undo: false,
    });
    expect(songFit(board([shot(1)], { target_s: 180, song_fit: fit(181.5) }))).toBeNull(); // within a bar
    expect(songFit(board([shot(1)], { target_s: 221.4, song_fit: fit(221.4, 180) }))).toEqual({
      text: "Ajustado a la canción",
      action: "Volver a 3:00",
      undo: true,
    });
    expect(songFit(board([shot(1)], { target_s: 180, song_fit: null }))).toBeNull();
  });

  test("songFitLocal: the target moves (and back) until the server answers", () => {
    const b = board([shot(1)], { target_s: 180, song_fit: fit(221.4) });
    const fitted = songFitLocal(b, false);
    expect([fitted.target_s, fitted.song_fit?.was]).toEqual([221.4, 180]);
    const back = songFitLocal(fitted, true);
    expect([back.target_s, back.song_fit?.was]).toEqual([180, null]);
  });
});

describe("the shot the page sees (a new board may have moved it)", () => {
  const b = board([shot(1), shot(2, { kind: "pair", pair_uuid: "p9" }), shot(3)]);

  test("shotKey names a shot as tm's --expect does: its uuid, and a pair's second photo", () => {
    expect(shotKey(b.shots[0])).toBe("u1");
    expect(shotKey(b.shots[1])).toBe("u2+p9");
  });

  test("addExpect: the shot at `to`, or the last one when it goes at the end", () => {
    expect(addExpect(b, 2)).toBe("u2+p9");
    expect(addExpect(b, 4)).toBe("u3");
  });

  test("shotGone: an open «…», «Cambiar por…» or «…» stepper closes when its number holds another shot", () => {
    const s = b.shots[1];
    expect(shotGone(b, s)).toBe(false);
    expect(shotGone(board([shot(1), shot(3), shot(2, { kind: "pair", pair_uuid: "p9" })]), s)).toBe(true);
    expect(shotGone(board([shot(1)]), s)).toBe(true);
    expect(shotGone(board([shot(1), shot(2)]), s)).toBe(true); // no longer the same pair
  });
});

describe("«XXS», Muy muy corto: half a bar, first in the selector", () => {
  // Corto = 2 bars of 1,7 s; tm says XXS is 0.25 steps (0,86 s) and offered
  const fast = board([shot(1, { bars: 1, beats: 8, seconds: 3.6 }), shot(2, { bars: 0.25, beats: 2, seconds: 0.9 })], {
    xxs: { bars: 0.25, seconds: 0.9, block: null },
  });

  test("one list of options, data for any selector: short, full name, bars, seconds, disabled and why", () => {
    expect(lengthOptions(fast, fast.shots[0]).map((o) => [o.short, o.label, o.bars, o.text, o.selected, o.disabled])).toEqual([
      ["XXS", "Muy muy corto", 0.25, "0,9 s", false, false],
      ["XS", "Muy corto", 0.5, "1,8 s", false, false],
      ["S", "Corto", 1, "3,6 s", true, false],
      ["M", "Normal", 2, "7,2 s", false, false],
      ["L", "Largo", 3, "10,8 s", false, false],
    ]);
    expect(lengthOptions(fast, fast.shots[1])[0]).toMatchObject({ selected: true, aria: "Muy muy corto, 0,9 s" });
  });

  test("on a slow song half a Corto is half a bar: XXS (0.5) is on, XS stays off", () => {
    const slow = board([shot(1, { bars: 0.5, beats: 2, seconds: 1 }), shot(2, { bars: 1, beats: 4, seconds: 2 })], {
      xxs: { bars: 0.5, seconds: 1, block: null },
    });
    const [xxs, xs] = lengthOptions(slow, slow.shots[0]);
    expect([xxs.short, xxs.bars, xxs.selected, xxs.disabled]).toEqual(["XXS", 0.5, true, false]);
    expect([xs.short, xs.selected, xs.disabled]).toEqual(["XS", false, true]);
  });

  test("too fast to read on a TV: disabled, with tm's why", () => {
    const why = "Con esta canción medio compás dura 0,75 s: demasiado rápido para verlo en la tele.";
    const b = board([shot(1, { bars: 1, beats: 8, seconds: 3 })], { xxs: { bars: 0.25, seconds: 0.75, block: why } });
    expect(lengthOptions(b, b.shots[0])[0]).toMatchObject({ short: "XXS", disabled: true, title: why });
  });

  test("the legend: «XXS · Muy muy corto · ½ compás · 0,9 s», only where it is offered", () => {
    const t = tempo(fast)!;
    expect(t.steps[0]).toEqual({ label: "Muy muy corto", short: "XXS", bars: 0.5, seconds: 0.9 });
    expect(barsText(0.5)).toBe("½\u00a0compás");
    expect(barsText(1)).toBe("1\u00a0compás");
    expect(barsText(4)).toBe("4\u00a0compases");
    const blocked = board(fast.shots, { xxs: { bars: 0.25, seconds: 0.75, block: "rápido" } });
    expect(tempo(blocked)!.steps[0].short).toBe("XS");
  });
});

describe("Corto's bars come from tm (`unit`), not from a shot's beats", () => {
  test("an XXS on a 3/4 song opening the montage doesn't make Corto three bars", () => {
    // 0.25 steps at 3 beats a bar rounds to 2 beats: from the beats alone Corto would read as 3 bars
    const b = board([shot(1, { bars: 0.25, beats: 2, seconds: 1 }), shot(2, { bars: 1, beats: 6, seconds: 3 })], {
      song: { title: "x", bpm: 140, bpb: 3, offset: 0, duration: 4, sections: [], drop: null },
      unit: 2,
    });
    expect(cortoBars(b)).toBe(2);
    expect(wholeSteps(b, 3)).toBe(1.5);
  });
});

describe("the warnings the user reads by the board", () => {
  test("the shots tm lowered, and what an XXS throws off; not Claude's notes", () => {
    const w = [
      "El plano 2 pasa a Normal: con la canción nueva, el vídeo no da para Largo.",
      "plano 3 (abcd1234, foto) dura 0,9 s: menos que el mínimo del estilo (1,2 s); parecerá un fogonazo",
      "Desde el plano 3 los cortes caen a mitad de compás: pon otro XXS al lado o alarga uno medio compás.",
      "Un XXS no abre ni cierra un montaje (plano 1).",
      "«The Avengers» entra a mitad de compás de la canción (plano 37): pon otro XXS al lado o alarga uno medio compás.",
    ];
    expect(boardWarnings(w)).toEqual([w[0], w[2], w[3], w[4]]);
    expect(notices(w)).toEqual([w[0]]); // Claude's pending list stays the one-time notices only
  });
});

describe("«Añadir» without a place: tm puts it by its capture time", () => {
  test("the call names no place, only the last shot the page sees (`--expect`)", () => {
    const b = board([shot(1), shot(2, { kind: "pair", pair_uuid: "p9" })]);
    expect(addAuto(b)).toEqual({ expect: "u2+p9" });
    expect(addAuto(board([]))).toEqual({});
  });
});

describe("two photos in one shot, and back («…»)", () => {
  // 1 Llegada: u1 u2 (vídeo) u3 · 2 Cumbre: u4 u5 (par u5+u9) u6
  const b = board([
    shot(1, { act: "Llegada", thumb: "t1" }),
    shot(2, { kind: "video", thumb: "t2" }),
    shot(3, { thumb: "t3", bars: 2, seconds: 4 }),
    shot(4, { act: "Cumbre", thumb: "t4" }),
    shot(5, { kind: "pair", pair_uuid: "u9", thumb: "t5", pair_thumb: "t9" }),
    shot(6, { thumb: "t6" }),
    shot(7, { thumb: "t7", seconds: 7.4, bars: 3.7 }),
  ]);
  const at = (n: number) => regroupOptions(b, b.shots[n - 1]);

  test("a single photo offers both sides, each with the pair it gives and its length", () => {
    const [left, right] = at(6);
    expect(left).toMatchObject({
      action: "group", side: "left", label: "Agrupar con la de la izquierda", blocked: true,
      note: "El plano 5 ya tiene dos fotos.",
    });
    expect(right).toEqual({
      action: "group", side: "right", label: "Agrupar con la de la derecha", blocked: false,
      note: "Un plano con las dos fotos, en S", thumbs: ["t6", "t7"], cards: ["card:u6@0", "card:u7@0"],
      n: 6, expect: "u6+u7",
    });
    // next to a pair, no; to the left, the pair takes the left one's place and length
    expect(at(4)[1]).toMatchObject({ blocked: true, note: "El plano 5 ya tiene dos fotos." });
    expect(at(7)[0]).toMatchObject({ blocked: false, thumbs: ["t6", "t7"], expect: "u6+u7", n: 7 });
    const b3 = regroupOptions(board([shot(1, { bars: 2, seconds: 4 }), shot(2)]), shot(2));
    expect(b3[0].note).toBe("Un plano con las dos fotos, en M");
  });

  test("what can't be grouped says why, as tm would", () => {
    // a video groups too (a pair with a video)
    expect(at(1).map((r) => r.note)).toEqual(["El plano 1 no tiene ningún plano a la izquierda.", "Un plano con una foto y un vídeo, en S"]);
    expect(at(3).map((r) => r.note)).toEqual(["Un plano con una foto y un vídeo, en S", "El plano 4 es de otra parte."]);
    expect(at(4)[0].note).toBe("El plano 3 es de otra parte.");
    expect(at(7)[1].note).toBe("El plano 7 no tiene ningún plano a la derecha.");
    expect(at(2).map((r) => r.blocked)).toEqual([false, false]); // a video groups with either neighbour
    const raw = board([shot(1), shot(2)], { needs_normalize: true });
    expect(regroupOptions(raw, raw.shots[0])[1]).toMatchObject({ blocked: true, note: "Primero hay que redondear las duraciones." });
  });

  test("a pair offers «Desagrupar»: two shots, each with the pair's length", () => {
    expect(at(5)).toEqual([{
      action: "ungroup", label: "Desagrupar", blocked: false, note: "Dos planos seguidos, cada uno en S",
      thumbs: ["t5", "t9"], cards: ["card:u5@0"], n: 5, expect: "u5+u9",
    }]);
    // a length that isn't a step says its seconds
    const odd = board([shot(1, { kind: "pair", pair_uuid: "u9", seconds: 7.4, bars: 3.7 })]);
    expect(regroupOptions(odd, odd.shots[0])[0].note).toBe("Dos planos seguidos, cada uno en 7,4 s");
    // a pair the user made: the second photo gets back the length it had (tm's `pair_was`)
    const mine = board([shot(1, { kind: "pair", pair_uuid: "u9", pair_bars: 2 })]);
    expect(regroupOptions(mine, mine.shots[0])[0].note).toBe("Dos planos seguidos, en S y M");
    const same = board([shot(1, { kind: "pair", pair_uuid: "u9", pair_bars: 1 })]);
    expect(regroupOptions(same, same.shots[0])[0].note).toBe("Dos planos seguidos, cada uno en S");
  });

  test("Deshacer is the inverse, with the shots the page will see", () => {
    expect(regroupUndo(at(6)[1], b)).toEqual({ action: "ungroup", n: 6, expect: "u6+u7" });
    expect(regroupUndo(at(7)[0], b)).toEqual({ action: "ungroup", n: 6, expect: "u6+u7" });
    expect(regroupUndo(at(5)[0], b)).toEqual({ action: "group", n: 5, side: "right", expect: "u5+u9" });
  });

  test("the notice says how much shorter or longer the montage is", () => {
    const after = { ...b, total_s: b.total_s! - 3.74 };
    expect(regroupToast(at(6)[1], b, after)).toBe("Plano 6 con dos fotos · el montaje dura 3,7 s menos");
    expect(regroupToast(at(7)[0], b, after)).toBe("Plano 6 con dos fotos · el montaje dura 3,7 s menos");
    expect(regroupToast(at(5)[0], b, { ...b, total_s: b.total_s! + 2 })).toBe("Dos planos · el montaje dura 2 s más");
  });
});

describe("made room: what got shorter for a shot that came in or grew", () => {
  test("the shots whose length went down, by their number now (the same clip twice keeps its turn)", () => {
    const before = board([shot(1, { bars: 3 }), shot(2, { bars: 2 }), shot(3, { uuid: "u1", bars: 3 })]);
    const after = board([shot(1, { bars: 3 }), shot(2, { uuid: "new", bars: 1 }), shot(3, { uuid: "u2", bars: 1 }), shot(4, { uuid: "u1", bars: 2 })]);
    expect(shortenedBy(before, after)).toEqual([3, 4]);
    expect(shortenedBy(before, before)).toEqual([]);
  });

  test("the notice says where it went and what got shorter", () => {
    expect(roomToast("Añadido como plano 15", [22])).toBe("Añadido como plano 15; para hacerle sitio, el 22 es más corto.");
    expect(roomToast("Plano 4 más largo", [3, 22, 40])).toBe("Plano 4 más largo; para hacerle sitio, el 3, el 22 y el 40 son más cortos.");
    expect(roomToast("Añadido como plano 15", [])).toBe("Añadido como plano 15.");
  });
});

describe("the halves of a pair", () => {
  test("left and right; in a vertical montage, top and bottom (the same `left`/`right` to tm)", () => {
    expect([halfName("left", false), halfName("right", false)]).toEqual(["izquierda", "derecha"]);
    expect([halfName("left", true), halfName("right", true)]).toEqual(["arriba", "abajo"]);
  });
});
