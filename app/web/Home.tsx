import { type Dispatch, type DragEvent, type FormEvent, type KeyboardEvent, type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Agents } from "./Agents.tsx";
import { enterSends } from "./cards.tsx";
import * as api from "./api.ts";
import { useDismiss } from "./dismiss.ts";
import { EditableName } from "./Name.tsx";
import { Discard } from "./Nuevo.tsx";
import {
  type CollectionCard,
  type Imported,
  type MenuItem,
  type MontajeLine,
  NOT_MONTAJE,
  agents,
  cardMenu,
  collectionCards,
  deleteText,
  exportSaid,
  importMissing,
  importSaid,
  isMontajeFile,
  metaText,
  removalOf,
  rowMenu,
} from "./home.ts";
import { type Action, type ViewState, isDraft, mediaUrl } from "./store.ts";
import { go } from "./nav.ts";

const href = (slug: string) => `#/m/${encodeURIComponent(slug)}`;

function Cover({ path }: { path: string | null }) {
  return path ? <img className="thumb" src={mediaUrl(path)} alt="" loading="lazy" /> : <span className="thumb nocover" />;
}

/**
 * A sheet over Inicio: a native modal `<dialog>` like «¿Volver a abrir…?» (WAI-ARIA APG's modal dialog: the page behind
 * is inert, focus goes round inside, Esc and a click on the scrim cancel). Focus starts on the first control: the text
 * to write, or «Cancelar» before a delete (Apple HIG, «Alerts»: never the destructive one). It goes back where it was.
 * `keep`: something written in it, which a stray click on the scrim doesn't throw away (Esc and «Cancelar» still do).
 */
function Sheet({
  title,
  line,
  busy,
  keep,
  onClose,
  children,
}: {
  title: string;
  line?: ReactNode;
  busy: boolean;
  keep?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const head = useId();
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    ref.current?.showModal();
    return () => void requestAnimationFrame(() => opener?.isConnected && opener.focus());
  }, []);
  const keys = (e: KeyboardEvent<HTMLDialogElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (!busy) onClose();
      return;
    }
    if (e.key === "Tab") {
      const all = [...e.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), textarea:not(:disabled)")];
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
      aria-labelledby={head}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      onKeyDown={keys}
      onClick={(e) => e.target === e.currentTarget && !busy && !keep && onClose()}
    >
      <div className="rs-box">
        <h2 id={head}>{title}</h2>
        {line && <p>{line}</p>}
        {children}
      </div>
    </dialog>
  );
}

/**
 * «Nuevo montaje…» and «Nuevo montaje con este material…»: the user's words in a sheet (Enter sends, Shift+Enter and Alt+Enter break the
 * line); the montaje opens as soon as it is made, and Claude starts looking at once.
 */
function WordsSheet({
  title,
  line,
  placeholder,
  make,
  onClose,
}: {
  title: string;
  line: string;
  placeholder: string;
  make: (text: string) => Promise<{ slug: string }>;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const { slug } = await make(text.trim());
      go(href(slug));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <Sheet title={title} line={line} busy={busy} keep={!!text.trim()} onClose={onClose}>
      <form className="words" onSubmit={send}>
        <textarea
          className="field"
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={enterSends}
          placeholder={placeholder}
          aria-label={title}
          disabled={busy}
        />
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="rs-foot">
          <button className="btn ghost" type="button" disabled={busy} onClick={onClose}>
            Cancelar
          </button>
          <button className="btn primary" type="submit" disabled={busy || !text.trim()}>
            {busy ? "Empezando…" : "Empezar"}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

/**
 * «Borrar…», asked once more in a sheet: what goes and what stays, «Cancelar» first and «Borrar» in red. A finished
 * montaje never reviewed offers Claude's repaso first. A refusal (a render running) stays in the sheet.
 */
function DeleteSheet({
  name,
  bytes,
  also,
  repaso,
  onDelete,
  onRepaso,
  onClose,
}: {
  name: string;
  bytes: number;
  /** What else goes with it (the «Otro montaje» in progress). */
  also: string | null;
  repaso: boolean;
  onDelete: () => Promise<unknown>;
  onRepaso?: () => Promise<unknown>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  const offer = repaso && onRepaso;
  return (
    <Sheet title={`¿Borrar «${name}»?`} line={deleteText(name, bytes)} busy={busy} onClose={onClose}>
      {also && <p className="rs-more">{also}</p>}
      {offer && <p className="rs-more">Antes de borrarlo, ¿quieres que Claude repase lo aprendido?</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="rs-foot">
        <button className="btn ghost" type="button" disabled={busy} onClick={onClose}>
          Cancelar
        </button>
        {offer && (
          <button className="btn" type="button" disabled={busy} onClick={() => act(onRepaso)}>
            Repasar primero
          </button>
        )}
        <button className="btn danger" type="button" disabled={busy} onClick={() => act(onDelete)}>
          {busy ? "Borrando…" : offer ? "Borrar ya" : "Borrar"}
        </button>
      </div>
    </Sheet>
  );
}

const Dots = () => (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
    <circle cx="3.5" cy="8" r="1.4" fill="currentColor" />
    <circle cx="8" cy="8" r="1.4" fill="currentColor" />
    <circle cx="12.5" cy="8" r="1.4" fill="currentColor" />
  </svg>
);

const MENU_WIDTH = 248;

/** The menu of a «…», drawn over the page (the home's glass would hold it otherwise). ↑ ↓ move, Esc closes. */
function Menu({ label, at, items, onPick, onClose }: { label: string; at: DOMRect; items: MenuItem[]; onPick: (id: MenuItem["id"]) => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useDismiss(box, onClose, true);
  useEffect(() => box.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus(), []);
  // placed under its button: a window that changes size would leave it somewhere else
  useEffect(() => {
    const close = () => onClose();
    window.addEventListener("resize", close);
    return () => window.removeEventListener("resize", close);
  }, [onClose]);
  const left = Math.max(8, Math.min(at.right - MENU_WIDTH, window.innerWidth - MENU_WIDTH - 8));
  // under its button, or over it when there is no room below
  const tall = items.length * 34 + 22;
  const top = at.bottom + 6 + tall > window.innerHeight - 8 ? Math.max(8, at.top - 6 - tall) : at.bottom + 6;
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>("[role=menuitem]")];
    const i = all.indexOf(document.activeElement as HTMLElement);
    const to = e.key === "ArrowDown" ? i + 1 : e.key === "ArrowUp" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : null;
    if (to !== null) {
      e.preventDefault();
      all[(to + all.length) % all.length]?.focus();
    } else if (e.key === "Tab") onClose();
  };
  return createPortal(
    <div ref={box} className="shot-menu home-menu" role="menu" aria-label={label} style={{ left, top, width: MENU_WIDTH }} onKeyDown={keys}>
      {items.map((it) => (
        <div key={it.id} className="menu-item">
          {it.danger && <div className="sep" role="separator" />}
          <button
            type="button"
            role="menuitem"
            className={it.danger ? "danger" : undefined}
            onClick={() => {
              onClose();
              onPick(it.id);
            }}
          >
            {it.label}
          </button>
        </div>
      ))}
    </div>,
    document.body,
  );
}

/**
 * A «…» button and its menu; nothing when there is nothing to do. One menu at a time: a press anywhere else, another
 * «…» too, closes the open one. A press on its own «…» closes it (and doesn't open it again). Focus goes back to the
 * button when it closes.
 */
function More({ label, items, onPick }: { label: string; items: MenuItem[]; onPick: (id: MenuItem["id"]) => void }) {
  const [at, setAt] = useState<DOMRect | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  // open when this button was pressed: the press outside the menu closes it before the click comes
  const wasOpen = useRef(false);
  if (!items.length) return null;
  const close = () => {
    setAt(null);
    button.current?.focus();
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        className="more"
        aria-label={label}
        title="Más opciones"
        aria-haspopup="menu"
        aria-expanded={!!at}
        onPointerDown={() => (wasOpen.current = !!at)}
        onClick={(e) => {
          if (wasOpen.current) return void (wasOpen.current = false);
          setAt(at ? null : e.currentTarget.getBoundingClientRect());
        }}
      >
        <Dots />
      </button>
      {at && <Menu label={label} at={at} items={items} onPick={onPick} onClose={close} />}
    </>
  );
}

/** The state line of a montaje, with its dot: amber waits for the user, white Claude is at it, mint finished. */
const Cut = ({ m }: { m: MontajeLine }) => (
  <p className={`cut${m.state.tone ? ` ${m.state.tone}` : ""}`}>
    <i aria-hidden="true" />
    {m.state.text}
  </p>
);

type Note = { text: string; error?: boolean } | null;
type Open = { sheet: "other" } | { sheet: "delete"; m?: MontajeLine } | null;

/**
 * A card of Inicio, the same for every collection: its picture, its name with a «…», one line of what it is and what it
 * takes, and where each montaje is. One montaje: the card is it. Several: a row each, each with its own «…». Every
 * action is in a «…»; what it says back stays on the card.
 */
export function CollectionView({ card, onChanged, onGone }: { card: CollectionCard; onChanged: () => void; onGone: (slug: string) => void }) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [open, setOpen] = useState<Open>(null);
  const [note, setNote] = useState<Note>(null);
  // what went well says so for a while and goes; a refusal stays until the next action
  useEffect(() => {
    if (!note || note.error || note.text.endsWith("…")) return;
    const t = setTimeout(() => setNote(null), 8000);
    return () => clearTimeout(t);
  }, [note]);
  const single = card.single ? card.montajes[0] : null;

  const say = (p: Promise<unknown>, done?: (v: unknown) => string) => {
    setNote(null);
    p.then(
      (v) => setNote(done ? { text: done(v) } : null),
      (e: Error) => setNote({ text: e.message, error: true }),
    );
  };
  const pick = (m: MontajeLine | undefined) => (id: MenuItem["id"]) => {
    if (id === "rename" && m) setRenaming(m.slug);
    if (id === "other") setOpen({ sheet: "other" });
    if (id === "delete") setOpen({ sheet: "delete", m });
    if (id === "finder") say(api.openCollection(card.id));
    if (id === "export" && m) {
      setNote({ text: `Exportando «${m.name}»…` });
      say(api.exportMontaje(m.slug), (v) => exportSaid((v as { name: string }).name));
    }
  };
  const nameOf = (m: MontajeLine, text: string) =>
    renaming === m.slug ? (
      <EditableName name={text} startOpen onSave={(title) => api.renameMontaje(m.slug, title).then(onChanged)} onClosed={() => setRenaming(null)} />
    ) : (
      text
    );

  const removal = open?.sheet === "delete" ? removalOf(card, open.m) : null;
  const target = open?.sheet === "delete" ? open.m : undefined;
  return (
    <article className={`pcard${single?.broken ? " broken" : ""}${single?.stopped ? " stopped" : ""}`}>
      {/* one montaje: the whole card opens it; several: each row opens its own */}
      {single && !single.broken && <a className="plink" href={href(single.slug)} aria-label={card.title} />}
      <figure>
        <Cover path={card.cover} />
      </figure>
      <div className="ptitle">
        <h3>{single ? nameOf(single, card.title) : card.title}</h3>
        <More label={single ? `Opciones de «${card.title}»` : `Opciones de «${card.title}» y sus ${card.montajes.length} montajes`} items={cardMenu(card)} onPick={pick(single ?? undefined)} />
      </div>
      {metaText(card) && <p className="meta num">{metaText(card)}</p>}
      {single ? (
        <>
          <Cut m={single} />
          {single.stopped && (card.own || single.draft) && <Discard slug={single.slug} onGone={() => onGone(single.slug)} />}
        </>
      ) : (
        <ul className="mlist">
          {card.montajes.map((m) => {
            const body = (
              <>
                <b>{nameOf(m, m.name)}</b>
                {metaText(card, m) && <span className="meta num">{metaText(card, m)}</span>}
                <Cut m={m} />
              </>
            );
            return (
              <li key={m.slug}>
                {renaming === m.slug ? <div className="mrow">{body}</div> : <a className="mrow" href={href(m.slug)}>{body}</a>}
                <More label={`Opciones de «${m.name}»`} items={rowMenu(m)} onPick={pick(m)} />
                {m.draft && m.stopped && <Discard slug={m.slug} onGone={() => onGone(m.slug)} />}
              </li>
            );
          })}
        </ul>
      )}
      {note && (
        <p className={`said${note.error ? " error" : ""}`} role={note.error ? "alert" : "status"}>
          {note.text}
        </p>
      )}
      {open?.sheet === "other" && (
        <WordsSheet
          title={`Nuevo montaje con el material de «${card.title}»`}
          line="Las mismas fotos y vídeos, otro montaje: Claude no tiene que volver a buscarlos."
          placeholder="¿Qué montaje? Por ejemplo: un resumen de 3 min, o solo con los niños"
          make={(text) => api.otherMontaje(card.id, text)}
          onClose={() => setOpen(null)}
        />
      )}
      {removal && (
        <DeleteSheet
          name={removal.name}
          bytes={removal.bytes}
          also={removal.also}
          repaso={removal.repaso}
          onDelete={() => (removal.collection ? api.deleteCollection(card.id) : api.deleteMontaje(target!.slug)).then(onChanged)}
          onRepaso={
            target
              ? () =>
                  api.repaso(target.slug).then(() => {
                    setNote({ text: "Se lo he pedido a Claude: te lo enseña en el montaje." });
                    onChanged();
                  })
              : undefined
          }
          onClose={() => setOpen(null)}
        />
      )}
    </article>
  );
}

/** An import going on, done (what came and what is missing) or refused. */
export type ImportState = { busy: string } | { done: Imported } | { error: string } | null;

/** «Importar…»: the button that picks a .montaje (a file dropped on Inicio goes the same way). */
function ImportButton({ busy, onFile }: { busy: boolean; onFile: (file: File) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button className="btn" type="button" disabled={busy} onClick={() => input.current?.click()} title="Abrir un archivo .montaje exportado en otro Mac">
        Importar…
      </button>
      <input
        ref={input}
        type="file"
        accept=".montaje"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) onFile(file);
        }}
      />
    </>
  );
}

/** What the import says: going on, the summary with what is missing and a way into the montaje, or why it was refused. */
export function ImportNews({ state, onClose }: { state: ImportState; onClose: () => void }) {
  if (!state) return null;
  if ("busy" in state) {
    return (
      <div className="import-news card" role="status">
        <p>Importando «{state.busy}»…</p>
        <small>Busca cada foto y vídeo en tu fototeca y vuelve a bajar las canciones: puede tardar unos minutos.</small>
      </div>
    );
  }
  if ("error" in state) {
    return (
      <div className="import-news card error-card" role="alert">
        <p>{state.error}</p>
        <div className="acts">
          <button className="btn ghost sm" type="button" onClick={onClose}>
            Cerrar
          </button>
        </div>
      </div>
    );
  }
  const r = state.done;
  const missing = importMissing(r);
  return (
    <div className="import-news card" role="status">
      <p>{importSaid(r)}</p>
      {missing.length > 0 && (
        <>
          <small>No están en este Mac:</small>
          <ul className="missing">
            {missing.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </>
      )}
      <div className="acts">
        <a className="btn primary sm" href={href(r.slug)}>
          Abrir el montaje
        </a>
        <button className="btn ghost sm" type="button" onClick={onClose}>
          Cerrar
        </button>
      </div>
    </div>
  );
}

const NEW_LINE = "Un viaje, un día, una persona o una mascota: Claude busca sus fotos y vídeos y te pregunta qué no puede faltar.";

export function Home({ view, dispatch, onQuit }: { view: ViewState; dispatch: Dispatch<Action>; onQuit: () => void }) {
  const { list, collections, sessions, renders, ticks } = view;
  const [error, setError] = useState("");
  const [making, setMaking] = useState(false);
  const load = useCallback(
    () =>
      api.listCollections().then(
        (data) => dispatch({ type: "collections-list", data }),
        (e: Error) => setError(e.message),
      ),
    [dispatch],
  );
  const loadSessions = useCallback(() => api.listSessions().then((rows) => dispatch({ type: "sessions", rows }), () => {}), [dispatch]);

  useEffect(() => {
    document.title = "OboMontajes";
  }, []);
  // the list, and again whenever a collection or a montaje is made, moved or deleted
  useEffect(() => {
    void load();
  }, [load, ticks.collections]);
  // the sessions, and again (once things settle) after any news of them
  useEffect(() => {
    const t = setTimeout(loadSessions, ticks.sessions ? 400 : 0);
    return () => clearTimeout(t);
  }, [loadSessions, ticks.sessions]);

  const rows = list ?? [];
  const all = collectionCards(collections ?? [], rows, renders);
  // a montaje the collections don't list yet (its project just appeared): read them again, once for each
  const stray = rows.filter((r) => !isDraft(r) && !("error" in r) && collections && !collections.some((c) => c.slugs.includes(r.slug)));
  const strayKey = stray.map((r) => r.slug).join(",");
  useEffect(() => {
    if (strayKey) void load();
  }, [strayKey, load]);

  const cover = all.find((c) => c.cover)?.cover;
  const quit = () => api.quit().then(onQuit, (e: Error) => setError(e.message));
  const changed = () => {
    void load();
    void loadSessions();
  };
  const [imported, setImported] = useState<ImportState>(null);
  const [dropping, setDropping] = useState(false);
  const importing = !!imported && "busy" in imported;
  const importFile = async (file: File) => {
    if (importing) return;
    if (!isMontajeFile(file.name)) return setImported({ error: NOT_MONTAJE });
    setImported({ busy: file.name.replace(/\.montaje$/i, "") });
    try {
      setImported({ done: await api.importMontaje(file, file.name) });
      changed();
    } catch (e) {
      setImported({ error: (e as Error).message });
    }
  };
  // a .montaje dropped anywhere on Inicio
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes("Files");
  const drag = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    setDropping(true);
  };
  const drop = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    setDropping(false);
    const file = e.dataTransfer.files[0];
    if (file) void importFile(file);
  };
  const newButton = (
    <button className="btn primary" type="button" onClick={() => setMaking(true)}>
      Nuevo montaje…
    </button>
  );
  return (
    <>
      <div className="bg" style={cover ? { backgroundImage: `url("${mediaUrl(cover)}")` } : undefined} />
      <div className="app">
        <header className="top glass">
          <div className="proj">
            <span className="brand">
              <img src="./logo.svg" alt="" width="30" height="30" />
              OboMontajes
            </span>
          </div>
          <div className="end top-end">
            <Agents list={agents(sessions ?? [], rows)} onChanged={() => void loadSessions()} />
            <button className="btn" type="button" onClick={quit}>
              Salir
            </button>
          </div>
        </header>
        <main
          className={`view home-view glass${dropping ? " dropping" : ""}`}
          onDragOver={drag}
          onDragEnter={drag}
          onDragLeave={(e) => e.currentTarget === e.target && setDropping(false)}
          onDrop={drop}
        >
          <div className="home">
            <div className="home-head">
              <h1>Tus montajes</h1>
              <div className="home-acts">
                <ImportButton busy={importing} onFile={(f) => void importFile(f)} />
                {newButton}
              </div>
            </div>
            {dropping && <p className="drop-hint">Suelta el archivo .montaje para importarlo.</p>}
            <ImportNews state={imported} onClose={() => setImported(null)} />
            {error && <p className="error">{error}</p>}
            {!list && !error && <p className="muted">Cargando…</p>}
            {list && collections && all.length === 0 && !error ? (
              <div className="home-empty">
                <h2>Aún no hay ningún montaje</h2>
                <p>{NEW_LINE}</p>
                {newButton}
              </div>
            ) : (
              <div className="projects">
                {all.map((c) => (
                  <CollectionView key={c.own ? `m:${c.id}` : `c:${c.id}`} card={c} onChanged={changed} onGone={(slug) => dispatch({ type: "removed", slug })} />
                ))}
              </div>
            )}
            <footer className="credit">
              Vibecrafted with{" "}
              <svg viewBox="0 0 16 16" width="11" height="11" role="img" aria-label="amor">
                <path fill="currentColor" d="M8 14.5 1.6 8.3A3.9 3.9 0 0 1 8 3.4a3.9 3.9 0 0 1 6.4 4.9Z" />
              </svg>{" "}
              by <a href="https://albert.garcia.gibert.es/" target="_blank" rel="noreferrer">obokaman</a>
            </footer>
          </div>
        </main>
      </div>
      {making && (
        <WordsSheet
          title="Un montaje nuevo"
          line={NEW_LINE}
          placeholder="Por ejemplo: Marruecos en septiembre, el cumple de Laia o Luna, la perra"
          make={(text) => api.createMontaje(text)}
          onClose={() => setMaking(false)}
        />
      )}
    </>
  );
}
