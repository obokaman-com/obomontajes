import React from "react";
import { describe, expect, test, vi } from "vitest";
import { backdrop, camera, easeInOutSine } from "../fx/motion";
import { PhotoShot } from "../shots/PhotoShot";
import { Motion } from "../types";

const clock = vi.hoisted(() => ({ frame: 0, duration: 61 }));
vi.mock("remotion", async (importOriginal) => {
  const real = await importOriginal<typeof import("remotion")>();
  return {
    ...real,
    useCurrentFrame: () => clock.frame,
    useVideoConfig: () => ({ fps: 30, width: 1920, height: 1080, durationInFrames: clock.duration, id: "Montage" }),
  };
});

const W = 1920, H = 1080;
// Vertical 3:4 en 16:9: entera, de ×1,40 a ×1,82 hacia arriba (valores como los de `tm.focus.plan`).
const CONTAIN: Motion = { type: "kenburns", fit: "contain", aspect: 0.75, start: [0.5, 0.5, 1.693122], end: [0.5, 0.4, 1.302401] };
const COVER: Motion = { type: "kenburns", fit: "cover", aspect: 4 / 3, start: [0.5, 0.5, 1], end: [0.6, 0.45, 0.769231] };

/** Las imágenes de PhotoShot en el fotograma `frame` (de 0 a 60). */
function imgs(motion: Motion, frame: number): { src: string; style: React.CSSProperties }[] {
  clock.frame = frame;
  const el = PhotoShot({ src: "p.jpg", motion, frames: 61 }) as React.ReactElement<{ children: React.ReactNode }>;
  return React.Children.toArray(el.props.children).map((c) => (c as React.ReactElement<{ src: string; style: React.CSSProperties }>).props);
}

describe("encuadre de la foto", () => {
  test("va del encuadre inicial al final con arranque y frenada suaves", () => {
    const at = (p: number) => camera(p, COVER, W, H);
    // el centro del cuadro enseña el centro del encuadre
    for (const [p, r] of [[0, COVER.start!], [1, COVER.end!]] as const) {
      const { scale, x, y } = at(p);
      expect((W / 2 - x) / (W * scale)).toBeCloseTo(r[0], 6);
      expect((H / 2 - y) / ((W / COVER.aspect!) * scale)).toBeCloseTo(r[1], 6);
      expect(1 / scale).toBeCloseTo(r[2], 6);
    }
    expect(at(0.05).scale - at(0).scale).toBeLessThan(at(0.55).scale - at(0.5).scale);
    expect(easeInOutSine(0.5)).toBeCloseTo(0.5);
  });

  test("llenando el cuadro nunca enseña bordes", () => {
    for (let f = 0; f <= 60; f++) {
      const { scale, x, y } = camera(f / 60, COVER, W, H);
      expect(x).toBeLessThanOrEqual(1e-6);
      expect(y).toBeLessThanOrEqual(1e-6);
      expect(x + W * scale).toBeGreaterThanOrEqual(W - 1e-6);
      expect(y + (W / COVER.aspect!) * scale).toBeGreaterThanOrEqual(H - 1e-6);
    }
  });

  test("el fondo desenfocado llena el cuadro y se acerca despacio de ×1,12 a ×1,24", () => {
    const cover = Math.max(1, H / (W / CONTAIN.aspect!)); // lo que hace falta para llenar el cuadro (dibujada a W de ancho)
    expect(backdrop(0, CONTAIN, W, H).scale).toBeCloseTo(cover * 1.12);
    expect(backdrop(1, CONTAIN, W, H).scale).toBeCloseTo(cover * 1.24);
    const b = backdrop(0, CONTAIN, W, H);
    expect(b.x + (W * b.scale) / 2).toBeCloseTo(W / 2);
    expect(b.y + ((W / CONTAIN.aspect!) * b.scale) / 2).toBeCloseTo(H / 2);
  });

  test("el fondo sobresale del cuadro lo que alcanza el desenfoque: sus bordes nunca se ven oscurecerse", () => {
    const pad = 120;
    for (const [w, h, aspect] of [[1280, 720, 3], [1280, 720, 0.75], [720, 1280, 16 / 9], [720, 1280, 0.3]]) {
      for (const p of [0, 0.5, 1]) {
        const b = backdrop(p, { type: "kenburns", fit: "contain", aspect }, w, h, pad);
        expect(b.x).toBeLessThanOrEqual(-pad + 1e-6);
        expect(b.y).toBeLessThanOrEqual(-pad + 1e-6);
        expect(b.x + w * b.scale).toBeGreaterThanOrEqual(w + pad - 1e-6);
        expect(b.y + (w / aspect) * b.scale).toBeGreaterThanOrEqual(h + pad - 1e-6);
      }
    }
  });
});

describe("PhotoShot", () => {
  test("una foto con otra forma va entera sobre ella misma desenfocada", () => {
    const [bg, fg] = imgs(CONTAIN, 0);
    expect(bg.src).toBe("p.jpg");
    expect(fg.src).toBe("p.jpg");
    expect(String(bg.style.filter)).toMatch(/blur\(40px\)/); // ≈ 40 px a 1080p
    expect(bg.style.transform).toContain(`scale(${backdrop(0, CONTAIN, W, H, 120).scale})`); // sobresale 3 × 40 px
    expect(fg.style.filter).toBeUndefined();
    expect(fg.style.transform).toContain(`scale(${camera(0, CONTAIN, W, H).scale})`);
  });

  test("una foto con la forma del vídeo es una sola capa que llena el cuadro", () => {
    const layers = imgs(COVER, 30);
    expect(layers).toHaveLength(1);
    const { scale, x, y } = camera(30 / 60, COVER, W, H);
    expect(layers[0].style.transform).toBe(`translate(${x}px, ${y}px) scale(${scale})`);
    expect(layers[0].style.transformOrigin).toBe("0 0");
  });

  test("el último fotograma es el encuadre final", () => {
    const [, fg] = imgs(CONTAIN, 60);
    expect(fg.style.transform).toContain(`scale(${1 / CONTAIN.end![2]})`);
  });
});
