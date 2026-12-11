import React from "react";
import { AbsoluteFill, cancelRender, continueRender, delayRender, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { titleStyle } from "./fx";

// Tipografía del sistema (SF Pro en macOS): sobria y nítida, sin descargar fuentes. El navegador de la vista previa la
// encuentra por -apple-system; el del render no (caería en Helvetica Neue): tm le pasa el archivo de la fuente del
// sistema (`font`, en su carpeta pública) y se carga con este nombre.
const FONT = "-apple-system, 'SF Pro Display', 'Helvetica Neue', Helvetica, Arial, sans-serif";
const FAMILY = "TM SF Pro";

const loading = new Set<string>();

/** Carga `file` como FAMILY una vez por pestaña; el fotograma espera a que esté (`delayRender`). */
function loadFont(file: string) {
  if (loading.has(file) || typeof FontFace === "undefined") return;
  loading.add(file);
  const handle = delayRender(`Cargando la fuente del rótulo (${file})`);
  // variable: todo el eje de peso, para que 500 y 600 sean los del CSS
  new FontFace(FAMILY, `url(${staticFile(file)})`, { weight: "1 1000" })
    .load()
    .then((face) => {
      document.fonts.add(face);
      continueRender(handle);
    })
    .catch((e) => cancelRender(e));
}

export const TitleCard: React.FC<{ text: string; sub?: string | null; font?: string | null }> = ({ text, sub, font }) => {
  const frame = useCurrentFrame();
  const { durationInFrames, width, height } = useVideoConfig();
  const s = titleStyle(frame, durationInFrames, width, height);
  if (font) loadFont(font);
  return (
    <AbsoluteFill
      style={{
        background: `linear-gradient(to top, rgba(0,0,0,${0.35 * s.opacity}) 0%, rgba(0,0,0,0) 35%)`,
      }}
    >
      <div
        style={{
          position: "absolute",
          left: s.left,
          bottom: s.bottom,
          opacity: s.opacity,
          transform: `translateY(${s.translateY}px)`,
          color: "white",
          fontFamily: font ? `'${FAMILY}', ${FONT}` : FONT,
          textShadow: "0 1px 12px rgba(0,0,0,0.35)",
        }}
      >
        <div style={{ fontSize: s.size, fontWeight: 600, letterSpacing: "-0.01em", lineHeight: 1.05 }}>{text}</div>
        {sub ? (
          <div
            style={{
              marginTop: s.gap,
              fontSize: s.sub,
              fontWeight: 500,
              letterSpacing: "0.18em",
              textTransform: "uppercase",
              opacity: 0.85,
            }}
          >
            {sub}
          </div>
        ) : null}
      </div>
    </AbsoluteFill>
  );
};
