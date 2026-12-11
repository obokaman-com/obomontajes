// Moving between screens (the routes live in the hash: #/m/<slug>/<step>).
//
// Salir closes the installed window, and Chrome lets a window close itself only while its history has a single entry
// (measured with an --app window and with a tab: after two `location.hash =`, history.length is 3 and close() does
// nothing; HTML «script-closable», https://html.spec.whatwg.org/multipage/nav-history-apis.html#dom-window-close). So
// in the installed window, which has no Back button, a screen replaces the entry instead of adding one; in a browser
// tab, the usual history, and Back works.

type Loc = { replace(url: string): void; hash: string };
type Clicks = { addEventListener(type: "click", f: (e: MouseEvent) => void, capture: boolean): void };

/** In its own window: Chrome's installed app, Safari's «Añadir al Dock». */
export const installed = (): boolean => matchMedia("(display-mode: standalone)").matches;

/** To another screen: `#/`, `#/m/<slug>`… */
export function go(hash: string, loc: Loc = location, inApp: boolean = installed()): void {
  if (inApp) loc.replace(hash);
  else loc.hash = hash;
}

/** Links to another screen (`<a href="#/…">`) do the same as go() in the installed window. */
export function oneEntry(page: Clicks = document, loc: Loc = location, inApp: () => boolean = installed): void {
  page.addEventListener(
    "click",
    (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || !inApp()) return;
      const href = (e.target as Element | null)?.closest?.("a[href]")?.getAttribute("href");
      if (!href?.startsWith("#")) return;
      e.preventDefault();
      loc.replace(href);
    },
    true,
  );
}
