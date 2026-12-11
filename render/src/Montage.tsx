import React from "react";
import { AbsoluteFill, Audio, Sequence, useCurrentFrame, useVideoConfig } from "remotion";
import { BeatAccent } from "./fx/BeatAccent";
import { crossfadeOpacity, dipOverlay, fadeToBlack, musicFade, musicVolume, whipOffset } from "./fx/fx";
import { TextCard } from "./fx/TextCard";
import { TitleCard } from "./fx/TitleCard";
import { type Track, trackVolume } from "./fx/tracks";
import { media } from "./media";
import { ClipShot } from "./shots/ClipShot";
import { PairShot } from "./shots/PairShot";
import { PhotoShot } from "./shots/PhotoShot";
import { Item, MontageProps } from "./types";

const Shot: React.FC<{ item: Item; gap: number; base?: string; soundFade?: number }> = ({ item, gap, base, soundFade }) => {
  const frames = item.durationInFrames + (item.extend || 0);
  if (item.kind === "card" && item.card) {
    return <TextCard card={item.card} frames={item.durationInFrames} fadeIn={item.fadeIn ?? 0} fadeOut={item.fadeOut ?? 0} />;
  }
  if (item.kind === "card" || item.kind === "black") return <AbsoluteFill style={{ backgroundColor: "black" }} />;
  // vista previa de un vídeo sin original ni copia ligera: cuadro oscuro, sin pedir nada
  if (item.kind === "pair" && item.pair_file !== undefined) {  // un lado sin material (vista previa): oscuro
    return (
      <PairShot left={item.file === null ? null : media(item.file, base)}
        right={item.pair_file === null ? null : media(item.pair_file, base)} motion={item.motion} gap={gap}
        frames={frames} leftCrop={item.crop} rightCrop={item.pair_crop}
        {...(item.sides ? {
          sides: item.sides,
          leftClip: { trimBefore: item.trimBefore, playbackRate: item.playbackRate, hold: item.hold },
          rightClip: { trimBefore: item.pair_trimBefore, playbackRate: item.pair_playbackRate, hold: item.pair_hold },
          soundSide: item.soundSide, naturalAudio: item.natural_audio, soundFade,
        } : {})} />
    );
  }
  if (item.file === null) return <AbsoluteFill style={{ backgroundColor: "#111" }} />;
  const src = media(item.file, base);
  if (item.kind === "video") {
    return (
      <ClipShot src={src} naturalAudio={item.natural_audio} frames={frames}
        crop={item.crop} trimBefore={item.trimBefore} playbackRate={item.playbackRate} hold={item.hold}
        speedCurve={item.speedCurve} soundFade={soundFade} />
    );
  }
  return <PhotoShot src={src} motion={item.motion} frames={frames} />;
};

/** Entrada del plano: fundido cruzado o barrido sobre el plano anterior, que sigue debajo (`extend`). */
const Entering: React.FC<{ item: Item; children: React.ReactNode }> = ({ item, children }) => {
  const frame = useCurrentFrame();
  const { width } = useVideoConfig();
  const len = item.transitionFrames;
  if (item.from > 0 && item.transition_in === "crossfade") {
    return <AbsoluteFill style={{ opacity: crossfadeOpacity(frame, len) }}>{children}</AbsoluteFill>;
  }
  if (item.from > 0 && item.transition_in === "whip") {
    const x = whipOffset(frame, len, width);
    const blur = Math.min(40, Math.abs(whipOffset(frame + 1, len, width) - x) / 6);
    return <AbsoluteFill style={{ transform: `translateX(${x}px)`, filter: blur > 0.5 ? `blur(${blur}px)` : undefined }}>{children}</AbsoluteFill>;
  }
  return <>{children}</>;
};

/** Fundido a negro final, a la vez que la música. */
const FadeOut: React.FC<{ len: number }> = ({ len }) => {
  const frame = useCurrentFrame();
  return <AbsoluteFill style={{ backgroundColor: "black", opacity: crossfadeOpacity(frame + 1, len) }} />;
};

/** El final de un plano que se funde a negro con la música (`fadeBlack`, `fx.fadeToBlack`). */
const ToBlack: React.FC<{ len: number }> = ({ len }) => {
  const frame = useCurrentFrame();
  return <AbsoluteFill style={{ backgroundColor: "black", opacity: fadeToBlack(frame, len) }} />;
};

const Dip: React.FC<{ len: number; centered: boolean }> = ({ len, centered }) => {
  const frame = useCurrentFrame();
  const fromCut = centered ? frame - len / 2 : frame;
  return <AbsoluteFill style={{ backgroundColor: "black", opacity: dipOverlay(fromCut, len) }} />;
};

/** Música. El render la recibe ya recortada a su tramo, con el fundido final hecho y bajada bajo el sonido real de los
 * clips solo mientras suena (ffmpeg y `tm.prep.duck_curve`, cada 10 ms: el volumen de Remotion va a saltos de un
 * fotograma). La vista previa recibe la canción entera (`audioTrimBefore`, que puede ser 0, marca ese modo) y hace
 * aquí el recorte y el fundido, con la misma duración que el render: max(`style.music_fade_out_s`, 0,5 s por defecto;
 * `fadeOutFrames`), y una bajada aproximada durante todo el plano (`musicVolume`). El fotograma que recibe `volume`
 * es el del montaje también con `trimBefore` (Remotion lo cuenta desde que suena la música). */
type MusicProps = Pick<MontageProps, "items" | "fps" | "style" | "durationInFrames" | "fadeOutFrames" | "audioTrimBefore"
  | "mediaBase"> & { audio: string };

const Music: React.FC<MusicProps> = ({ audio, items, fps, style, durationInFrames, fadeOutFrames, audioTrimBefore,
  mediaBase }) => {
  const src = media(audio, mediaBase);
  if (audioTrimBefore === undefined) return <Audio src={src} />;
  const seconds = typeof style.music_fade_out_s === "number" ? style.music_fade_out_s : 0.5;
  const fade = Math.max(seconds * fps, fadeOutFrames);
  return (
    <Audio src={src} trimBefore={audioTrimBefore}
      volume={(f) => musicVolume(f, items, fps) * musicFade(f, durationInFrames, fade)} />
  );
};

/** Con otros audios: cada tramo en su sitio, con su volumen (`fx/tracks.ts`). */
const Tracks: React.FC<{ tracks: Track[]; items: Item[]; fps: number; mediaBase?: string }> = ({ tracks, items, fps,
  mediaBase }) => (
  <>
    {tracks.map((t) => (
      <Sequence key={`track-${t.kind}-${t.from}`} from={t.from} durationInFrames={t.durationInFrames}>
        <Audio src={media(t.file, mediaBase)} trimBefore={t.trimBefore}
          volume={(f) => trackVolume(f + t.from, t, tracks, items, fps)} />
      </Sequence>
    ))}
  </>
);

export const Montage: React.FC<MontageProps> = ({ items, audio, titles, fps, pairGap, durationInFrames, fadeOutFrames,
  style, audioTrimBefore, mediaBase, tracks, titleFont, soundFade }) => (
  <AbsoluteFill style={{ backgroundColor: "black" }}>
    {items.map((item) => (
      <Sequence
        key={`${item.uuid}-${item.from}`}
        from={item.from}
        durationInFrames={item.durationInFrames + (item.extend || 0)}
      >
        <Entering item={item}>
          <BeatAccent kind={item.accent}>
            <Shot item={item} gap={pairGap} base={mediaBase} soundFade={soundFade} />
          </BeatAccent>
        </Entering>
      </Sequence>
    ))}
    {[
      ...items
        .filter((item) => item.transition_in === "dip")
        .map((item) => {
          const len = item.transitionFrames;
          const centered = item.from > 0;
          return (
            <Sequence key={`dip-${item.from}`} from={centered ? item.from - len / 2 : 0} durationInFrames={centered ? len : len / 2}>
              <Dip len={len} centered={centered} />
            </Sequence>
          );
        }),
      // en la misma lista que los «dip»: un montaje sin fundidos a negro da el mismo árbol que antes
      ...items
        .filter((item) => (item.fadeBlack ?? 0) > 0)
        .map((item) => (
          <Sequence key={`black-${item.from}`} from={item.from + item.durationInFrames - item.fadeBlack!}
            durationInFrames={item.fadeBlack!}>
            <ToBlack len={item.fadeBlack!} />
          </Sequence>
        )),
    ]}
    {titles.map((t) => (
      <Sequence key={`title-${t.t_in}`} from={Math.round(t.t_in * fps)} durationInFrames={Math.max(1, Math.round((t.t_out - t.t_in) * fps))}>
        <TitleCard text={t.text} sub={t.sub} font={titleFont} />
      </Sequence>
    ))}
    {fadeOutFrames > 0 ? (
      <Sequence from={durationInFrames - fadeOutFrames} durationInFrames={fadeOutFrames}>
        <FadeOut len={fadeOutFrames} />
      </Sequence>
    ) : null}
    {tracks ? <Tracks tracks={tracks} items={items} fps={fps} mediaBase={mediaBase} /> : audio ? <Music audio={audio}
      items={items} fps={fps} style={style} durationInFrames={durationInFrames} fadeOutFrames={fadeOutFrames}
      audioTrimBefore={audioTrimBefore} mediaBase={mediaBase} /> : null}
  </AbsoluteFill>
);
