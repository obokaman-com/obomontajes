import React from "react";
import * as remotion from "remotion";
import { describe, expect, test, vi } from "vitest";
import { musicVolume } from "../fx/fx";
import { camera, shotProgress } from "../fx/motion";
import { Montage } from "../Montage";
import { MontageProps } from "../types";

// Árbol de elementos de `Montage` sin navegador: se llama a cada componente propio como función (con el fotograma y
// la duración del plano simulados) hasta llegar a las piezas de Remotion y a las etiquetas HTML. Las funciones que se
// pasan como prop (el volumen de la música, por ejemplo) se muestrean en varios fotogramas.
const clock = vi.hoisted(() => ({ frame: 0, duration: 60 }));
vi.mock("remotion", async (importOriginal) => {
  const real = await importOriginal<typeof import("remotion")>();
  return {
    ...real,
    useCurrentFrame: () => clock.frame,
    useVideoConfig: () => ({ fps: 30, width: 960, height: 540, durationInFrames: clock.duration, id: "Montage" }),
  };
});

const NAMES = new Map<unknown, string>(
  Object.entries(remotion).filter(([, v]) => v && (typeof v === "function" || typeof v === "object")).map(([k, v]) => [v, k]),
);
const SAMPLES = [0, 1, 5, 15, 30, 45, 59, 89, 120, 170, 179];

function plain(v: unknown): unknown {
  if (typeof v === "function") return Object.fromEntries(SAMPLES.map((f) => [f, (v as (f: number) => unknown)(f)]));
  if (React.isValidElement(v)) return tree(v);
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
}

function tree(node: React.ReactNode): unknown {
  if (node == null || typeof node === "boolean") return null;
  if (Array.isArray(node)) return node.map(tree);
  if (!React.isValidElement(node)) return node;
  const { type } = node;
  const props = node.props as Record<string, unknown>;
  const name = NAMES.get(type);
  if (typeof type === "function" && !name) return tree((type as (p: unknown) => React.ReactNode)(props));
  const { children, ...rest } = props;
  return {
    type: name ?? (type === React.Fragment ? "Fragment" : type),
    key: node.key,
    props: plain(rest),
    children: tree(children as React.ReactNode),
  };
}

/** Props como las que escribe hoy `tm render` (prepare): sin ningún campo de la vista previa. */
const RENDER_PROPS: MontageProps = {
  fps: 30, width: 960, height: 540, durationInFrames: 180, audio: "music_12.00_6.00_0.50.m4a",
  pairGap: 2, fadeOutFrames: 15, style: { music_fade_out_s: 0.5 }, titleFont: "SFNS.ttf",
  titles: [{ text: "Sant Pau", sub: "mayo", t_in: 0.5, t_out: 2.5 }],
  items: [
    { uuid: "v1", kind: "video", from: 0, durationInFrames: 45, file: "v1_0.00_1.50_960x540_ab12cd_v.mp4",
      motion: { type: "none" }, transition_in: "dip", accent: "punch", natural_audio: 0.8, extend: 8, transitionFrames: 12 },
    { uuid: "p1", kind: "photo", from: 45, durationInFrames: 45, file: "p1_0.00_0.00_960x540_whole_ab12cd.jpg",
      motion: { type: "kenburns", fit: "contain", aspect: 0.75, start: [0.5, 0.5, 1.693122], end: [0.5, 0.45, 1.302401] },
      transition_in: "crossfade", accent: "flash", natural_audio: 0, extend: 0, transitionFrames: 8 },
    { uuid: "a1", kind: "pair", from: 90, durationInFrames: 45, file: "a1_left.jpg", pair_file: "a2_right.jpg",
      motion: { type: "kenburns", from: 1, to: 1.08, pan: "left" }, transition_in: "whip", accent: "none",
      natural_audio: 0, extend: 0, transitionFrames: 8 },
    { uuid: "v2", kind: "video", from: 135, durationInFrames: 45, file: "v2_2.00_3.00_960x540_x0.5_h0.4_ab12cd_v.mp4",
      motion: { type: "none" }, transition_in: "cut", accent: "none", natural_audio: 0, extend: 0, transitionFrames: 0 },
  ],
};

describe("Montage con las props del render", () => {
  test.each([
    [0, 60],
    [4, 53],
    [20, 45],
  ])("produce el mismo árbol que antes de la vista previa (fotograma %i)", (frame, duration) => {
    clock.frame = frame;
    clock.duration = duration;
    expect(tree(<Montage {...RENDER_PROPS} />)).toMatchSnapshot();
  });

  test("la música llega ya bajada bajo el sonido de los clips: no se vuelve a bajar", () => {
    clock.frame = 0;
    clock.duration = 60;
    const [audio] = find(tree(<Montage {...RENDER_PROPS} />), "Html5Audio");
    expect(audio.props.src).toBe("/music_12.00_6.00_0.50.m4a");
    expect(audio.props.volume).toBeUndefined();
  });
});

type Node = { type: unknown; key: unknown; props: Record<string, any>; children: unknown };

/** Nodos de un tipo de Remotion (o etiqueta HTML), en orden. */
function find(t: unknown, type: string): Node[] {
  if (Array.isArray(t)) return t.flatMap((x) => find(x, type));
  if (!t || typeof t !== "object") return [];
  const n = t as Node;
  return [...(n.type === type ? [n] : []), ...find(n.children, type)];
}

const at = (p: MontageProps, frame = 10, duration = 53) => {
  clock.frame = frame;
  clock.duration = duration;
  return tree(<Montage {...p} />);
};
const enc = (path: string) => `/media?p=${encodeURIComponent(path)}`;
const [V1, P1, A1, V2] = RENDER_PROPS.items;
const HOME = "/Users/someone";

/** Props como las de `tm props --preview` con las rutas a los originales, más el prefijo que pone el Player. */
const PREVIEW_PROPS: MontageProps = {
  ...RENDER_PROPS,
  audio: `${HOME}/Music/song.m4a`,
  audioTrimBefore: 360,
  mediaBase: "/media?p=",
  items: [
    { ...V1, file: `${HOME}/Movies/IMG_1.MOV`, crop: [0.5, 0.2], trimBefore: 75, playbackRate: 1, hold: 0 },
    { ...P1, file: `${HOME}/Pictures/p 1.jpeg` },
    { ...A1, file: `${HOME}/Pictures/l.jpeg`, pair_file: `${HOME}/Pictures/r.jpeg`, crop: [0.5, 0.1], pair_crop: [0.5, 0.9] },
    { ...V2, file: `${HOME}/Movies/IMG_2.MOV`, crop: [0.5, 0.5], trimBefore: 60, playbackRate: 0.5, hold: 12 },
  ],
};
const only = (item: MontageProps["items"][number]): MontageProps => ({ ...PREVIEW_PROPS, items: [item] });

describe("Montage con las props de la vista previa", () => {
  test("el vídeo reproduce el original desde su punto de entrada, a su velocidad y con su encuadre", () => {
    const [video] = find(at(only(PREVIEW_PROPS.items[0])), "OffthreadVideo");
    expect(video.props.src).toBe(enc(`${HOME}/Movies/IMG_1.MOV`));
    expect(video.props.trimBefore).toBe(75);
    expect(video.props.playbackRate).toBe(1);
    expect(video.props.style.objectPosition).toBe("50% 20%");
    expect(video.props.muted).toBe(false);
    expect(video.props.volume).toBe(0.8);
  });

  test("un clip con la velocidad cambiada va sin sonido, como en el render", () => {
    const item = { ...PREVIEW_PROPS.items[3], natural_audio: 0.8 };
    const [video] = find(at(only(item)), "OffthreadVideo");
    expect(video.props.playbackRate).toBe(0.5);
    expect(video.props.muted).toBe(true);
  });

  test("una rampa frena en el Player: cada fotograma, el punto del clip y la velocidad de la curva", () => {
    // como la receta de Remotion para cambiar la velocidad a lo largo de un vídeo: una Sequence que empieza en el
    // fotograma de ahora, con el vídeo puesto en su punto del clip y a la velocidad de ese instante
    const speedCurve = [75, 79, 83, 86, 88, 89, 90];
    const item = { ...PREVIEW_PROPS.items[0], natural_audio: 0.8, playbackRate: 2.5, speedCurve };
    const seq = find(at(only(item), 1), "Sequence").find((s) => s.props.layout === "none")!;
    expect(seq.props.from).toBe(1);
    const [video] = find(seq.children, "OffthreadVideo");
    expect(video.props.trimBefore).toBe(79);
    // la velocidad, la de dos fotogramas después (de 86 a 88): el <video> del Player la toma dos fotogramas tarde
    expect(video.props.playbackRate).toBe(2);
    expect(video.props.muted).toBe(true); // con rampa, sin sonido, como en el render (aunque acabe a ×1)
    const [end] = find(at(only(item), 5), "OffthreadVideo");
    expect([end.props.trimBefore, end.props.playbackRate, end.props.muted]).toEqual([89, 1, true]);
  });

  test("el último fotograma se queda quieto los fotogramas de `hold`, contados desde el final del plano", () => {
    const item = { ...PREVIEW_PROPS.items[3], extend: 6 }; // plano de 45 + 6 = 51 fotogramas
    const [freeze] = find(at(only(item)), "Freeze");
    expect(freeze.props.frame).toBe(51 - 12 - 1);
    expect(freeze.props.active[30]).toBe(false);
    expect(freeze.props.active[45]).toBe(true);
    expect(find(freeze.children, "OffthreadVideo")).toHaveLength(1);
    expect(find(at(only(PREVIEW_PROPS.items[0])), "Freeze")).toHaveLength(0); // hold 0: sin envoltorio
  });

  test("un vídeo sin original ni copia es un cuadro oscuro, sin nada roto", () => {
    const t = at(only({ ...PREVIEW_PROPS.items[0], file: null }));
    expect(find(t, "OffthreadVideo")).toHaveLength(0);
    expect(find(t, "AbsoluteFill").some((n) => n.props.style?.backgroundColor === "#111")).toBe(true);
  });

  test("la foto va entera y con el mismo encuadre que en el render", () => {
    const preview = find(at(only(PREVIEW_PROPS.items[1])), "Img");
    const render = find(at({ ...RENDER_PROPS, items: [P1] }), "Img");
    expect(preview.map((i) => i.props.src)).toEqual([enc(`${HOME}/Pictures/p 1.jpeg`), enc(`${HOME}/Pictures/p 1.jpeg`)]);
    expect(preview.map((i) => i.props.style)).toEqual(render.map((i) => i.props.style));
    expect(preview[1].props.style.objectPosition).toBeUndefined();
  });

  test("cada mitad de un par lleva su recorte", () => {
    const [left, right] = find(at(only(PREVIEW_PROPS.items[2])), "Img");
    expect(left.props.src).toBe(enc(`${HOME}/Pictures/l.jpeg`));
    expect(left.props.style.objectPosition).toBe("50% 10%");
    expect(right.props.src).toBe(enc(`${HOME}/Pictures/r.jpeg`));
    expect(right.props.style.objectPosition).toBe("50% 90%");
  });

  test("la música empieza en su tramo y se funde al final como la del render", () => {
    const [audio] = find(at(PREVIEW_PROPS), "Html5Audio");
    expect(audio.props.src).toBe(enc(`${HOME}/Music/song.m4a`));
    expect(audio.props.trimBefore).toBe(360);
    const duck = (f: number) => musicVolume(f, PREVIEW_PROPS.items, 30);
    // fundido lineal de max(0,5 s, fadeOutFrames) = 15 fotogramas hasta el final (180)
    expect(audio.props.volume[120]).toBeCloseTo(duck(120));
    expect(audio.props.volume[170]).toBeCloseTo(duck(170) * (10 / 15));
    expect(audio.props.volume[179]).toBeCloseTo(duck(179) * (1 / 15));
  });

  test("sin canción no hay música", () => {
    expect(find(at({ ...PREVIEW_PROPS, audio: null }), "Html5Audio")).toHaveLength(0);
  });

  test("un par con vídeo: el lado de vídeo es un clip (sin sonido), el de foto, su imagen con el movimiento", () => {
    // en el render, el intermedio de la mitad ya va recortado, a su velocidad y con su final quieto
    const pair = { ...A1, sides: ["video", "photo"] as ("video" | "photo")[], file: "v9_0.00_4.00_473x540_ab12cd_v.mp4" };
    const t = at({ ...RENDER_PROPS, items: [{ ...pair, from: 0 }] });
    const [video] = find(t, "OffthreadVideo");
    expect(video.props.src).toBe(remotion.staticFile("v9_0.00_4.00_473x540_ab12cd_v.mp4"));
    expect(video.props.muted).toBe(true);
    const imgs = find(t, "Img");
    expect(imgs).toHaveLength(1);
    expect(imgs[0].props.src).toBe(remotion.staticFile("a2_right.jpg"));
    expect(imgs[0].props.style.transform).toMatch(/^scale\(/);
  });

  test("en la vista previa, el vídeo de la derecha entra por su punto, a su velocidad y con su final quieto", () => {
    const pair = { ...PREVIEW_PROPS.items[2], from: 0, sides: ["photo", "video"] as ("video" | "photo")[],
      pair_file: `${HOME}/Movies/IMG_9.MOV`, pair_trimBefore: 150, pair_playbackRate: 0.25, pair_hold: 0, pair_crop: [0.4, 0.5] as [number, number] };
    const [video] = find(at(only(pair)), "OffthreadVideo");
    expect(video.props.src).toBe(enc(`${HOME}/Movies/IMG_9.MOV`));
    expect([video.props.trimBefore, video.props.playbackRate, video.props.muted]).toEqual([150, 0.25, true]);
    expect(video.props.style.objectPosition).toBe("40% 50%");
    expect(find(at(only(pair)), "Img")).toHaveLength(1);
  });

  test("un par suena solo por el lado que se pidió, a su volumen", () => {
    const pair = { ...A1, from: 0, sides: ["video", "video"] as ("video" | "photo")[], file: "a.mp4", pair_file: "b.mp4",
      natural_audio: 0.7, soundSide: 1 };
    const [left, right] = find(at({ ...RENDER_PROPS, items: [pair] }), "OffthreadVideo");
    expect(left.props.muted).toBe(true);
    expect([right.props.muted, right.props.volume]).toEqual([false, 0.7]);
  });

  test("en la vista previa, un lado de vídeo sin original ni copia ligera es un cuadro oscuro; el otro se ve", () => {
    const base = { ...PREVIEW_PROPS.items[2], from: 0 };
    for (const [pair, shown] of [
      [{ ...base, sides: ["video", "photo"], file: null }, `${HOME}/Pictures/r.jpeg`],
      [{ ...base, sides: ["photo", "video"], pair_file: null }, `${HOME}/Pictures/l.jpeg`],
    ] as const) {
      const t = at(only(pair as never));
      expect(find(t, "OffthreadVideo")).toHaveLength(0);
      expect(find(t, "Img").map((i) => i.props.src)).toEqual([enc(shown)]);
    }
  });

  test("las props del render no llevan recorte de música ni de clip", () => {
    const t = at(RENDER_PROPS);
    expect(find(t, "Html5Audio")[0].props).not.toHaveProperty("trimBefore");
    for (const v of find(t, "OffthreadVideo")) {
      expect(v.props).not.toHaveProperty("trimBefore");
      expect(v.props).not.toHaveProperty("playbackRate");
    }
    expect(find(t, "Freeze")).toHaveLength(0);
  });
});

describe("el movimiento de una foto no depende de cómo entra", () => {
  // `useVideoConfig` devuelve aquí la duración de todo el montaje (5273), como dentro del envoltorio del fundido.
  const front = (item: MontageProps["items"][number], frame: number) => {
    const imgs = find(at({ ...RENDER_PROPS, items: [item] }, frame, 5273), "Img");
    return imgs[imgs.length - 1].props.style.transform as string;
  };
  const end = camera(1, P1.motion, 960, 540);

  test("el progreso de un plano llega a 1 en su último fotograma", () => {
    expect(shotProgress(0, 143)).toBe(0);
    expect(shotProgress(142, 143)).toBe(1);
    expect(shotProgress(0, 1)).toBe(0);
  });

  test("una foto que entra con fundido cruzado llega a su encuadre final en el último fotograma", () => {
    const item = { ...P1, from: 427, durationInFrames: 143, extend: 0, transition_in: "crossfade" as const };
    expect(item.from).toBeGreaterThan(0);
    expect(front(item, 142)).toContain(`scale(${end.scale})`);
    expect(front(item, 0)).not.toContain(`scale(${end.scale})`);
    expect(front(item, 142)).toBe(front({ ...item, transition_in: "cut" }, 142));
  });
});
