/** Pares: `from`/`to`/`pan`/`easing` (kenBurns). Fotos sueltas (`tm.focus.plan`): encuadre inicial y final, [centro x,
 * centro y, ancho] en fracciones de la foto (el ancho pasa de 1 si la foto es más estrecha que el cuadro); `aspect`, su
 * proporción (ancho / alto); `fit`, si llena el cuadro (`cover`) o va entera sobre ella misma desenfocada (`contain`). */
export type Motion = {
  type: "kenburns" | "none";
  from?: number;
  to?: number;
  pan?: string;
  easing?: string;
  fit?: "cover" | "contain";
  aspect?: number;
  start?: [number, number, number];
  end?: [number, number, number];
};

/** Una tarjeta de texto sobre negro (`tm` `EditItem.card`). */
export type Card = { text: string };

export type Item = {
  uuid: string;
  /** «card»: una tarjeta de texto sobre negro; «black»: negro (los dos sin material: `file` null). */
  kind: "photo" | "video" | "pair" | "card" | "black";
  from: number;
  durationInFrames: number;
  /** null solo en la vista previa: un vídeo sin original ni copia ligera (se ve un cuadro oscuro). */
  file: string | null;
  /** null solo en la vista previa, como `file`. */
  pair_file?: string | null;
  /** Un par con vídeo: qué es cada lado, izquierda y derecha (sin él, dos fotos). */
  sides?: ("photo" | "video")[];
  /** Un par: el lado cuyo sonido real se oye, a `natural_audio` (0, izquierda; 1, derecha). Sin él, mudo. */
  soundSide?: number;
  motion: Motion;
  transition_in: "cut" | "crossfade" | "dip" | "whip";
  accent: "none" | "punch" | "flash";
  natural_audio: number;
  extend: number;
  transitionFrames: number;
  /** Una tarjeta: su texto y cómo va, y los fotogramas que tarda en aparecer y en irse. */
  card?: Card;
  fadeIn?: number;
  fadeOut?: number;
  /** Fotogramas del final del plano en que la imagen se funde a negro, a la vez que la música (`music_out`). */
  fadeBlack?: number;
  // Solo la vista previa (`tm props --preview`): lo que el render deja hecho en sus intermedios.
  /** Vídeos y pares: qué parte del original se ve, 0–1 por eje (como object-position). `pair_crop`: la de la mitad
   * derecha. Las fotos sueltas van enteras en los dos modos. */
  crop?: [number, number];
  pair_crop?: [number, number];
  /** Fotogramas del clip original antes del punto de entrada (fotogramas de origen, no de pantalla). */
  trimBefore?: number;
  playbackRate?: number;
  /** Con rampa: de qué fotograma del clip sale cada fotograma del plano, y el siguiente al último (la curva del
   * render). El Player la sigue fotograma a fotograma; `playbackRate` queda como su velocidad media. */
  speedCurve?: number[];
  /** El vídeo de la derecha de un par, como `trimBefore`, `playbackRate` y `hold` del de la izquierda. */
  pair_trimBefore?: number;
  pair_playbackRate?: number;
  pair_hold?: number;
  /** Fotogramas del final del plano (`durationInFrames + extend`) con el último fotograma quieto. */
  hold?: number;
};

/**
 * Un tramo de audio del montaje cuando hay otros audios además de la canción (`tm.timeline._mix`, `fx/tracks.ts`): la
 * canción hasta donde deja paso, un tema que la sustituye («replace») o una capa encima («over»). Va de `from` a
 * `from + durationInFrames` (fotogramas del montaje).
 *
 * El render lo recibe ya recortado y con sus fundidos hechos (ffmpeg, a la muestra); la vista previa recibe la canción
 * entera (`trimBefore`: fotograma de la canción donde empieza) y hace los fundidos con `fadeIn`/`fadeOut` (fotogramas,
 * de igual potencia: seno y coseno de un cuarto de onda, como `afade` `qsin`) y `endFade` (fotogramas del fundido
 * final, lineal, como el de la canción sola).
 */
export type Track = {
  file: string;
  kind: "song" | "replace" | "over";
  from: number;
  durationInFrames: number;
  /** Volumen lineal (sus dB ya pasados). */
  gain: number;
  // Solo la vista previa.
  trimBefore?: number;
  fadeIn?: number;
  fadeOut?: number;
  endFade?: number;
};

export type Title ={ text: string; sub?: string | null; t_in: number; t_out: number };

export type MontageProps = {
  fps: number;
  width: number;
  height: number;
  durationInFrames: number;
  /** null en la vista previa de un montaje sin canción. */
  audio: string | null;
  items: Item[];
  titles: Title[];
  style: Record<string, unknown>;
  pairGap: number;
  fadeOutFrames: number;
  /** Con otros audios además de la canción, lo que suena en cada tramo (`fx/tracks.ts`); entonces `audio` es null. */
  tracks?: Track[];
  /** Solo el render: la fuente del sistema (SF Pro), en su carpeta pública, para los rótulos (`fx/TitleCard.tsx`). */
  titleFont?: string;
  // Solo la vista previa.
  /** Fotograma de la canción donde empieza el montaje (el render recibe la canción ya recortada y fundida). */
  audioTrimBefore?: number;
  /** Solo la vista previa: segundos del fundido de entrada y salida del sonido real de los clips (el render lo trae
   * hecho en sus intermedios: `tm.prep.CLIP_FADE_S`). */
  soundFade?: number;
  /** Prefijo que el Player antepone a las rutas absolutas (`/media?p=`). */
  mediaBase?: string;
};
