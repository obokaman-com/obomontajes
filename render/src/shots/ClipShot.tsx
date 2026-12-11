import React from "react";
import { AbsoluteFill, Freeze, OffthreadVideo, Sequence, useCurrentFrame, useVideoConfig } from "remotion";
import { position, rampAt, soundEdge } from "../media";
import { Item } from "../types";

type Props = {
  src: string;
  naturalAudio: number;
  /** Fotogramas del plano (`durationInFrames + extend`): `hold` se cuenta hacia atrás desde aquí. */
  frames: number;
  /** Solo la vista previa: segundos del fundido de entrada y salida de su sonido (el render lo trae en el intermedio). */
  soundFade?: number;
} & Pick<Item, "crop" | "trimBefore" | "playbackRate" | "hold" | "speedCurve">;

/** Un clip. El render lo recibe ya recortado, a su velocidad y con su final quieto; la vista previa reproduce el
 * original y lo hace aquí: `trimBefore` y `playbackRate` de Remotion (el recorte cuenta fotogramas del original, sin
 * escalar por la velocidad), `objectPosition` para el encuadre y `Freeze` para el último fotograma quieto. Cada campo
 * se pasa solo si llega: el render no manda ninguno y su árbol no cambia. */
export const ClipShot: React.FC<Props> = ({ src, naturalAudio, frames, crop, trimBefore, playbackRate, hold, speedCurve,
  soundFade }) => {
  const { fps } = useVideoConfig();
  const style = { width: "100%", height: "100%", objectFit: "cover" as const, ...position(crop) };
  // la vista previa reproduce el original: su sonido entra y sale aquí con el fundido que el render trae hecho
  const volume = soundFade ? (f: number) => naturalAudio * soundEdge(f, frames, hold ?? 0, fps, soundFade) : naturalAudio;
  const video = speedCurve ? (
    <RampVideo src={src} curve={speedCurve} style={style} />
  ) : (
    <OffthreadVideo
      src={src}
      // con la velocidad cambiada el render quita el sonido del clip
      muted={naturalAudio <= 0 || (playbackRate ?? 1) !== 1}
      volume={volume}
      {...(trimBefore !== undefined ? { trimBefore } : {})}
      {...(playbackRate !== undefined ? { playbackRate } : {})}
      style={style}
    />
  );
  if (!hold || hold <= 0) return <AbsoluteFill>{video}</AbsoluteFill>;
  const from = Math.max(0, frames - hold);
  return (
    <AbsoluteFill>
      <Freeze frame={Math.max(0, from - 1)} active={(f: number) => f >= from}>
        {video}
      </Freeze>
    </AbsoluteFill>
  );
};

/** El `<video>` del Player toma la velocidad nueva dos fotogramas tarde: medido en Chrome con una rampa de ×8 a ×1,
 * cada fotograma de retraso deja el vídeo 0,23 s de clip por delante al acabar de frenar (sin adelantar, 0,36 s; con
 * 2, 6 ms; con 3, 0,2 s por detrás). Se le da la velocidad de dos fotogramas más allá. */
const RATE_LEAD = 2;

/** Una rampa en el Player, con la receta de Remotion para cambiar la velocidad a lo largo de un vídeo
 * (remotion.dev/docs/miscellaneous/snippets/accelerated-video): una Sequence que empieza en el fotograma de ahora, con
 * el vídeo puesto en su punto del clip y a la velocidad de ese instante. El vídeo sigue a la velocidad que va
 * cambiando y el Player solo lo recoloca si se aparta más de 0,45 s; el punto de cada fotograma sale de la curva de
 * tm, la misma del render. Sin sonido, como en el render. Dentro de `Freeze` el fotograma se queda quieto y el vídeo
 * también. */
const RampVideo: React.FC<{ src: string; curve: number[]; style: React.CSSProperties }> = ({ src, curve, style }) => {
  const frame = useCurrentFrame();
  const { trimBefore } = rampAt(curve, frame);
  const { playbackRate } = rampAt(curve, frame + RATE_LEAD);
  return (
    <Sequence from={frame} layout="none">
      <OffthreadVideo src={src} muted trimBefore={trimBefore} playbackRate={playbackRate} style={style} />
    </Sequence>
  );
};
