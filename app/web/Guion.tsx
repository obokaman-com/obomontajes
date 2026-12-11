import { type FormEvent, Fragment, useEffect, useRef, useState } from "react";
import { commentWaiting } from "../server/board.ts";
import * as api from "./api.ts";
import { Dots } from "./cards.tsx";
import { Lightbox } from "./Lightbox.tsx";
import { BeforeSteps, ReopenButton } from "./Reopen.tsx";
import type { Look } from "./lightbox.ts";
import {
  type GuionShot,
  type GuionView,
  capital,
  clock,
  energy,
  guionWaits,
  guionWritten,
  linkLead,
  motifShown,
  songBand,
  stepOpen,
} from "./steps.ts";
import type { FeedItem, Summary } from "./store.ts";

/**
 * Guion: the idea, the story part by part over the song, and the motif that is sown and reaped. «Aprobar el guion»
 * lets Claude go on with the storyboard; «Comentar» sends him back to it. Once approved (or on a montaje from before
 * these steps) it only shows what was decided.
 */
export function Guion({
  slug,
  summary,
  feed,
  claudeLive,
  onApprove,
  onDone,
}: {
  slug: string;
  summary: Summary;
  feed: FeedItem[];
  /** Claude's session is up: a comment sent to him will get an answer. */
  claudeLive: boolean;
  /** `guion/ok`, with the storyboard changes Claude hasn't heard about. */
  onApprove: () => Promise<GuionView>;
  onDone: () => void;
}) {
  const [view, setView] = useState<GuionView | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [look, setLook] = useState<string | null>(null);
  // the part the band points at (a segment hovered or focused): lit up in the spine
  const [hot, setHot] = useState<number | null>(null);
  const partRefs = useRef<(HTMLElement | null)[]>([]);
  const [comment, setComment] = useState<string | null>(null);
  // Claude live but never answering the comment (idle, or his ready lost): the user can approve without him, this visit
  const [noWait, setNoWait] = useState(false);
  // Escape closes the comment field: the focus goes back to «Comentar»
  const commentButton = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (comment === null && refocus.current) {
      refocus.current = false;
      commentButton.current?.focus();
    }
  }, [comment]);
  // a read begun before the user's approval would answer with the script from before it
  const gen = useRef(0);

  // read again whenever tm rewrites the project: Claude's `tm edit`, another tab
  useEffect(() => {
    const g = ++gen.current;
    api.getGuion(slug).then(
      (v) => g === gen.current && setView(v),
      (e: Error) => g === gen.current && setError(e.message),
    );
  }, [slug, summary]);

  const approve = async () => {
    gen.current++;
    setBusy(true);
    setError("");
    try {
      setView(await onApprove());
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const send = async (e: FormEvent) => {
    e.preventDefault();
    const text = comment?.trim();
    if (!text || busy) return;
    setBusy(true);
    setError("");
    try {
      await api.guionComment(slug, text);
      setComment(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!view) {
    return (
      <div className="page steps guion">
        <header>
          <p className="kicker">Guion</p>
          <h1 className="title">Guion</h1>
        </header>
        {error ? <p className="error">{error}</p> : <p className="muted">Cargando…</p>}
      </div>
    );
  }

  const open = stepOpen(summary, "guion", view.approved);
  const written = guionWritten(view);
  // the user's comment is in the feed until Claude's next ready on the script
  const asked = commentWaiting(feed, "guion");
  // approving now would approve the script the user just asked to change; with Claude off, nobody would change it
  const waitChange = guionWaits(asked, claudeLive, noWait);
  const { parts, motif } = view;
  // no timeline yet (no song or no shots) or a part tm couldn't place: no band and no times
  const band = songBand(parts, view.total_s);
  return (
    <div className="page steps guion">
      <header>
        <p className="kicker">Guion</p>
        {written ? (
          <h1 className="title idea">{view.idea?.trim() ? `«${view.idea.trim()}»` : "El guion"}</h1>
        ) : (
          <h1 className="title">
            Estoy escribiendo el guion
            <Dots />
          </h1>
        )}
      </header>
      {parts.length > 0 && (
        <section>
          <h2 className="sec">La historia, parte a parte, sobre la canción</h2>
          {band && (
            <div className="gsong">
              <div className="gband" role="group" aria-label="La canción, parte a parte">
                {band.segments.map((seg) => (
                  <button
                    key={seg.part}
                    className={`gseg e${seg.energy}`}
                    type="button"
                    style={{ left: `calc(2px + (100% - 4px) * ${seg.left / 100})`, width: `calc((100% - 4px) * ${seg.width / 100} - 2px)` }}
                    title={seg.label}
                    aria-label={seg.label}
                    onMouseEnter={() => setHot(seg.part)}
                    // the light stays while the segment has the focus (after a click, or by keyboard)
                    onMouseLeave={(e) => document.activeElement !== e.currentTarget && setHot(null)}
                    onFocus={() => setHot(seg.part)}
                    onBlur={() => setHot(null)}
                    onClick={() => {
                      const el = partRefs.current[seg.part];
                      el?.scrollIntoView({ behavior: smooth(), block: "center" });
                      el?.focus({ preventScroll: true }); // the keyboard and a screen reader go on from the part
                    }}
                  />
                ))}
              </div>
              <p className="gscale">
                0:00 … {clock(band.total)} · {parts.length} {parts.length === 1 ? "parte" : "partes"}
              </p>
            </div>
          )}
          <div className={`gspine${band ? "" : " untimed"}`}>
            {parts.map((p, i) => {
              // a part tm couldn't place (no shot opens it) keeps its dot, with no time
              const role = [p.music?.trim(), band && p.seconds != null ? clock(p.seconds) : ""].filter(Boolean).join(" · ");
              const link = i < parts.length - 1 ? linkLead(p.link) : null;
              return (
                <Fragment key={i}>
                  <article
                    ref={(el) => {
                      partRefs.current[i] = el;
                    }}
                    className={`gpart e${energy(p.music)}${hot === i ? " hot" : ""}`}
                    tabIndex={-1}
                    onFocus={() => setHot(i)}
                    onBlur={() => setHot(null)}
                  >
                    {band && p.start != null && <span className="gtime">{clock(p.start)}</span>}
                    <span className="gdot" aria-hidden="true" />
                    <Pic src={p.thumb} look={`p${i}`} label={partLabel(p.title, i)} onLook={setLook} />
                    <div className="gwords">
                      <h3>{p.title?.trim() || `Parte ${i + 1}`}</h3>
                      {role && <p className="grole">{role}</p>}
                      {p.what?.trim() && <p className="gwhat">{p.what.trim()}</p>}
                    </div>
                  </article>
                  {/* what joins it to the next part, its connective apart */}
                  {link && (
                    <p className="glink">
                      <b>{link[0]}</b>
                      {link[1]}
                    </p>
                  )}
                </Fragment>
              );
            })}
          </div>
        </section>
      )}
      {motif && motifShown(motif) && (
        <section>
          <h2 className="sec">Lo que se siembra y se recoge</h2>
          {motif.text?.trim() && <p className="lede">{capital(motif.text.trim())}</p>}
          {(motif.from || motif.to) && (
            <div className={`motif${motif.from && motif.to ? "" : " one"}`}>
              {motif.from && <Shot shot={motif.from} look="from" onLook={setLook} />}
              {motif.from && motif.to && (
                <span className="arc" aria-hidden="true">
                  →
                </span>
              )}
              {motif.to && <Shot shot={motif.to} look="to" onLook={setLook} />}
            </div>
          )}
        </section>
      )}
      <Lightbox items={guionLooks(view)} open={look} onShow={setLook} />
      {error && <p className="error">{error}</p>}
      {open && written ? (
        <div className="foot-actions">
          <button className="btn primary big" type="button" disabled={busy || waitChange} onClick={approve}>
            Aprobar el guion
          </button>
          {asked ? (
            <>
              <span className="hint" role="status">
                Se lo he pedido a Claude
              </span>
              {waitChange && (
                <>
                  <span className="hint">Cuando Claude lo cambie, lo apruebas</span>
                  <button className="textlink nowait" type="button" onClick={() => setNoWait(true)}>
                    Aprobar sin esperar
                  </button>
                </>
              )}
            </>
          ) : comment === null ? (
            <button ref={commentButton} className="btn ghost" type="button" disabled={busy} onClick={() => setComment("")}>
              Comentar
            </button>
          ) : (
            <form className="askmore" onSubmit={send}>
              <input
                className="field"
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Escape") return;
                  refocus.current = true;
                  setComment(null);
                }}
                placeholder="¿Qué cambiarías?"
                aria-label="¿Qué cambiarías?"
                enterKeyHint="send"
                maxLength={600}
                autoFocus
              />
              <button className="btn" type="submit" disabled={busy || !comment.trim()}>
                Enviar
              </button>
            </form>
          )}
        </div>
      ) : (
        !open && (
          <>
            <div className="approvedrow">
              {view.approved && (
                <p className="selmsg sea" role="status">
                  <i aria-hidden="true" />
                  <span>Guion aprobado.</span>
                </p>
              )}
              <ReopenButton step="guion" />
            </div>
            <BeforeSteps>{written && <p className="muted">Si quieres cambiar algo, díselo a Claude.</p>}</BeforeSteps>
          </>
        )
      )}
    </div>
  );
}

const partLabel = (title: string | null, i: number) => `Parte ${i + 1}${title?.trim() ? `: ${title.trim()}` : ""}`;
const shotLabel = (shot: GuionShot, look: "from" | "to") =>
  `${look === "from" ? "Lo que se siembra" : "Lo que se recoge"}${shot.caption?.trim() ? `: ${capital(shot.caption.trim())}` : ""}`;

/** The script's pictures, part by part and then the motif's two shots, as the big view walks them. */
function guionLooks(view: GuionView): Look[] {
  const out: Look[] = view.parts.flatMap((p, i) => (p.thumb ? [{ key: `p${i}`, src: p.thumb, kind: "photo" as const, label: partLabel(p.title, i) }] : []));
  for (const k of ["from", "to"] as const) {
    const s = view.motif?.[k];
    if (s?.thumb) out.push({ key: k, src: s.thumb, kind: "photo", label: shotLabel(s, k) });
  }
  return out;
}

/** A picture of the script: with one, a button that shows it large. */
function Pic({ src, look, label, onLook }: { src: string | null; look: string; label: string; onLook: (key: string) => void }) {
  if (!src) {
    return (
      <span className="gpic">
        <span className="nothumb" />
      </span>
    );
  }
  return (
    <button className="gpic" type="button" data-look={look} aria-label={`Ver en grande: ${label}`} onClick={() => onLook(look)}>
      <img src={src} alt="" loading="lazy" />
    </button>
  );
}

/** One of the motif's shots: its picture and, under it, «Se siembra · plano 2» and what Claude said of it. */
function Shot({ shot, look, onLook }: { shot: GuionShot; look: "from" | "to"; onLook: (key: string) => void }) {
  return (
    <figure>
      <Pic src={shot.thumb} look={look} label={shotLabel(shot, look)} onLook={onLook} />
      <figcaption>
        <span className="gwhere">
          {look === "from" ? "Se siembra" : "Se recoge"}
          {shot.n != null && ` · plano ${shot.n}`}
        </span>
        {shot.caption?.trim() && <span>{capital(shot.caption.trim())}</span>}
      </figcaption>
    </figure>
  );
}

/** A jump to a part glides, unless the system asks for less motion. */
const smooth = (): ScrollBehavior =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
