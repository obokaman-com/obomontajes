import { type FormEvent, type PointerEvent, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import * as api from "./api.ts";
import { type MusicView, type Song, carousel, clock, live, songFacts, songsTitle, startSong } from "./steps.ts";
import { BeforeSteps, ReopenButton } from "./Reopen.tsx";
import { OtherAudio } from "./OtherAudio.tsx";
import type { Summary } from "./store.ts";

const PLAY = (
  <svg width="18" height="20" viewBox="0 0 22 24" aria-hidden="true">
    <path d="M3 1.5v21L21 12z" fill="currentColor" />
  </svg>
);
const PAUSE = (
  <svg width="16" height="18" viewBox="0 0 16 18" aria-hidden="true">
    <rect x="1" y="0" width="5" height="18" rx="1" fill="currentColor" />
    <rect x="10" y="0" width="5" height="18" rx="1" fill="currentColor" />
  </svg>
);

/** Not while the user writes: the arrows move the cursor there, the space bar writes. */
const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT");
/** The space bar presses a focused button or link itself. */
const pressable = (t: EventTarget | null) => t instanceof HTMLElement && !!t.closest("button, a, [role='switch']");

/**
 * Música: Claude's songs, one at a time, over a photo of the trip. Only the stretch the montage would use plays. On a
 * step already behind (or a montaje from before it) the user can still look and listen, not choose.
 */
export function Music({
  slug,
  summary,
  cover,
  songAsked,
  onBackground,
  onDone,
}: {
  slug: string;
  summary: Summary;
  /** The montaje's cover: the song's photo when it has none. */
  cover: string | null;
  /** How many songs there were when the user asked for another (app.json): it waits until Claude adds one. */
  songAsked?: number;
  /** The page's Cristal background follows the song on screen (null: the cover). */
  onBackground: (url: string | null) => void;
  onDone: () => void;
}) {
  const [view, setView] = useState<MusicView | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // the song on screen, by id: a new read (a song added, another tab) finds it again wherever it is
  const [cur, setCur] = useState<string | null>(null);
  const last = useRef(0);
  const [asking, setAsking] = useState<string | null>(null);
  const [asked, setAsked] = useState<number | null>(songAsked ?? null);
  const gen = useRef(0);

  useEffect(() => {
    const g = ++gen.current;
    api.getMusic(slug).then(
      (v) => {
        if (g !== gen.current) return;
        setView(v);
        // opens on the chosen song, else the favourite; later reads keep the one on screen, or its place if it went
        setCur((id) => {
          if (id === null) return v.items[startSong(v)]?.id ?? null;
          if (v.items.some((s) => s.id === id)) return id;
          return v.items[Math.min(last.current, v.items.length - 1)]?.id ?? null;
        });
      },
      (e: Error) => g === gen.current && setError(e.message),
    );
  }, [slug, summary]);

  const n = view?.items.length ?? 0;
  const found = view ? view.items.findIndex((s) => s.id === cur) : -1;
  const i = Math.max(0, found);
  last.current = i;
  const song = view?.items[i];
  const image = song?.image ?? null;
  useEffect(() => onBackground(image), [image, onBackground]);
  useEffect(() => () => onBackground(null), [onBackground]);

  const ids = view?.items.map((s) => s.id).join("\n") ?? "";
  const move = useCallback(
    (delta: number) => {
      const list = ids.split("\n");
      setCur(list[carousel(last.current, list.length, delta)] ?? null);
    },
    [ids],
  );
  // ← and →, only while this screen is shown (it is mounted only then) and never inside a text field
  useEffect(() => {
    if (n < 2) return;
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || typing(e.target)) return;
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      move(e.key === "ArrowRight" ? 1 : -1);
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [n, move]);

  const choose = async () => {
    if (!song) return;
    gen.current++;
    setBusy(true);
    setError("");
    try {
      setView(await api.chooseSong(slug, song.id));
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const more = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api.moreSongs(slug, asking?.trim() ?? "");
      setAsking(null);
      setAsked(n);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // a montaje already cut (its shots exist) is not chosen again here, even if tm went back to this step
  // with a storyboard, only reopened: then another song re-fits the shots (tm music choose)
  const open = live(summary.step, "music", false) && (summary.shots === 0 || summary.reopened === "music");
  return (
    <div className="page steps music">
      <header>
        <p className="kicker">Música</p>
        <h1 className="title">{n ? songsTitle(n) : view && open ? "Claude está buscando canciones…" : "Música"}</h1>
      </header>
      {!view ? (
        error ? <p className="error">{error}</p> : <p className="muted">Cargando…</p>
      ) : !song ? (
        !open && <p className="muted">Todavía no hay canciones.</p>
      ) : (
        <>
          <Deck
            song={song}
            n={n}
            i={i}
            picture={image ?? cover}
            favorite={song.id === view.favorite}
            chosen={song.id === view.chosen}
            onMove={move}
          />
          <div className="foot-actions">
            {n > 1 && (
              <>
                <div className="pips" role="group" aria-label="Canciones">
                  {view.items.map((s, k) => (
                    <button
                      key={s.id}
                      type="button"
                      className={[k === i && "on", s.id === view.chosen && "chosen"].filter(Boolean).join(" ") || undefined}
                      aria-label={`${s.title}, ${k + 1} de ${n}${s.id === view.chosen ? ", elegida" : ""}`}
                      aria-current={k === i || undefined}
                      onClick={() => setCur(s.id)}
                    />
                  ))}
                </div>
                <span className="hint keys">Pasa con ← →; espacio para escuchar</span>
              </>
            )}
            {open && (
              <span className="end">
                {asked === n ? (
                  <span className="hint">Se lo he pedido a Claude</span>
                ) : asking === null ? (
                  <button className="btn ghost" type="button" disabled={busy} onClick={() => setAsking("")}>
                    Buscar otra
                  </button>
                ) : (
                  <form className="askmore" onSubmit={more}>
                    <input
                      className="field"
                      value={asking}
                      onChange={(e) => setAsking(e.target.value)}
                      onKeyDown={(e) => e.key === "Escape" && setAsking(null)}
                      placeholder="¿Qué buscas? Algo más tranquilo…"
                      aria-label="¿Qué otra canción buscas?"
                      enterKeyHint="send"
                      maxLength={300}
                      autoFocus
                    />
                    <button className="btn" type="submit" disabled={busy}>
                      Pedírsela
                    </button>
                  </form>
                )}
                <button className="btn primary big" type="button" disabled={busy} onClick={choose}>
                  Elegir esta canción
                </button>
              </span>
            )}
          </div>
          {!open && (
            <div className="approvedrow">
              <ReopenButton step="music" />
              <BeforeSteps>
                <p className="muted">Si quieres otra, díselo a Claude.</p>
              </BeforeSteps>
            </div>
          )}
          {view.chosen && view.audio && (
            <OtherAudio slug={slug} audio={view.audio} open={summary.shots > 0 && !summary.approved?.board}
              onView={(v) => {
                gen.current++;
                setView(v);
              }} />
          )}
        </>
      )}
      {error && view && <p className="error">{error}</p>}
    </div>
  );
}

/** The song on screen: its photo, why Claude chose it, and its stretch to play. One player for every song. */
function Deck({
  song,
  n,
  i,
  picture,
  favorite,
  chosen,
  onMove,
}: {
  song: Song;
  n: number;
  i: number;
  picture: string | null;
  favorite: boolean;
  chosen: boolean;
  onMove: (delta: number) => void;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  // seconds into the stretch
  const [at, setAt] = useState(0);
  // each play (and each stop) gets a number: a start still waiting for the file is dropped once it is not the last
  const turn = useRef(0);
  const live = useRef(false);
  live.current = playing;
  // playing when the user moved to this song: it goes on with this one's stretch
  const resume = useRef(false);
  // a start waiting for the file: the pause of the song before (its event comes late) is not the end of this one
  const starting = useRef(false);
  const [w0, w1] = song.window;
  const span = Math.max(0.001, w1 - w0);

  const stop = useCallback(() => {
    turn.current++;
    starting.current = false;
    audio.current?.pause();
    setPlaying(false);
    setAt(0);
  }, []);

  /** Plays this song's stretch from `from` seconds into it. */
  const start = useCallback(
    (from = 0) => {
      const a = audio.current;
      if (!a || !song.file) return;
      const mine = ++turn.current;
      if (a.getAttribute("src") !== song.file) a.src = song.file;
      starting.current = true;
      const go = () => {
        if (mine !== turn.current) return;
        starting.current = false;
        a.currentTime = w0 + from;
        a.play().catch(() => mine === turn.current && stop());
      };
      if (a.readyState >= 1) go();
      else a.addEventListener("loadedmetadata", go, { once: true });
      setAt(from);
      setPlaying(true);
    },
    [song.file, w0, stop],
  );
  const toggle = useCallback(() => (live.current ? stop() : start()), [start, stop]);

  // another song: silence, then its stretch if one was playing; leaving the screen: silence (the element is taken
  // now: on unmount the ref is already cleared)
  useEffect(() => {
    const a = audio.current;
    if (resume.current) {
      resume.current = false;
      start();
    }
    return () => {
      resume.current = live.current;
      starting.current = false;
      turn.current++;
      a?.pause();
      setPlaying(false);
      setAt(0);
    };
    // only on a change of song: `start` follows it
  }, [song.id]);

  // the space bar plays and pauses, on this screen only, never in a field or on a button (it presses that)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== " " || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || typing(e.target) || pressable(e.target)) return;
      // the page never scrolls; holding the bar down doesn't toggle it again and again
      e.preventDefault();
      if (e.repeat || !song.file) return;
      toggle();
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [toggle, song.file]);

  // the stretch's end, checked every frame while it plays (timeupdate alone comes four times a second)
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      const a = audio.current;
      if (a && !a.paused) {
        if (a.currentTime >= w1) return stop();
        setAt(Math.max(0, Math.min(span, a.currentTime - w0)));
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, w0, w1, span, stop]);

  const seek = (frac: number) => {
    const to = Math.max(0, Math.min(0.999, frac)) * span;
    const a = audio.current;
    if (playing && a && a.readyState >= 1) {
      a.currentTime = w0 + to;
      setAt(to);
    } else start(to);
  };

  // a swipe on the card moves between songs (the phone has no arrows to press comfortably)
  const swipe = useRef<{ x: number; y: number; id: number } | null>(null);
  const down = (e: PointerEvent) => {
    if (n < 2 || e.pointerType === "mouse" || (e.target as HTMLElement).closest("button, .wave")) return;
    swipe.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
  };
  const up = (e: PointerEvent) => {
    const s = swipe.current;
    swipe.current = null;
    if (!s || s.id !== e.pointerId) return;
    const dx = e.clientX - s.x;
    if (Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(e.clientY - s.y)) onMove(dx < 0 ? 1 : -1);
  };

  return (
    <section
      className="deck"
      aria-roledescription="carrusel"
      aria-label="Canciones"
      onPointerDown={down}
      onPointerUp={up}
      onPointerCancel={() => (swipe.current = null)}
    >
      {picture ? <img className="bgimg" src={picture} alt="" /> : <span className="bgimg none" />}
      <span className="badges">
        {chosen && <span className="badge sea">Elegida</span>}
        {favorite && <span className="rec-tag">Mi favorita</span>}
      </span>
      {n > 1 && (
        <>
          <button className="nav l" type="button" aria-label="Canción anterior" onClick={() => onMove(-1)}>
            <svg width="10" height="16" viewBox="0 0 10 16" aria-hidden="true">
              <path d="M8 2 2 8l6 6" stroke="currentColor" strokeWidth="2" fill="none" />
            </svg>
          </button>
          <button className="nav r" type="button" aria-label="Canción siguiente" onClick={() => onMove(1)}>
            <svg width="10" height="16" viewBox="0 0 10 16" aria-hidden="true">
              <path d="m2 2 6 6-6 6" stroke="currentColor" strokeWidth="2" fill="none" />
            </svg>
          </button>
        </>
      )}
      <div className="over" aria-roledescription="canción" aria-label={`${i + 1} de ${n}`} role="group">
        <h2 className="song" aria-live="polite">
          {song.title}
        </h2>
        {song.reason && <p className="reason">«{song.reason}»</p>}
        <div className="play">
          <button
            className="pbtn"
            type="button"
            disabled={!song.file}
            aria-label={playing ? "Pausa" : "Reproducir"}
            title={song.file ? undefined : "No tengo el archivo de esta canción"}
            onClick={toggle}
          >
            {playing ? PAUSE : PLAY}
          </button>
          <Wave env={song.env} at={playing ? at / span : 0} onSeek={song.file ? seek : undefined} />
          <span className="time num">
            {clock(playing ? at : 0)} / {clock(span)}
          </span>
        </div>
        <p className="facts num">{songFacts(song)}</p>
      </div>
      <audio
        ref={audio}
        onTimeUpdate={(e) => e.currentTarget.currentTime >= w1 && stop()}
        onEnded={stop}
        onError={stop}
        // paused from outside (the system, headphones): the button shows it
        onPause={(e) => !starting.current && e.currentTarget.paused && setPlaying(false)}
      />
    </section>
  );
}

const BAR = 3;
const GAP = 2;

/** The stretch's energy as bars, one every 5 px of the width it has; what has played is white. */
function Wave({ env, at, onSeek }: { env: number[]; at: number; onSeek?: (frac: number) => void }) {
  const clip = useId();
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const { w, h } = size;
  const count = Math.floor(w / (BAR + GAP));
  // each bar the loudest of the envelope points it covers
  const bars =
    env.length && count > 0
      ? Array.from({ length: count }, (_, k) => {
          const a = Math.floor((k * env.length) / count);
          const b = Math.max(a + 1, Math.floor(((k + 1) * env.length) / count));
          return Math.max(...env.slice(a, b));
        })
      : [];
  const rects = bars.map((v, k) => {
    const bh = Math.max(BAR, v * h);
    return <rect key={k} x={k * (BAR + GAP)} y={(h - bh) / 2} width={BAR} height={bh} rx={1.5} />;
  });

  return (
    <div
      ref={box}
      className={`wave${onSeek ? " seekable" : ""}`}
      aria-hidden="true"
      onClick={onSeek && ((e) => onSeek((e.clientX - e.currentTarget.getBoundingClientRect().left) / Math.max(1, w)))}
    >
      {w > 0 && h > 0 && (
        <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`}>
          <defs>
            <clipPath id={clip}>
              <rect x="0" y="0" width={at * w} height={h} />
            </clipPath>
          </defs>
          <g fill="rgba(255,255,255,.45)">{rects}</g>
          <g fill="#fff" clipPath={`url(#${clip})`}>
            {rects}
          </g>
        </svg>
      )}
    </div>
  );
}
