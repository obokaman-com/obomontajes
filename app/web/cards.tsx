import { Children, type FormEvent, type KeyboardEvent, type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import type { StickToBottomInstance } from "use-stick-to-bottom";
import { Rich } from "./rich.tsx";
import { type Ask, type FeedItem, type Perm, isStepClosed, mediaUrl, scrollEdges, stepLabel } from "./store.ts";
import { enterKey } from "./steps.ts";

/** Runs an async action once at a time, keeping its error to show. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

/** Claude is at it: three dots that come and go, after the words that say what. */
export const Dots = () => (
  <span className="dots" aria-hidden="true">
    <i />
    <i />
    <i />
  </span>
);

const time = (at: string) => {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
};

/** Enter sends the field's form; Shift+Enter and Alt+Enter break the line (`enterKey`). */
export const enterSends = (e: KeyboardEvent<HTMLTextAreaElement>) => {
  const what = enterKey({ key: e.key, shiftKey: e.shiftKey, altKey: e.altKey, isComposing: e.nativeEvent.isComposing });
  if (!what) return;
  e.preventDefault();
  if (what === "send") return void e.currentTarget.form?.requestSubmit();
  // the browser only breaks the line by itself with ⇧: typed as text, so undo takes it back and React sees it
  const el = e.currentTarget;
  if (!document.execCommand("insertText", false, "\n")) {
    el.setRangeText("\n", el.selectionStart, el.selectionEnd, "end");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }
};

export function AskCard({ ask, onAnswer }: { ask: Ask; onAnswer: (text: string) => Promise<unknown> }) {
  const { busy, error, run } = useAction();
  const [other, setOther] = useState("");
  const pics = ask.options.some((o) => o.image);
  const step = ask.step ? stepLabel(ask.step) : "";
  const submitOther = (e: FormEvent) => {
    e.preventDefault();
    if (other.trim()) void run(() => onAnswer(other.trim()));
  };
  return (
    <article className="card ask" aria-labelledby={`q-${ask.id}`}>
      <p className="kicker">
        <i aria-hidden="true" />
        Claude te pregunta{step && ` · ${step}`}
      </p>
      <h2 className="q" id={`q-${ask.id}`}>
        {ask.question}
      </h2>
      <div className={pics ? "opts pics" : "opts"}>
        {ask.options.map((o, i) => {
          const rec = i === ask.recommended;
          return (
            <button
              key={i}
              type="button"
              className={rec ? "opt rec" : "opt"}
              disabled={busy}
              onClick={() => void run(() => onAnswer(o.label))}
            >
              {o.image && <img src={mediaUrl(o.image)} alt="" loading="lazy" />}
              {rec && <span className="rec-tag">Te lo recomiendo</span>}
              <span className="label">{o.label}</span>
              {o.detail && <span className="detail">{o.detail}</span>}
              {rec && ask.why && <span className="why">{ask.why}</span>}
            </button>
          );
        })}
      </div>
      {ask.why && ask.recommended === undefined && <p className="why">{ask.why}</p>}
      <form className="other" onSubmit={submitOther}>
        <input
          className="field"
          value={other}
          onChange={(e) => setOther(e.target.value)}
          placeholder="Otra cosa…"
          aria-label="Otra cosa"
          disabled={busy}
        />
        <button className="btn" type="submit" disabled={busy || !other.trim()}>
          Enviar
        </button>
      </form>
      {error && <p className="error">No se ha podido enviar: {error}</p>}
    </article>
  );
}

export function PermCard({ perm, onAnswer }: { perm: Perm; onAnswer: (behavior: "allow" | "deny") => Promise<unknown> }) {
  const { busy, error, run } = useAction();
  return (
    <article className="card perm" aria-labelledby={`p-${perm.request_id}`}>
      <p className="kicker">
        <i aria-hidden="true" />
        Permiso{perm.tool_name && ` · ${perm.tool_name}`}
      </p>
      <h2 className="q" id={`p-${perm.request_id}`}>
        Claude quiere {perm.description}
      </h2>
      {perm.input_preview && <pre>{perm.input_preview}</pre>}
      <div className="duo">
        <button className="btn primary" type="button" disabled={busy} onClick={() => void run(() => onAnswer("allow"))}>
          Permitir
        </button>
        <button className="btn" type="button" disabled={busy} onClick={() => void run(() => onAnswer("deny"))}>
          Denegar
        </button>
      </div>
      {error && <p className="error">No se ha podido contestar: {error}</p>}
    </article>
  );
}

function Approval({ onSend }: { onSend: (kind: "approve" | "changes", text: string) => Promise<unknown> }) {
  const { busy, error, run } = useAction();
  const [asking, setAsking] = useState(false);
  const [text, setText] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim()) void run(() => onSend("changes", text.trim()));
  };
  return (
    <>
      {!asking && (
        <div className="duo">
          <button className="btn primary" type="button" disabled={busy} onClick={() => void run(() => onSend("approve", "Aprobado."))}>
            Aprobar
          </button>
          <button className="btn" type="button" disabled={busy} onClick={() => setAsking(true)}>
            Pedir cambios
          </button>
        </div>
      )}
      {asking && (
        <form className="compose" onSubmit={submit}>
          <textarea
            className="field"
            rows={3}
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={enterSends}
            placeholder="¿Qué cambiarías?"
            aria-label="Qué cambiarías"
            disabled={busy}
          />
          <div className="duo">
            <button className="btn ghost" type="button" onClick={() => setAsking(false)} disabled={busy}>
              Cancelar
            </button>
            <button className="btn primary" type="submit" disabled={busy || !text.trim()}>
              Enviar
            </button>
          </div>
        </form>
      )}
      {error && <p className="error">No se ha podido enviar: {error}</p>}
    </>
  );
}

/** The last thing Claude has ready for the user to look at, with «Aprobar» / «Pedir cambios». */
export function ReadyCard({ item, onSend }: { item: FeedItem; onSend: (kind: "approve" | "changes", text: string, step?: string) => Promise<unknown> }) {
  const step = item.step ? stepLabel(item.step) : "";
  return (
    <article className="card ready" aria-labelledby={`r-${item.id}`}>
      <p className="kicker">
        <i aria-hidden="true" />
        Te espera{step && ` · ${step}`}
      </p>
      <p className="q" id={`r-${item.id}`}>
        {item.text}
      </p>
      {item.path && (
        <a className="btn see" href={mediaUrl(item.path)} target="_blank" rel="noopener">
          Ver
        </a>
      )}
      <Approval onSend={(kind, text) => onSend(kind, text, item.step)} />
    </article>
  );
}

/** The user's next words after the ready at `i` were «Aprobado.» (what «Aprobar» sends). */
const approvedAt = (feed: FeedItem[], i: number) => feed.slice(i + 1).find((f) => f.kind === "albert")?.text === "Aprobado.";

export function Thread({
  feed,
  approvable,
  waiting,
  thinking,
  onSend,
  children,
  stick,
}: {
  /** The scroll that follows the newest message (`use-stick-to-bottom`): the panel holds it, so sending scrolls too. */
  stick: StickToBottomInstance;
  /** What Claude is asking right now (permissions, questions): at the end of the thread, as his latest turn. */
  children?: ReactNode;
  feed: FeedItem[];
  approvable?: string;
  /** The ready that waits for the user. */
  waiting?: string;
  thinking?: boolean;
  onSend: (kind: "approve" | "changes", text: string, step?: string) => Promise<unknown>;
}) {
  // the thread scrolls, not the page. It follows what comes in (a new message, or one that grows) while the user is at
  // the bottom, and lets them read when they scroll up, as Claude.ai and ChatGPT do: `use-stick-to-bottom`
  const { scrollRef, contentRef, isAtBottom, scrollToBottom } = stick;
  const box = useRef<HTMLDivElement | null>(null);
  const fade = () => {
    const el = box.current;
    if (!el) return;
    const e = scrollEdges(el);
    el.dataset.fadeTop = String(e.top);
    el.dataset.fadeBottom = String(e.bottom);
  };
  const empty = !feed.length && !thinking && !Children.toArray(children).length;
  useEffect(() => {
    // the panel can change height (window resize, phone rotation) and the content grow, without a scroll event
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(fade);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [empty]);
  if (empty) return <p className="muted empty-thread">Aquí te voy contando lo que hago. Escríbeme cuando quieras.</p>;
  return (
    <div className="thread-wrap">
      <div
        className="thread"
        ref={(el) => {
          box.current = el;
          scrollRef(el);
        }}
        onScroll={fade}
      >
    <ol ref={contentRef}>
      {feed.map((f, i) => {
        if (f.kind === "status" || isStepClosed(f)) {
          const text = f.kind === "status" ? f.text : f.step ? `Paso terminado: ${stepLabel(f.step)}` : "Paso terminado";
          return (
            <li key={f.id} className="t-status">
              {text} · <time dateTime={f.at}>{time(f.at)}</time>
            </li>
          );
        }
        if (f.kind === "albert") {
          return (
            <li key={f.id} className="c mine" title={time(f.at)}>
              <p>{f.text}</p>
            </li>
          );
        }
        if (f.kind === "reply") {
          return (
            <li key={f.id} className="c claude" title={time(f.at)}>
              <Rich text={f.text} />
            </li>
          );
        }
        // a ready: amber while it waits for the user, mint once they approved it, plain once it is past
        const state = f.id === waiting ? "wait" : approvedAt(feed, i) ? "ok" : "past";
        return (
          <li key={f.id} className={`c ready ${state}`}>
            <div className="h">
              {state !== "past" && <i aria-hidden="true" />}
              {state !== "past" && <b>{state === "wait" ? "Te espera" : "Aprobado"}</b>}
              {f.step && <span>{stepLabel(f.step)}</span>}
              <time dateTime={f.at}>{time(f.at)}</time>
            </div>
            <Rich text={f.text} />
            {f.path && (
              <a className="btn" href={mediaUrl(f.path)} target="_blank" rel="noopener">
                Ver
              </a>
            )}
            {f.id === approvable && <Approval onSend={(kind, text) => onSend(kind, text, f.step)} />}
          </li>
        );
      })}
      {children}
      {thinking && (
        <li className="c thinking" role="status">
          <p>
            Claude está pensando
            <Dots />
          </p>
        </li>
      )}
    </ol>
      </div>
      {!isAtBottom && (
        <button className="to-latest" type="button" onClick={() => scrollToBottom()} aria-label="Ir al último mensaje">
          <svg viewBox="0 0 14 14" width="14" height="14" aria-hidden="true">
            <path d="M7 2v9.5M2.8 7.5 7 11.7l4.2-4.2" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      )}
    </div>
  );
}

/** One pill field with the send arrow inside (Messages, Claude.ai); it grows with the text up to a few lines. */
export function Composer({ onSend, focusRef }: { onSend: (text: string) => Promise<unknown>; focusRef?: RefObject<HTMLTextAreaElement | null> }) {
  const { busy, error, run } = useAction();
  const [text, setText] = useState("");
  const own = useRef<HTMLTextAreaElement>(null);
  const field = focusRef ?? own;
  useEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [text]);
  // as in Claude.ai and ChatGPT: the field empties at once and keeps the focus (a disabled field would lose it); if
  // the message doesn't go, it comes back, unless the user has started another
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const sent = text.trim();
    if (!sent || busy) return;
    setText("");
    if (!(await run(() => onSend(sent)))) setText((now) => now || sent);
    field.current?.focus();
  };
  return (
    <form className="compose pill" onSubmit={submit}>
      <div className="pillbox">
        <textarea
          ref={field}
          className="field"
          rows={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={enterSends}
          placeholder="Escribe a Claude…"
          aria-label="Mensaje para Claude"
        />
        <button className="send" type="submit" disabled={busy || !text.trim()} aria-label="Enviar">
          <svg viewBox="0 0 14 14" width="14" height="14" aria-hidden="true">
            <path d="M7 12V2.5M2.8 6.5 7 2.3l4.2 4.2" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
      {error && <p className="error">No se ha podido enviar: {error}</p>}
    </form>
  );
}
