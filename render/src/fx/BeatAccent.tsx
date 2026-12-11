import React from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import { flashOpacity, punchScale } from "./fx";

/** Envuelve un plano: zoom de golpe o destello breve en su primer fotograma (el corte cae en el golpe). */
export const BeatAccent: React.FC<{ kind: "none" | "punch" | "flash"; children: React.ReactNode }> = ({ kind, children }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  if (kind === "none") return <>{children}</>;
  return (
    <AbsoluteFill>
      <AbsoluteFill style={{ transform: kind === "punch" ? `scale(${punchScale(frame, fps)})` : undefined }}>
        {children}
      </AbsoluteFill>
      {kind === "flash" ? <AbsoluteFill style={{ backgroundColor: "white", opacity: flashOpacity(frame) }} /> : null}
    </AbsoluteFill>
  );
};
