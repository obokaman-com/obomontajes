import React from "react";
import { AbsoluteFill, Img, useCurrentFrame, useVideoConfig } from "remotion";
import { kenBurns, shotProgress } from "../fx/motion";
import { position } from "../media";
import { Motion } from "../types";
import { ClipShot } from "./ClipShot";

/** Un lado de vídeo de un par. En el render, su intermedio ya va recortado a la mitad, a su velocidad y con su final
 * quieto; en la vista previa, el original con `trimBefore`, `playbackRate` y `hold`, como un plano de vídeo. */
export type PairClip = { trimBefore?: number; playbackRate?: number; hold?: number };

/** Dos verticales lado a lado, con una separación fina (en un montaje vertical, dos horizontales, una encima de la
 * otra; `left` es la de arriba). Una foto, con el movimiento suave del par; un vídeo, como un
 * plano de vídeo (`ClipShot`), sin moverse. Sin bandas. `leftCrop` y `rightCrop` (vista previa): la parte de cada
 * original que el render deja en su intermedio. `sides`: qué es cada lado (sin él, dos fotos). Suena como mucho un
 * lado (`soundSide`). */
export const PairShot: React.FC<{
  /** null (vista previa): un vídeo sin original ni copia ligera; su mitad, oscura. */
  left: string | null;
  right: string | null;
  motion: Motion;
  gap: number;
  /** Fotogramas del plano (`durationInFrames + extend`). */
  frames: number;
  leftCrop?: [number, number];
  rightCrop?: [number, number];
  sides?: ("photo" | "video")[];
  leftClip?: PairClip;
  rightClip?: PairClip;
  /** El lado cuyo sonido real se oye (0, izquierda; 1, derecha), a `naturalAudio`; sin él, el par es mudo. */
  soundSide?: number;
  naturalAudio?: number;
  /** Solo la vista previa: el fundido del sonido del lado que suena (`ClipShot`). */
  soundFade?: number;
}> = ({ left, right, motion, gap, frames, leftCrop, rightCrop, sides, leftClip, rightClip, soundSide, naturalAudio,
  soundFade }) => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const tall = height > width;
  const { scale } = kenBurns(shotProgress(frame, frames), { ...motion, pan: "center" });
  const half: React.CSSProperties = tall ? { flex: 1, width: "100%", overflow: "hidden" } : { flex: 1, height: "100%", overflow: "hidden" };
  const box = (kind: "photo" | "video"): React.CSSProperties => (kind === "video" ? { ...half, position: "relative" } : half);
  const img: React.CSSProperties = { width: "100%", height: "100%", objectFit: "cover", transform: `scale(${scale})` };
  const side = (i: number, src: string | null, kind: "photo" | "video", crop?: [number, number], clip?: PairClip) =>
    src === null ? (
      <AbsoluteFill style={{ backgroundColor: "#111" }} />
    ) : kind === "video" ? (
      <ClipShot src={src} naturalAudio={soundSide === i ? (naturalAudio ?? 0) : 0} frames={frames} crop={crop} trimBefore={clip?.trimBefore}
        playbackRate={clip?.playbackRate} hold={clip?.hold} soundFade={soundFade} />
    ) : (
      <Img src={src} style={{ ...img, ...position(crop) }} />
    );
  return (
    <AbsoluteFill style={{ flexDirection: tall ? "column" : "row", gap, backgroundColor: "#0b0b0b" }}>
      <div style={box(sides?.[0] ?? "photo")}>{side(0, left, sides?.[0] ?? "photo", leftCrop, leftClip)}</div>
      <div style={box(sides?.[1] ?? "photo")}>{side(1, right, sides?.[1] ?? "photo", rightCrop, rightClip)}</div>
    </AbsoluteFill>
  );
};
