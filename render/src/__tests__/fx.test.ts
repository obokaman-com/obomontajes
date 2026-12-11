import { describe, expect, test } from "vitest";
import { cardOpacity, crossfadeOpacity, dipOverlay, fadeToBlack, flashOpacity, musicFade, musicVolume, punchScale, titleStyle, whipOffset } from "../fx/fx";
import { kenBurns } from "../fx/motion";
import { CARD_SIZE, cardSize } from "../fx/TextCard";

const M = { type: "kenburns" as const, from: 1, to: 1.08, pan: "left" };

describe("transiciones", () => {
  test("crossfade is monotonic and bounded", () => {
    const v = [...Array(11).keys()].map((f) => crossfadeOpacity(f, 10));
    expect(v[0]).toBe(0);
    expect(v[10]).toBe(1);
    expect(v).toEqual([...v].sort((a, b) => a - b));
  });

  test("dip overlay peaks at the cut and clears on both sides", () => {
    expect(dipOverlay(0, 10)).toBeCloseTo(1);
    expect(dipOverlay(-5, 10)).toBeCloseTo(0);
    expect(dipOverlay(5, 10)).toBeCloseTo(0);
    expect(dipOverlay(-2, 10)).toBeGreaterThan(dipOverlay(-4, 10));
  });

  test("whip slides in from the side and lands", () => {
    expect(Math.abs(whipOffset(0, 8, 1920))).toBeCloseTo(1920);
    expect(whipOffset(8, 8, 1920)).toBeCloseTo(0);
    expect(Math.abs(whipOffset(2, 8, 1920))).toBeLessThan(1920);
  });
});

describe("acentos", () => {
  test("punch returns to rest", () => {
    expect(punchScale(0, 30)).toBe(1);
    expect(punchScale(6, 30)).toBeCloseTo(1);
    expect(Math.max(...[1, 2, 3, 4, 5].map((f) => punchScale(f, 30)))).toBeLessThanOrEqual(1.06);
    expect(Math.max(...[1, 2, 3, 4, 5].map((f) => punchScale(f, 30)))).toBeGreaterThan(1.03);
  });

  test("flash is brief", () => {
    expect(flashOpacity(0)).toBeGreaterThan(0.4);
    expect(flashOpacity(5)).toBe(0);
  });
});

describe("movimiento", () => {
  test("ken burns eases in and out", () => {
    const s = (p: number) => kenBurns(p, M).scale;
    expect(s(0.05) - s(0)).toBeLessThan(s(0.55) - s(0.5));
    expect(s(0)).toBeCloseTo(1);
    expect(s(1)).toBeCloseTo(1.08);
  });

  test("ken burns never leaves the margin", () => {
    for (const p of [0, 0.25, 0.5, 0.75, 1]) {
      const { scale, x } = kenBurns(p, M);
      expect(Math.abs(x)).toBeLessThanOrEqual(((scale - 1) / 2) * 100 + 1e-9);
    }
  });
});

describe("sonido", () => {
  const items = [
    { from: 0, durationInFrames: 30, natural_audio: 0 },
    { from: 30, durationInFrames: 30, natural_audio: 0.8 },
  ];
  test("music ducks 12 dB under natural sound with ramps", () => {
    expect(musicVolume(10, items, 30)).toBeCloseTo(1);
    expect(musicVolume(45, items, 30)).toBeCloseTo(0.25, 2);
    expect(musicVolume(31, items, 30)).toBeGreaterThan(0.25);
    expect(musicVolume(31, items, 30)).toBeLessThan(1);
  });
});

describe("fundido de la música en la vista previa", () => {
  test("baja en línea recta hasta cero en el último fotograma, como afade del render", () => {
    expect(musicFade(0, 180, 15)).toBe(1);
    expect(musicFade(165, 180, 15)).toBe(1);
    expect(musicFade(172.5, 180, 15)).toBeCloseTo(0.5);
    expect(musicFade(180, 180, 15)).toBe(0);
    const v = [...Array(16).keys()].map((k) => musicFade(165 + k, 180, 15));
    expect(v).toEqual([...v].sort((a, b) => b - a));
  });

  test("sin fundido, volumen entero", () => {
    expect(musicFade(179, 180, 0)).toBe(1);
  });
});

describe("rótulos", () => {
  test("title fades in and out inside safe margins", () => {
    const a = titleStyle(0, 90, 1920, 1080);
    const b = titleStyle(30, 90, 1920, 1080);
    const c = titleStyle(89, 90, 1920, 1080);
    expect(a.opacity).toBeLessThan(0.1);
    expect(b.opacity).toBeCloseTo(1);
    expect(c.opacity).toBeLessThan(0.2);
    expect(b.left).toBeGreaterThanOrEqual(1920 * 0.05);
    expect(b.bottom).toBeGreaterThanOrEqual(1080 * 0.05);
  });

  test("en horizontal, el tamaño de siempre: a escala del alto", () => {
    const b = titleStyle(30, 90, 1920, 1080);
    expect([b.size, b.sub, b.gap, b.left, b.bottom]).toEqual([1080 * 0.058, 1080 * 0.022, 1080 * 0.012, 115, 86]);
  });

  test("en vertical, del mismo tamaño que en horizontal (el lado corto) y por encima del pie de Instagram", () => {
    const h = titleStyle(30, 90, 1920, 1080);
    const v = titleStyle(30, 90, 1080, 1920);
    expect([v.size, v.sub, v.gap]).toEqual([h.size, h.sub, h.gap]);
    expect(v.left).toBe(Math.round(1080 * 0.06));
    expect(v.bottom).toBeGreaterThanOrEqual(1920 * 0.2); // la interfaz de las historias tapa el 20 % de abajo
    expect(titleStyle(0, 90, 1080, 1920).translateY).toBeCloseTo(titleStyle(0, 90, 1920, 1080).translateY, 6);
  });
});

describe("tarjetas", () => {
  test("el cuerpo, a escala del lado corto: el mismo en los dos formatos", () => {
    expect(cardSize(1920, 1080)).toBe(1080 * CARD_SIZE);
    expect(cardSize(1080, 1920)).toBe(1080 * CARD_SIZE);
  });
});

describe("final con silencio", () => {
  test("the fade to black follows the music's quarter sine: brightness cos(π/2·x)", () => {
    for (const f of [0, 7, 15, 22, 29]) expect(1 - fadeToBlack(f, 30)).toBeCloseTo(Math.cos((Math.PI / 2) * (f / 30)), 9);
    expect(fadeToBlack(30, 30)).toBeCloseTo(1, 12);
  });

  test("a card's text fades in and out in straight lines, from and to nothing", () => {
    expect(cardOpacity(0, 75, 15, 15)).toBe(0);
    expect(cardOpacity(5, 75, 15, 15)).toBeCloseTo(1 / 3);
    expect(cardOpacity(40, 75, 15, 15)).toBe(1);
    expect(cardOpacity(74, 75, 15, 15)).toBe(0);
    expect(cardOpacity(69, 75, 15, 15)).toBeCloseTo(1 / 3);
  });
});
