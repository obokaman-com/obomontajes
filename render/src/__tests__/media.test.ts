import { staticFile } from "remotion";
import { describe, expect, test } from "vitest";
import { media, rampAt, soundEdge } from "../media";

describe("media", () => {
  test("una URL va tal cual", () => {
    expect(media("https://example.com/a.mp4")).toBe("https://example.com/a.mp4");
    expect(media("http://localhost:8765/media?p=x")).toBe("http://localhost:8765/media?p=x");
  });

  test("una ruta absoluta va tal cual", () => {
    expect(media("/Users/albert/Movies/IMG_1.MOV")).toBe("/Users/albert/Movies/IMG_1.MOV");
  });

  test("un nombre suelto es un archivo de la carpeta pública del render", () => {
    expect(media("v1_0.00_1.50_960x540_ab12cd_v.mp4")).toBe(staticFile("v1_0.00_1.50_960x540_ab12cd_v.mp4"));
  });

  test("con mediaBase, la ruta absoluta pasa por el prefijo, codificada", () => {
    expect(media("/Users/albert/Mis vídeos/a#1.mov", "/media?p=")).toBe(
      `/media?p=${encodeURIComponent("/Users/albert/Mis vídeos/a#1.mov")}`,
    );
  });

  test("con mediaBase, lo que ya lleva el prefijo o es una URL no cambia", () => {
    const url = `/media?p=${encodeURIComponent("/Users/albert/a.mov")}`;
    expect(media(url, "/media?p=")).toBe(url);
    expect(media("https://example.com/a.mp4", "/media?p=")).toBe("https://example.com/a.mp4");
    expect(media("clip.mp4", "/media?p=")).toBe(staticFile("clip.mp4"));
  });
});

describe("rampAt", () => {
  // de qué fotograma del clip sale cada uno del plano (`speedCurve`): a ×4 y frenando hasta ×1
  const curve = [10, 14, 18, 21, 23, 24, 25];

  test("cada fotograma, desde dónde va y a qué velocidad hasta el siguiente", () => {
    expect(rampAt(curve, 0)).toEqual({ trimBefore: 10, playbackRate: 4 });
    expect(rampAt(curve, 3)).toEqual({ trimBefore: 21, playbackRate: 2 });
    expect(rampAt(curve, 5)).toEqual({ trimBefore: 24, playbackRate: 1 });
  });

  test("pasado el final de la curva sigue a la última velocidad", () => {
    expect(rampAt(curve, 6)).toEqual({ trimBefore: 25, playbackRate: 1 });
    expect(rampAt(curve, 9)).toEqual({ trimBefore: 28, playbackRate: 1 });
  });

  test("el punto del clip se redondea a un fotograma (Remotion lo pide entero); la velocidad, no", () => {
    const { trimBefore, playbackRate } = rampAt([0, 2.6, 4.9], 1);
    expect(trimBefore).toBe(3);
    expect(playbackRate).toBeCloseTo(2.3, 9);
  });
});

describe("soundEdge", () => {
  // la vista previa funde el sonido del clip como el intermedio del render (`tm.prep.clip_sound_filter`): un cuarto de
  // seno de `fade` s en cada borde de lo que suena, nunca más de un cuarto de ello
  const fps = 30;

  test("entra y sale en un cuarto de seno de medio segundo", () => {
    expect(soundEdge(0, 120, 0, fps, 0.5)).toBe(0);
    expect(soundEdge(5, 120, 0, fps, 0.5)).toBeCloseTo(Math.sin((Math.PI / 2) * (5 / 15)), 6);
    expect(soundEdge(15, 120, 0, fps, 0.5)).toBe(1);
    expect(soundEdge(60, 120, 0, fps, 0.5)).toBe(1);
    expect(soundEdge(110, 120, 0, fps, 0.5)).toBeCloseTo(Math.sin((Math.PI / 2) * (10 / 15)), 6);
    expect(soundEdge(120, 120, 0, fps, 0.5)).toBe(0);
  });

  test("con el último fotograma quieto, se va antes: donde se acaba el clip", () => {
    expect(soundEdge(90, 120, 30, fps, 0.5)).toBe(0);
    expect(soundEdge(85, 120, 30, fps, 0.5)).toBeCloseTo(Math.sin((Math.PI / 2) * (5 / 15)), 6);
  });

  test("en un plano corto, un cuarto de lo que suena", () => {
    expect(soundEdge(12, 36, 0, fps, 0.5)).toBe(1); // 1,2 s: fundidos de 0,3 s (9 fotogramas)
    expect(soundEdge(3, 36, 0, fps, 0.5)).toBeCloseTo(Math.sin((Math.PI / 2) * (3 / 9)), 6);
  });

  test("sin fundido, el sonido entero", () => {
    expect(soundEdge(0, 120, 0, fps, 0)).toBe(1);
  });
});
