import { type KeyboardEvent, type MouseEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { type Look, clip, neighbour } from "./lightbox.ts";

/**
 * A thumbnail seen large over the page. A native modal `<dialog>` (WAI-ARIA APG's modal dialog: the page behind is
 * inert, so focus stays inside, and Esc closes), walked with ← / → as in Fotos, closed with a click outside the picture.
 * On closing, focus goes back to the thumbnail now shown (`data-look`), else to what opened it.
 */
export function Lightbox({
  items,
  open,
  onShow,
  actions,
  count,
}: {
  items: Look[];
  /** The key shown, null when closed. */
  open: string | null;
  onShow: (key: string | null) => void;
  /** The thumbnail's own action, here too («Quitar», «Usar»…), so the user can decide while they look. */
  actions?: (key: string) => ReactNode;
  /** «3 de 12», said another way («3 de 12 fuera del montaje»); shown even for one. */
  count?: (at: number, total: number) => string;
}) {
  const it = open === null ? undefined : items.find((x) => x.key === open);
  // the list changed under it (another read): nothing to show
  useEffect(() => {
    if (open !== null && !it) onShow(null);
  }, [open, it, onShow]);
  return it ? <Box it={it} items={items} onShow={onShow} actions={actions} count={count} /> : null;
}

function Box({
  it,
  items,
  onShow,
  actions,
  count,
}: {
  it: Look;
  items: Look[];
  onShow: (key: string | null) => void;
  actions?: (key: string) => ReactNode;
  count?: (at: number, total: number) => string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const shown = useRef(it.key);
  shown.current = it.key;
  const title = useId();
  const [broken, setBroken] = useState<string | null>(null);

  useEffect(() => {
    const d = ref.current;
    const opener = document.activeElement as HTMLElement | null;
    d?.showModal();
    return () => {
      const thumb = document.querySelector<HTMLElement>(`[data-look="${CSS.escape(shown.current)}"]`);
      (thumb ?? opener)?.focus();
    };
  }, []);

  const prev = neighbour(items, it.key, -1);
  const next = neighbour(items, it.key, 1);
  const at = items.findIndex((x) => x.key === it.key);
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      // only the big view closes: Claude's panel, floating, listens for Esc on the document too
      e.preventDefault();
      e.stopPropagation();
      onShow(null);
      return;
    }
    if (e.key === "Tab") {
      // the modal leaves the page inert, but Tab would still reach the browser's own bar: it goes round inside (APG)
      const all = [...e.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), video[controls]")];
      const edge = e.shiftKey ? all[0] : all.at(-1);
      if (edge && document.activeElement === edge) {
        e.preventDefault();
        (e.shiftKey ? all.at(-1) : all[0])?.focus();
      }
      return;
    }
    if ((e.target as HTMLElement).tagName === "VIDEO") return; // its own controls seek with the arrows
    if (e.key === "ArrowLeft" && prev) onShow(prev);
    else if (e.key === "ArrowRight" && next) onShow(next);
    else return;
    e.preventDefault();
  };
  // outside the picture and the controls: the dialog's own surface, the stage around the picture
  const outside = (e: MouseEvent) => {
    const t = e.target as HTMLElement;
    if (t === e.currentTarget || t.classList.contains("lb-stage") || t.classList.contains("lb-media")) onShow(null);
  };
  const plays = !!it.video && broken !== it.key;

  return (
    <dialog
      ref={ref}
      className="lightbox"
      aria-modal="true"
      aria-labelledby={title}
      onCancel={(e) => {
        e.preventDefault();
        onShow(null);
      }}
      onKeyDown={keys}
      onClick={outside}
      // a press in here is not «outside» for the floating Claude panel underneath
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="lb-bar">
        <p className="lb-title" id={title}>
          {it.label}
        </p>
        {it.kind === "video" && !!it.duration && (
          <span className="lb-chip num">
            <svg viewBox="0 0 8 8" width="7" height="7" aria-hidden="true">
              <path d="M1 0.5 7.5 4 1 7.5Z" fill="currentColor" />
            </svg>
            <span className="sr">Dura </span>
            {clip(it.duration)}
          </span>
        )}
        {(items.length > 1 || count) && (
          <span className="lb-count num muted">{count ? count(at + 1, items.length) : `${at + 1} de ${items.length}`}</span>
        )}
        <button className="lb-close" type="button" aria-label="Cerrar" onClick={() => onShow(null)} autoFocus>
          <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
            <path d="M2 2 10 10M10 2 2 10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
      </div>
      <div className="lb-stage">
        <button className="lb-nav prev" type="button" aria-label="Anterior" aria-disabled={!prev || undefined} onClick={() => prev && onShow(prev)}>
          <svg viewBox="0 0 10 16" width="10" height="16" aria-hidden="true">
            <path d="M8 2 2 8l6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        <figure className="lb-media" key={it.key}>
          {plays ? (
            <video src={it.video!} poster={it.src ?? undefined} controls playsInline preload="metadata" onError={() => setBroken(it.key)} />
          ) : it.src ? (
            <img src={it.src} alt="" />
          ) : (
            <span className="nothumb" />
          )}
        </figure>
        <button className="lb-nav next" type="button" aria-label="Siguiente" aria-disabled={!next || undefined} onClick={() => next && onShow(next)}>
          <svg viewBox="0 0 10 16" width="10" height="16" aria-hidden="true">
            <path d="M2 2l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
      {(actions || (it.kind === "video" && !plays)) && (
        <div className="lb-foot">
          {it.kind === "video" && !plays && (
            <span className="muted">{it.video ? "No puedo reproducirlo aquí: solo se ve su fotograma." : "Aún no está descargado: aquí solo se ve su fotograma."}</span>
          )}
          {actions?.(it.key)}
        </div>
      )}
    </dialog>
  );
}
