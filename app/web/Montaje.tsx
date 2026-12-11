import { type Dispatch, type ReactNode, Suspense, lazy, useCallback, useEffect, useId, useRef, useState } from "react";
import * as api from "./api.ts";
import { type Pending, dropSent, pendingLines, readPending, writePending } from "./board.ts";
import { ClaudePanel, panelStatus, usePanelMode } from "./ClaudePanel.tsx";
import { ClawdButton } from "./Clawd.tsx";
import { AskCard, PermCard, ReadyCard } from "./cards.tsx";
import { Draft } from "./Draft.tsx";
import { Final } from "./Final.tsx";
import { Listen } from "./Listen.tsx";
import { Material } from "./Material.tsx";
import { Music } from "./Music.tsx";
import { Musts } from "./Musts.tsx";
import { EditableName } from "./Name.tsx";
import { Guion } from "./Guion.tsx";
import { Nuevo } from "./Nuevo.tsx";
import { ReopenBanner, ReopenContext } from "./Reopen.tsx";
import { type Screen, dotOn, newestNews, pageCards, panelCards, panelKey, readPanelSeen, started, stepScreen, writePanelSeen } from "./panel.ts";
import { activeRender, boardMode, renderPill } from "./steps.ts";
import { Storyboard, Tall } from "./Storyboard.tsx";
import { Style } from "./Style.tsx";
import {
  type Action,
  type Ask,
  type MontajeRenders,
  type MontajeView,
  type SendKind,
  approvalFor,
  clawdSays,
  isThinking,
  kindLabel,
  mediaUrl,
  nameOf,
  rail,
  reached,
  readSeen,
  stepLabel,
  statusLine,
  waitingFor,
  writeSeen,
} from "./store.ts";
import { go } from "./nav.ts";

export type AskedScreen = Exclude<Screen, "cards">;

// xterm.js only loads when the panel is first opened
const ScreenPanel = lazy(() => import("./ScreenPanel.tsx").then((m) => ({ default: m.ScreenPanel })));

/** Opens the montaje (that starts Claude) and reads it; also what the retry button runs. */
async function openAndLoad(slug: string, dispatch: Dispatch<Action>) {
  await api.openMontaje(slug);
  dispatch({ type: "loaded", slug, detail: await api.getMontaje(slug) });
}

/**
 * The storyboard changes Claude hasn't heard about, kept per montaje in localStorage (other tabs follow). They go with
 * whatever the user sends Claude next, or on their own from the storyboard's pill.
 */
function usePending(slug: string): [Pending, (fn: (p: Pending) => Pending) => void] {
  const [pending, setPending] = useState(() => readPending(slug));
  useEffect(() => {
    setPending(readPending(slug));
    const other = (e: StorageEvent) => e.key === `tm-edits:${slug}` && setPending(readPending(slug));
    addEventListener("storage", other);
    return () => removeEventListener("storage", other);
  }, [slug]);
  const update = useCallback(
    (fn: (p: Pending) => Pending) =>
      setPending((p) => {
        const next = fn(p);
        writePending(slug, next);
        return next;
      }),
    [slug],
  );
  return [pending, update];
}

export function Montaje({
  slug,
  asked,
  view,
  renders,
  dispatch,
}: {
  slug: string;
  /** The draft's and the final's renders as the last `render` events told them. */
  renders?: MontajeRenders;
  /** A screen asked for in the address, whatever the step. */
  asked?: AskedScreen;
  view?: MontajeView;
  dispatch: Dispatch<Action>;
}) {
  const [error, setError] = useState("");
  const [unsent, updateUnsent] = usePending(slug);
  const [boardBg, setBoardBg] = useState<string | null>(null);
  const [songBg, setSongBg] = useState<string | null>(null);
  const [showScreen, setShowScreen] = useState(false);
  // the terminal opens from Claude's panel: closing it puts the panel back as it was
  const panelBeforeScreen = useRef(false);
  const closeScreen = useCallback(() => {
    setShowScreen(false);
    if (panelBeforeScreen.current) setPanelOpen(true);
  }, []);
  const [seen, setSeen] = useState<string | null>(() => readSeen(slug));
  useEffect(() => setSeen(readSeen(slug)), [slug]);
  const markSeen = useCallback(
    (id: string) => {
      writeSeen(slug, id);
      setSeen(id);
    },
    [slug],
  );
  const avatar = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const [panelOpen, setPanelOpen] = useState(false);
  // the panel takes focus when the user opens it, not when it moves between beside and over the page
  const focusPanel = useRef(false);
  const takeFocus = useCallback(() => {
    const now = focusPanel.current;
    focusPanel.current = false;
    return now;
  }, []);
  const togglePanel = useCallback(() => {
    focusPanel.current = !panelOpen;
    setPanelOpen(!panelOpen);
  }, [panelOpen]);
  const openPanel = useCallback(() => {
    focusPanel.current = true;
    setPanelOpen(true);
  }, []);
  const closePanel = useCallback((focus: "avatar" | "stay") => {
    setPanelOpen(false);
    // after the panel is gone (and the phone's page is no longer inert)
    if (focus === "avatar") setTimeout(() => avatar.current?.focus());
  }, []);
  const [panelSeen, setPanelSeen] = useState<string | null>(() => readPanelSeen(slug));
  // while the panel is open everything Claude says counts as seen: his status, his replies, readies and questions
  const newest = view ? newestNews(view.feed, view.pending) : null;
  const statusId = view ? clawdSays(view, seen).id : undefined;
  useEffect(() => {
    if (!panelOpen || !newest) return;
    writePanelSeen(slug, newest);
    setPanelSeen(newest);
  }, [panelOpen, newest, slug]);
  useEffect(() => {
    if (panelOpen && statusId) markSeen(statusId);
  }, [panelOpen, statusId, markSeen]);
  // a server restart under the open page is handled where the stream reconnects (main.tsx), never from a pushed
  // `off`: that is what a shutting-down server sends, and reopening then would launch Claude during the shutdown
  // another tab opened the panel: its dot goes off here too
  useEffect(() => {
    setPanelSeen(readPanelSeen(slug));
    const other = (e: StorageEvent) => e.key === panelKey(slug) && setPanelSeen(readPanelSeen(slug));
    addEventListener("storage", other);
    return () => removeEventListener("storage", other);
  }, [slug]);
  const mode = usePanelMode();
  const name = nameOf(slug, view?.summary?.title || view?.draft?.text);
  useEffect(() => {
    document.title = `${name} · OboMontajes`;
  }, [name]);
  useEffect(() => {
    openAndLoad(slug, dispatch).catch((e: Error) => setError(e.message));
  }, [slug, dispatch]);
  // discarded (here or in another tab): nothing left to show
  const had = useRef(false);
  useEffect(() => {
    if (view) had.current = true;
    else if (had.current) go("#/");
  }, [view]);
  // an error is about the moment it happened: Claude starting, stopping or coming back makes it old news
  const sessionState = view?.session.state;
  useEffect(() => setError(""), [sessionState]);

  if (!view) {
    return (
      <>
        <div className="bg" />
        <div className="app">
          <Top name={name} />
          <main className="panes glass">
            <div className="page">
              {error ? (
                <>
                  <h1 className="title">No he podido abrir {name}</h1>
                  <p className="error">{error}</p>
                  <p>
                    <a className="btn" href="#/">
                      Volver a tus montajes
                    </a>
                  </p>
                </>
              ) : (
                <p className="muted">Abriendo…</p>
              )}
            </div>
          </main>
        </div>
      </>
    );
  }

  // whatever the user sends Claude carries the storyboard changes it hasn't heard about, ahead of their words
  const send = async (kind: SendKind, text: string, extra: { ask_id?: string; step?: string } = {}) => {
    const edits = pendingLines(unsent);
    await api.send(slug, { kind, text, ...extra, ...(edits.length ? { edits } : {}) });
    setError(""); // it went through: an earlier failure is behind us
    if (edits.length) updateUnsent((p) => dropSent(p, edits));
    dispatch({ type: "sent", slug, kind, ...(extra.ask_id ? { ask_id: extra.ask_id } : {}) });
  };
  /** The storyboard's pill: the changes on their own, now. How many went. */
  const sendEdits = async (ask: boolean) => {
    const lines = pendingLines(unsent);
    if (!lines.length) return 0;
    await api.sendEdits(slug, lines, ask);
    setError("");
    updateUnsent((p) => dropSent(p, lines));
    return lines.length;
  };
  /** The user answered a step's screen: the page follows the montaje to its next step. */
  const toStep = () => {
    go(`#/m/${encodeURIComponent(slug)}`);
  };
  /** «Aprobar el guion»: tm saves it; the storyboard changes Claude hasn't heard about go with it. */
  const approveGuion = async () => {
    const edits = pendingLines(unsent);
    const v = await api.guionOk(slug, edits);
    setError("");
    if (edits.length) updateUnsent((p) => dropSent(p, edits));
    return v;
  };
  const approveBoard = async () => {
    // a montaje from before has no saved approvals: Claude hears «Aprobado.», as always
    if ((view.summary?.flow ?? 0) < 2) {
      await send("approve", "Aprobado.", { step: "board" });
      return toStep();
    }
    const edits = pendingLines(unsent);
    const { summary: now } = await api.boardOk(slug, edits);
    setError("");
    if (edits.length) updateUnsent((p) => dropSent(p, edits));
    // the storyboard locks now, without waiting for the watcher's summary
    dispatch({ type: "summary", slug, summary: now });
    toStep();
  };
  /** «Listo» on the banner: the reopened step approved again (a reopened storyboard carries its unsent changes). */
  const listo = async () => {
    const edits = view.summary?.reopened === "board" ? pendingLines(unsent) : [];
    const { summary: now } = await api.reopenDone(slug, edits);
    setError("");
    if (edits.length) updateUnsent((p) => dropSent(p, edits));
    dispatch({ type: "summary", slug, summary: now });
    toStep();
  };
  const answerPerm = async (request_id: string, behavior: "allow" | "deny") => {
    // a 409 means it was already answered or its session ended: the card goes either way
    await api.answerPermission(slug, request_id, behavior);
    setError("");
    dispatch({ type: "perm-done", slug, request_id });
  };

  const { summary, session, pending, perms, feed, queued } = view;
  const status = statusLine(view);
  const says = clawdSays(view, seen);
  const step = summary?.step ?? null;
  const begun = started(step, view.started);
  // the rail follows the page: the engine says Material as soon as the photos are in, the user hasn't started yet
  const railStep = step === null || (step === "material" && !begun) ? "nuevo" : step;
  // with a step reopened, the steps the montaje had reached stay open to look at
  const linkStep = summary?.reopened && summary.reached ? summary.reached : railStep;
  const screen = stepScreen({ step, shots: summary?.shots ?? 0, started: begun }, asked);
  const page = pageCards(view, screen);
  const inPanel = panelCards(view, screen);
  const shownError = error || status.error;
  const dot = dotOn({ open: panelOpen, perms: inPanel.perms, asks: inPanel.asks, feed, pending, seenAt: panelSeen, error: !!shownError });
  const answerAsk = (a: Ask, text: string) => send("answer", text, { ask_id: a.id, ...(a.step ? { step: a.step } : {}) });
  const sendThread = (kind: SendKind, text: string, step?: string) => send(kind, text, step ? { step } : {});
  const cover = summary?.cover ? mediaUrl(summary.cover) : null;
  const waiting = waitingFor(view);
  const claudeLive = session.state === "ready" || session.state === "starting";
  const going = activeRender(renders);
  const panel = panelOpen && (
    <ClaudePanel
      id={panelId}
      mode={mode}
      says={says}
      status={panelStatus(says, session.busy, shownError)}
      feed={feed}
      perms={inPanel.perms}
      asks={inPanel.asks}
      approvable={approvalFor(view)}
      waiting={waiting}
      thinking={isThinking(view)}
      busy={session.busy}
      avatar={avatar}
      takeFocus={takeFocus}
      onClose={closePanel}
      onSend={sendThread}
      onMessage={(text) => send("message", text)}
      onAnswerAsk={answerAsk}
      onAnswerPerm={answerPerm}
      onStop={() => api.stop(slug).then(() => setError(""), (e: Error) => setError(e.message))}
      onWake={() => {
        setError("");
        openAndLoad(slug, dispatch).catch((e: Error) => setError(e.message));
      }}
      onTerminal={() => {
        panelBeforeScreen.current = panelOpen;
        setPanelOpen(false);
        setShowScreen(true);
      }}
    />
  );
  const push = mode === "push";
  return (
    <>
      <div className="bg" style={bgStyle((screen === "storyboard" && boardBg) || (screen === "music" && songBg) || cover)} />
      <Tall.Provider value={summary?.format === "vertical"}>
      <div className={summary?.format === "vertical" ? "app tall" : "app"}>
        <Top
          name={name}
          kind={summary ? kindLabel(summary.kind, summary.target_seconds) : ""}
          // a montaje with its project: the user renames it here (the summary that follows brings the new name)
          onRename={summary ? (title) => api.renameMontaje(slug, title) : undefined}
        >
          {going && (
            <a className="cut busy rpill" href={`#/m/${encodeURIComponent(slug)}/${going.quality}`} role="status">
              <i aria-hidden="true" />
              {renderPill(going)}
            </a>
          )}
          <div className="claude">
            <p className="sr" role="status">
              {says.state === "off" || says.state === "starting" || says.id ? says.text : ""}
            </p>
            <ClawdButton says={says} dot={dot} thinking={isThinking(view)} open={panelOpen} onToggle={togglePanel} panelId={panelId} buttonRef={avatar} />
          </div>
        </Top>
        <ReopenContext.Provider value={{ slug, summary, rendering: !!going, onSummary: (s) => dispatch({ type: "summary", slug, summary: s }) }}>
        <section className={`view project${panelOpen && push ? " chat" : ""}`}>
          <Rail
            step={railStep}
            reachedStep={summary?.reopened ? summary.reached : undefined}
            review={summary?.review}
            slug={slug}
            links={{
              nuevo: true,
              material: begun,
              must: reached(linkStep, "Imprescindibles"),
              listen: reached(linkStep, "Qué escuchar"),
              music: reached(linkStep, "Música"),
              guion: reached(linkStep, "Guion"),
              storyboard: (summary?.shots ?? 0) > 0,
              style: reached(linkStep, "Estilo"),
              // a step «a revisar» keeps its work, so it stays open to look at (a finished montaje's draft)
              draft: reached(linkStep, "Borrador") || !!summary?.review?.includes("draft"),
              final: reached(linkStep, "Final"),
            }}
            open={asked ? screen : undefined}
          />
          {/* a step opened or closed again: every screen reads its step anew */}
          <main key={summary?.reopened ?? ""} className={`panes glass${screen === "storyboard" ? " board" : ""}`}>
            <ReopenBanner onListo={listo} />
            {screen === "nuevo" ? (
              <Nuevo slug={slug} name={name} summary={summary} draft={view.draft} started={begun} feed={feed} dispatch={dispatch} />
            ) : screen === "material" && summary ? (
              <Material
                slug={slug}
                summary={summary}
                feed={feed}
                busy={session.busy}
                news={view.pantry}
                fillAsked={view.fillAsked}
                freed={view.freed}
                dispatch={dispatch}
              />
            ) : screen === "must" && summary ? (
              <Musts slug={slug} summary={summary} onDone={toStep} />
            ) : screen === "listen" && summary ? (
              <Listen
                slug={slug}
                summary={summary}
                news={view.listening}
                claudeLive={claudeLive}
                onDone={toStep}
              />
            ) : screen === "music" && summary ? (
              <Music
                slug={slug}
                summary={summary}
                cover={cover}
                songAsked={view.songAsked}
                onBackground={setSongBg}
                onDone={toStep}
              />
            ) : screen === "guion" && summary ? (
              <Guion slug={slug} summary={summary} feed={feed} claudeLive={claudeLive} onApprove={approveGuion} onDone={toStep} />
            ) : screen === "style" && summary ? (
              <Style slug={slug} summary={summary} board={view.board} dispatch={dispatch} onPending={updateUnsent} onDone={toStep} />
            ) : screen === "draft" && summary ? (
              <Draft slug={slug} summary={summary} news={renders?.draft} feed={feed} claudeLive={claudeLive} onClaude={openPanel} onDone={toStep} />
            ) : screen === "final" && summary ? (
              <Final slug={slug} summary={summary} cover={cover} news={renders?.final} draftNews={renders?.draft} />
            ) : screen === "storyboard" ? (
              <div className="page">
                <Storyboard
                  slug={slug}
                  board={view.board}
                  dispatch={dispatch}
                  pending={unsent}
                  onPending={updateUnsent}
                  onSendEdits={sendEdits}
                  onApprove={approveBoard}
                  onBackground={setBoardBg}
                  mode={boardMode({ summary, feed, claudeLive })}
                />
              </div>
            ) : (
              <div className="page">
                <header>
                  <p className="kicker">{step === "done" ? "Terminado" : stepLabel(step ?? "nuevo")}</p>
                  <h1 className="title">{name}</h1>
                </header>
                {status.tail && (
                  // why it stopped is in the panel's status line (every screen); here, the last lines of its screen
                  <div className="card dead">
                    <p>Lo último que mostró Claude:</p>
                    <pre>{status.tail}</pre>
                  </div>
                )}
                <div className="cards">
                  {page.perms.map((p) => (
                    <PermCard key={p.request_id} perm={p} onAnswer={(b) => answerPerm(p.request_id, b)} />
                  ))}
                  {page.asks.map((a) => (
                    <AskCard key={a.id} ask={a} onAnswer={(text) => answerAsk(a, text)} />
                  ))}
                  {page.ready && <ReadyCard item={page.ready} onSend={sendThread} />}
                  {page.nothing && <p className="card empty">Nada que decidir aquí ahora. Si quieres decirle algo a Claude, pulsa su avatar.</p>}
                </div>
              </div>
            )}
          </main>
          {push && panel}
        </section>
        </ReopenContext.Provider>
      </div>
      </Tall.Provider>
      {/* over the page (outside .app: the phone's sheet makes .app inert) */}
      {!push && panel}
      {showScreen && (
        <Suspense fallback={null}>
          <ScreenPanel slug={slug} onClose={closeScreen} returnTo={avatar} />
        </Suspense>
      )}
      {queued && (
        <p className="queued" role="status">
          Claude lo verá al terminar lo que está haciendo.
        </p>
      )}
    </>
  );
}

const bgStyle = (url: string | null) => (url ? { backgroundImage: `url("${url}")` } : undefined);

const SCREENS: Record<string, AskedScreen> = {
  "Nuevo montaje": "nuevo",
  Material: "material",
  Imprescindibles: "must",
  "Qué escuchar": "listen",
  Música: "music",
  Guion: "guion",
  Storyboard: "storyboard",
  Estilo: "style",
  Borrador: "draft",
  Final: "final",
};

/**
 * The engine's steps. The ones with a screen of their own open it (Material once the user has started, Imprescindibles,
 * Qué escuchar, Música, Guion, Estilo, Borrador and Final once the montaje has reached them, Storyboard once there is a
 * script); pressed again, the montaje's own step comes back.
 */
function Rail({
  step,
  reachedStep,
  review,
  slug,
  links,
  open,
}: {
  step: string;
  /** With a step reopened, how far the montaje got: the steps passed keep their tick. */
  reachedStep?: string;
  /** The steps «a revisar»: an amber dot and the words. */
  review?: string[];
  slug: string;
  links: Record<AskedScreen, boolean>;
  /** The screen asked for in the address, if any. */
  open?: string;
}) {
  const list = useRef<HTMLOListElement>(null);
  // on a phone the rail is one scrolling row: its right edge fades only while there is more of it to the right
  const edge = useCallback(() => {
    const ol = list.current;
    if (ol) ol.classList.toggle("at-end", ol.scrollLeft + ol.clientWidth >= ol.scrollWidth - 2);
  }, []);
  // bring the current step into view
  useEffect(() => {
    const ol = list.current;
    const now = ol?.querySelector<HTMLElement>(".now");
    if (ol && now) ol.scrollLeft = now.offsetLeft - (ol.clientWidth - now.offsetWidth) / 2;
    edge();
  }, [step, edge]);
  useEffect(() => {
    addEventListener("resize", edge);
    return () => removeEventListener("resize", edge);
  }, [edge]);
  return (
    <nav className="rail glass" aria-label="Pasos del montaje">
      <ol ref={list} onScroll={edge}>
        {rail(step, { reached: reachedStep, review }).map((s, i) => {
          const key = SCREENS[s.label];
          const link = !!key && links[key];
          const shown = link && open === key;
          const inner = (
            <>
              <span className="n num" aria-hidden="true">
                {i + 1}
              </span>
              <span className="lbl">
                {s.label}
                {s.review && <em className="rev">a revisar</em>}
              </span>
            </>
          );
          return (
            <li
              key={s.label}
              className={`step${s.done ? " done" : ""}${s.now ? " now" : ""}${s.review ? " review" : ""}${link ? " link" : ""}${shown ? " open" : ""}`}
              aria-current={s.now ? "step" : undefined}
            >
              {link ? (
                <a href={`#/m/${encodeURIComponent(slug)}${shown ? "" : `/${key}`}`} aria-current={shown ? "page" : undefined}>
                  {inner}
                </a>
              ) : (
                inner
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function Top({ name, kind, children, onRename }: { name: string; kind?: string; children?: ReactNode; onRename?: (title: string) => Promise<unknown> }) {
  return (
    <header className="top glass">
      <div className="proj">
        <a className="brand" href="#/">
          <img src="./logo.svg" alt="" width="30" height="30" />
          OboMontajes
        </a>
        <span className="crumb">
          <span className="sep" aria-hidden="true">
            /
          </span>
          <b>{onRename ? <EditableName name={name} onSave={onRename} /> : name}</b>
          {kind && <span className="kind">{kind}</span>}
        </span>
      </div>
      {children}
    </header>
  );
}
