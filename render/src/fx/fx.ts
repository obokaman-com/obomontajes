import { Easing } from "remotion";

const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const easeOutCubic = Easing.out(Easing.cubic);
const easeOutExpo = Easing.out(Easing.exp);
const easeInOutSine = Easing.inOut(Easing.sin);

/** Opacidad del plano entrante en un fundido cruzado de `len` fotogramas. */
export function crossfadeOpacity(frame: number, len: number): number {
  return easeInOutSine(clamp(frame / Math.max(1, len)));
}

/** Capa negra alrededor de un corte (fotograma 0 = corte): sube en la mitad previa y baja en la siguiente. */
export function dipOverlay(frameFromCut: number, len: number): number {
  const half = Math.max(1, len / 2);
  return easeInOutSine(clamp(1 - Math.abs(frameFromCut) / half));
}

/** Desplazamiento horizontal del plano entrante en un barrido: entra desde la derecha y frena. */
export function whipOffset(frame: number, len: number, width: number): number {
  if (frame >= len) return 0;
  return width * (1 - easeOutExpo(clamp(frame / Math.max(1, len))));
}

/** Zoom de golpe: 1 → 1.06 → 1 en 6 fotogramas (a 30 fps). */
export function punchScale(frame: number, fps: number): number {
  const total = Math.round((6 * fps) / 30);
  if (frame <= 0 || frame >= total) return 1;
  const peak = total / 3;
  const amp = 0.06;
  if (frame <= peak) return 1 + amp * easeOutExpo(frame / peak) * 0.999;
  return 1 + amp * 0.999 * (1 - easeOutCubic((frame - peak) / (total - peak)));
}

/** Destello blanco breve sobre el golpe. */
export function flashOpacity(frame: number): number {
  if (frame < 0 || frame >= 5) return 0;
  return 0.55 * (1 - easeOutCubic(frame / 5));
}

type AudioItem = { from: number; durationInFrames: number; natural_audio: number };

/** Volumen de la música en la vista previa: baja 12 dB durante todo el plano con sonido real, con rampas de 150 ms. El
 * render la baja solo mientras el clip suena, ya en el audio (`tm.prep.duck_curve`): la vista previa no analiza el
 * sonido de los clips. */
export function musicVolume(frame: number, items: AudioItem[], fps: number): number {
  const ramp = Math.max(1, Math.round(0.15 * fps));
  const duck = 0.25; // −12 dB
  let v = 1;
  for (const it of items) {
    if (it.natural_audio <= 0) continue;
    const start = it.from;
    const end = it.from + it.durationInFrames;
    let k = 0;
    if (frame >= start && frame < end) {
      k = Math.min(clamp((frame - start + 1) / ramp), clamp((end - frame) / ramp));
    }
    v = Math.min(v, 1 - (1 - duck) * k);
  }
  return v;
}

/** Fundido final de la música en la vista previa (el render lo trae hecho en el audio con `afade`, lineal): 1 hasta
 * `len` fotogramas antes de `total`, y en línea recta hasta 0 en `total`. */
export function musicFade(frame: number, total: number, len: number): number {
  if (len <= 0) return 1;
  return clamp((total - frame) / len);
}

/** Capa negra de un fundido a negro de `len` fotogramas con la música (`music_out`): el fotograma `frame` enseña el
 * instante `frame / len` del fundido y la imagen queda a cos(π/2 · x) de su brillo, la misma curva que la música
 * (`afade` `qsin` al salir; la forma «+3 dB» que Final Cut pone por defecto): las dos empiezan y acaban a la vez. */
export function fadeToBlack(frame: number, len: number): number {
  return 1 - Math.cos((Math.PI / 2) * clamp(frame / Math.max(1, len)));
}

/** Opacidad del texto de una tarjeta de `total` fotogramas: sube en línea recta en `fadeIn` (0 en el primero), entera,
 * y baja en línea recta en `fadeOut` (0 en el último), como un fundido de opacidad con dos fotogramas clave. */
export function cardOpacity(frame: number, total: number, fadeIn: number, fadeOut: number): number {
  const up = fadeIn > 0 ? clamp(frame / fadeIn) : 1;
  const down = fadeOut > 0 ? clamp((total - 1 - frame) / fadeOut) : 1;
  return Math.min(up, down);
}

/** Lo que tapa la interfaz de las historias de Instagram abajo (responder, enviar): el 20 % del alto. Meta no lo
 * publica en una página legible; es lo que dicen las guías de sus zonas seguras para anuncios. */
export const TALL_BOTTOM = 0.2;

/** Rótulo sobrio: aparece en 15 fotogramas, se va en 10, abajo a la izquierda dentro del 5% de seguridad. El texto, a
 * escala del lado corto del cuadro: en horizontal, el alto, como siempre; en vertical, del mismo tamaño que en
 * horizontal (no el doble), y por encima del pie de Instagram (`TALL_BOTTOM`). */
export function titleStyle(frame: number, duration: number, width: number, height: number) {
  const inP = easeOutCubic(clamp(frame / 15));
  const outP = clamp((duration - 1 - frame) / 10);
  const unit = Math.min(width, height);
  return {
    opacity: Math.min(inP, outP),
    translateY: (1 - inP) * unit * 0.02,
    left: Math.round(width * 0.06),
    bottom: Math.round(height * (height > width ? TALL_BOTTOM : 0.08)),
    size: unit * 0.058,
    sub: unit * 0.022,
    gap: unit * 0.012,
  };
}
