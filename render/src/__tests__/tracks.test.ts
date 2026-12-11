import { describe, expect, it } from "vitest";
import { type Track, trackEnvelope, trackVolume } from "../fx/tracks";

// la vista previa: la canción entera desde `trimBefore`, bajada aquí (aproximada)
const song: Track = { file: "a", kind: "song", from: 0, durationInFrames: 300, gain: 1, trimBefore: 0 };
const over: Track = { file: "b", kind: "over", from: 60, durationInFrames: 30, gain: 1, trimBefore: 0 };

describe("otros audios", () => {
  it("el fundido de la vista previa es de igual potencia: seno al entrar, coseno al salir", () => {
    const t: Track = { ...song, fadeIn: 30, fadeOut: 30 };
    expect(trackEnvelope(0, t)).toBe(0);
    expect(trackEnvelope(15, t)).toBeCloseTo(Math.SQRT1_2, 6);
    expect(trackEnvelope(150, t)).toBe(1);
    expect(trackEnvelope(285, t)).toBeCloseTo(Math.SQRT1_2, 6);
    // la que sale y la que entra, a la vez: su potencia suma 1
    const out: Track = { ...song, fadeOut: 30 };
    const inn: Track = { ...song, from: 270, fadeIn: 30 };
    for (const f of [270, 280, 290]) {
      expect(trackEnvelope(f, out) ** 2 + trackEnvelope(f - inn.from, inn) ** 2).toBeCloseTo(1, 6);
    }
  });

  it("la canción se agacha 12 dB bajo un «over»; el «over» no", () => {
    const tracks = [song, over];
    expect(trackVolume(30, song, tracks, [], 30)).toBe(1);
    expect(trackVolume(75, song, tracks, [], 30)).toBeCloseTo(0.25, 6);
    expect(trackVolume(75, over, tracks, [], 30)).toBe(1);
  });

  it("y también bajo el sonido real de un clip, sea cual sea el tema que suena", () => {
    const replace: Track = { ...song, kind: "replace", from: 120, durationInFrames: 120 };
    const clip = { from: 150, durationInFrames: 30, natural_audio: 0.8 };
    expect(trackVolume(165, replace, [song, replace], [clip], 30)).toBeCloseTo(0.25, 6);
  });

  it("en el render el tramo llega ya bajado (tm, cada 10 ms): Remotion solo pone su ganancia", () => {
    const render: Track = { file: "a", kind: "song", from: 0, durationInFrames: 300, gain: 0.5 };
    const fx: Track = { file: "b", kind: "over", from: 60, durationInFrames: 30, gain: 1 };
    const clip = { from: 60, durationInFrames: 30, natural_audio: 0.8 };
    expect(trackVolume(75, render, [render, fx], [clip], 30)).toBe(0.5);
    expect(trackVolume(75, fx, [render, fx], [clip], 30)).toBe(1);
  });

  it("la ganancia multiplica", () => {
    expect(trackVolume(30, { ...song, gain: 0.5 }, [song], [], 30)).toBe(0.5);
  });
});
