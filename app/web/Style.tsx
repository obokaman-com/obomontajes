import { type Dispatch, type ReactNode, Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import * as api from "./api.ts";
import type { Board, Pending } from "./board.ts";
import type { Seek } from "./Preview.tsx";
import { type StyleView, stepOpen } from "./steps.ts";
import { ReopenButton } from "./Reopen.tsx";
import type { Action, Summary } from "./store.ts";

// the Player and Remotion load only with a screen that plays the montage
const Preview = lazy(() => import("./Preview.tsx").then((m) => ({ default: m.Preview })));

const SOON = "Aún no funciona";
const noTime = () => {};

/** What the mockup shows that the montage can't do yet: there, switched off, saying so. */
const Soon = () => <span className="soon">Pronto</span>;

/**
 * Estilo: the theme (the three tm has), and what will come (look, elements), switched off. The live preview plays the
 * montage with the theme chosen. «Renderizar el borrador» approves it and Claude renders the draft. Once approved (or
 * on a montaje from before these steps) it only shows the theme chosen.
 */
export function Style({
  slug,
  summary,
  board,
  dispatch,
  onPending,
  onDone,
}: {
  slug: string;
  summary: Summary;
  /** The storyboard as the server last sent it. */
  board?: Board;
  dispatch: Dispatch<Action>;
  onPending: (fn: (p: Pending) => Pending) => void;
  onDone: () => void;
}) {
  const [view, setView] = useState<StyleView | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // the theme on its way to tm: marked at once
  const [picking, setPicking] = useState<string | null>(null);
  const gen = useRef(0);

  useEffect(() => {
    const g = ++gen.current;
    api.getStyle(slug).then(
      (v) => g === gen.current && setView(v),
      (e: Error) => g === gen.current && setError(e.message),
    );
  }, [slug, summary]);

  // the preview plays the storyboard: the one the page has, else read once. Not on a montaje from before: its first
  // read can round it to Corto, Normal o Largo, and only the storyboard's own open shows the user what changed
  const hasBoard = !!board;
  const old = (summary.flow ?? 0) < 2;
  const [boardError, setBoardError] = useState("");
  useEffect(() => {
    if (hasBoard || old) return;
    let live = true;
    setBoardError("");
    // approved at Estilo, it is rounded already; should tm say it rounded something, Claude hears it
    api.loadBoard(slug, dispatch, onPending).catch((e: Error) => live && setBoardError(e.message));
    return () => {
      live = false;
    };
  }, [slug, hasBoard, old, dispatch, onPending]);

  const choose = async (name: string) => {
    if (!view || busy || name === view.style) return;
    gen.current++;
    setPicking(name);
    setBusy(true);
    setError("");
    try {
      const c = await api.setStyle(slug, name);
      dispatch({ type: "board", slug, board: c.board });
      setView((v) => v && { ...v, style: name });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPicking(null);
      setBusy(false);
    }
  };
  const approve = async () => {
    gen.current++;
    setBusy(true);
    setError("");
    try {
      setView(await api.styleOk(slug));
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // the first shot, past the fade in: where the title is
  const first = board?.ready ? board.shots[0] : undefined;
  // only once there is a first shot, on purpose: every new board (a new theme) is a new object, and a new seek would
  // move the Player back while the user plays it; Preview keeps the instant across new props by itself
  const seek = useMemo<Seek>(() => ({ t: first ? Math.min(first.t_in + 1.2, (first.t_in + first.t_out) / 2) : 0, id: first ? 1 : 0 }), [!!first]);

  const open = view ? stepOpen(summary, "style", view.approved) : false;
  const chosen = picking ?? view?.style ?? null;
  return (
    <div className="page steps stylescreen">
      <header>
        <p className="kicker">Estilo</p>
        <h1 className="title">Cómo se ve todo junto</h1>
      </header>
      {!view ? (
        error ? <p className="error">{error}</p> : <p className="muted">Cargando…</p>
      ) : (
        <>
          <div className="stylegrid">
            <div className="sopts">
              <section>
                <h2 className="sec">Tema</h2>
                <div className="themes">
                  {view.styles.map((s) => {
                    const on = s.name === chosen;
                    const inner = (
                      <>
                        <b>{s.title}</b>
                        {s.line && <span>{s.line}</span>}
                      </>
                    );
                    return open ? (
                      <button key={s.name} type="button" className={`theme${on ? " on" : ""}`} aria-pressed={on} onClick={() => void choose(s.name)}>
                        {inner}
                      </button>
                    ) : (
                      <div key={s.name} className={`theme${on ? " on" : ""}`}>
                        {inner}
                      </div>
                    );
                  })}
                  <button type="button" className="theme" aria-disabled="true" title={SOON}>
                    <b>Cuaderno de viaje</b>
                    <span>Mapa de ruta entre lugares y fotos con marco</span>
                    <Soon />
                  </button>
                </div>
              </section>
              <section>
                <h2 className="sec">Aspecto</h2>
                <div className="elems">
                  <Elem title="Igualar el color entre planos" line="Móviles distintos y luces distintas: que parezca un mismo vídeo" />
                  <div className="chiprow">
                    <div className="chips" role="group" aria-label="Filtro">
                      {["Natural", "Cálido", "Película", "Blanco y negro"].map((f, i) => (
                        <button key={f} type="button" className={`chip${i === 0 ? " on" : ""}`} aria-pressed={i === 0} aria-disabled="true" title={SOON}>
                          {f}
                        </button>
                      ))}
                    </div>
                    <Soon />
                  </div>
                </div>
              </section>
              <section>
                <h2 className="sec">Elementos</h2>
                <div className="elems">
                  <Elem title="Mapa de ruta" line="Los lugares del viaje, animado al cambiar de parte" />
                  <Elem title="Marcos para fotos verticales" line="En vez de recortarlas, con un marco de papel" />
                  <Elem title="Rótulos de cada parte" line="El nombre de cada parte al empezarla" />
                  <Elem title="Transiciones" line="Las decide el tema; puedes fijarlas">
                    <div className="chips" role="group" aria-label="Transiciones">
                      {["Cortes", "Fundidos", "Barridos"].map((t) => (
                        <button key={t} type="button" className="chip" aria-pressed={false} aria-disabled="true" title={SOON}>
                          {t}
                        </button>
                      ))}
                    </div>
                  </Elem>
                </div>
              </section>
            </div>
            <div className="stylepv">
              <div className="pvwrap">
                {board?.ready ? (
                  <>
                    <Suspense fallback={<div className="screen16" />}>
                      {/* no poster: the Player itself, on the first shot with its title, so a new theme shows at once */}
                      <Preview slug={slug} board={board} seek={seek} onTime={noTime} />
                    </Suspense>
                    <span className="muted">Así se ve el primer plano. Los cambios se ven aquí y en la vista previa del storyboard.</span>
                  </>
                ) : (
                  <div className="screen16">
                    <p className={boardError ? "wait error" : "wait"}>
                      {board
                        ? (board.missing ?? "Aún no hay storyboard.")
                        : old
                          ? "La vista previa está en el storyboard."
                          : boardError
                            ? `No he podido preparar la vista previa: ${boardError}`
                            : "Preparo la vista previa…"}
                    </p>
                  </div>
                )}
              </div>
              {error && <p className="error">{error}</p>}
              {open ? (
                <div className="foot-actions">
                  <button className="btn primary big" type="button" disabled={busy} onClick={approve}>
                    Renderizar el borrador
                  </button>
                  <span className="hint">Unos minutos; mientras tanto puedes cerrar esto</span>
                </div>
              ) : (
                view.approved && (
                  <div className="approvedrow">
                    <p className="selmsg sea" role="status">
                      <i aria-hidden="true" />
                      <span>Estilo aprobado.</span>
                    </p>
                    <ReopenButton step="style" />
                  </div>
                )
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/** A row of the mockup's elements: what it is, and its switch (or its choices), off until it works. */
function Elem({ title, line, children }: { title: string; line: string; children?: ReactNode }) {
  return (
    <div className="elem">
      <div>
        <b>{title}</b>
        <span>{line}</span>
      </div>
      <Soon />
      {children ?? <button type="button" role="switch" aria-checked={false} aria-label={title} aria-disabled="true" title={SOON} className="toggle" />}
    </div>
  );
}
