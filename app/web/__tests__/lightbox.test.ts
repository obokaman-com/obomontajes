import { describe, expect, test } from "vitest";
import type { Board } from "../board.ts";
import { clip, cortoSeconds, fueraLooks, fueraWindow, lookLabel, neighbour } from "../lightbox.ts";

describe("Lightbox: seeing the material large", () => {
  const list = [{ key: "a" }, { key: "b" }, { key: "c" }];

  test("← and → go to the previous and next of the same list, and stop at its ends (as Fotos does)", () => {
    expect(neighbour(list, "b", -1)).toBe("a");
    expect(neighbour(list, "b", 1)).toBe("c");
    expect(neighbour(list, "a", -1)).toBeNull();
    expect(neighbour(list, "c", 1)).toBeNull();
    expect(neighbour(list, "gone", 1)).toBeNull();
    expect(neighbour([], "a", 1)).toBeNull();
  });

  test("the label says what it is, the day and the place when they are known", () => {
    expect(lookLabel({ kind: "photo", created: "2026-09-24T18:40:00", place: "Marrakech" })).toBe("Foto del jueves 24 de septiembre de 2026, en Marrakech");
    expect(lookLabel({ kind: "video", created: "2026-09-24T09:05:00" })).toBe("Vídeo del jueves 24 de septiembre de 2026");
    expect(lookLabel({ kind: "video", place: "Fez" })).toBe("Vídeo, en Fez");
    expect(lookLabel({ kind: "photo" })).toBe("Foto");
    expect(lookLabel({ kind: null, created: "no es una fecha" })).toBe("Foto");
  });

  test("a video's length reads m:ss", () => {
    expect(clip(8)).toBe("0:08");
    expect(clip(75.4)).toBe("1:15");
    expect(clip(59.6)).toBe("1:00");
  });
});

describe("«Fuera del montaje» seen large", () => {
  test("its caption: what it is (the script's line), its day and hour; a clip plays the stretch «Añadir» would use, said by the button", () => {
    const [photo, clipItem, bare] = fueraLooks(
      [
        { uuid: "p", kind: "photo", thumb: "/t/p", created: "2026-09-24T18:40:00+02:00", duration: null, what: "la mochila en la cima", window: null, original: null },
        { uuid: "v", kind: "video", thumb: "/t/v", created: "2026-09-24T09:05:00+02:00", duration: 12, what: "el salto", window: [6, 9], original: "/media?p=v.mov" },
        { uuid: "x", kind: "video", thumb: null, created: "2026-09-25T10:00:00+02:00", duration: 4 },
      ],
      1.85,
    );
    expect(photo).toEqual({ key: "p", src: "/t/p", kind: "photo", duration: null, video: null, label: "La mochila en la cima · jueves 24 de septiembre de 2026, 18:40" });
    // it goes in as Corto (1,85 s here): it plays from the stretch's start for that long, not the whole stretch
    expect(clipItem).toMatchObject({ video: "/media?p=v.mov#t=6,7.85", label: "El salto · jueves 24 de septiembre de 2026, 09:05" });
    expect(fueraWindow({ uuid: "v", kind: "video", thumb: null, created: "", duration: 12, window: [6, 9] }, 1.85)).toBe("Añadir usa 1,9 s desde 0:06 (Corto)");
    expect(fueraWindow({ uuid: "p", kind: "photo", thumb: null, created: "", duration: null }, 1.85)).toBeNull();
    // a stretch shorter than Corto: tm slows it to fill Corto, so it plays the whole stretch and says Corto's seconds
    const [slow] = fueraLooks([{ uuid: "v", kind: "video", thumb: null, created: "", duration: 18, window: [6, 9], original: "/m" }], 3.69);
    expect(slow.video).toBe("/m#t=6,9");
    expect(fueraWindow({ uuid: "v", kind: "video", thumb: null, created: "", duration: 18, window: [6, 9] }, 3.69)).toBe("Añadir usa 3,7 s desde 0:06 (Corto)");
    expect(bare).toMatchObject({ video: null, label: "Vídeo · viernes 25 de septiembre de 2026, 10:00" });
  });

  test("Corto's seconds with this song: tm's half bar × 2 × the bars of a Corto; else from the bpm; none before steps", () => {
    const song = { title: "x", bpm: 130, bpb: 4, offset: 0, duration: 60, sections: [], drop: null };
    const b = { song, unit: 2, xxs: { bars: 0.25, seconds: 0.92, block: null } } as unknown as Board;
    expect(cortoSeconds(b)).toBeCloseTo(3.68);
    expect(cortoSeconds({ ...b, xxs: null })).toBeCloseTo(3.69, 2);
    expect(cortoSeconds({ ...b, unit: null })).toBeNull();
    // without it, the whole stretch as before
    expect(fueraWindow({ uuid: "v", kind: "video", thumb: null, created: "", duration: 12, window: [6, 9] }, null)).toBe("Añadir usa 0:06–0:09");
  });
});
