import { type RefObject, useEffect, useRef, useState } from "react";
import { useStickToBottom } from "use-stick-to-bottom";
import { Clawd } from "./Clawd.tsx";
import { AskCard, Composer, PermCard, Thread } from "./cards.tsx";
import type { Ask, ClawdSays, FeedItem, Perm } from "./store.ts";

const FOCUSABLE = "a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select, [tabindex]:not([tabindex='-1'])";

/**
 * How the panel sits (as the inspectors of Final Cut, Xcode or Linear): `push`, a column beside the page that
 * shrinks it, so the user can tap thumbnails while they talk; `overlay`, over the page on a narrower window; `sheet`,
 * the whole phone screen, modal.
 */
export type PanelMode = "push" | "overlay" | "sheet";

const WIDE = "(min-width: 1200px)";
const PHONE = "(max-width: 760px)";
const modeNow = (): PanelMode =>
  typeof matchMedia === "undefined" ? "overlay" : matchMedia(WIDE).matches ? "push" : matchMedia(PHONE).matches ? "sheet" : "overlay";

export function usePanelMode(): PanelMode {
  const [mode, setMode] = useState(modeNow);
  useEffect(() => {
    if (typeof matchMedia === "undefined") return;
    const queries = [matchMedia(WIDE), matchMedia(PHONE)];
    const change = () => setMode(modeNow());
    for (const q of queries) q.addEventListener("change", change);
    return () => {
      for (const q of queries) q.removeEventListener("change", change);
    };
  }, []);
  return mode;
}

/** The line under «Claude»: what he is doing, or what went wrong (on every screen, not only the steps' cards). */
export type PanelStatus = { text: string; tone: "busy" | "idle" | "dead" | "error"; retry: boolean };

export function panelStatus(says: ClawdSays, busy: boolean, error?: string): PanelStatus {
  if (error) return { text: error, tone: "error", retry: says.retry };
  if (says.state === "off") return { text: says.text, tone: "dead", retry: says.retry };
  return { text: says.text, tone: busy || says.state === "starting" ? "busy" : "idle", retry: false };
}

/**
 * Claude's panel, hanging from his avatar over any step: what he is doing, the conversation, a field to write to him
 * and his terminal. Esc or × close it; over the page (or as the phone's sheet) a press outside closes it too. Focus
 * goes back to the avatar.
 */
export function ClaudePanel({
  id,
  mode,
  says,
  status,
  feed,
  perms,
  asks,
  approvable,
  waiting,
  thinking,
  busy,
  avatar,
  takeFocus,
  onClose,
  onSend,
  onMessage,
  onAnswerAsk,
  onAnswerPerm,
  onStop,
  onWake,
  onTerminal,
}: {
  id: string;
  mode: PanelMode;
  says: ClawdSays;
  status: PanelStatus;
  feed: FeedItem[];
  /** The permission requests and questions the page under the panel doesn't show. */
  perms: Perm[];
  asks: Ask[];
  approvable?: string;
  /** The `ready` that waits for the user (amber), if any. */
  waiting?: string;
  thinking: boolean;
  busy: boolean;
  avatar: RefObject<HTMLButtonElement | null>;
  /** True once, right after the user opened it: the panel takes focus then. */
  takeFocus: () => boolean;
  /** `avatar`: focus goes back to it; `stay`: the user pressed something outside that keeps the focus. */
  onClose: (focus: "avatar" | "stay") => void;
  onSend: (kind: "approve" | "changes", text: string, step?: string) => Promise<unknown>;
  onMessage: (text: string) => Promise<unknown>;
  onAnswerAsk: (ask: Ask, text: string) => Promise<unknown>;
  onAnswerPerm: (request_id: string, behavior: "allow" | "deny") => Promise<unknown>;
  onStop: () => void;
  onWake: () => void;
  onTerminal: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  // opened, it starts at the newest message; a message comes in smoothly
  const stick = useStickToBottom({ initial: "instant", resize: "smooth" });
  // focus goes in when the user opens it, not when it moves (crossing 1200 or 760 px remounts it elsewhere): to the
  // field to write to Claude, as in Claude.ai and ChatGPT
  useEffect(() => {
    if (takeFocus()) (field.current ?? panel.current)?.focus();
  }, [takeFocus]);
  useEffect(() => {
    const back = avatar.current;
    const root = panel.current;
    // the phone's sheet is modal: the page under it is out of reach (and out of the reader's way)
    const app = mode === "sheet" ? document.querySelector<HTMLElement>(".app") : null;
    app?.setAttribute("inert", "");
    const key = (e: KeyboardEvent) => {
      // beside the page, Esc only closes it from inside: the user may be pressing Esc on the page for something else
      if (e.key === "Escape" && (mode !== "push" || root?.contains(document.activeElement))) onClose("avatar");
      if (e.key === "Tab" && mode === "sheet" && root) {
        const all = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
        const first = all[0];
        const last = all.at(-1);
        if (!first || !last) return;
        if (e.shiftKey && (document.activeElement === first || document.activeElement === root)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    const outside = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (mode === "push" || !target || root?.contains(target) || back?.contains(target)) return;
      // a press on something that takes focus keeps it; on anything else focus goes back to the avatar
      onClose(target.closest(FOCUSABLE) ? "stay" : "avatar");
    };
    document.addEventListener("keydown", key);
    document.addEventListener("pointerdown", outside);
    return () => {
      document.removeEventListener("keydown", key);
      document.removeEventListener("pointerdown", outside);
      app?.removeAttribute("inert");
    };
  }, [onClose, avatar, mode]);

  const modal = mode !== "push";
  return (
    <aside
      className={`cpanel ${mode}${mode === "push" ? " glass" : ""}`}
      id={id}
      role={modal ? "dialog" : "complementary"}
      aria-modal={mode === "sheet" ? true : undefined}
      aria-labelledby={`${id}-t`}
      tabIndex={-1}
      ref={panel}
    >
      <header className="cp-head">
        <Clawd pose={says.state === "off" ? "sleep" : "default"} className="clawd" />
        <div className="who">
          <h2 id={`${id}-t`}>Claude</h2>
          <p className={`cp-status ${status.tone}`}>
            <i className={`pulse${status.tone === "busy" ? " busy" : status.tone === "idle" ? "" : " dead"}`} aria-hidden="true" />
            <span title={status.text}>{status.text}</span>
            {status.retry && (
              <button className="textlink" type="button" onClick={onWake}>
                Despertarlo
              </button>
            )}
          </p>
        </div>
        <div className="cp-acts">
          <button className="btn sm" type="button" onClick={onTerminal}>
            Terminal
          </button>
          {busy && (
            <button className="btn sm" type="button" onClick={onStop} title="Interrumpe lo que Claude está haciendo" aria-label="Interrumpe lo que Claude está haciendo">
              Parar
            </button>
          )}
          <button className="x" type="button" onClick={() => onClose("avatar")} aria-label="Cerrar">
            <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
              <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </header>
      {/* what Claude asks right now goes at the end of the conversation, as his latest turn */}
      <Thread feed={feed} approvable={approvable} waiting={waiting} thinking={thinking} onSend={onSend} stick={stick}>
        {perms.map((p) => (
          <li key={p.request_id} className="c asking">
            <PermCard perm={p} onAnswer={(b) => onAnswerPerm(p.request_id, b)} />
          </li>
        ))}
        {asks.map((a) => (
          <li key={a.id} className="c asking">
            <AskCard ask={a} onAnswer={(text) => onAnswerAsk(a, text)} />
          </li>
        ))}
      </Thread>
      <Composer
        focusRef={field}
        onSend={(text) => {
          // what the user writes goes to the bottom, wherever they were reading
          void stick.scrollToBottom();
          return onMessage(text);
        }}
      />
    </aside>
  );
}
