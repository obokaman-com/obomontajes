import { type FormEvent, type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import * as api from "./api.ts";
import { Lightbox } from "./Lightbox.tsx";
import { BeforeSteps, ReopenButton } from "./Reopen.tsx";
import { type Look, lookLabel } from "./lightbox.ts";
import { type MustAsking, type MustItem, type MustsView, capital, live, mustsTitle, stillAsking, whereText } from "./steps.ts";
import type { Summary } from "./store.ts";

/**
 * Imprescindibles: where Claude found each thing the user asked not to miss. «Confirmar» once Claude has looked;
 * «Añadir otro» sends him looking again, «No es este» too (for that one), and «Quitar» takes one out. On a step already
 * behind (or a montaje from before it) it only shows what was decided.
 */
export function Musts({ slug, summary, onDone }: { slug: string; summary: Summary; onDone: () => void }) {
  const [view, setView] = useState<MustsView | null>(null);
  const [look, setLook] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  // one row at a time asks «¿Quitar…?» or for a hint, for the must the user saw there; after it, the focus goes to that
  // row (or the nearest one)
  const [asking, setAsking] = useState<MustAsking | null>(null);
  const [hint, setHint] = useState("");
  const [focus, setFocus] = useState<{ n: number; act: "remove" | "reject" } | null>(null);
  const list = useRef<HTMLUListElement>(null);
  // a read begun before one of the user's changes would answer with the list from before it
  const gen = useRef(0);

  // read again whenever tm rewrites the project: Claude's search, another tab
  useEffect(() => {
    const g = ++gen.current;
    api.getMusts(slug).then(
      (v) => g === gen.current && setView(v),
      (e: Error) => g === gen.current && setError(e.message),
    );
  }, [slug, summary]);

  const change = async (fn: () => Promise<MustsView>) => {
    gen.current++;
    setBusy(true);
    setError("");
    try {
      setView(await fn());
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const confirm = async () => {
    if (await change(() => api.mustsOk(slug))) onDone();
  };
  const add = async (e: FormEvent) => {
    e.preventDefault();
    const text = adding?.trim();
    if (!text || busy) return;
    if (await change(() => api.mustsAdd(slug, text))) setAdding(null);
  };
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Escape") setAdding(null);
  };
  const ask = (n: number, what: "remove" | "reject") => {
    setAsking(view && { n, what, text: view.items[n].text });
    setHint("");
    setError("");
  };
  const cancel = () => {
    if (asking) setFocus({ n: asking.n, act: asking.what });
    setAsking(null);
  };
  const done = (n: number) => {
    setAsking(null);
    setFocus({ n, act: "remove" });
  };
  // refused («La lista ha cambiado…»): the list as tm has it now, which closes a question whose row changed
  const settle = async (ok: boolean, n: number) => {
    if (ok) return done(n);
    const g = ++gen.current;
    const v = await api.getMusts(slug).catch(() => null);
    if (v && g === gen.current) setView(v);
  };
  const remove = async (a: MustAsking) => settle(await change(() => api.mustsRemove(slug, a.n, a.text)), a.n);
  const reject = async (e: FormEvent, a: MustAsking) => {
    e.preventDefault();
    if (busy) return;
    await settle(await change(() => api.mustsReject(slug, a.n, a.text, hint.trim())), a.n);
  };
  // Claude saved another list while a question was open: if its row holds another must now, the question goes
  useEffect(() => {
    if (asking && view && !stillAsking(asking, view.items)) {
      setAsking(null);
      setFocus({ n: asking.n, act: "remove" });
    }
  }, [asking, view]);
  useLayoutEffect(() => {
    if (!focus || asking) return;
    const at = (n: number, act: string) => list.current?.querySelector<HTMLElement>(`[data-must="${n}"] [data-act="${act}"]`);
    // that row's button, else its «Quitar», else the row before (the last one went), else «Añadir otro»
    (at(focus.n, focus.act) ?? at(focus.n, "remove") ?? at(focus.n - 1, "remove") ?? list.current?.querySelector<HTMLElement>(".addbtn"))?.focus();
    setFocus(null);
  }, [focus, asking, view]);

  const open = view ? live(summary.step, "must", view.ok) : false;
  // a step behind, or a montaje from before it: what Claude found is what there is, he is not looking any more
  const shown = view && { ...view, searched: view.searched || !open };
  return (
    <div className="page steps musts">
      <header>
        <p className="kicker">Imprescindibles</p>
        <h1 className="title">{shown ? mustsTitle(shown) : "Imprescindibles"}</h1>
      </header>
      {!view ? (
        error ? <p className="error">{error}</p> : <p className="muted">Cargando…</p>
      ) : (
        <>
          {(view.items.length > 0 || open) && (
            <ul className="rows" ref={list}>
              {view.items.map((m, i) => (
                <MustRow
                  key={`${i}-${m.text}`}
                  n={i}
                  item={m}
                  searched={!!shown?.searched}
                  look={`m${i}`}
                  onLook={setLook}
                  edit={
                    open
                      ? {
                          busy,
                          asking: asking?.n === i && stillAsking(asking, view.items) ? asking.what : null,
                          hint,
                          onHint: setHint,
                          onAsk: (what) => ask(i, what),
                          onCancel: cancel,
                          onRemove: () => asking && remove(asking),
                          onReject: (e) => (asking ? reject(e, asking) : e.preventDefault()),
                        }
                      : null
                  }
                />
              ))}
              {open && (
                // the list's last row, as in Reminders: a new one is written where it will be
                <li className="row addrow">
                  <span className="pic">
                    <span className="nothumb" />
                  </span>
                  {adding === null ? (
                    <button className="addbtn" type="button" disabled={busy} onClick={() => setAdding("")}>
                      Añadir otro
                    </button>
                  ) : (
                    <form onSubmit={add}>
                      <input
                        className="inline"
                        value={adding}
                        onChange={(e) => setAdding(e.target.value)}
                        onKeyDown={keys}
                        onBlur={() => !adding.trim() && !busy && setAdding(null)}
                        placeholder="¿Qué más no puede faltar?"
                        aria-label="¿Qué más no puede faltar?"
                        enterKeyHint="done"
                        readOnly={busy}
                        maxLength={200}
                        autoFocus
                      />
                    </form>
                  )}
                </li>
              )}
            </ul>
          )}
          {error && <p className="error">{error}</p>}
          {open ? (
            <div className="foot-actions">
              <button className="btn primary big" type="button" disabled={busy || !view.searched} onClick={confirm}>
                Confirmar
              </button>
              {!view.searched && <span className="hint">Puedes seguir cuando termine; te aviso.</span>}
            </div>
          ) : (
            <>
              <div className="approvedrow">
                {view.ok && (
                  <p className="selmsg sea" role="status">
                    <i aria-hidden="true" />
                    <span>Imprescindibles confirmados.</span>
                  </p>
                )}
                <ReopenButton step="must" />
              </div>
              <BeforeSteps>
                {view.items.length > 0 && <p className="muted">Si quieres cambiar algo, díselo a Claude.</p>}
              </BeforeSteps>
            </>
          )}
          <Lightbox items={view.items.flatMap((m, i) => mustLook(m, `m${i}`) ?? [])} open={look} onShow={setLook} />
        </>
      )}
    </div>
  );
}

/** A found must as the big view shows it («El quad: Vídeo del jueves 24…»); null without a picture. */
const mustLook = (m: MustItem, key: string): Look | null =>
  m.found && m.thumb
    ? { key, src: m.thumb, kind: m.kind === "video" ? "video" : "photo", duration: m.duration, video: m.original ?? null, label: `${capital(m.text)}: ${lookLabel(m)}` }
    : null;

/** While the step is open: «No es este» and «Quitar», each asking in place. */
type RowEdit = {
  busy: boolean;
  asking: "remove" | "reject" | null;
  hint: string;
  onHint: (hint: string) => void;
  onAsk: (what: "remove" | "reject") => void;
  onCancel: () => void;
  onRemove: () => void;
  onReject: (e: FormEvent) => void;
};

function MustRow({
  n,
  item,
  searched,
  look,
  onLook,
  edit,
}: {
  n: number;
  item: MustItem;
  searched: boolean;
  look: string;
  onLook: (key: string) => void;
  edit: RowEdit | null;
}) {
  // not found: the amber tag says it; underneath, Claude's note if he left one
  const below = item.found ? whereText(item) : searched ? item.note?.trim() || "No lo encuentro en el material" : "Lo estoy buscando…";
  const big = mustLook(item, look);
  const escape = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !edit || edit.busy) return;
    e.stopPropagation();
    edit.onCancel();
  };
  return (
    <li className="row" data-must={n}>
      {big ? (
        <button className="pic" type="button" data-look={look} aria-label={`Ver en grande: ${big.label}`} onClick={() => onLook(look)}>
          <img src={big.src!} alt="" loading="lazy" />
        </button>
      ) : (
        <span className="pic">{item.thumb ? <img src={item.thumb} alt="" loading="lazy" /> : <span className="nothumb" />}</span>
      )}
      <div className="words">
        <b>{capital(item.text)}</b>
        {below && <span className="s">{below}</span>}
        {edit && !edit.asking && (
          <span className="mustacts">
            {item.found && (
              <button type="button" data-act="reject" disabled={edit.busy} aria-label={`«${item.text}» no es este`} onClick={() => edit.onAsk("reject")}>
                No es este
              </button>
            )}
            <button type="button" data-act="remove" disabled={edit.busy} aria-label={`Quitar «${item.text}»`} onClick={() => edit.onAsk("remove")}>
              Quitar
            </button>
          </span>
        )}
        {edit?.asking === "remove" && (
          <div className="confirm" role="group" aria-label={`Quitar «${item.text}»`} onKeyDown={escape}>
            <p>¿Quitar «{item.text}»?</p>
            <div className="acts">
              <button className="btn sm sure" type="button" disabled={edit.busy} onClick={edit.onRemove}>
                {edit.busy ? "Quitando…" : "Quitar"}
              </button>
              <button className="btn ghost sm" type="button" disabled={edit.busy} onClick={edit.onCancel} autoFocus>
                No
              </button>
            </div>
          </div>
        )}
        {edit?.asking === "reject" && (
          <form className="musthint" onSubmit={edit.onReject} onKeyDown={escape} aria-label={`«${item.text}» no es este`}>
            <input
              className="field"
              value={edit.hint}
              onChange={(e) => edit.onHint(e.target.value)}
              placeholder="¿Alguna pista? (opcional)"
              aria-label={`¿Alguna pista para encontrar «${item.text}»? (opcional)`}
              enterKeyHint="search"
              readOnly={edit.busy}
              maxLength={200}
              autoFocus
            />
            <div className="acts">
              <button className="btn primary sm" type="submit" disabled={edit.busy}>
                {edit.busy ? "Enviando…" : "Buscar otra vez"}
              </button>
              <button className="btn ghost sm" type="button" disabled={edit.busy} onClick={edit.onCancel}>
                Cancelar
              </button>
            </div>
          </form>
        )}
      </div>
      {item.found ? <span className="tag sea">Encontrado</span> : searched ? <span className="tag amber">Sin encontrar</span> : null}
    </li>
  );
}
