import type { Track } from "../types";
import { musicVolume } from "./fx";

export type { Track };

const clamp = (v: number) => Math.min(1, Math.max(0, v));

/** Fundidos de la vista previa en el fotograma `f` desde el principio del tramo. */
export function trackEnvelope(f: number, t: Track): number {
  let v = 1;
  if (t.fadeIn && t.fadeIn > 0) v *= Math.sin((Math.PI / 2) * clamp(f / t.fadeIn));
  if (t.fadeOut && t.fadeOut > 0) v *= Math.sin((Math.PI / 2) * clamp((t.durationInFrames - f) / t.fadeOut));
  if (t.endFade && t.endFade > 0) v *= clamp((t.durationInFrames - f) / t.endFade);
  return v;
}

type AudioItem = { from: number; durationInFrames: number; natural_audio: number };

/**
 * Volumen de un tramo en el fotograma `frame` del montaje. El render lo recibe ya bajado bajo el sonido de los clips y
 * de los «over» (`tm.render._render_tracks`, cada 10 ms): aquí solo su ganancia. La vista previa (con `trimBefore`)
 * lo aproxima: lo que suena debajo (la canción o un «replace») baja todo el plano con sonido real y todo cada «over»
 * (`musicVolume`); un «over» no baja.
 */
export function trackVolume(frame: number, t: Track, tracks: Track[], items: AudioItem[], fps: number): number {
  if (t.trimBefore === undefined) return t.gain;
  const local = frame - t.from;
  const own = t.gain * trackEnvelope(local, t);
  if (t.kind === "over") return own;
  const overs = tracks.filter((x) => x.kind === "over").map((x) => ({ from: x.from, durationInFrames: x.durationInFrames, natural_audio: 1 }));
  return own * musicVolume(frame, [...items, ...overs], fps);
}
