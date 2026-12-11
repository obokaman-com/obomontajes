import { type FormEvent, type KeyboardEvent, type MouseEvent, useCallback, useRef, useState, useSyncExternalStore } from "react";
import { BeforeSteps, ReopenButton } from "./Reopen.tsx";
import * as api from "./api.ts";
import { labelFits } from "./board.ts";
import { Dots } from "./cards.tsx";
import { Film, Progress, useRead, useScrub } from "./Film.tsx";
import {
  type DraftView,
  anchorFor,
  approveBlock,
  authorOf,
  changesBlock,
  changesPlan,
  commentsLine,
  draftOpen,
  isQuestion,
  isResolved,
  lanePins,
  laneShots,
  laneSong,
  olderTag,
  renderProgress,
  showsRunning,
  replyBy,
  REVIEWING,
  thread,
  timecode,
  toSend,
} from "./steps.ts";
import type { FeedItem, RenderNews, Summary } from "./store.ts";

/**
 * The instant on screen, outside React's state: the video tells it every frame while it plays, and only what shows it
 * (the clock, the playhead, the field's placeholder) draws again, not the whole screen.
 */
type Clock = { get: () => number; set: (t: number) => void; subscribe: (f: () => void) => () => void };
const makeClock = (): Clock => {
  let t = 0;
  const subs = new Set<() => void>();
  return {
    get: () => t,
    set: (now) => {
      if (now === t) return;
      t = now;
      for (const f of subs) f();
    },
    subscribe: (f) => {
      subs.add(f);
      return () => void subs.delete(f);
    },
  };
};
const useNow = (clock: Clock) => useSyncExternalStore(clock.subscribe, clock.get);

/** How long the lanes run: the version on screen's (`sel`, else the last), from its lanes, else from its file. */
const lanesLength = (view: DraftView | null, sel: number | null, length: number) => {
  const v = view?.versions.find((x) => x.version === (sel ?? view.current)) ?? view?.versions.at(-1);
  return v?.lanes?.duration || length;
};

/** Borrador's way to Claude's panel, when it is his move: to see what he is doing, or to wake him. */
function AskClaude({ live, idle, off, onClaude }: { live: boolean; idle: string; off: string; onClaude: () => void }) {
  return (
    <div className="askclaude">
      <p className="muted">{live ? idle : off}</p>
      <button className="btn" type="button" onClick={onClaude}>
        Abrir el panel de Claude
      </button>
    </div>
  );
}

/**
 * Borrador: the version chosen with its lanes (shots, song and comments), the comments on the right and «Aprobar
 * borrador» / «Pedir cambios». Old versions are watched and played; only the current one takes comments. Once
 * approved (or on a montaje from before these steps) it is read-only.
 */
export function Draft({
  slug,
  summary,
  news,
  feed,
  claudeLive,
  onClaude,
  onDone,
}: {
  slug: string;
  summary: Summary;
  /** The draft's render as the last `render` event told it. */
  news?: RenderNews;
  /** The conversation: Claude's `ready` on the draft says he reviewed its last version. */
  feed: FeedItem[];
  /** Claude's session is up (or starting). */
  claudeLive: boolean;
  /** Opens Claude's panel (where he is woken up). */
  onClaude: () => void;
  onDone: () => void;
}) {
  const { view, status, error: readError, take, stop } = useRead(slug, summary, news, api.getDraft);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // the version on screen; null: the current one, whichever it is
  const [sel, setSel] = useState<number | null>(null);
  const [clock] = useState(makeClock);
  const [length, setLength] = useState(0);
  const video = useRef<HTMLVideoElement>(null);
  const [text, setText] = useState("");
  // the instant the comment being written is about: where the video was at its first letter
  const [anchor, setAnchor] = useState<number | null>(null);
  // «Pedir cambios» with no comment to send: what to change, in words
  const [asking, setAsking] = useState<string | null>(null);
  const [lit, setLit] = useState<number | null>(null);

  const now = () => video.current?.currentTime ?? clock.get();
  const seek = useCallback(
    (to: number) => {
      const v = video.current;
      if (v) v.currentTime = Math.max(0, Number.isFinite(v.duration) ? Math.min(to, v.duration - 0.05) : to); // never past the end (it would end and play on from 0)
      clock.set(Math.max(0, to));
    },
    [clock],
  );
  // a drag along the lanes: the video pauses, follows the playhead, and plays on after if it was playing
  const resume = useRef(false);
  const scrub = useScrub(lanesLength(view, sel, length), seek, {
    now: () => video.current?.currentTime ?? clock.get(),
    onStart: () => {
      const v = video.current;
      resume.current = !!v && !v.paused;
      v?.pause();
    },
    onEnd: () => {
      if (resume.current) void video.current?.play().catch(() => {});
      resume.current = false;
    },
  });

  if (!view) {
    return (
      <div className="page draftscreen">
        <header>
          <p className="kicker">Borrador</p>
        </header>
        {readError ? <p className="error">{readError}</p> : <p className="muted">Cargando…</p>}
      </div>
    );
  }

  const open = draftOpen(summary, view);
  const running = status?.state === "running";
  if (!view.versions.length || showsRunning({ open, versions: view.versions.length, running })) {
    const failed = status?.state === "failed";
    return (
      <div className="page draftscreen">
        <header>
          <p className="kicker">Borrador</p>
          {running ? (
            <h1 className="title">
              Claude está renderizando el borrador
              <Dots />
            </h1>
          ) : (
            <h1 className="title">Todavía no hay ningún borrador</h1>
          )}
        </header>
        {status?.state === "running" && <Progress st={status} />}
        {open && failed && (
          <p className="error" title={status?.error ?? undefined}>
            El borrador no se ha podido renderizar. Se lo he dicho a Claude.
          </p>
        )}
        {open && !running && (
          <AskClaude
            live={claudeLive}
            idle={failed ? "Si tarda en volver a renderizarlo, pregúntale en su panel." : "Le toca renderizarlo a Claude. Si no empieza, díselo en su panel."}
            off={failed ? "Claude está parado: despiértalo en su panel para que lo arregle." : "Claude está parado: despiértalo en su panel para que lo renderice."}
            onClaude={onClaude}
          />
        )}
      </div>
    );
  }

  const current = view.current;
  const version = view.versions.find((v) => v.version === (sel ?? current)) ?? view.versions[view.versions.length - 1];
  const chosen = version.version;
  const lanes = version.lanes;
  const duration = lanes?.duration || length;
  // in the order they happen in the video, the ones about the whole of it after, then the user's left on an older one
  const comments = thread(view.comments, chosen, current);
  const pins = lanePins(view.comments, chosen, duration);
  const live = open && chosen === current;
  const block = approveBlock({ ...view, status }, chosen, feed);
  const rendering = status?.state === "running";
  // the next version on its way: what the user asks now would land on the one it replaces (their comments still save)
  const changesOff = open ? changesBlock(status) : null;
  // a failure after the user's last request: the version they asked for won't come by itself
  const failed = status?.state === "failed" && view.waiting;

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  /** The comment being written, at its instant, on the current version. */
  const save = async (): Promise<DraftView> => {
    stop();
    const v = await api.draftComment(slug, current ?? chosen, anchor ?? now(), text.trim());
    take(v);
    setText("");
    setAnchor(null);
    return v;
  };
  const comment = () => act(async () => void (await save()));
  const changes = () =>
    act(async () => {
      const plan = changesPlan(text, view);
      if (plan.includes("ask")) return setAsking("");
      if (plan.includes("save")) await save();
      stop();
      take(await api.draftChanges(slug));
    });
  const askChanges = (e: FormEvent) => {
    e.preventDefault();
    const words = asking?.trim();
    if (!words) return;
    act(async () => {
      stop();
      take(await api.draftChanges(slug, words));
      setAsking(null);
    });
  };
  const approve = () =>
    act(async () => {
      stop();
      take(await api.draftOk(slug));
      onDone();
    });
  // a pin: the video goes there and the focus to its comment
  const onPin = (e: MouseEvent, id: number, at: number) => {
    e.stopPropagation();
    seek(at);
    setLit(id);
    const li = document.getElementById(`dc-${id}`);
    li?.focus({ preventScroll: true });
    li?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };
  const typing = (value: string) => {
    setAnchor(anchorFor(text, value, anchor, now()));
    setText(value);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (text.trim() && !busy) void comment();
    }
    if (e.key === "Escape") typing("");
  };

  return (
    <div className="page draftscreen">
      <div className="review">
        <div className="stage">
          {version.exists ? (
            <Film src={version.path} video={video} onTime={clock.set} onLength={setLength} start={clock.get()} key={version.path} />
          ) : (
            <div className="screen16">
              <p className="wait">El vídeo de esta versión ya no está.</p>
            </div>
          )}
          <div className="transport">
            <Now clock={clock} />
            {duration > 0 && <span className="num muted">/ {timecode(duration)}</span>}
            {view.versions.length > 1 && (
              <div className="seg" role="group" aria-label="Versiones">
                {[...view.versions].reverse().map((v) => (
                  <button
                    key={v.version}
                    type="button"
                    className={v.version === chosen ? "on" : undefined}
                    aria-pressed={v.version === chosen}
                    onClick={() => setSel(v.version === current ? null : v.version)}
                  >
                    v{v.version}
                  </button>
                ))}
              </div>
            )}
          </div>
          {lanes && duration > 0 && (
            <Lanes lanes={lanes} pins={pins} clock={clock} duration={duration} lit={lit} scrub={scrub.handlers} scrubbing={scrub.scrubbing} onPin={onPin} />
          )}
        </div>
        <aside className="comments" aria-label="Comentarios">
          <div className="hd">
            <h1>Borrador v{chosen}</h1>
            <span>{commentsLine(comments)}</span>
          </div>
          <ol className="cthread">
            {comments.map((c) => {
              // one left on an older version: its instant is on that version's video, so it doesn't move this one
              const older = olderTag(c, chosen);
              return (
                <li
                  key={c.id}
                  id={`dc-${c.id}`}
                  tabIndex={-1}
                  className={`dc${isQuestion(c) ? " question" : isResolved(c) ? " done" : ""}${lit === c.id ? " lit" : ""}`}
                >
                  <div className="h">
                    <b>{authorOf(c)}</b>
                    {older ? <span>{older}</span> : c.by === "albert" && !c.sent && <span>sin enviar</span>}
                    {isQuestion(c) && <span>pregunta</span>}
                    {c.t !== null &&
                      (older ? (
                        <span className="tc num">{timecode(c.t, 1)}</span>
                      ) : (
                        <button type="button" className="tc num" onClick={() => seek(c.t!)} aria-label={`Ir a ${timecode(c.t, 1)}`}>
                          {timecode(c.t, 1)}
                        </button>
                      ))}
                  </div>
                  <p>{c.text}</p>
                  {c.reply && (
                    <div className="reply">
                      <small>{replyBy(c)}</small>
                      {c.reply}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
          <div className="compose">
            {live && <CommentField clock={clock} text={text} anchor={anchor} busy={busy} onChange={typing} onKeyDown={onKey} />}
            {open && !live && <p className="muted">Los comentarios van en la última versión, la v{current}.</p>}
            {open && rendering && (
              <p className="hint" role="status">
                Claude está renderizando la versión siguiente: {renderProgress(status).text.toLowerCase()}
              </p>
            )}
            {open && !rendering && failed && (
              <p className="error" title={status?.error ?? undefined}>
                La versión siguiente no se ha podido renderizar. Se lo he dicho a Claude.
              </p>
            )}
            {open && !rendering && !failed && view.waiting && (
              <p className="hint" role="status">
                Se lo he pedido a Claude
              </p>
            )}
            {error && <p className="error">{error}</p>}
            {open && asking !== null && (
              <form className="askmore" onSubmit={askChanges}>
                <input
                  className="field"
                  value={asking}
                  onChange={(e) => setAsking(e.target.value)}
                  onKeyDown={(e) => e.key === "Escape" && setAsking(null)}
                  placeholder="¿Qué cambiarías?"
                  aria-label="¿Qué cambiarías?"
                  enterKeyHint="send"
                  maxLength={600}
                  autoFocus
                />
                <button className="btn" type="submit" disabled={busy || !asking.trim() || !!changesOff} title={changesOff ?? undefined}>
                  Pedir
                </button>
              </form>
            )}
            {open ? (
              <>
                <div className="duo">
                  <button className="btn primary" type="button" disabled={busy || !!block} title={block ?? undefined} onClick={approve}>
                    Aprobar borrador
                  </button>
                  {asking === null && (
                    <button className="btn" type="button" disabled={busy || !!changesOff} title={changesOff ?? undefined} onClick={changes}>
                      Pedir cambios
                    </button>
                  )}
                </div>
                {/* while the next version renders, the line above says so: here, what it means for «Pedir cambios» (and
                    for Aprobar, which waits for the same); the button's title has the whole sentence */}
                {changesOff ? <p className="hint">Espera a que termine para pedir más cambios.</p> : block && <p className="hint">{block}</p>}
                {view.waiting && !rendering && !text.trim() && !toSend(view.comments, current).length && (
                  <p className="hint">«Pedir cambios» le vuelve a mandar tu petición.</p>
                )}
                {view.waiting && !rendering && !claudeLive && (
                  <AskClaude live={false} idle="" off="Claude está parado: despiértalo en su panel." onClaude={onClaude} />
                )}
                {block === REVIEWING && (
                  <AskClaude
                    live={claudeLive}
                    idle="Si tarda en avisarte, pregúntale en su panel."
                    off="Claude está parado: despiértalo en su panel para que lo revise."
                    onClaude={onClaude}
                  />
                )}
              </>
            ) : (
              <div className="approvedrow">
                {view.approved && (
                  <p className="selmsg sea" role="status">
                    <i aria-hidden="true" />
                    <span>Borrador aprobado.</span>
                  </p>
                )}
                <ReopenButton step="draft" />
                {!view.approved && (
                  <BeforeSteps>
                    <p className="muted">Si quieres cambiar algo, díselo a Claude.</p>
                  </BeforeSteps>
                )}
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}

/** The video's clock, «00:11,04»: it alone draws again while the video plays. */
function Now({ clock }: { clock: Clock }) {
  return <span className="tc num">{timecode(useNow(clock))}</span>;
}

/** The comment field, anchored at the instant of its first letter (amber); empty, it offers the instant on screen. */
function CommentField({
  clock,
  text,
  anchor,
  busy,
  onChange,
  onKeyDown,
}: {
  clock: Clock;
  text: string;
  anchor: number | null;
  busy: boolean;
  onChange: (value: string) => void;
  onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => void;
}) {
  const t = useNow(clock);
  return (
    <div className="cfield">
      {anchor !== null && <span className="at num">{timecode(anchor, 1)}</span>}
      <input
        className="field"
        value={text}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder={`Comentar en ${timecode(t, 1)}…`}
        aria-label={`Comentario en ${timecode(anchor ?? t, 1)}`}
        enterKeyHint="send"
        maxLength={600}
        disabled={busy}
      />
    </div>
  );
}

/** The playhead across the lanes. */
function Head({ clock, duration }: { clock: Clock; duration: number }) {
  const t = useNow(clock);
  return (
    <div className="headcol" aria-hidden="true">
      <i className="head" style={{ left: `${Math.min(100, Math.max(0, (t / duration) * 100))}%` }} />
    </div>
  );
}

/**
 * Planos, Canción and Comentarios under the video, with the playhead across them: a press goes to that instant and a
 * drag along any lane takes the video with it (a pin keeps its own click).
 */
function Lanes({
  lanes,
  pins,
  clock,
  duration,
  lit,
  scrub,
  scrubbing,
  onPin,
}: {
  lanes: NonNullable<DraftView["versions"][number]["lanes"]>;
  pins: ReturnType<typeof lanePins>;
  clock: Clock;
  duration: number;
  lit: number | null;
  scrub: ReturnType<typeof useScrub>["handlers"];
  scrubbing: boolean;
  onPin: (e: MouseEvent, id: number, t: number) => void;
}) {
  const song = laneSong(lanes);
  // a stretch's name only where it fits (a phone has room for few)
  const [width, setWidth] = useState(0);
  const ro = useRef<ResizeObserver | null>(null);
  const measure = useCallback((el: HTMLDivElement | null) => {
    ro.current?.disconnect();
    if (!el || typeof ResizeObserver === "undefined") return;
    ro.current = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.current.observe(el);
  }, []);
  return (
    <div className={`lanes${scrubbing ? " scrubbing" : ""}`}>
      <span style={{ gridRow: 1 }}>Planos</span>
      <div className="lane thumbs seek" style={{ gridRow: 1 }} {...scrub} aria-hidden="true">
        {laneShots(lanes).map((s) =>
          s.thumb ? (
            <img key={s.n} src={s.thumb} alt="" loading="lazy" style={{ left: `calc(${s.left}% + 1px)`, width: `calc(${s.width}% - 2px)` }} />
          ) : (
            <i key={s.n} style={{ left: `calc(${s.left}% + 1px)`, width: `calc(${s.width}% - 2px)` }} />
          ),
        )}
      </div>
      <span style={{ gridRow: 2 }}>Canción</span>
      <div ref={measure} className="lane song seek" style={{ gridRow: 2 }} {...scrub} aria-hidden="true">
        {song.map((x, i) => (
          <i key={i} className={x.kind === "high" ? "hit" : undefined} style={{ left: `${x.left}%`, width: `calc(${x.width}% - 2px)` }} />
        ))}
        {song
          .filter((x) => labelFits(x.left, x.left + x.width, 100, width))
          .map((x, i) => (
            <b key={i} style={{ left: `${x.left}%` }}>
              {x.label}
            </b>
          ))}
      </div>
      <span style={{ gridRow: 3 }}>Comentarios</span>
      <div className="lane pins seek" style={{ gridRow: 3 }} {...scrub}>
        {pins.map((p) => (
          <button
            key={p.id}
            type="button"
            className={`pin${p.kind === "done" ? " ok" : p.kind === "note" ? " question" : ""}${lit === p.id ? " lit" : ""}`}
            style={{ left: `${p.left}%` }}
            aria-label={`${p.kind === "note" ? "Pregunta de Claude" : "Comentario"} en ${timecode(p.t, 1)}`}
            onClick={(e) => onPin(e, p.id, p.t)}
          />
        ))}
      </div>
      <Head clock={clock} duration={duration} />
    </div>
  );
}
