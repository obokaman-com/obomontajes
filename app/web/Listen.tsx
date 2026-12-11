import { useEffect, useLayoutEffect, useRef, useState } from "react";
import * as api from "./api.ts";
import { Dots } from "./cards.tsx";
import { Lightbox } from "./Lightbox.tsx";
import { BeforeSteps, ReopenButton } from "./Reopen.tsx";
import { type Look, lookLabel } from "./lightbox.ts";
import {
  type ListenItem,
  type ListenView,
  againLabel,
  failText,
  goLabel,
  lengthText,
  listenStage,
  listenTitle,
  live,
  missing,
  runSlots,
  saidText,
} from "./steps.ts";
import type { ListenNews, Summary } from "./store.ts";

/** A video to listen to as the big view shows it: why Claude chose it, then when and where. */
const listenLook = (it: ListenItem): Look => ({
  key: it.uuid,
  src: it.thumb,
  kind: "video",
  duration: it.duration,
  video: it.original ?? null,
  label: `${it.why}: ${lookLabel({ ...it, kind: "video" })}`,
});

/** The mockup's words over the proposal, said of any trip. */
const LEDE =
  "Solo propongo escuchar donde se ve gente hablando o reaccionando; en los de acción, con viento o mucho ruido no se entiende nada.";

const videoOf = (it: ListenItem) => (typeof it.duration === "number" ? `Vídeo de ${lengthText(it.duration)}` : "Vídeo");

/**
 * Qué escuchar: Claude proposes the videos where what is said matters; the user picks which to hear (here on the Mac),
 * then whose sound stays in the montage. The listening goes on if they leave the screen or reload: the server keeps it.
 */
export function Listen({
  slug,
  summary,
  news,
  claudeLive,
  onDone,
}: {
  slug: string;
  summary: Summary;
  news?: ListenNews;
  /** Claude's session is running: he will read what was said and hint which to keep. */
  claudeLive: boolean;
  onDone: () => void;
}) {
  const [view, setView] = useState<ListenView | null>(null);
  const [error, setError] = useState("");
  const [look, setLook] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // before listening every proposed video is on: these are the ones the user switched off
  const [off, setOff] = useState<Set<string>>(() => new Set());
  // the user chose not to wait for Claude's proposal on this visit
  const [noWait, setNoWait] = useState(false);
  const gen = useRef(0);
  /** «Usar su sonido» taps still waiting for their answer. */
  const inflight = useRef(0);

  // read again when tm rewrites the project (a video heard, Claude's hints) and on each step of a listening
  const load = () => {
    const g = ++gen.current;
    api.getListen(slug).then(
      (v) => g === gen.current && inflight.current === 0 && setView(v),
      (e: Error) => g === gen.current && setError(e.message),
    );
  };
  useEffect(load, [slug, summary, news?.n]);

  const run = async (fn: () => Promise<ListenView | void>, then?: () => void) => {
    gen.current++;
    setBusy(true);
    setError("");
    try {
      const v = await fn();
      if (v) setView(v);
      then?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const hear = (uuids: string[]) => run(() => api.listenGo(slug, uuids).then(() => api.getListen(slug)));

  if (!view) {
    return (
      <div className="page steps listen">
        <header>
          <p className="kicker">Qué escuchar</p>
          <h1 className="title">Qué escuchar</h1>
        </header>
        {error ? <p className="error">{error}</p> : <p className="muted">Cargando…</p>}
      </div>
    );
  }

  const open = live(summary.step, "listen", view.ok);
  const stage = listenStage(view);
  const failed = new Map((view.listening?.failed ?? []).map((f) => [f.uuid, f.reason]));
  const chosen = view.items.filter((it) => !off.has(it.uuid)).map((it) => it.uuid);
  const left = missing(view);
  const slots = runSlots(view, off);
  // heard, and Claude hasn't hinted yet: while the user is there to read it, they wait for Claude's proposal
  const reading = open && stage === "after" && view.items.some((it) => it.heard) && view.items.every((it) => it.hint === null);
  const waitClaude = reading && claudeLive && !noWait;
  const progress = view.listening;

  const sound = (it: ListenItem, use: boolean) => {
    // shown at once; only the last answer is drawn (an earlier one would turn a later tap back), a refusal re-reads
    setView((v) => v && { ...v, items: v.items.map((x) => (x.uuid === it.uuid ? { ...x, use, use_sound: use } : x)) });
    gen.current++;
    inflight.current++;
    setError("");
    api.listenSound(slug, it.uuid, use).then(
      (v) => --inflight.current === 0 && setView(v),
      (e: Error) => {
        inflight.current--;
        setError(e.message);
        load();
      },
    );
  };

  return (
    <div className="page steps listen">
      <header>
        <p className="kicker">Qué escuchar</p>
        <h1 className="title">{listenTitle(view, !open, !open && !view.proposed && summary.shots > 0)}</h1>
      </header>
      {open && stage === "before" && <p className="lede">{LEDE}</p>}
      {open && stage === "waiting" && (
        <div className="listening" role="status">
          <span>Miro qué vídeos tienen voz…</span>
        </div>
      )}
      {stage === "running" && progress && (
        <div className="listening" role="status">
          <span>
            Escuchando <span className="num">{Math.min(progress.done + 1, progress.total)}</span> de <span className="num">{progress.total}</span>…
          </span>
          <span className="bar" aria-hidden="true">
            <i style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} />
          </span>
        </div>
      )}
      {view.items.length > 0 && (
        <ul className="rows">
          {view.items.map((it) => {
            const said = saidText(it.said);
            const reason = failed.get(it.uuid);
            const fail = reason !== undefined && !it.heard ? failText(reason) : null;
            const slot = slots.get(it.uuid);
            return (
              <li key={it.uuid} className={`row${!it.heard && stage === "after" ? " dim" : ""}`}>
                {it.thumb ? (
                  <button className="pic" type="button" data-look={it.uuid} aria-label={`Ver en grande: ${listenLook(it).label}`} onClick={() => setLook(it.uuid)}>
                    <img src={it.thumb} alt="" loading="lazy" />
                  </button>
                ) : (
                  <span className="pic">
                    <span className="nothumb" />
                  </span>
                )}
                <div className="words">
                  <b>{it.why}</b>
                  {it.heard ? (
                    said ? (
                      <Said text={said} />
                    ) : (
                      <span className="s">No he oído que se diga nada</span>
                    )
                  ) : fail ? (
                    <span className={`s${fail.quiet ? "" : " warn"}`} title={reason}>
                      {fail.text}
                    </span>
                  ) : (
                    <span className="s num">{stage === "after" ? "Sin escuchar" : videoOf(it)}</span>
                  )}
                </div>
                {open && stage === "before" && (
                  <Switch
                    on={!off.has(it.uuid)}
                    label={`Escuchar «${it.why}»`}
                    disabled={busy}
                    onChange={(on) =>
                      setOff((s) => {
                        const next = new Set(s);
                        if (on) next.delete(it.uuid);
                        else next.add(it.uuid);
                        return next;
                      })
                    }
                  />
                )}
                {stage === "running" &&
                  (slot === "heard" ? (
                    <span className="tag sea">Escuchado</span>
                  ) : slot === "now" ? (
                    <span className="tag busy">Escuchando…</span>
                  ) : slot === "queued" ? (
                    <span className="tag faint">En cola</span>
                  ) : null)}
                {open && stage === "after" && it.heard && (
                  <label className="tlabel">
                    <span>Usar su sonido</span>
                    <Switch on={it.use} label={`Usar su sonido: ${it.why}`} disabled={busy || waitClaude} onChange={(on) => sound(it, on)} />
                  </label>
                )}
                {!open && it.heard && it.use && <span className="tag sea">Se oye</span>}
              </li>
            );
          })}
        </ul>
      )}
      <Lightbox items={view.items.filter((it) => it.thumb).map(listenLook)} open={look} onShow={setLook} />
      {error && <p className="error">{error}</p>}
      {open && stage !== "waiting" && (
        <div className="foot-actions">
          {stage === "empty" && (
            <button className="btn primary big" type="button" disabled={busy} onClick={() => run(() => api.listenSkip(slug), onDone)}>
              Seguir
            </button>
          )}
          {stage === "before" && (
            <>
              <button className="btn primary big" type="button" disabled={busy || chosen.length === 0} onClick={() => hear(chosen)}>
                {goLabel(chosen.length)}
              </button>
              <span className="hint">Tarda unos segundos por vídeo, aquí en tu Mac</span>
              <button className="btn ghost end" type="button" disabled={busy} onClick={() => run(() => api.listenSkip(slug), onDone)}>
                No escuchar ninguno
              </button>
            </>
          )}
          {stage === "running" && <span className="hint">Puedes salir de esta pantalla: sigo escuchando.</span>}
          {stage === "after" && (
            <>
              <button className="btn primary big" type="button" disabled={busy || waitClaude} onClick={() => run(() => api.listenOk(slug), onDone)}>
                Seguir
              </button>
              {waitClaude ? (
                <>
                  <span className="hint reading">
                    Leo lo que se dice para proponerte cuáles se oyen
                    <Dots />
                  </span>
                  <button className="textlink nowait" type="button" onClick={() => setNoWait(true)}>
                    Seguir sin esperar
                  </button>
                </>
              ) : (
                <span className="hint">Las frases con su sonido se oirán por encima de la música</span>
              )}
              {left.length > 0 && (
                <button
                  className="btn ghost end"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setOff(new Set());
                    hear(left);
                  }}
                >
                  {againLabel(left.length)}
                </button>
              )}
            </>
          )}
        </div>
      )}
      {!open && (
        <>
          <div className="approvedrow">
            <ReopenButton step="listen" />
          </div>
          {view.items.length > 0 && (
            <BeforeSteps>
              <p className="muted">Si quieres cambiar algo, díselo a Claude.</p>
            </BeforeSteps>
          )}
        </>
      )}
    </div>
  );
}

/** What is said: two lines, and the rest on «Ver todo» when it doesn't fit. */
function Said({ text }: { text: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [all, setAll] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setLong(all || el.scrollHeight > el.clientHeight + 1);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, all]);
  return (
    <>
      <span ref={ref} className={`said${all ? " all" : ""}`}>
        {text}
      </span>
      {long && (
        <button className="textlink seeall" type="button" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Ver menos" : "Ver todo"}
        </button>
      )}
    </>
  );
}

/** The mockup's switch, as a switch for assistive technology too. */
function Switch({ on, label, disabled, onChange }: { on: boolean; label: string; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className={`toggle${on ? " on" : ""}`}
      disabled={disabled}
      onClick={() => onChange(!on)}
    />
  );
}
