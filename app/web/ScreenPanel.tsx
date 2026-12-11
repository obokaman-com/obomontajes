import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { type RefObject, useEffect, useRef, useState } from "react";
import * as api from "./api.ts";

// Close to macOS Terminal's "Pro" profile; the cursor is the background colour, so it never shows.
const THEME = {
  background: "#1e1e1e",
  foreground: "#d4d4d4",
  cursor: "#1e1e1e",
  cursorAccent: "#1e1e1e",
  black: "#000000",
  red: "#c91b00",
  green: "#00c200",
  yellow: "#c7c400",
  blue: "#4f6cff",
  magenta: "#c930c7",
  cyan: "#00c5c7",
  white: "#c7c7c7",
  brightBlack: "#686868",
  brightRed: "#ff6e67",
  brightGreen: "#5ffa68",
  brightYellow: "#fffc67",
  brightBlue: "#6871ff",
  brightMagenta: "#ff77ff",
  brightCyan: "#60fdff",
  brightWhite: "#ffffff",
};

/** Read-only view of Claude's terminal, drawn by xterm.js and refreshed while open. Focus goes in on open and back to `returnTo` on close. */
export function ScreenPanel({ slug, onClose, returnTo }: { slug: string; onClose: () => void; returnTo: RefObject<HTMLElement | null> }) {
  const [screen, setScreen] = useState<api.Screen | null | undefined>(undefined);
  const panel = useRef<HTMLElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const drawn = useRef<string | null>(null);
  useEffect(() => api.watchScreen(slug, setScreen), [slug]);
  useEffect(() => {
    const back = returnTo.current;
    panel.current?.focus();
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("keydown", key);
      back?.focus();
    };
  }, [onClose, returnTo]);
  useEffect(() => () => {
    term.current?.dispose();
    term.current = null;
  }, []);
  // Each new screen replaces the old one whole; an unchanged one is not redrawn.
  useEffect(() => {
    if (!screen) {
      term.current?.dispose(); // the panel's terminal element goes away with the "not running" text
      term.current = null;
      drawn.current = null;
      return;
    }
    if (!host.current) return;
    // An older server sends only plain rows: draw those instead of failing.
    const cols = screen.cols || 160;
    const rows = screen.rows_count || 50;
    const ansi = screen.ansi ?? (screen.rows ?? []).join("\r\n");
    let t = term.current;
    if (!t) {
      t = new Terminal({
        cols,
        rows,
        scrollback: 0,
        disableStdin: true,
        cursorBlink: false,
        cursorInactiveStyle: "none",
        fontFamily: 'ui-monospace, "SF Mono", Menlo, monospace',
        fontSize: 11,
        lineHeight: 1.2,
        allowProposedApi: true,
        theme: THEME,
      });
      t.open(host.current);
      // Claude draws on the alternate screen, where xterm turns the wheel into arrow keys and swallows it.
      // This view takes no input, so the wheel goes to the page instead and scrolls the panel.
      host.current.addEventListener("wheel", (e) => e.stopPropagation(), { capture: true });
      t.textarea?.setAttribute("aria-label", "Pantalla de Claude, solo lectura");
      term.current = t;
    } else if (t.cols !== cols || t.rows !== rows) {
      t.resize(cols, rows);
    }
    if (drawn.current === ansi) return;
    drawn.current = ansi;
    t.reset();
    t.write(`\x1b[?25l${ansi}`);
  }, [screen]);
  return (
    <aside className="screen glass" role="dialog" aria-labelledby="screen-title" tabIndex={-1} ref={panel}>
      <header>
        <div>
          <h2 id="screen-title">Pantalla de Claude</h2>
          <p className="muted">Lo que ve Claude en su terminal. Solo para mirar.</p>
        </div>
        <button className="btn" type="button" onClick={onClose}>
          Cerrar
        </button>
      </header>
      {screen === null ? (
        <p className="muted">Claude no está en marcha.</p>
      ) : (
        <>
          {screen === undefined && <p className="muted">Cargando…</p>}
          <div className="term" ref={host} hidden={screen === undefined} />
        </>
      )}
    </aside>
  );
}
