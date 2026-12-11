import { Easing } from "remotion";
import { Motion } from "../types";

const easeInOutCubic = Easing.inOut(Easing.cubic);
const PAN: Record<string, [number, number]> = { center: [0, 0], left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] };
const clamp01 = (p: number) => Math.min(1, Math.max(0, p));

/** Avance 0–1 de un plano de `frames` fotogramas en el fotograma `frame` (el último llega a 1). Los planos no lo leen
 * de `useVideoConfig`: dentro de un envoltorio (fundido de entrada) devuelve la duración de todo el montaje. */
export const shotProgress = (frame: number, frames: number) => (frames > 1 ? frame / (frames - 1) : 0);

/** Movimiento lento de un par de fotos: escala y desplazamiento (en % del cuadro), con aceleración y frenada. */
export function kenBurns(progress: number, m: Motion): { scale: number; x: number; y: number } {
  if (m.type !== "kenburns") return { scale: 1, x: 0, y: 0 };
  const p = easeInOutCubic(clamp01(progress));
  const from = m.from ?? 1;
  const to = m.to ?? 1.08;
  const scale = from + (to - from) * p;
  const [dx, dy] = PAN[m.pan ?? "center"] ?? [0, 0];
  // El desplazamiento nunca supera el margen que deja la escala en ese instante: sin bordes al descubierto.
  const margin = ((scale - 1) / 2) * 100 * 0.9;
  return { scale, x: dx * margin, y: dy * margin };
}

/** Arranque y frenada suaves, como la página de prueba que eligió Albert. */
export const easeInOutSine = (t: number) => -(Math.cos(Math.PI * t) - 1) / 2;

type Layer = { scale: number; x: number; y: number };

/** Cámara sobre una foto suelta, como los dos rectángulos de Final Cut: el centro y el ancho del encuadre van de
 * `start` a `end` (calculados y comprobados en `tm.focus.plan`) en línea recta, con easeInOutSine. Para una imagen
 * dibujada a W px de ancho (W / aspect de alto) con origen arriba a la izquierda: escala y desplazamiento en px. */
export function camera(progress: number, m: Motion, W: number, H: number): Layer {
  const a = m.start ?? [0.5, 0.5, 1];
  const b = m.end ?? a;
  const p = easeInOutSine(clamp01(progress));
  const [cx, cy, w] = a.map((v, i) => v + (b[i] - v) * p);
  const scale = 1 / w;
  return { scale, x: W / 2 - cx * W * scale, y: H / 2 - cy * (W / (m.aspect ?? W / H)) * scale };
}

/** Fondo de una foto que va entera (`contain`): ella misma llenando el cuadro más `pad` px por cada lado (lo que
 * alcanza su desenfoque: así el borde de la imagen, que el desenfoque funde con la nada, queda siempre fuera),
 * centrada, acercándose despacio de ×1,12 a ×1,24 con la misma curva. Mismas unidades que `camera`. */
export function backdrop(progress: number, m: Motion, W: number, H: number, pad = 0): Layer {
  const h = W / (m.aspect ?? W / H);
  const scale = Math.max((W + 2 * pad) / W, (H + 2 * pad) / h) * (1.12 + 0.12 * easeInOutSine(clamp01(progress)));
  return { scale, x: (W - W * scale) / 2, y: (H - h * scale) / 2 };
}
