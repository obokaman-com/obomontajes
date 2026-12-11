// What the screens with a video share: the play and pause icons, the keys that drive it, the drag that scrubs it, the
// rendered video itself with its control bar (Borrador and Final), a render's progress and the reading of a draft or
// a final that a render event can overtake.
import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { type RenderStatus, barShown, clock, newestStatus, playKey, renderProgress, scrubKey, scrubStep, timeAt } from "./steps.ts";
import type { RenderNews, Summary } from "./store.ts";

export const PLAY = (
  <svg width="22" height="24" viewBox="0 0 22 24" aria-hidden="true">
    <path d="M3 1.5v21L21 12z" fill="#fff" />
  </svg>
);
export const PAUSE = (
  <svg width="20" height="22" viewBox="0 0 20 22" aria-hidden="true">
    <rect x="2" y="1" width="5.5" height="20" rx="1.5" fill="#fff" />
    <rect x="12.5" y="1" width="5.5" height="20" rx="1.5" fill="#fff" />
  </svg>
);

const inField = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT");

/**
 * The keys of a screen's video: Space plays and pauses with nothing else focused (a button presses itself, a card
 * picks up); with `seek`, ←/→ go a second back or on (⇧: five) anywhere on the screen but in a field. `scope`: the
 * element whose page the arrows belong to (never Claude's panel beside it).
 */
export function usePlayKeys(toggle: () => void, seek?: (by: number) => void, scope?: RefObject<HTMLElement | null>) {
  const latest = useRef({ toggle, seek });
  latest.current = { toggle, seek };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const inPlayer = e.target instanceof Element && (!!e.target.closest(".screen16") || !!fullElement()?.contains(e.target));
      const on = e.target === document.body ? "page" : inField(e.target) ? "field" : inPlayer ? "player" : "other";
      const what = playKey(e, on);
      if (!what) return;
      if ("toggle" in what) {
        e.preventDefault(); // the page never scrolls; holding the bar down doesn't toggle it again and again
        if (!e.repeat) latest.current.toggle();
        return;
      }
      const { seek } = latest.current;
      const page = scope?.current?.closest(".page");
      if (!seek || (on === "other" && !(page && e.target instanceof Node && page.contains(e.target)))) return;
      e.preventDefault();
      seek(what.by);
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [scope]);
}

/**
 * A surface that scrubs a video: press on it and the video goes there; drag (the pointer is captured, so it may leave
 * the surface) and it follows. The instant comes from where the pointer is across the surface the handlers are on
 * (the same handlers can go on several surfaces of one width, the Borrador's lanes). A press on a button inside it (a
 * comment's pin) is the button's. A finger only scrubs once it moves sideways, or with a tap (`scrubStep`): a press
 * that turns into the page scrolling leaves the video alone, and a drag the browser takes back is undone (to `now()`
 * as it was before it). `onStart`/`onEnd`: around a drag (the video pauses and plays on).
 */
export function useScrub(
  duration: number,
  onSeek: (t: number) => void,
  around: { now?: () => number; onStart?: () => void; onEnd?: () => void } = {},
) {
  const latest = useRef({ duration, onSeek, around });
  latest.current = { duration, onSeek, around };
  const press = useRef<{ id: number; touch: boolean; x0: number; y0: number; started: boolean; from: number | null } | null>(null);
  const [scrubbing, setScrubbing] = useState(false);
  const at = (e: ReactPointerEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return timeAt(e.clientX, r.left, r.width, latest.current.duration);
  };
  const finish = (abandon: boolean) => {
    const p = press.current;
    press.current = null;
    if (!p?.started) return;
    setScrubbing(false);
    if (abandon && p.from !== null) latest.current.onSeek(p.from);
    latest.current.around.onEnd?.();
  };
  const step = (e: ReactPointerEvent<HTMLElement>, type: "down" | "move" | "up" | "cancel") => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    const { onSeek, around } = latest.current;
    switch (scrubStep(p, { type, x: e.clientX, y: e.clientY })) {
      case "start":
        p.started = true;
        p.from = around.now?.() ?? null;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        setScrubbing(true);
        around.onStart?.();
        onSeek(at(e));
        break;
      case "seek":
        onSeek(at(e));
        break;
      case "tap":
        press.current = null;
        onSeek(at(e));
        break;
      case "end":
        finish(false);
        break;
      case "abandon":
        finish(true);
        break;
      case "ignore":
        press.current = null;
        break;
    }
  };
  const handlers = {
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      if (e.button !== 0 || press.current !== null || !(latest.current.duration > 0)) return;
      const button = e.target instanceof Element ? e.target.closest("button") : null;
      if (button && button !== e.currentTarget) return;
      const touch = e.pointerType !== "mouse";
      if (!touch) e.preventDefault(); // no text selection, no image drag
      press.current = { id: e.pointerId, touch, x0: e.clientX, y0: e.clientY, started: false, from: null };
      step(e, "down");
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => step(e, "move"),
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => step(e, "up"),
    onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => step(e, "cancel"),
    onLostPointerCapture: (e: ReactPointerEvent<HTMLElement>) => {
      // only the surface's own capture: a finger's implicit capture on a child (a lane's image) goes when the drag starts
      if (e.target === e.currentTarget && press.current?.id === e.pointerId && press.current.started) finish(false);
    },
  };
  return { scrubbing, handlers };
}

const ICON = { width: 18, height: 18, viewBox: "0 0 18 18", "aria-hidden": true } as const;
export const SMALL_PLAY = (
  <svg {...ICON}>
    <path d="M4 2.5v13L15.5 9z" fill="currentColor" />
  </svg>
);
export const SMALL_PAUSE = (
  <svg {...ICON}>
    <rect x="3.5" y="2.5" width="4" height="13" rx="1" fill="currentColor" />
    <rect x="10.5" y="2.5" width="4" height="13" rx="1" fill="currentColor" />
  </svg>
);
const SOUND = (
  <svg {...ICON}>
    <path d="M2.5 6.5h3l4-3.5v12l-4-3.5h-3z" fill="currentColor" />
    <path d="M12 6a4 4 0 0 1 0 6M14 3.8a7 7 0 0 1 0 10.4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);
const MUTED = (
  <svg {...ICON}>
    <path d="M2.5 6.5h3l4-3.5v12l-4-3.5h-3z" fill="currentColor" />
    <path d="M12 6.5l4 5M16 6.5l-4 5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);
export const FULL = (
  <svg {...ICON}>
    <path d="M2.5 7V2.5H7M11 2.5h4.5V7M15.5 11v4.5H11M7 15.5H2.5V11" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
export const UNFULL = (
  <svg {...ICON}>
    <path d="M7 2.5V7H2.5M15.5 7H11V2.5M11 15.5V11h4.5M2.5 11H7v4.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** How long the bar stays while the video plays and the pointer is still. */
export const IDLE_MS = 2000;

export type FullscreenDoc = Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => void; webkitFullscreenEnabled?: boolean };
export type FullscreenEl = HTMLElement & { webkitRequestFullscreen?: () => void };
type IOSVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void };
export const fullElement = () => document.fullscreenElement ?? (document as FullscreenDoc).webkitFullscreenElement ?? null;

/**
 * A rendered video with the storyboard's big play button and a player's control bar over it: play/pause, a scrub bar
 * (click or drag), its time, the sound and full screen. The bar shows while paused, on the pointer, on keyboard focus
 * and while scrubbing; playing, it goes after the pointer has been still a while. The space bar plays and pauses it,
 * the arrows move it. `onTime` hears the time every frame while it plays, and on every seek. `start`: where a new file
 * (another version) opens.
 */
export function Film({
  src,
  video,
  onTime,
  onLength,
  start = 0,
}: {
  src: string;
  video: RefObject<HTMLVideoElement | null>;
  onTime?: (t: number) => void;
  /** The file's own length, once known (a version from before has no lanes to say it). */
  onLength?: (seconds: number) => void;
  start?: number;
}) {
  const [playing, setPlaying] = useState(false);
  const [t, setT] = useState(0);
  const [length, setLength] = useState(0);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [full, setFull] = useState(false);
  const [idle, setIdle] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const from = useRef(start);
  from.current = start;
  const hear = useRef(onTime);
  hear.current = onTime;
  useEffect(() => {
    if (!playing) return;
    let id = 0;
    const tick = () => {
      const v = video.current;
      if (v) {
        setT(v.currentTime);
        hear.current?.(v.currentTime);
      }
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [playing, video]);

  // the bar: back on any sign of the user, gone once the pointer has been still a while (or has left) while it plays
  const timer = useRef(0);
  const poke = useCallback(() => {
    setIdle(false);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setIdle(true), IDLE_MS);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const toggle = useCallback(() => {
    const v = video.current;
    if (!v) return;
    poke();
    if (!v.paused) return v.pause();
    if (v.ended) v.currentTime = 0;
    v.play().catch(() => setPlaying(false));
  }, [video, poke]);
  /** The video to an instant (the bar and the caller hear it at once, before the seek ends). */
  const goTo = useCallback(
    (to: number) => {
      const v = video.current;
      if (!v || !Number.isFinite(v.duration)) return;
      const at = Math.min(Math.max(0, v.duration - 0.05), Math.max(0, to));
      v.currentTime = at;
      setT(at);
      hear.current?.(at);
    },
    [video],
  );
  const seek = useCallback(
    (by: number) => {
      poke();
      goTo((video.current?.currentTime ?? 0) + by);
    },
    [video, goTo, poke],
  );
  usePlayKeys(toggle, seek, root);

  // a drag on the scrub bar pauses the video and plays it on after, if it was playing
  const resume = useRef(false);
  const scrub = useScrub(length, goTo, {
    now: () => video.current?.currentTime ?? 0,
    onStart: () => {
      const v = video.current;
      resume.current = !!v && !v.paused;
      v?.pause();
    },
    onEnd: () => {
      if (resume.current) void video.current?.play().catch(() => {});
      resume.current = false;
      poke();
    },
  });

  const canFull =
    typeof document !== "undefined" &&
    (document.fullscreenEnabled || !!(document as FullscreenDoc).webkitFullscreenEnabled || !!(video.current as IOSVideo | null)?.webkitEnterFullscreen);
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
    else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
    else (video.current as IOSVideo | null)?.webkitEnterFullscreen?.(); // an iPhone: only the video itself
  };

  const sound = (next: { muted?: boolean; volume?: number }) => {
    const v = video.current;
    if (!v) return;
    if (next.volume !== undefined) {
      v.volume = next.volume;
      v.muted = next.volume === 0;
    }
    if (next.muted !== undefined) {
      v.muted = next.muted;
      if (!next.muted && v.volume === 0) v.volume = 0.5;
    }
  };
  const onScrubKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === " ") {
      e.preventDefault();
      if (!e.repeat) toggle();
      return;
    }
    const to = scrubKey(e, video.current?.currentTime ?? t, length);
    if (to === null) return;
    e.preventDefault(); // the page's own arrows (usePlayKeys) leave it alone
    poke();
    goTo(to);
  };

  const shown = barShown({ playing, idle, scrubbing: scrub.scrubbing });
  const pct = length > 0 ? `${Math.min(100, (t / length) * 100)}%` : "0%";
  const quiet = muted || volume === 0;
  return (
    <div
      ref={root}
      className={`screen16 film${playing ? " playing" : ""}${shown ? "" : " idle"}${full ? " full" : ""}`}
      onPointerMove={poke}
      onPointerDown={poke}
      onPointerLeave={(e) => e.pointerType === "mouse" && playing && !scrub.scrubbing && setIdle(true)} // a finger "leaves" on every lift
      onFocusCapture={poke}
    >
      <video
        ref={video}
        src={src}
        preload="metadata"
        playsInline
        onPlay={() => {
          setPlaying(true);
          poke();
        }}
        onPause={() => setPlaying(false)}
        onEmptied={() => setPlaying(false)}
        onLoadedMetadata={(e) => {
          const v = e.currentTarget;
          if (Number.isFinite(v.duration)) {
            setLength(v.duration);
            onLength?.(v.duration);
          }
          setMuted(v.muted);
          setVolume(v.volume);
          const at = Math.min(from.current, Math.max(0, v.duration - 0.05));
          if (at > 0) v.currentTime = at;
        }}
        onSeeked={(e) => {
          if (!scrub.scrubbing) setT(e.currentTarget.currentTime);
          onTime?.(e.currentTarget.currentTime);
        }}
        onVolumeChange={(e) => {
          setMuted(e.currentTarget.muted);
          setVolume(e.currentTarget.volume);
        }}
      />
      <button className="hit" type="button" aria-label={playing ? "Pausa" : "Reproducir"} onClick={toggle} />
      <span className="big-play">{playing ? PAUSE : PLAY}</span>
      <div className="bar">
        <div
          className={`scrub${scrub.scrubbing ? " on" : ""}`}
          role="slider"
          tabIndex={0}
          aria-label="Posición del vídeo"
          aria-valuemin={0}
          aria-valuemax={Math.round(length * 10) / 10}
          aria-valuenow={Math.round(t * 10) / 10}
          aria-valuetext={`${clock(t)} de ${clock(length)}`}
          onKeyDown={onScrubKey}
          {...scrub.handlers}
        >
          <span className="track">
            <i style={{ width: pct }} />
          </span>
          <span className="knob" style={{ left: pct }} />
        </div>
        <div className="row">
          <button type="button" className="ctl" aria-label={playing ? "Pausa" : "Reproducir"} onClick={toggle}>
            {playing ? SMALL_PAUSE : SMALL_PLAY}
          </button>
          <span className="time num">
            {clock(t)} / {clock(length)}
          </span>
          <span className="grow" />
          <button type="button" className="ctl" aria-label={quiet ? "Activar el sonido" : "Silenciar"} aria-pressed={quiet} onClick={() => sound({ muted: !quiet })}>
            {quiet ? MUTED : SOUND}
          </button>
          <input
            className="volume"
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={quiet ? 0 : volume}
            aria-label="Volumen"
            onChange={(e) => sound({ volume: Number(e.target.value) })}
            style={{ "--v": `${(quiet ? 0 : volume) * 100}%` } as CSSProperties}
          />
          {canFull && (
            <button type="button" className="ctl" aria-label={full ? "Salir de pantalla completa" : "Pantalla completa"} onClick={toggleFull}>
              {full ? UNFULL : FULL}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** A render under way: its frames, or its phase with a bar that only moves. */
export function Progress({ st }: { st: Pick<RenderStatus, "phase" | "frame" | "frames" | "fallback"> }) {
  const p = renderProgress(st);
  return (
    <div className="render" role="status">
      <span className="muted num">{p.text}</span>
      <div className={`bar${p.pct === null ? " busy" : ""}`}>
        <i style={p.pct === null ? undefined : { width: `${p.pct * 100}%` }} />
      </div>
    </div>
  );
}

/**
 * The screen's reading of the draft or the final. A render event newer than it wins (it is what happened since);
 * `base` is the event count when that read began. Re-reads when a render ends: tm writes its version or final before
 * the `done`.
 */
export function useRead<T extends { status: RenderStatus | null }>(slug: string, summary: Summary, news: RenderNews | undefined, get: (slug: string) => Promise<T>) {
  const [view, setView] = useState<T | null>(null);
  const [error, setError] = useState("");
  const gen = useRef(0);
  const base = useRef(0);
  const count = useRef(0);
  count.current = news?.n ?? 0;
  const load = useCallback(() => {
    const g = ++gen.current;
    base.current = count.current;
    get(slug).then(
      (v) => g === gen.current && setView(v),
      (e: Error) => g === gen.current && setError(e.message),
    );
  }, [slug, get]);
  // read again whenever tm rewrites the project (a comment, Claude's reply, a new version)
  useEffect(load, [load, summary]);
  const ended = news && news.state !== "running" ? `${news.state} ${news.started ?? ""}` : "";
  useEffect(() => {
    if (ended) load();
  }, [ended, load]);
  /** An answer from the server is the newest reading: events before it are older. */
  const take = (v: T) => {
    gen.current++;
    base.current = count.current;
    setView(v);
  };
  const status = newestStatus(news, base.current, view?.status ?? null);
  return { view, status, error, take, stop: () => gen.current++ };
}
