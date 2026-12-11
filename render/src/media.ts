import { staticFile } from "remotion";

/** URL de un archivo del montaje. El render manda nombres de su carpeta pública (`staticFile`); la vista previa, rutas
 * absolutas a los originales, que el Player pide con `base` delante (`/media?p=`, la ruta codificada). Una URL, o una
 * ruta que ya lleva `base`, va tal cual. */
export function media(file: string, base?: string): string {
  if (file.startsWith("http://") || file.startsWith("https://")) return file;
  if (file.startsWith("/")) return base && !file.startsWith(base) ? base + encodeURIComponent(file) : file;
  return staticFile(file);
}

/** Encuadre de un original más grande que el cuadro (`crop` de la vista previa, 0–1 por eje): la misma cuenta que el
 * recorte del render (`(original − cuadro) × crop`), que es la de `object-position` con `object-fit: cover`. Sin
 * `crop`, nada (el render ya manda el material recortado). */
export function position(crop?: [number, number]): { objectPosition?: string } {
  return crop ? { objectPosition: `${crop[0] * 100}% ${crop[1] * 100}%` } : {};
}

/** Un fotograma de una rampa en el Player (`speedCurve`: de qué fotograma del clip sale cada uno del plano): desde qué
 * fotograma del clip va el vídeo y a qué velocidad hasta el siguiente. Pasado el final, sigue a la última velocidad. */
export function rampAt(curve: number[], frame: number): { trimBefore: number; playbackRate: number } {
  const last = curve.length - 1;
  const k = Math.max(0, Math.min(frame, last - 1));
  const playbackRate = curve[k + 1] - curve[k];
  const at = frame <= last - 1 ? curve[k] : curve[last] + (frame - last) * playbackRate;
  return { trimBefore: Math.round(at), playbackRate };
}

/** Ganancia (0–1) del sonido de un clip en el fotograma `frame` de su plano, en la vista previa: un cuarto de seno de
 * `fade` s al entrar y al salir, nunca más de un cuarto de lo que suena, como el intermedio del render
 * (`tm.prep.clip_sound_filter`). Suena hasta `frames` o, con el último fotograma quieto (`hold`), hasta que empieza. */
export function soundEdge(frame: number, frames: number, hold: number, fps: number, fade: number): number {
  if (fade <= 0) return 1;
  const end = hold > 0 ? frames - hold : frames;
  if (frame <= 0 || frame >= end) return 0;
  const f = Math.min(fade * fps, end / 4);
  const d = Math.min(frame, end - frame);
  return d >= f ? 1 : Math.sin(((Math.PI / 2) * d) / f);
}
