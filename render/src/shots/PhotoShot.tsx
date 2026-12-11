import React from "react";
import { AbsoluteFill, Img, useCurrentFrame, useVideoConfig } from "remotion";
import { backdrop, camera, shotProgress } from "../fx/motion";
import { Motion } from "../types";

/** Una foto suelta, entera (el render y la vista previa mandan la foto completa, sin recortar). La cámara va del
 * encuadre inicial al final de `motion`. Si no tiene la forma del vídeo (`contain`), debajo va ella misma llenando el
 * cuadro, desenfocada (≈ 40 px a 1080p), algo oscurecida y un poco más saturada. */
export const PhotoShot: React.FC<{ src: string; motion: Motion; frames: number }> = ({ src, motion, frames }) => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const progress = shotProgress(frame, frames);
  const layer = ({ scale, x, y }: { scale: number; x: number; y: number }): React.CSSProperties => ({
    position: "absolute", left: 0, top: 0, width, height: width / (motion.aspect ?? width / height),
    transformOrigin: "0 0", transform: `translate(${x}px, ${y}px) scale(${scale})`,
  });
  const blur = Math.round((40 * Math.min(width, height)) / 1080);
  return (
    <AbsoluteFill style={{ overflow: "hidden", backgroundColor: "black" }}>
      {motion.fit === "contain" ? (
        <Img src={src} style={{ ...layer(backdrop(progress, motion, width, height, 3 * blur)),
          filter: `blur(${blur}px) brightness(0.62) saturate(1.25)` }} />
      ) : null}
      <Img src={src} style={layer(camera(progress, motion, width, height))} />
    </AbsoluteFill>
  );
};
