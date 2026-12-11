import React from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import type { Card } from "../types";
import { cardOpacity } from "./fx";

/** Georgia (Matthew Carter, hecha para leerse en pantalla), que ya viene con macOS: nada que descargar. */
const SERIF = "Georgia, 'Times New Roman', Times, serif";

/** Cuerpo del texto: el 5 % del alto del cuadro, 54 px a 1080p. La x de Georgia (0,48 em) son 26 px: en una tele
 * de 43" (53,5 cm de alto) a 3 m, unos 15′ de arco, por encima de los 12′ (0,2°) donde la lectura deja de ir más
 * rápida (Legge y Bigelow, J Vis 2011); en una de 55", unos 19′. Sigue siendo una tarjeta pequeña. */
export const CARD_SIZE = 0.05;

/** El cuerpo de la tarjeta: `CARD_SIZE` del lado corto del cuadro (en vertical, como en horizontal; no el doble). */
export const cardSize = (width: number, height: number) => Math.min(width, height) * CARD_SIZE;

/** Texto blanco centrado sobre negro, que aparece y se va con su opacidad (`cardOpacity`). */
export const TextCard: React.FC<{ card: Card; frames: number; fadeIn: number; fadeOut: number }> = ({ card, frames,
  fadeIn, fadeOut }) => {
  const frame = useCurrentFrame();
  const { height, width } = useVideoConfig();
  return (
    <AbsoluteFill style={{ backgroundColor: "black", alignItems: "center", justifyContent: "center" }}>
      <div
        style={{
          color: "white",
          opacity: cardOpacity(frame, frames, fadeIn, fadeOut),
          textAlign: "center",
          fontFamily: SERIF,
          fontSize: cardSize(width, height),
          fontWeight: 400,
          letterSpacing: "0.02em",
          lineHeight: 1.3,
          maxWidth: width * 0.8,
        }}
      >
        {card.text}
      </div>
    </AbsoluteFill>
  );
};
