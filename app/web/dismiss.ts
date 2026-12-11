import { type RefObject, useEffect, useRef } from "react";

/** Closes a popover on a press outside it or Escape; `scroll`: also when the page scrolls (one drawn over the page,
 * placed under its button). */
export function useDismiss(box: RefObject<HTMLElement | null>, onClose: () => void, scroll = false) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const away = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) close.current();
    };
    const esc = (e: globalThis.KeyboardEvent) => e.key === "Escape" && close.current();
    const moved = () => close.current();
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    if (scroll) window.addEventListener("scroll", moved, { capture: true });
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
      window.removeEventListener("scroll", moved, { capture: true });
    };
  }, [box, scroll]);
}
