import { type KeyboardEvent, type ReactNode, createContext, useContext, useEffect, useId, useRef, useState } from "react";
import * as api from "./api.ts";
import { reopenBanner, reopenOffered, reopenSheet } from "./steps.ts";
import type { Summary } from "./store.ts";
import { go as toScreen } from "./nav.ts";

/**
 * «Volver a abrir» a step the user passed, as an editable stepper does (Material Design steppers: «Editable steps allow
 * users to return later to edit a step»). The «a revisar» marks are the brief's, not Material's. The page gives the
 * montaje to every step's screen through this context, so each one only places its button.
 */
export type Reopening = { slug: string; summary: Summary | null; rendering: boolean; onSummary: (s: Summary) => void };
export const ReopenContext = createContext<Reopening | null>(null);

/** A montaje from before these steps can't be reopened from here: what it says instead («díselo a Claude»). */
export function BeforeSteps({ children }: { children: ReactNode }) {
  const ctx = useContext(ReopenContext);
  return ctx && (ctx.summary?.flow ?? 0) < 2 ? children : null;
}

/**
 * The secondary button in the box that shows a step's approval, and its confirm sheet. Nothing when tm doesn't offer
 * it (not reached, a step already open, a render running, a montaje from before these steps).
 */
export function ReopenButton({ step }: { step: string }) {
  const ctx = useContext(ReopenContext);
  const [asking, setAsking] = useState(false);
  if (!ctx || !reopenOffered(ctx.summary, step, ctx.rendering)) return null;
  return (
    <>
      <button className="btn reopen" type="button" onClick={() => setAsking(true)}>
        Volver a abrir
      </button>
      {asking && <ReopenSheet step={step} ctx={ctx} onClose={() => setAsking(false)} />}
    </>
  );
}

/**
 * «¿Volver a abrir Material?»: what the user will be able to change and, a row each, what happens to the later steps
 * with work. A native modal `<dialog>` (WAI-ARIA APG's modal dialog: the page behind is inert, focus goes round inside,
 * Esc and a click on the scrim cancel); focus starts on «Cancelar», the safe choice, and goes back to the button (or,
 * once the step is open, to the banner's «Listo»).
 */
function ReopenSheet({ step, ctx, onClose }: { step: string; ctx: Reopening; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const title = useId();
  const line = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // what it said when it opened: the summary changes as soon as the step is open, and the sheet goes then
  const [sheet] = useState(() => reopenSheet(ctx.summary, step));
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    ref.current?.showModal();
    // cancelled, back to the button; reopened, the button is gone with the approval: to the banner's «Listo»
    return () => void requestAnimationFrame(() => (opener?.isConnected ? opener : document.querySelector<HTMLElement>(".rbanner .btn"))?.focus());
  }, []);
  const go = async () => {
    setBusy(true);
    setError("");
    try {
      const { summary } = await api.reopen(ctx.slug, step);
      ctx.onSummary(summary);
      onClose();
      toScreen(`#/m/${encodeURIComponent(ctx.slug)}`); // the montaje's own step: the one just reopened
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  const keys = (e: KeyboardEvent<HTMLDialogElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation(); // only the sheet closes: Claude's floating panel listens for Esc too
      if (!busy) onClose();
      return;
    }
    if (e.key === "Tab") {
      const all = [...e.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled)")];
      const edge = e.shiftKey ? all[0] : all.at(-1);
      if (edge && document.activeElement === edge) {
        e.preventDefault();
        (e.shiftKey ? all.at(-1) : all[0])?.focus();
      }
    }
  };
  return (
    <dialog
      ref={ref}
      className="reopen-sheet"
      aria-modal="true"
      aria-labelledby={title}
      aria-describedby={line}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      onKeyDown={keys}
      // the dialog's own surface is the scrim around the sheet
      onClick={(e) => e.target === e.currentTarget && !busy && onClose()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="rs-box">
        <h2 id={title}>{sheet.title}</h2>
        <p id={line}>{sheet.line}</p>
        {sheet.rows.length > 0 && (
          <dl className="rs-rows">
            {sheet.rows.map((r) => (
              <div key={r.step} className="rs-row">
                <dt>{r.label}</dt>
                <dd>
                  {r.text} <span className={`rs-tag ${r.tag}`}>{r.tag === "keep" ? "se mantiene" : "a revisar"}</span>
                </dd>
              </div>
            ))}
          </dl>
        )}
        {error && <p className="error">{error}</p>}
        <div className="rs-foot">
          <button className="btn ghost" type="button" disabled={busy} onClick={onClose}>
            Cancelar
          </button>
          <button className="btn primary" type="button" disabled={busy} onClick={go}>
            {sheet.confirm}
          </button>
        </div>
      </div>
    </dialog>
  );
}

/**
 * The banner at the top of the page while a step is open again: what is open, what waits for it, and «Listo», which
 * approves it through its usual approval and lets Claude go over what is left to review.
 */
export function ReopenBanner({ onListo }: { onListo: () => Promise<void> }) {
  const ctx = useContext(ReopenContext);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const b = reopenBanner(ctx?.summary);
  if (!b) return null;
  const listo = async () => {
    setBusy(true);
    setError("");
    try {
      await onListo();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="rbanner-wrap" aria-label="Paso abierto de nuevo">
      <div className="rbanner">
        <p role="status">
          <b>{b.lead}</b> {b.rest}
        </p>
        <button className="btn primary" type="button" disabled={busy} onClick={listo}>
          Listo
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </section>
  );
}
