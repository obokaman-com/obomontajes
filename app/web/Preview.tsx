// The live preview: the render's own composition in the Remotion Player, fed `tm props --preview` (the originals,
// trimmed in the browser). Loaded only with the storyboard: the Player and Remotion stay out of the main bundle.
import { Player, type PlayerRef } from "@remotion/player";
import { Montage } from "@render/Montage";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MontageProps } from "../../render/src/types.ts";
import * as api from "./api.ts";
import { type Board, playingShot, sameShotIn, timing } from "./board.ts";
import { FULL, type FullscreenDoc, type FullscreenEl, IDLE_MS, PAUSE, PLAY, SMALL_PAUSE, SMALL_PLAY, UNFULL, fullElement, usePlayKeys } from "./Film.tsx";
import { dockBox, dockProgress, ease, flyBox, pictureBox } from "./dock.ts";
import { reducedMotion, scroller } from "./flight.ts";
import { barShown, clock } from "./steps.ts";
import { Strip } from "./Strip.tsx";

/**
 * A seek asked by the page (a card, the strip): a new `id` each time, so the same instant twice seeks twice. `play`:
 * and play from there once the props on their way are in (a window just slid: its shot, with the new window).
 */
export type Seek = { t: number; id: number; play?: boolean };


/**
 * The Player's box: the whole preview in its place, the bar's picture (60 px high on its left, inside its 8 px margin)
 * as a bar, and the video's shape on its way between them (`dock.ts`; the page sets the variables as it scrolls).
 */
const PLAYER_BOX = {
  position: "absolute",
  left: "var(--pl, 0px)",
  top: "var(--pl, 0px)",
  width: "var(--pw, 100%)",
  height: "var(--ph, 100%)",
  borderRadius: "calc(12px * var(--p, 0))",
  overflow: "hidden",
} as const;

/** The time marks for measuring click → new props in the Player: only while developing. */
const MEASURE = import.meta.env.DEV;

/** How often the page hears the time while playing: enough for the clock and the playhead, without redrawing 30×/s. */
const TICKS_PER_SECOND = 5;

export function Preview({
  slug,
  board,
  seek,
  toggle: toggleAsk = 0,
  onTime,
  poster,
  dockIn,
  onJump,
}: {
  slug: string;
  /** The board as saved (never the optimistic one: its preview doesn't exist yet). */
  board: Board;
  seek: Seek;
  /** Play/pause asked by the page (Space on a card a click focused): a new number each time. */
  toggle?: number;
  /** The instant on screen, in seconds, and the Player's frame rate. */
  onTime: (t: number, fps: number) => void;
  /** The playing shot's picture, while the props are on their way. */
  poster?: string | null;
  /** The storyboard: the preview's place in the page. As the page scrolls past it, the preview shrinks into a bar at
   * the top of the pane (`dock.ts`); `onJump` hears the instant the user seeks from that bar, to bring its shot into
   * view. */
  dockIn?: RefObject<HTMLElement | null>;
  onJump?: (t: number) => void;
}) {
  const player = useRef<PlayerRef>(null);
  const root = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  const [shown, setShown] = useState<{ props: MontageProps; board: Board; jump?: number } | null>(null);
  const [error, setError] = useState("");
  const [playing, setPlaying] = useState(false);
  // the montage opens on black (its fade in): the first shot's picture until the user plays or seeks
  const [untouched, setUntouched] = useState(true);
  const latest = useRef(0);
  /** A seek that plays: where, until the next props land. */
  const playAt = useRef<number | null>(null);
  const key = timing(board);

  // a new board: its props, keeping the instant (the newest answer wins when changes come fast)
  useEffect(() => {
    const ask = ++latest.current;
    if (MEASURE) performance.mark("tm:preview-ask");
    api.getPreview(slug).then(
      (props) => {
        if (ask !== latest.current) return;
        if (MEASURE) performance.measure("tm:preview", "tm:preview-ask");
        setError("");
        setShown((prev) => {
          const p = player.current;
          if (!prev || !p) return { props, board };
          // the shot that was playing moved: start it again where it is now
          const was = playingShot(prev.board, p.getCurrentFrame(), prev.props.fps);
          const now = was && sameShotIn(prev.board, was, board);
          const jump = now && Math.abs(now.t_in - was.t_in) > 1e-3 ? now.t_in : undefined;
          return { props, board, ...(jump !== undefined ? { jump } : {}) };
        });
      },
      (e: Error) => ask === latest.current && setError(e.message),
    );
    // `key` stands for the board's timing; `board` itself changes on every event
  }, [slug, key]);

  // the props are in the Player: where to be, and how long since the click that changed them
  useLayoutEffect(() => {
    if (!shown) return;
    if (shown.jump !== undefined) {
      player.current?.seekTo(Math.round(shown.jump * shown.props.fps));
      onTime(shown.jump, shown.props.fps);
    }
    if (playAt.current !== null) {
      player.current?.seekTo(Math.round(playAt.current * shown.props.fps));
      player.current?.play();
      playAt.current = null;
    }
    if (MEASURE && performance.getEntriesByName("tm:click", "mark").length) {
      performance.measure("tm:click→props", "tm:click");
      performance.clearMarks("tm:click");
    }
    // only when new props land
  }, [shown]);

  const fps = shown?.props.fps ?? 30;
  const frames = shown?.props.durationInFrames ?? 1;

  useEffect(() => {
    if (!seek.id || !shown) return;
    player.current?.seekTo(Math.min(frames - 1, Math.max(0, Math.round(seek.t * fps))));
    if (seek.play) playAt.current = seek.t;
    // a seek is asked once, by its id
  }, [seek.id, !!shown]);

  useEffect(() => {
    const p = player.current;
    if (!p) return;
    let tick = -1;
    const frame = ({ detail }: { detail: { frame: number } }) => {
      const k = Math.floor((detail.frame / fps) * TICKS_PER_SECOND);
      if (k === tick) return;
      tick = k;
      onTime(detail.frame / fps, fps);
    };
    const seeked = ({ detail }: { detail: { frame: number } }) => {
      tick = -1;
      setUntouched(false);
      onTime(detail.frame / fps, fps);
    };
    const play = () => {
      setUntouched(false);
      setPlaying(true);
    };
    const pause = () => setPlaying(false);
    p.addEventListener("frameupdate", frame);
    p.addEventListener("seeked", seeked);
    p.addEventListener("play", play);
    p.addEventListener("pause", pause);
    p.addEventListener("ended", pause);
    return () => {
      p.removeEventListener("frameupdate", frame);
      p.removeEventListener("seeked", seeked);
      p.removeEventListener("play", play);
      p.removeEventListener("pause", pause);
      p.removeEventListener("ended", pause);
    };
  }, [shown !== null, fps, onTime]);

  const toggle = () => {
    const p = player.current;
    if (!p) return;
    if (!p.isPlaying() && p.getCurrentFrame() >= frames - 1) p.seekTo(0); // at the end: from the start
    p.toggle();
  };

  // Space plays and pauses, unless something else has the focus (a card picks up with Space)
  usePlayKeys(toggle);
  const toggleRef = useRef(toggle);
  toggleRef.current = toggle;
  useEffect(() => {
    if (toggleAsk) toggleRef.current();
  }, [toggleAsk]);

  // full screen, as in the Borrador's player: the whole preview, its play button included
  const canFull = typeof document !== "undefined" && (document.fullscreenEnabled || !!(document as FullscreenDoc).webkitFullscreenEnabled);
  useEffect(() => {
    const changed = () => setFull(!!root.current && fullElement() === root.current);
    document.addEventListener("fullscreenchange", changed);
    document.addEventListener("webkitfullscreenchange", changed);
    return () => {
      document.removeEventListener("fullscreenchange", changed);
      document.removeEventListener("webkitfullscreenchange", changed);
    };
  }, []);
  const toggleFull = () => {
    const el = root.current as FullscreenEl | null;
    if (!el) return;
    if (fullElement()) {
      if (document.exitFullscreen) void document.exitFullscreen().catch(() => {});
      else (document as FullscreenDoc).webkitExitFullscreen?.();
    } else if (el.requestFullscreen) void el.requestFullscreen().catch(() => {});
    else el.webkitRequestFullscreen?.();
  };

  const posterShown = (!shown || untouched) && !!poster;

  // the bar: back on any sign of the user, gone once the pointer has been still a while while it plays (as Film's)
  const withBar = !!shown;
  const [idle, setIdle] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);
  const timer = useRef(0);
  const poke = useCallback(() => {
    setIdle(false);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setIdle(true), IDLE_MS);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  // On its way to the bar, following the scroll: its box and how far it is go to CSS variables on every scroll (no
  // render); only the three stages do (in its place, on its way, a bar: the bar's own layout from half way).
  const [stage, setStage] = useState<"place" | "flying" | "docked">("place");
  useEffect(() => {
    const slot = dockIn?.current;
    const el = root.current;
    if (!slot || !el) return;
    const pane = scroller(slot);
    let frame = 0;
    const apply = () => {
      frame = 0;
      const pr = pane.getBoundingClientRect();
      const sr = slot.getBoundingClientRect();
      const p = fullElement() ? 0 : dockProgress(sr.top, pr.top);
      const e = reducedMotion() ? (p >= 1 ? 1 : 0) : ease(p); // reduced motion: in its place or a bar, nothing between
      const b = flyBox(sr, dockBox({ left: pr.left, top: pr.top, width: pane.clientWidth }), e);
      el.style.setProperty("--p", String(e));
      el.style.setProperty("--bo", String(Math.abs(1 - 2 * e))); // the bar fades out of one layout and into the other
      const at = [["--dl", b.left], ["--dt", b.top], ["--dw", b.width], ["--dh", b.height]] as const;
      for (const [k, v] of at) el.style.setProperty(k, `${v}px`);
      // in its place none: the player fills its box, also in full screen; the video's own shape in the bar
      const pic = pictureBox(b, e, shown ? shown.props.width / shown.props.height : 16 / 9);
      for (const [k, v] of [["--pl", pic?.left], ["--ph", pic?.height], ["--pw", pic?.width]] as const) {
        if (v === undefined) el.style.removeProperty(k);
        else el.style.setProperty(k, `${v}px`);
      }
      setStage(e <= 0 ? "place" : e < 0.5 ? "flying" : "docked");
    };
    const later = () => {
      if (!frame) frame = requestAnimationFrame(apply);
    };
    apply();
    pane.addEventListener("scroll", later, { passive: true });
    window.addEventListener("resize", later);
    document.addEventListener("fullscreenchange", later);
    return () => {
      cancelAnimationFrame(frame);
      pane.removeEventListener("scroll", later);
      window.removeEventListener("resize", later);
      document.removeEventListener("fullscreenchange", later);
    };
  }, [dockIn, !!shown]);
  const docked = stage === "docked";
  const barOut = withBar && stage === "place" && !barShown({ playing, idle, scrubbing });

  return (
    <div
      ref={root}
      className={`screen16${playing ? " playing" : ""}${withBar ? " pvbar" : ""}${barOut ? " idle" : ""}${stage === "place" ? "" : ` away ${stage}`}`}
      data-frames={frames}
      onPointerMove={withBar ? poke : undefined}
      onPointerDown={withBar ? poke : undefined}
      onPointerLeave={(e) => withBar && e.pointerType === "mouse" && playing && !scrubbing && setIdle(true)}
      onFocusCapture={withBar ? poke : undefined}
    >
      {shown ? (
        <Player
          ref={player}
          component={Montage}
          inputProps={shown.props}
          durationInFrames={Math.max(1, frames)}
          fps={fps}
          compositionWidth={shown.props.width}
          compositionHeight={shown.props.height}
          style={PLAYER_BOX}
          controls={false}
          clickToPlay={false}
          doubleClickToFullscreen={false}
          spaceKeyToPlayOrPause={false}
        />
      ) : null}
      {posterShown && <img src={poster!} alt="" />}
      {shown && (
        <>
          {!posterShown && <span className="live">Vista previa en vivo: así queda, sin renderizar</span>}
          <button className="hit" type="button" aria-label={playing ? "Pausa" : "Reproducir"} onClick={toggle} />
          <span className="big-play">{playing ? PAUSE : PLAY}</span>
          {withBar && (
            <Bar
              player={player}
              board={board}
              fps={fps}
              frames={frames}
              playing={playing}
              full={full}
              onToggle={() => {
                poke();
                toggle();
              }}
              onFull={canFull ? toggleFull : undefined}
              onJump={docked ? onJump : undefined}
              onScrub={(on) => {
                setScrubbing(on);
                poke();
              }}
            />
          )}
        </>
      )}
      {!shown && <p className="wait">{error || "Preparo la vista previa…"}</p>}
    </div>
  );
}

/**
 * The preview's control bar, as the Borrador's player has it, with the montage's own timeline for a scrub bar. Its own
 * component: it hears every frame, and only it redraws with them (not the Player).
 */
function Bar({
  player,
  board,
  fps,
  frames,
  playing,
  full,
  onToggle,
  onFull,
  onScrub,
  onJump,
}: {
  player: RefObject<PlayerRef | null>;
  board: Board;
  fps: number;
  frames: number;
  playing: boolean;
  full: boolean;
  onToggle: () => void;
  onFull?: () => void;
  onScrub: (on: boolean) => void;
  onJump?: (t: number) => void;
}) {
  const [t, setT] = useState(() => (player.current?.getCurrentFrame() ?? 0) / fps);
  useEffect(() => {
    const p = player.current;
    if (!p) return;
    const at = ({ detail }: { detail: { frame: number } }) => setT(detail.frame / fps);
    p.addEventListener("frameupdate", at);
    p.addEventListener("seeked", at);
    return () => {
      p.removeEventListener("frameupdate", at);
      p.removeEventListener("seeked", at);
    };
  }, [player, fps]);
  // docked, a seek to another shot brings its card into view (once per shot: a drag along the timeline doesn't
  // scroll the page on every move)
  const jumped = useRef<number | null>(null);
  const seek = (to: number) => {
    const f = Math.min(frames - 1, Math.max(0, Math.round(to * fps)));
    player.current?.seekTo(f);
    setT(f / fps);
    const n = playingShot(board, f, fps)?.n ?? null;
    if (onJump && n !== jumped.current) onJump(f / fps);
    jumped.current = n;
  };
  const shot = playingShot(board, Math.round(t * fps), fps);
  return (
    <div
      className="bar"
      // a new press: its shot into view even if it is the one sought last time (before the strip's own handler seeks)
      onPointerDownCapture={() => (jumped.current = null)}
      onPointerDown={() => onScrub(true)}
      onPointerUp={() => onScrub(false)}
      onPointerCancel={() => onScrub(false)}
    >
      <Strip board={board} t={t} playing={shot?.n} onSeek={seek} />
      <div className="ctls">
        <button type="button" className="ctl" aria-label={playing ? "Pausa" : "Reproducir"} onClick={onToggle}>
          {playing ? SMALL_PAUSE : SMALL_PLAY}
        </button>
        <span className="time num">
          {clock(t)} / {clock(frames / fps)}
        </span>
        <span className="grow" />
        {onFull && (
          <button type="button" className="ctl" aria-label={full ? "Salir de pantalla completa" : "Pantalla completa"} onClick={onFull}>
            {full ? UNFULL : FULL}
          </button>
        )}
      </div>
    </div>
  );
}
