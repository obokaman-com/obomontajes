import { useDismiss } from "./dismiss.ts";
import {
  type Announcements,
  DndContext,
  type DragEndEvent,
  DragOverlay,
  type DragStartEvent,
  type UniqueIdentifier,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCenter,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable } from "@dnd-kit/sortable";
import {
  type CSSProperties,
  type Dispatch,
  type KeyboardEvent,
  type ReactNode,
  Suspense,
  createContext,
  lazy,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import * as api from "./api.ts";
import {
  type Board,
  type Pending,
  type Shot,
  type Side,
  type Unused,
  addLength,
  addLocal,
  endChip,
  endLocal,
  introChip,
  layoutOf,
  replaceLocal,
  shotActions,
  nudge,
  slideLocal,
  slideStart,
  windowText,
  stepper,
  wholeSteps,
  soundChip,
  slowChip,
  sideSoundChip,
  sideSlowChip,
  slowLocal,
  soundLocal,
  unmustLocal,
  songFit,
  songFitLocal,
  halfName,
  shotKey,
  shotGone,
  addExpect,
  addAuto,
  lengthKey,
  approveBlock,
  refusedNote,
  addLines,
  addOnce,
  beforeOf,
  type Badge,
  clock,
  fitLine,
  badges,
  clipRange,
  clipText,
  fmtClip,
  moveLocal,
  notices,
  boardWarnings,
  partsOf,
  pendingLines,
  pictures,
  playingShot,
  roundedNote,
  rows,
  secs,
  silentLength,
  quietOnly,
  setBarsLocal,
  roomToast,
  shortenedBy,
  shotKeys,
  type Regroup,
  regroupOptions,
  regroupToast,
  regroupUndo,
  tempo,
  titleOf,
} from "./board.ts";
import { BoardLoading } from "./BoardLoading.tsx";
import { Dots } from "./cards.tsx";
import { Clawd } from "./Clawd.tsx";
import { type Back, type Takeoff, goBack, land, mark, reducedMotion, scroller, scrollTarget, settle, takeoff } from "./flight.ts";
import { underDock } from "./dock.ts";
import { Lightbox } from "./Lightbox.tsx";
import { ReopenButton } from "./Reopen.tsx";
import { cortoSeconds, fueraLooks, fueraWindow } from "./lightbox.ts";
import type { Seek } from "./Preview.tsx";
import { asLength, blockAt, callFor, ends, jump, pickAt, ruler, step as stepBars } from "./ruler.ts";
import { type BoardMode, scrubStep } from "./steps.ts";
import type { Action } from "./store.ts";

// the Player and Remotion only load with the storyboard
const Preview = lazy(() => import("./Preview.tsx").then((m) => ({ default: m.Preview })));

const PENDING_SHOWN = 15;
/** The time marks for measuring click → new props in the Player: only while developing. */
const MEASURE = import.meta.env.DEV;

/** The why without its short «Etiqueta: » lead, as on the mockup. */

const whyText = (why: string | null) => (why ?? "").replace(/^[^:]{0,14}:\s*/, (m) => (m.length < 14 ? "" : m));

/** `undo`: «Deshacer» (grouping and ungrouping, and what tm shortened to make room), which keeps the notice up
 * longer and takes clicks. */
/** `back`: «Volver donde estaba», to where the user was before a shot flew to its place (add the next one without
 * scrolling); `up`: that place is above (a shot taken out flies down to «Fuera»; one added, up into the grid). */
type Return = { go: () => void; up: boolean };
type Toast = { text: string; saved: boolean; id: number; undo?: () => void; back?: Return };
/** How long a notice stays; one with «Deshacer», longer (Material 3's snackbar with an action: 4 to 10 s). */
const TOAST_MS = 3200;
const UNDO_MS = 6000;

export function Storyboard({
  slug,
  board: server,
  dispatch,
  pending,
  onPending,
  onSendEdits,
  onApprove,
  onBackground,
  mode = "old",
}: {
  slug: string;
  board?: Board;
  dispatch: Dispatch<Action>;
  pending: Pending;
  onPending: (fn: (p: Pending) => Pending) => void;
  onSendEdits: (ask: boolean) => Promise<number>;
  onApprove: () => Promise<unknown>;
  onBackground: (url: string | null) => void;
  /** Its approval: as always (`old`), not yet, Claude reviewing it, open, or approved and locked. */
  mode?: BoardMode;
}) {
  const locked = mode === "locked";
  const [error, setError] = useState("");
  const [refused, setRefused] = useState("");
  // the first open rounded some shots to a new length: their old seconds by card, until the user has read the notice
  const [before, setBefore] = useState<Record<string, number> | null>(null);
  // the board as it will be once the changes on their way are saved: shown until the last one answers
  const [local, setLocal] = useState<Board | null>(null);
  const inflight = useRef(0);
  const [toast, setToast] = useState<Toast | null>(null);
  /** Seconds into the montage on screen: the Player tells it while it plays. */
  const [t, setT] = useState(0);
  const [fps, setFps] = useState(30);
  const onTime = useCallback((to: number, rate: number) => {
    setT(to);
    setFps(rate);
  }, []);
  const [seek, setSeek] = useState<Seek>({ t: 0, id: 0 });
  const seekTo = (to: number, play = false) => {
    setT(to);
    setSeek((s) => ({ t: to, id: s.id + 1, ...(play ? { play } : {}) }));
  };
  /** Play/pause asked from outside the Player (Space on a card a click focused): a new number each time. */
  const [toggle, setToggle] = useState(0);

  // a notice with «Deshacer» waits while the pointer or the keyboard is on it, and starts over when they leave (WCAG
  // 2.2.1 Timing Adjustable; Material's snackbar)
  const [held, setHeld] = useState(false);
  const say = useCallback((text: string, saved = false, undo?: () => void, back?: Return) => {
    setHeld(false);
    setToast({ text, saved, id: Date.now(), ...(undo ? { undo } : {}), ...(back ? { back } : {}) });
  }, []);
  const acts = !!(toast?.undo || toast?.back);
  useEffect(() => {
    if (!toast || (held && acts)) return;
    const timer = setTimeout(() => setToast(null), acts ? UNDO_MS : TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast, held, acts]);

  useEffect(() => {
    let live = true;
    api.loadBoard(slug, dispatch, onPending).then(
      ({ board, before: old, refused: why }) => {
        if (!live) return;
        if (why) setRefused(why);
        const was = beforeOf(board, old);
        if (Object.keys(was).length) setBefore(was);
      },
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [slug, dispatch, onPending]);

  const shown = local ?? server;

  /** One change through the server: optimistic now, the server's board when it answers, back if it refuses. */
  /** A board change: shown at once (`optimistic`), then tm's. A refusal is said, unless `refused` takes it. */
  const change = async (optimistic: Board, call: () => Promise<api.Change>, done: (c: api.Change) => void, refused?: (e: unknown) => boolean) => {
    inflight.current++;
    setLocal(optimistic);
    try {
      const c = await call();
      if (MEASURE && performance.getEntriesByName("tm:click", "mark").length)
        performance.measure("tm:save", "tm:click");
      dispatch({ type: "board", slug, board: c.board });
      done(c);
    } catch (e) {
      if (!refused?.(e)) say(e instanceof Error ? e.message : String(e));
    } finally {
      inflight.current--;
      if (!inflight.current) setLocal(null);
    }
  };

  const setLength = (s: Shot, bars: number) => {
    if (!shown || (s.bars === bars && !s.end)) return; // until the end, its own bars are a new length too
    const from = s.bars ?? bars;
    if (MEASURE) performance.mark("tm:click"); // the preview measures how long until the Player has the new props
    void change(
      setBarsLocal(shown, s.n, bars),
      () => api.setBars(slug, s.n, bars, shotKey(s)),
      lengthDone(shown, s, from, bars),
    );
  };

  /** A length tm saved: Claude hears it; the user sees tm's sentence or, where tm shortened others to make room for it,
   * which ones, with «Deshacer». */
  const lengthDone = (before: Board, s: Shot, from: number, bars: number) => (c: api.Change) => {
    if (!c.said) return;
    onPending((p) => addOnce(addLength(p, lengthKey(before, s), from, bars, c.said), notices(c.board.warnings)));
    const shorter = shortenedBy(before, c.board);
    if (!shorter.length) return say(c.said, true);
    say(roomToast(`Plano ${s.n} más largo`, shorter), true, () => undoRoom("Deshecho: todos vuelven a su duración."));
  };

  /** «…»: shot `s` to `k` whole bars (the board keeps them in steps of Corto). */
  const setWhole = (s: Shot, k: number) => {
    if (!shown) return;
    const bars = wholeSteps(shown, k, s);
    if (s.bars === bars && !s.end) return;
    const from = s.bars ?? bars;
    void change(
      setBarsLocal(shown, s.n, bars),
      () => api.setWholeBars(slug, s.n, k, shotKey(s)),
      lengthDone(shown, s, from, bars),
    );
  };

  /** «Hasta que entra el ritmo»: shot 1 to the intro's `k` bars, kept as that choice (even when the length matches). */
  const setIntro = (s: Shot, k: number) => {
    if (!shown || s.intro) return;
    const bars = wholeSteps(shown, k, s);
    const from = s.bars ?? bars;
    void change(
      setBarsLocal(shown, s.n, bars, true),
      () => api.setIntro(slug, s.n, shotKey(s)),
      lengthDone(shown, s, from, bars),
    );
  };

  /** «Hasta el final de la canción»: the last shot until the song stops sounding, whatever its bars. */
  const setEnd = (s: Shot) => {
    if (!shown || s.end) return;
    const from = s.bars ?? 1;
    void change(endLocal(shown, s.n), () => api.setEnd(slug, s.n, shotKey(s)), lengthDone(shown, s, from, from));
  };

  const move = (from: number, to: number, part?: string) => {
    if (!shown || from === to) return;
    const quiet = quietOnly(shown, from, to);
    if (quiet) return say(quiet); // a card or a black outside the silence: tm would refuse it too
    if (MEASURE) performance.mark("tm:click");
    void change(
      moveLocal(shown, from, to, part),
      () => api.moveShot(slug, from, to, part, shown.shots[from - 1] && shotKey(shown.shots[from - 1])),
      (c) => {
        if (!c.said) return;
        onPending((p) => addOnce(addLines(p, [c.said]), notices(c.board.warnings)));
        say(c.said, true);
      },
    );
  };

  /** «Fuera del montaje»: Claude hears tm's sentence (with the uuids); the user sees `toast`. */
  const told = (toast: string, undo?: () => void, back?: Return) => (c: api.Change) => {
    if (!c.said) return;
    onPending((p) => addOnce(addLines(p, [c.said]), notices(c.board.warnings)));
    say(toast, true, undo, back);
  };
  /** «Volver» to `b`: a flight still in the air lands first. */
  const returnTo = (b: Back | null, up: boolean): Return | undefined =>
    b
      ? {
          go: () => {
            settle();
            goBack(document, b);
          },
          up,
        }
      : undefined;
  /** The ruler: `whole` bars, as a named length (`--bars`) or as whole bars (`--bars-exact`). */
  const setRuler = (s: Shot, whole: number) => {
    if (!shown) return;
    const call = callFor(shown, s, whole);
    if ("bars" in call) setLength(s, call.bars);
    else setWhole(s, call.exact);
  };

  // An add from «Fuera» or a «Quitar del montaje» flies to its place once the server answers (`flight.ts`). Nothing
  // moves until then (the board on screen stays as it was), so First is measured at the click and Last on this answer.
  // `there`: the board the flight waits for (the echo of the change, not one from before it)
  const flight = useRef<{ takeoff: Takeoff; there: (b: Board) => boolean } | null>(null);
  const landedOn = useRef<string | null>(null); // the layout the last flight landed on
  useLayoutEffect(() => {
    if (!shown) return;
    // a board with another layout while a shot is still in the air (Claude changed the montage): the flight ends and
    // the new board shows as it is, before it is painted
    if (landedOn.current !== null && layoutOf(shown) !== landedOn.current) {
      landedOn.current = null;
      settle();
    }
    const f = flight.current;
    if (!f) return;
    if (!f.there(shown)) return;
    flight.current = null;
    land(document, f.takeoff);
    landedOn.current = layoutOf(shown);
  }, [shown]);

  const removeShot = (s: Shot) => {
    if (!shown) return;
    const key = shotKeys(shown.shots)[s.n - 1];
    const t = takeoff(document, `card:${key}`, `out:${s.uuid}`);
    const back = mark(document, `card:${key}`);
    void change(shown, () => api.removeShot(slug, s.n, shotKey(s)), (c) => {
      if (t) flight.current = { takeoff: t, there: (b) => (b.unused ?? []).some((u) => u.uuid === s.uuid) };
      told(`Plano ${s.n} fuera del montaje.`, undefined, returnTo(back, true))(c);
    });
  };
  const replaceShot = (s: Shot, x: Unused) => {
    if (!shown) return;
    void change(replaceLocal(shown, s.n, x), () => api.replaceShot(slug, s.n, x.uuid, shotKey(s)), told(`Plano ${s.n} cambiado.`));
  };
  /** An item of «Fuera» in: dropped on a card, at `to` in `part`; with «Añadir», where its capture time puts it (tm
   * decides; `--expect` names the last shot the page sees). */
  const addItem = (uuid: string, to?: number, part?: string) => {
    const x = shown?.unused?.find((u) => u.uuid === uuid);
    if (!shown || !x) return;
    const before = shown;
    // where it doesn't fit in the song, tm shortens others to make room for it: the notice says which, with «Deshacer»
    const undoAdd = () => undoRoom("Deshecho: el plano vuelve a «Fuera» y los demás, a su duración.");
    if (to !== undefined) {
      const at = { to, ...(part !== undefined ? { part } : {}), expect: addExpect(shown, to) };
      void change(
        addLocal(shown, x, to, part),
        () => api.addShot(slug, uuid, at),
        (c) => {
          const shorter = shortenedBy(before, c.board);
          told(roomToast(`Añadido como plano ${to}`, shorter), shorter.length ? undoAdd : undefined)(c);
        },
      );
      return;
    }
    const t = takeoff(document, `out:${uuid}`, `card:${uuid}@0`);
    const back = mark(document, `out:${uuid}`);
    void change(
      shown,
      () => api.addShot(slug, uuid, addAuto(shown)),
      (c) => {
        if (t) flight.current = { takeoff: t, there: (b) => b.shots.some((s) => s.uuid === uuid) };
        const n = c.board.shots.findIndex((s) => s.uuid === uuid) + 1;
        // «Deshacer» only where tm made room (with nothing shorter, the add went in as any other)
        const shorter = shortenedBy(before, c.board);
        const text = !n ? "Añadido." : shorter.length ? roomToast(`Añadido como plano ${n}`, shorter) : `Añadido como plano ${n}, por su fecha.`;
        told(text, shorter.length ? undoAdd : undefined, returnTo(back, false))(c);
      },
    );
  };
  /** «Deshacer» after tm made room (an add, a longer shot, an ungroup): undone, and the others get their lengths back. */
  const undoRoom = (text: string) => {
    const b = now.current;
    if (b) void change(b, () => api.undoRoom(slug), told(text));
  };
  /** The board on screen now, for a «Deshacer» clicked later. */
  const now = useRef(shown);
  now.current = shown;
  /** «Agrupar con la de…» and «Desagrupar»: nothing moves until tm answers, then the neighbour's card flies into the
   * kept one (or the second photo out to its new card), with the ring. «Deshacer» runs the inverse with `--expect`
   * (the shots the page will see), and the one after it has no «Deshacer». */
  const regroup = (r: Regroup, undoing = false) => {
    const before = now.current;
    if (!before) return;
    const [a, b2] = r.expect.split("+");
    const t = r.action === "group"
      ? takeoff(document, r.cards[1] ?? "", r.cards[0] ?? "", "merge")
      : takeoff(document, r.cards[0] ?? "", `card:${b2}@0`, "new");
    const there = r.action === "group"
      ? (b: Board) => b.shots.some((s) => s.uuid === a && s.pair_uuid === b2)
      : (b: Board) => b.shots.some((s) => s.uuid === b2 && !s.pair_uuid);
    const call = r.action === "group" ? () => api.groupShot(slug, r.n, r.side!, r.expect) : () => api.ungroupShot(slug, r.n, r.expect);
    void change(before, call, (c) => {
      if (t) flight.current = { takeoff: t, there };
      // an ungroup that didn't fit: tm shortened others to make room, and «Deshacer» puts them back too
      const shorter = r.action === "ungroup" ? shortenedBy(before, c.board) : [];
      if (shorter.length && !undoing)
        return told(roomToast("Dos planos", shorter), () => undoRoom("Deshecho: otra vez un plano partido, y los demás con su duración."))(c);
      told(regroupToast(r, before, c.board), undoing ? undefined : () => undo(r, before))(c);
    });
  };
  const undo = (r: Regroup, before: Board) => {
    const u = regroupUndo(r, before);
    const b = now.current;
    const s = b?.shots[u.n - 1];
    // the entry the menu would show there now, for the flight; the shots tm checks are the ones the undo expects
    const seen = b && s ? regroupOptions(b, s).find((o) => o.action === u.action && o.side === u.side) : undefined;
    regroup({ label: "", note: "", blocked: false, thumbs: [null, null], cards: seen?.cards ?? [], ...u }, true);
  };
  /** The cards an entry of the «…» menu would join, while it is hovered or focused from the keyboard. */
  const [joining, setJoining] = useState<string[] | null>(null);
  /** «Ajustar a la canción» or back: Claude hears of the last one only (fit and back again is nothing). */
  const fitSong = (undo: boolean) => {
    if (!shown?.song_fit) return;
    const was = shown.song_fit.was != null ? 1 : 0;
    void change(songFitLocal(shown, undo), () => api.fitSong(slug, undo), (c) => {
      if (!c.said) return;
      onPending((p) => addOnce(addLength(p, "song-fit", was, undo ? 0 : 1, c.said), notices(c.board.warnings)));
      say(undo ? "Objetivo como antes." : "Objetivo: lo que dura la canción.", true);
    });
  };
  /** The shot's ★ off: tm takes its musts off the list (Claude won't put them back), and Claude hears of it. */
  const unmust = (s: Shot) => {
    if (!shown) return;
    void change(unmustLocal(shown, s.n), () => api.unmust(slug, s.n, shotKey(s)), told(`Plano ${s.n}: ya no es imprescindible.`));
  };
  /** A slow-motion clip slow or at normal speed: Claude hears of the last state only (on and off again is nothing). */
  const setSlow = (s: Shot, on: boolean, side?: Side) => {
    if (!shown) return;
    const k = side === "right" ? 1 : 0;
    const was = (side ? s.sides?.[k]?.slowmo?.on : s.slowmo?.on) ? 1 : 0;
    const where = side ? ` (${side === "left" ? "izquierda" : "derecha"})` : "";
    void change(slowLocal(shown, s.n, on, side), () => api.setSlow(slug, s.n, on, shotKey(s), side), (c) => {
      if (!c.said) return;
      onPending((p) => addOnce(addLength(p, `slow:${lengthKey(shown, s)}${side ? `:${side}` : ""}`, was, on ? 1 : 0, c.said), notices(c.board.warnings)));
      say(on ? `Plano ${s.n}${where}: a cámara lenta.` : `Plano ${s.n}${where}: a velocidad normal.`, true);
    });
  };
  /** A video's own sound on or off: Claude hears of the last state only (on and off again is nothing). */
  const setSound = (s: Shot, on: boolean, side?: Side) => {
    if (!shown) return;
    const was = (side ? s.sides?.[side === "right" ? 1 : 0]?.sound : (s.natural_audio ?? 0) > 0) ? 1 : 0;
    const where = side ? ` (${side === "left" ? "izquierda" : "derecha"})` : "";
    void change(soundLocal(shown, s.n, on, side), () => api.setSound(slug, s.n, on, shotKey(s), side), (c) => {
      if (!c.said) return;
      onPending((p) => addOnce(addLength(p, `sound:${lengthKey(shown, s)}${side ? `:${side}` : ""}`, was, on ? 1 : 0, c.said), notices(c.board.warnings)));
      say(on ? `Plano ${s.n}${where}: con su sonido.` : `Plano ${s.n}${where}: sin su sonido.`, true);
    });
  };
  /** A video's window slid along its clip: saved, and the preview plays the shot from its start with the new window. */
  const slideWindow = (s: Shot, start: number) => {
    if (!shown || s.src_in == null || Math.abs(start - s.src_in) < 1e-3) return;
    const from = s.src_in;
    void change(slideLocal(shown, s.n, start), () => api.slideWindow(slug, s.n, start, shotKey(s)), (c) => {
      if (!c.said) return;
      // the shot's last window only, as with its length (under its own key: the length's line stays)
      onPending((p) => addOnce(addLength(p, `window:${lengthKey(shown, s)}`, from, start, c.said), notices(c.board.warnings)));
      say(`Plano ${s.n}: ahora usa ${windowText(start, s.src_out! - s.src_in!)} del vídeo.`, true);
      const now = c.board.shots[s.n - 1];
      seekTo(now?.t_in ?? s.t_in, true);
    });
  };
  /** The card whose «…» is open, and where its button is (the menu is drawn over the page: a card clips). */
  const [menu, setMenu] = useState<{ shot: Shot; at: DOMRect } | null>(null);
  /** The card whose «Cambiar por…» is open. */
  const [swap, setSwap] = useState<Shot | null>(null);
  /** «Fuera»'s big view: the item shown (null: closed); and the item whose «Cambiar por un plano…» is open. */
  const [look, setLook] = useState<string | null>(null);
  const [swapIn, setSwapIn] = useState<Unused | null>(null);
  // a new board (Claude saved, or another page changed it) may put another shot at an open popover's number: close it,
  // so a click there never changes a shot the user isn't looking at (tm refuses it too: `--expect`)
  useEffect(() => {
    if (!shown) return;
    if (menu && shotGone(shown, menu.shot)) setMenu(null);
    if (swap && shotGone(shown, swap)) setSwap(null);
    if (swapIn && !(shown.unused ?? []).some((u) => u.uuid === swapIn.uuid)) setSwapIn(null);
  }, [shown, menu, swap, swapIn]);

  // the grid's handlers stay the same function across renders (the Player's time ticks don't redraw 34 cards)
  const act = useRef({ setRuler, move, seekTo, addItem, slideWindow, setSound, setSlow, unmust, setIntro, setEnd });
  act.current = { setRuler, move, seekTo, addItem, slideWindow, setSound, setSlow, unmust, setIntro, setEnd };
  useEffect(() => {
    if (!menu) setJoining(null);
  }, [menu]);
  const onLength = useCallback((s: Shot, whole: number) => act.current.setRuler(s, whole), []);
  const onMove = useCallback((from: number, to: number, part?: string) => act.current.move(from, to, part), []);
  const onAdd = useCallback((uuid: string, to?: number, part?: string) => act.current.addItem(uuid, to, part), []);
  const onLook = useCallback((uuid: string) => setLook(uuid), []);
  const onMenu = useCallback((shot: Shot, at: DOMRect) => setMenu({ shot, at }), []);
  const onSlide = useCallback((shot: Shot, start: number) => act.current.slideWindow(shot, start), []);
  const onSound = useCallback((shot: Shot, on: boolean, side?: Side) => act.current.setSound(shot, on, side), []);
  const onUnmust = useCallback((shot: Shot) => act.current.unmust(shot), []);
  const onSlow = useCallback((shot: Shot, on: boolean, side?: Side) => act.current.setSlow(shot, on, side), []);
  const onIntro = useCallback((shot: Shot, k: number) => act.current.setIntro(shot, k), []);
  const onEnd = useCallback((shot: Shot) => act.current.setEnd(shot), []);
  const onSeekShot = useCallback((s: Shot) => act.current.seekTo(s.t_in), []);
  const onSpace = useCallback(() => setToggle((k) => k + 1), []);

  const playing = shown && playingShot(shown, Math.round(t * fps), fps);

  // the preview's place: as the page scrolls past it, the preview shrinks into a bar at the top of the pane (`dock.ts`)
  const slot = useRef<HTMLDivElement>(null);
  /** Docked, a seek from the bar: its shot's card into view, under the bar. */
  const onJump = useCallback(
    (to: number) => {
      const b = now.current;
      const el = slot.current;
      if (!b || !el) return;
      const s = playingShot(b, Math.round(to * fps), fps);
      const card = s && document.querySelector<HTMLElement>(`[data-flip="card:${shotKeys(b.shots)[s.n - 1]}"]`);
      if (!card) return;
      const pane = scroller(el);
      const r = pane.getBoundingClientRect();
      const view = underDock({ top: r.top, height: pane.clientHeight, scroll: pane.scrollTop, max: pane.scrollHeight - pane.clientHeight });
      const top = scrollTarget(card.getBoundingClientRect(), view);
      if (top !== pane.scrollTop) pane.scrollTo({ top, behavior: reducedMotion() ? "auto" : "smooth" });
    },
    [fps],
  );
  const background = playing?.thumb ?? shown?.shots.find((s) => s.thumb)?.thumb ?? null;
  useEffect(() => onBackground(background), [background, onBackground]);
  useEffect(() => () => onBackground(null), [onBackground]);

  const head = (
    <div className="head-row">
      <div>
        <p className="kicker">Storyboard</p>
        <h1 className="title">{shown?.ready ? titleOf(shown) : "Storyboard"}</h1>
      </div>
      <div className="end">
        {!locked && <PendingPill pending={pending} onSend={onSendEdits} say={say} />}
      </div>
    </div>
  );

  let body: ReactNode;
  if (!shown) {
    body = <BoardLoading error={error} />;
  } else if (!shown.ready) {
    body = <p className="card empty">{shown.missing ?? "Aún no hay storyboard."}</p>;
  } else {
    body = (
      <>
        {before && (
          <div className="note" role="status">
            <i aria-hidden="true" />
            <p>{roundedNote(Object.keys(before).length)}</p>
            <button className="btn" type="button" onClick={() => setBefore(null)}>
              Entendido
            </button>
          </div>
        )}
        <section className="top-board">
          <div className="player" ref={slot}>
            <Suspense fallback={<Still shot={playing} />}>
              <Preview
                slug={slug}
                board={server ?? shown}
                seek={seek}
                toggle={toggle}
                onTime={onTime}
                poster={playing?.thumb}
                dockIn={slot}
                onJump={onJump}
              />
            </Suspense>
          </div>
          <Side board={shown} refused={refused} locked={locked} onFit={fitSong} />
        </section>
        <Grid
          board={shown}
          playing={playing?.n}
          before={before}
          onSeek={onSeekShot}
          onLength={onLength}
          onMove={onMove}
          onAdd={onAdd}
          onMenu={onMenu}
          onLook={onLook}
          onSlide={onSlide}
          onSound={onSound}
          onUnmust={onUnmust}
          onSlow={onSlow}
          onIntro={onIntro}
          onEnd={onEnd}
          onSpace={onSpace}
          locked={locked}
        />
        {menu && (
          <ShotMenu
            board={shown}
            shot={menu.shot}
            at={menu.at}
            onClose={() => setMenu(null)}
            onRemove={() => removeShot(menu.shot)}
            onSwap={() => setSwap(menu.shot)}
            onIntro={(k) => setIntro(menu.shot, k)}
            onEnd={() => setEnd(menu.shot)}
            onRegroup={(r) => regroup(r)}
            onJoining={setJoining}
          />
        )}
        {joining && <JoinRing cards={joining} />}
        {swap && (
          <SwapPicker
            title={`Cambiar el plano ${swap.n} por…`}
            tiles={(shown.unused ?? []).map((x) => ({ key: x.uuid, face: <TileFace item={x} />, label: `${x.kind === "video" ? "Vídeo" : "Foto"} de las ${hourOf(x.created)}` }))}
            onClose={() => setSwap(null)}
            onPick={(uuid) => {
              const x = shown.unused?.find((u) => u.uuid === uuid);
              setSwap(null);
              if (x) replaceShot(swap, x);
            }}
          />
        )}
        {swapIn && (
          // from the big view of «Fuera»: which shot it takes the place of (a ★ can't be swapped)
          <SwapPicker
            title="¿Por qué plano lo cambias?"
            tiles={shown.shots.map((s) => ({
              key: shotKeys(shown.shots)[s.n - 1],
              // the card's own picture and corners (its styles hang from `.shot`)
              face: (
                <div className="shot pick">
                  <ShotFace shot={s} />
                </div>
              ),
              label: `Plano ${s.n}${s.why ? `: ${whyText(s.why)}` : ""}`,
              blocked: shotActions(shown, s).replace,
            }))}
            onClose={() => setSwapIn(null)}
            onPick={(key) => {
              const s = shown.shots[shotKeys(shown.shots).indexOf(key)];
              const x = swapIn;
              setSwapIn(null);
              if (s) replaceShot(s, x);
            }}
          />
        )}
        {!locked && (
          <Lightbox
            items={fueraLooks(shown.unused ?? [], cortoSeconds(shown))}
            open={look}
            onShow={setLook}
            count={(at, total) => `${at} de ${total} fuera del montaje`}
            actions={(uuid) => {
              const x = shown.unused?.find((u) => u.uuid === uuid);
              const frozen = shown.needs_normalize;
              const uses = x ? fueraWindow(x, cortoSeconds(shown)) : null;
              return (
                <>
                  {uses && <span className="muted num">{uses}</span>}
                  <button
                    type="button"
                    className="btn primary"
                    disabled={frozen}
                    onClick={() => {
                      setLook(null);
                      // once the big view has closed and given the tile its focus back: the flight starts from it
                      requestAnimationFrame(() => addItem(uuid));
                    }}
                  >
                    Añadir
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={frozen}
                    onClick={() => {
                      setLook(null);
                      if (x) setSwapIn(x);
                    }}
                  >
                    Cambiar por un plano…
                  </button>
                </>
              );
            }}
          />
        )}
        {locked ? (
          <div className="approvedrow">
            <p className="selmsg sea" role="status">
              <i aria-hidden="true" />
              <span>Storyboard aprobado.</span>
            </p>
            <ReopenButton step="board" />
          </div>
        ) : (
          <Approve onApprove={onApprove} blocked={approveBlock(shown)} mode={mode} />
        )}
      </>
    );
  }

  return (
    <>
      {head}
      {body}
      <div
        className={`toast${toast ? " on" : ""}${acts ? " act" : ""}`}
        role="status"
        aria-live="polite"
        onPointerEnter={() => setHeld(true)}
        onPointerLeave={() => setHeld(false)}
        onFocus={() => setHeld(true)}
        onBlur={() => setHeld(false)}
      >
        {toast && (
          <>
            <Clawd pose="default" className="clawd" />
            <span>
              {toast.text} {toast.saved && !acts && <span className="muted">Guardado.</span>}
            </span>
            {toast.undo && (
              <button
                type="button"
                className="link"
                onClick={() => {
                  setToast(null);
                  toast.undo!();
                }}
              >
                Deshacer
              </button>
            )}
            {toast.back && (
              <button
                type="button"
                className="link"
                onClick={() => {
                  setToast(null);
                  toast.back!.go();
                }}
              >
                Volver donde estaba <span aria-hidden="true">{toast.back.up ? "↑" : "↓"}</span>
              </button>
            )}
          </>
        )}
      </div>
    </>
  );
}

/** While the preview loads: the playing shot's picture. */
function Still({ shot }: { shot?: Shot }) {
  return <div className="screen16">{shot?.thumb && <img src={shot.thumb} alt="" />}</div>;
}


function Side({
  board,
  refused,
  locked,
  onFit,
}: {
  board: Board;
  refused: string;
  locked: boolean;
  /** «Ajustar a la canción» (or back, `undo`). */
  onFit: (undo: boolean) => void;
}) {
  const fit = fitLine(board);
  const song = songFit(board);
  const tp = tempo(board);
  // of tm's warnings the user sees only the shots it lowered, in their words; the rest are notes for Claude (uuids,
  // pair_with) or what the cards' footers already say, and the overflow sentence is the fit box
  const lowered = boardWarnings(board.warnings);
  return (
    <aside className="side">
      <div>
        <span className="muted">Dura</span>
        <div className="total num">{clock(board.total_s ?? 0)}</div>
        {song && (
          <p className="song-fit">
            <span className="num">{song.text}</span>
            {!locked && (
              <>
                {" · "}
                <button type="button" className="link" onClick={() => onFit(song.undo)}>
                  {song.action}
                </button>
              </>
            )}
          </p>
        )}
      </div>
      <p className={`fit${fit.warn ? " warn" : ""}`}>{fit.text}</p>
      {refused && <p className="refused">{refusedNote(refused)}</p>}
      {board.song && (
        <div className="song-n">
          <span className="muted">Canción</span>
          <b>{board.song.title}</b>
          {tp && (
            // one line instead of the length tiles: the names (XXS…L) are on the cards' blocks, with their full ones
            <p className="legend muted">
              <b className="num">{tp.perMinute}</b> tiempos por minuto · <b>1 compás</b> = <span className="num">{secs(tp.bar)}</span> s ·{" "}
              cada corte cae en un golpe de la canción
            </p>
          )}
        </div>
      )}
      <p className="muted">
        {!locked && "Arrastra un plano para cambiarlo de sitio; entra en la parte donde lo sueltes. "}
        <span style={{ color: "var(--amber)" }}>★</span> no puede faltar. La barra de abajo de cada vídeo marca la parte
        que usa el plano.
      </p>
      {lowered.length > 0 && (
        <ul className="warns" aria-label="Avisos">
          {lowered.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
    </aside>
  );
}

const Grid = memo(function Grid({
  board,
  playing,
  before,
  onSeek,
  onLength,
  onMove,
  onAdd,
  onMenu,
  onLook,
  onSlide,
  onSound,
  onUnmust,
  onSlow,
  onIntro,
  onEnd,
  onSpace,
  locked,
}: {
  board: Board;
  playing?: number;
  /** A video's own sound, on or off. */
  onSound: (s: Shot, on: boolean, side?: Side) => void;
  onUnmust: (s: Shot) => void;
  onSlow: (s: Shot, on: boolean, side?: Side) => void;
  /** «Hasta que entra el ritmo» from the card's chip: shot 1 to the intro's whole bars. */
  onIntro: (s: Shot, bars: number) => void;
  /** «Hasta el final de la canción» from the last card's chip. */
  onEnd: (s: Shot) => void;
  /** A video's window slid to `start` (seconds of its clip). */
  onSlide: (s: Shot, start: number) => void;
  /** Approved: it plays, nothing moves. */
  locked: boolean;
  /** An item of «Fuera» dropped on the board, at `to` in `part`; with «Añadir» (no `to`), where its date puts it. */
  onAdd: (uuid: string, to?: number, part?: string) => void;
  /** A «Fuera» tile's picture: it opens large. */
  onLook: (uuid: string) => void;
  /** A card's «…»: its shot and where its button is. */
  onMenu: (s: Shot, at: DOMRect) => void;
  /** Old seconds by card key, while the rounding notice is up. */
  before: Record<string, number> | null;
  onSeek: (s: Shot) => void;
  /** The ruler: `whole` bars (½ for XXS). */
  onLength: (s: Shot, whole: number) => void;
  onMove: (from: number, to: number, part?: string) => void;
  onSpace: () => void;
}) {
  const ids = useMemo(() => shotKeys(board.shots), [board.shots]);
  const [active, setActive] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const sensors = useSensors(
    // a click (seek, a length) isn't a drag: it starts after 6 px; on a phone, after a long press, so the page scrolls
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const pos = (id: UniqueIdentifier | undefined) => ids.indexOf(String(id)) + 1;
  // «Fuera»'s tiles drag too (`out:<uuid>`): dropped on a card, the item goes in at that card's place
  const outOf = (id: UniqueIdentifier | null | undefined) => (String(id ?? "").startsWith(OUT) ? String(id).slice(OUT.length) : null);
  const name = (id: UniqueIdentifier) => (outOf(id) ? "lo de fuera" : `el plano ${pos(id)}`);
  const onCard = (id: UniqueIdentifier | undefined) => pos(id) > 0;
  const announcements: Announcements = {
    onDragStart: ({ active: a }) => `Has cogido ${name(a.id)}.`,
    onDragOver: ({ active: a, over: o }) =>
      onCard(o?.id) ? `${cap(name(a.id))} iría al sitio ${pos(o!.id)}.` : `${cap(name(a.id))} no está sobre ningún sitio.`,
    onDragEnd: ({ active: a, over: o }) =>
      onCard(o?.id) && o!.id !== a.id
        ? `${cap(name(a.id))}, llevado al sitio ${pos(o!.id)}.`
        : `${cap(name(a.id))}, soltado donde estaba.`,
    onDragCancel: ({ active: a }) => `Has dejado ${name(a.id)} donde estaba.`,
  };
  const parts = partsOf(board.shots);
  const end = (e: DragEndEvent) => {
    setActive(null);
    setOver(null);
    if (!e.over || e.over.id === e.active.id || !onCard(e.over.id)) return;
    const to = pos(e.over.id);
    // it joins the part of the card it was dropped on
    const uuid = outOf(e.active.id);
    if (uuid) onAdd(uuid, to, parts[to - 1] ?? undefined);
    else onMove(pos(e.active.id), to, parts[to - 1] ?? undefined);
  };
  const tile = outOf(active);
  const from = active && !tile ? pos(active) : 0;
  const dragged = from ? board.shots[from - 1] : undefined;
  const draggedTile = tile ? board.unused?.find((u) => u.uuid === tile) : undefined;
  const frozen = board.needs_normalize || locked;
  return (
    <DndContext
      sensors={frozen ? [] : sensors} // not rounded yet (tm takes no move either), or approved
      collisionDetection={closestCenter}
      accessibility={{
        announcements,
        screenReaderInstructions: {
          draggable:
            "Para cambiar un plano de sitio, pulsa espacio para cogerlo, muévelo con las flechas y pulsa espacio para soltarlo. Escape lo deja donde estaba.",
        },
      }}
      onDragStart={(e: DragStartEvent) => setActive(String(e.active.id))}
      onDragOver={(e) => setOver(e.over ? String(e.over.id) : null)}
      onDragEnd={end}
      onDragCancel={() => {
        setActive(null);
        setOver(null);
      }}
    >
      {/* no shuffling while dragging (the grid is cut by headers): a bar shows where it lands */}
      <SortableContext items={ids} strategy={() => null}>
        <section className={`shots-grid${locked ? " locked" : ""}`} aria-label="Planos">
          {rows(board).map((row, r) => (
            <RowCards key={`${row.part ?? ""}-${r}`} row={row}>
              {row.shots.map((s) => {
                const id = ids[s.n - 1];
                const to = over && over !== active ? pos(over) : 0;
                // an item from «Fuera» goes in before the card (it takes its place)
                const drop = to === s.n ? (from && from < to ? "drop-after" : "drop-before") : "";
                return (
                  <Card
                    key={id}
                    id={id}
                    board={board}
                    shot={s}
                    now={s.n === playing}
                    drop={drop}
                    before={before?.[id]}
                    onSeek={onSeek}
                    onLength={onLength}
                    onMenu={frozen ? undefined : onMenu}
                    onSlide={frozen ? undefined : onSlide}
                    onSound={frozen ? undefined : onSound}
                    onUnmust={frozen ? undefined : onUnmust}
                    onSlow={frozen ? undefined : onSlow}
                    onIntro={frozen ? undefined : onIntro}
                    onEnd={frozen ? undefined : onEnd}
                    onSpace={onSpace}
                    locked={locked}
                  />
                );
              })}
            </RowCards>
          ))}
        </section>
      </SortableContext>
      {!locked && <Fuera board={board} frozen={frozen} onAdd={onAdd} onLook={onLook} />}
      <DragOverlay dropAnimation={null}>
        {dragged ? <CardFace board={board} shot={dragged} overlay /> : draggedTile ? <TileFace item={draggedTile} overlay /> : null}
      </DragOverlay>
    </DndContext>
  );
});

function RowCards({ row, children }: { row: { part?: string; seconds: number }; children: ReactNode }) {
  return (
    <>
      {row.part && (
        <div className="part" data-flip={`part:${row.part}`}>
          <h3>{row.part}</h3>
          <span className="num">{clock(row.seconds)}</span>
        </div>
      )}
      {children}
    </>
  );
}

const Card = memo(function Card({
  id,
  board,
  shot,
  now,
  drop,
  before,
  onSeek,
  onLength,
  onMenu,
  onSlide,
  onSound,
  onUnmust,
  onSlow,
  onIntro,
  onEnd,
  onSpace,
  locked,
}: {
  id: string;
  board: Board;
  shot: Shot;
  now: boolean;
  drop: string;
  before?: number;
  onSeek: (s: Shot) => void;
  onLength: (s: Shot, bars: number) => void;
  onMenu?: (s: Shot, at: DOMRect) => void;
  onSlide?: (s: Shot, start: number) => void;
  onSound?: (s: Shot, on: boolean, side?: Side) => void;
  onUnmust?: (s: Shot) => void;
  onSlow?: (s: Shot, on: boolean, side?: Side) => void;
  onIntro?: (s: Shot, bars: number) => void;
  onEnd?: (s: Shot) => void;
  onSpace: () => void;
  /** Approved: no length buttons, and it doesn't move. */
  locked: boolean;
}) {
  const { attributes, listeners, setNodeRef, isDragging } = useSortable({ id, disabled: locked });
  // A card a click or a tap focused leaves Space to the Player, as everywhere else on the page; one reached with the
  // keyboard (:focus-visible) picks up with it. Chrome already counts any focused card as :focus-visible once a key is
  // down, so the card remembers a press instead (until it loses the focus).
  const pointer = useRef(false);
  // dnd-kit's listeners are typed as bare `Function`s
  const byPointer = (fn?: Function) => (e: unknown) => {
    pointer.current = true;
    fn?.(e);
  };
  // Space and Enter on the length buttons are theirs: only the card itself picks up with the keyboard
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter") return onSeek(shot);
    if (e.key === " " && pointer.current) {
      e.preventDefault();
      return onSpace();
    }
    listeners?.onKeyDown?.(e);
  };
  return (
    <CardFace
      board={board}
      shot={shot}
      before={before}
      className={`${now ? " now" : ""}${isDragging ? " dragging" : ""}${drop ? ` ${drop}` : ""}`}
      cardRef={setNodeRef}
      props={{
        ...attributes,
        ...listeners,
        // a group, not a button: it holds the length buttons
        role: "group",
        "aria-roledescription": locked ? "plano" : "plano que se puede mover",
        // locked, dnd-kit's «press space to pick it up» would describe a move that can't happen
        "aria-describedby": locked ? undefined : attributes["aria-describedby"],
        // dnd-kit marks a disabled sortable aria-disabled; locked, a click or Enter still plays it from there
        "aria-disabled": locked ? undefined : attributes["aria-disabled"],
        "aria-pressed": undefined,
        "aria-label":
          shot.kind === "card" ? `Plano ${shot.n}, tarjeta: «${shot.card?.text ?? ""}»` : shot.kind === "black" ? `Plano ${shot.n}, negro` : `Plano ${shot.n}`,
        // where it was and where it lands, for an add or a remove that moves the cards (`flight.ts`)
        "data-flip": `card:${id}`,
        onKeyDown,
        onMouseDown: byPointer(listeners?.onMouseDown),
        onTouchStart: byPointer(listeners?.onTouchStart),
        onBlur: () => {
          pointer.current = false;
        },
        onClick: () => onSeek(shot),
      }}
      onLength={locked ? undefined : (whole) => onLength(shot, whole)}
      onMenu={locked || !onMenu ? undefined : (at) => onMenu(shot, at)}
      onSlide={locked || !onSlide ? undefined : (start) => onSlide(shot, start)}
      onSound={locked || !onSound ? undefined : (on, side) => onSound(shot, on, side)}
      onUnmust={locked || !onUnmust ? undefined : () => onUnmust(shot)}
      onSlow={locked || !onSlow ? undefined : (on, side) => onSlow(shot, on, side)}
      onIntro={locked || !onIntro ? undefined : (k) => onIntro(shot, k)}
      onEnd={locked || !onEnd ? undefined : () => onEnd(shot)}
      locked={locked}
    />
  );
});

function CardFace({
  board,
  shot: s,
  className = "",
  overlay,
  cardRef,
  props,
  before,
  onLength,
  onMenu,
  onSlide,
  onSound,
  onUnmust,
  onSlow,
  onIntro,
  onEnd,
  locked,
}: {
  board: Board;
  shot: Shot;
  before?: number;
  className?: string;
  overlay?: boolean;
  cardRef?: (el: HTMLElement | null) => void;
  props?: Record<string, unknown>;
  /** The ruler: `whole` bars (½ for XXS). */
  onLength?: (whole: number) => void;
  /** «…»: Quitar del montaje, Cambiar por…, Hasta que entra el ritmo */
  onMenu?: (at: DOMRect) => void;
  /** A video: its window, slid to `start`. */
  onSlide?: (start: number) => void;
  /** A video: its own sound, on or off. */
  onSound?: (on: boolean, side?: Side) => void;
  onUnmust?: () => void;
  onSlow?: (on: boolean, side?: Side) => void;
  /** «Hasta que entra el ritmo»: shot 1 to those whole bars (the chip under the ruler). */
  onIntro?: (bars: number) => void;
  /** «Hasta el final de la canción»: the last shot (the chip under the ruler). */
  onEnd?: () => void;
  /** Approved: its length is read, not offered. */
  locked?: boolean;
}) {
  const why = whyText(s.why);
  const describe = clipText(s);
  // offered on shot 1 over a beatless intro, on the card itself (only in «…» Albert didn't find it)
  const chip = onIntro && !overlay ? introChip(board, s) : null;
  // and on the last one, until the end of the song (its own steps don't have to fit)
  const endOf = onEnd && !overlay ? endChip(board, s) : null;
  const descId = `desc-${s.n}-${s.uuid}`;
  return (
    <article
      ref={cardRef}
      className={`shot${overlay ? " overlay" : ""}${className}`}
      {...props}
      aria-describedby={[props?.["aria-describedby"], describe ? descId : ""].filter(Boolean).join(" ") || undefined}
    >
      <ShotFace shot={s} before={before} onSlide={onSlide} onSound={onSound} onUnmust={onUnmust} onSlow={onSlow}>
        {describe && (
          <span id={descId} hidden>
            {describe}
          </span>
        )}
      </ShotFace>
      <div className="body">
        {(why || onMenu) && (
          <div className="why-row">
            <p className="why" title={why}>
              {why}
            </p>
            {onMenu && (
              <button
                type="button"
                className="more"
                aria-label={`Más del plano ${s.n}`}
                aria-haspopup="menu"
                title="Quitar, cambiar u otra duración"
                {...keepToItself}
                onClick={(e) => {
                  e.stopPropagation();
                  onMenu(e.currentTarget.getBoundingClientRect());
                }}
              >
                <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
                  <circle cx="3.5" cy="8" r="1.4" fill="currentColor" />
                  <circle cx="8" cy="8" r="1.4" fill="currentColor" />
                  <circle cx="12.5" cy="8" r="1.4" fill="currentColor" />
                </svg>
              </button>
            )}
          </div>
        )}
        {s.silent || s.kind === "card" || s.kind === "black" ? (
          // in the silence after the song, or a card: its seconds, set by Claude (no bars to choose)
          <div className="ruler">
            <div className="lenline">
              <b className="num">{silentLength(s) ?? `${secs(s.seconds)} s`}</b>
              <span>{s.kind === "card" ? "Tarjeta" : s.kind === "black" ? "Negro" : "En silencio"}</span>
            </div>
          </div>
        ) : (
          <Ruler board={board} shot={s} onSet={locked || overlay ? undefined : onLength} locked={locked} />
        )}
        {chip && (
          <button
            type="button"
            className={`intro-chip${chip.on ? " on" : ""}`}
            aria-pressed={chip.on}
            aria-label={chip.text}
            title="El plano 1 dura hasta que entra el ritmo de la canción"
            {...keepToItself}
            onClick={(e) => {
              e.stopPropagation();
              if (!chip.on) onIntro?.(chip.bars);
            }}
          >
            {/* the name and its seconds each in one piece: a narrow card wraps between them, never inside */}
            {chip.text.split(" · ").map((part, i) => (
              <span key={i}>{i ? `· ${part}` : part}</span>
            ))}
          </button>
        )}
        {endOf && (
          <button
            type="button"
            className={`intro-chip${endOf.on ? " on" : ""}`}
            aria-pressed={endOf.on}
            aria-disabled={endOf.block ? true : undefined}
            aria-label={endOf.text}
            title={endOf.block ?? "El último plano dura hasta que la canción deja de sonar, aunque no encaje en compases"}
            {...keepToItself}
            onClick={(e) => {
              e.stopPropagation();
              if (!endOf.on && !endOf.block) onEnd?.();
            }}
          >
            {endOf.text.split(" · ").map((part, i) => (
              <span key={i}>{i ? `· ${part}` : part}</span>
            ))}
          </button>
        )}
      </div>
    </article>
  );
}

/** One half of a pair with a video: its sound switch (unavailable while the other half sounds) and its slow-motion
 * switch, top right of its half, as a single clip's. Nothing on a photo half. */
/** The montage is vertical (9:16): its pairs are stacked, their halves top and bottom. */
export const Tall = createContext(false);

function PairSwitches({ shot: s, k, side, onSound, onSlow }: {
  shot: Shot;
  k: number;
  side: Side;
  onSound?: (on: boolean, side?: Side) => void;
  onSlow?: (on: boolean, side?: Side) => void;
}) {
  const sound = sideSoundChip(s, k);
  const slowmo = sideSlowChip(s, k);
  if (!sound && !slowmo) return null;
  const half = halfName(side, useContext(Tall));
  return (
    <span className={`side-chips ${side}`}>
      {sound &&
        (onSound ? (
          <button
            type="button"
            className={`chip sound${sound.on ? " on" : ""}`}
            aria-label={`${sound.on ? "Con su sonido" : "Sin su sonido"} (${half})`}
            title={sound.title}
            disabled={!!sound.blocked}
            {...keepToItself}
            onClick={(e) => {
              e.stopPropagation();
              onSound(!sound.on, side);
            }}
          >
            <Glyph kind={sound.on ? "sound" : "muted"} />
          </button>
        ) : (
          sound.on && (
            <span className="chip sound on" role="img" aria-label={`Con su sonido (${half})`} title={sound.title}>
              <Glyph kind="sound" />
            </span>
          )
        ))}
      {slowmo &&
        (onSlow ? (
          <button
            type="button"
            className={`chip slowmo num${slowmo.on ? " on" : ""}`}
            aria-label={`${slowmo.title} (${half})`}
            title={slowmo.title}
            {...keepToItself}
            onClick={(e) => {
              e.stopPropagation();
              onSlow(!slowmo.on, side);
            }}
          >
            <Glyph kind="slow" />
            <b className="touch">{slowmo.label}</b>
          </button>
        ) : (
          slowmo.on && (
            <span className="chip slowmo num on" role="img" aria-label={`${slowmo.title} (${half})`} title={slowmo.title}>
              <Glyph kind="slow" />
              <b className="touch">{slowmo.label}</b>
            </span>
          )
        ))}
    </span>
  );
}

/**
 * A shot's picture and its corners: number and ★ top left; a clip's sound top right (one round button, on or off);
 * its length bottom right, after its speed or frozen end; the amber «antes» bottom left while the rounding notice is
 * up; the window bar along the bottom.
 */
function ShotFace({
  shot: s,
  before,
  onSlide,
  onSound,
  onUnmust,
  onSlow,
  children,
}: {
  shot: Shot;
  before?: number;
  onSlide?: (start: number) => void;
  onSound?: (on: boolean, side?: Side) => void;
  onUnmust?: () => void;
  onSlow?: (on: boolean, side?: Side) => void;
  children?: ReactNode;
}) {
  const chips = badges(s, before);
  const by = (k: Badge["kind"]) => chips.find((c) => c.kind === k);
  const pics = pictures(s);
  // the clip's speed, its frozen end and its length; a pair's glyph only if its second photo has no picture
  const media = chips.filter((c) => ["slow", "fast", "hold", "video"].includes(c.kind) || (c.kind === "pair" && pics.length < 2));
  const range = clipRange(s);
  const starred = by("must");
  const was = by("before");
  const sound = soundChip(s);
  const slowmo = slowChip(s);
  const halves = s.sides ? (["left", "right"] as const) : [];
  return (
    <figure className={s.kind === "card" || s.kind === "black" ? "dark" : undefined}>
      {s.kind === "card" && <span className="textcard">{s.card?.text}</span>}
      {pics.length === 2 ? (
        // a pair: both photos, side by side (stacked in a vertical montage: CSS), each filling its half
        <span className="pair-pics">
          {pics.map((p) => (
            <img key={p} src={p} alt="" loading="lazy" draggable={false} />
          ))}
        </span>
      ) : (
        pics[0] && <img src={pics[0]} alt="" loading="lazy" draggable={false} />
      )}
      <span className="corner tl">
        <span className="n num">{s.n}</span>
        {starred &&
          (onUnmust ? (
            // the user takes the ★ off: the must leaves the list, and the shot can go out or be swapped
            <button
              type="button"
              className="chip star"
              aria-label="Quitar la ★: ya no es imprescindible"
              title="Imprescindible. Púlsala para que deje de serlo."
              {...keepToItself}
              onClick={(e) => {
                e.stopPropagation();
                onUnmust();
              }}
            >
              <Glyph kind="star" />
            </button>
          ) : (
            <span className="chip star" role="img" aria-label={starred.title} title={starred.title}>
              <Glyph kind="star" />
            </span>
          ))}
      </span>
      {sound &&
        (onSound ? (
          <button
            type="button"
            className={`chip sound${sound.on ? " on" : ""}`}
            aria-label={sound.on ? "Con su sonido" : "Sin su sonido"}
            title={sound.title}
            {...keepToItself}
            onClick={(e) => {
              e.stopPropagation();
              onSound(!sound.on);
            }}
          >
            <Glyph kind={sound.on ? "sound" : "muted"} />
          </button>
        ) : (
          sound.on && (
            <span className="chip sound on" role="img" aria-label="Con su sonido" title={sound.title}>
              <Glyph kind="sound" />
            </span>
          )
        ))}
      {slowmo &&
        (onSlow ? (
          <button
            type="button"
            className={`chip slowmo num${slowmo.on ? " on" : ""}`}
            aria-label={slowmo.title}
            title={slowmo.title}
            {...keepToItself}
            onClick={(e) => {
              e.stopPropagation();
              onSlow(!slowmo.on);
            }}
          >
            <Glyph kind="slow" />
            <b className="touch">{slowmo.label}</b>
          </button>
        ) : (
          slowmo.on && (
            <span className="chip slowmo num on" role="img" aria-label={slowmo.title} title={slowmo.title}>
              <Glyph kind="slow" />
              <b className="touch">{slowmo.label}</b>
            </span>
          )
        ))}
      {halves.map((side, k) => (
        <PairSwitches key={side} shot={s} k={k} side={side} onSound={onSound} onSlow={onSlow} />
      ))}
      {was && (
        <span className="chip before num" role="img" aria-label={was.title} title={was.title}>
          {was.label}
        </span>
      )}
      {media.length > 0 && (
        <span className="chip media num">
          {media.map((c) => (
            <span key={c.kind} className="seg" role="img" aria-label={c.title} title={c.title}>
              {c.kind !== "video" && <Glyph kind={c.kind} />}
              {(c.kind === "slow" || c.kind === "fast") && <b className="touch">{c.label}</b>}
              {c.kind === "video" && c.label}
            </span>
          ))}
        </span>
      )}
      {range &&
        (onSlide ? (
          <WindowBar shot={s} onSlide={onSlide} />
        ) : (
          <span className="range" aria-hidden="true">
            <i style={{ left: `min(${range.in}%, calc(100% - 3px))`, width: `${range.out - range.in}%` }} />
          </span>
        ))}
      {children}
    </figure>
  );
}

/**
 * A card's length, «compases a la vista» (as a region in Logic or Ableton): a line with its name and seconds, one block
 * per bar (XXS and XS split the first bar, then 2…8 and «+»), and the names under their blocks. One `role="slider"`:
 * a press or a drag sets it (shown live, saved on release), ←/→ a bar (half between XXS and XS), Shift+←/→ the named
 * lengths, Home/End the least and the most; keys are saved 0,7 s after the last one. All values come from `ruler.ts`.
 */
function Ruler({ board, shot: s, onSet, locked }: { board: Board; shot: Shot; onSet?: (whole: number) => void; locked?: boolean }) {
  const [live, setLive] = useState<number | null>(null);
  const liveRef = useRef<number | null>(null);
  const press = useRef<{ id: number; touch: boolean; x0: number; y0: number; started: boolean; left: number; width: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latest = useRef({ onSet, value: null as number | null });
  useEffect(() => () => clearTimeout(timer.current), []);
  const base = ruler(board, s);
  const r = live != null && live !== base.value ? ruler(board, asLength(board, s, live)) : base;
  latest.current = { onSet, value: base.value };
  const nameId = `len-${s.n}-${s.uuid}`;
  const whyId = `len-why-${s.n}-${s.uuid}`;
  const blockedXxs = r.blocks[0].blocked ? r.blocks[0].title : null;
  const show = (x: number | null) => {
    liveRef.current = x;
    setLive(x);
  };
  const save = () => {
    clearTimeout(timer.current);
    const to = liveRef.current;
    show(null);
    if (to != null && to !== latest.current.value) latest.current.onSet?.(to);
  };
  // a block that can't be chosen does nothing: the length stays where it was
  const pick = (x: number | null) => {
    if (x != null) show(x);
  };
  const at = (x: number) => pickAt(board, s, blockAt(x - (press.current?.left ?? 0), press.current?.width ?? 1));
  const step = (e: React.PointerEvent<HTMLElement>, type: "down" | "move" | "up" | "cancel") => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    switch (scrubStep(p, { type, x: e.clientX, y: e.clientY })) {
      case "start":
        p.started = true;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        pick(at(e.clientX));
        break;
      case "seek":
        pick(at(e.clientX));
        break;
      case "end":
        press.current = null;
        save();
        break;
      case "tap":
        pick(at(p.x0));
        press.current = null;
        save();
        break;
      case "abandon":
        press.current = null;
        show(null);
        break;
      case "ignore":
        press.current = null;
        break;
    }
  };
  const head = (
    <div className="lenline" id={nameId}>
      {/* a short name large; a sentence («Hasta que entra el ritmo») smaller, and it may wrap */}
      <b className={r.name.length > 4 ? "long" : undefined}>{r.name}</b>
      <span className="num">{r.line}</span>
    </div>
  );
  if (locked) return <div className="ruler locked">{head}</div>;
  const off = !onSet || !!r.frozen;
  return (
    <div className={`ruler${live != null ? " live" : ""}${off ? " off" : ""}`}>
      {head}
      <div
        className="blocks"
        role="slider"
        tabIndex={off ? -1 : 0}
        aria-label={`Duración del plano ${s.n}`}
        aria-disabled={off || undefined}
        aria-valuemin={r.min}
        aria-valuemax={r.max}
        aria-valuenow={r.value ?? undefined}
        aria-valuetext={r.valuetext}
        aria-describedby={blockedXxs ? whyId : undefined}
        title={r.frozen ?? undefined}
        {...keepToItself}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => {
          if (off || e.button !== 0 || press.current) return;
          e.stopPropagation();
          const touch = e.pointerType !== "mouse";
          if (!touch) e.preventDefault();
          const box = e.currentTarget.getBoundingClientRect();
          press.current = { id: e.pointerId, touch, x0: e.clientX, y0: e.clientY, started: false, left: box.left, width: box.width };
          step(e, "down");
        }}
        onPointerMove={(e) => step(e, "move")}
        onPointerUp={(e) => step(e, "up")}
        onPointerCancel={(e) => step(e, "cancel")}
        onKeyDown={(e) => {
          if (off) return;
          const from = liveRef.current ?? base.value ?? 1;
          const [lo, hi] = ends(board, s);
          const dir = e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : 0;
          const to = dir ? (e.shiftKey ? jump(board, s, from, dir) : stepBars(board, s, from, dir)) : e.key === "Home" ? lo : e.key === "End" ? hi : null;
          if (to == null) return;
          e.preventDefault(); // not the player's ±1 s, nor the page's scroll
          e.stopPropagation();
          show(to);
          clearTimeout(timer.current);
          timer.current = setTimeout(save, 700);
        }}
        onBlur={() => liveRef.current != null && !press.current && save()}
      >
        {r.blocks.map((b, i) => (
          <i
            key={i}
            className={[
              b.more ? "plus" : i === 0 ? "h1" : i === 1 ? "h2" : "",
              b.filled ? "in" : "",
              b.current ? "cur" : "",
              b.out ? "out" : "",
              b.blocked ? "blocked" : "",
              b.disabled && !b.current ? "no" : "",
            ]
              .filter(Boolean)
              .join(" ")}
            title={b.title}
          >
            {b.more ? b.text : null}
          </i>
        ))}
      </div>
      <div className="labels" aria-hidden="true">
        {r.blocks.map((b, i) => (
          <span key={i} className={b.label && b.label === r.name ? "on" : undefined}>
            {b.label}
          </span>
        ))}
      </div>
      {blockedXxs && (
        <span id={whyId} hidden>
          {blockedXxs}
        </span>
      )}
    </div>
  );
}

/**
 * The bar under a video's picture: the part of the clip the shot uses, which slides sideways along it (the «slip» edit
 * of Premiere, Final Cut and Resolve: same length and speed, another part of the clip). A mouse drags from the press;
 * a finger once it moves sideways more than up or down (`scrubStep`, as the strip), so the page still scrolls. ←/→
 * move it half a second. Saved on release (or 0,7 s after the last key).
 */
function WindowBar({ shot: s, onSlide }: { shot: Shot; onSlide: (start: number) => void }) {
  const [live, setLive] = useState<number | null>(null);
  const liveRef = useRef<number | null>(null);
  const press = useRef<{ id: number; touch: boolean; x0: number; y0: number; started: boolean; width: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latest = useRef({ s, onSlide });
  latest.current = { s, onSlide };
  useEffect(() => () => clearTimeout(timer.current), []);
  const length = s.src_out! - s.src_in!;
  const start = live ?? s.src_in!;
  const range = clipRange({ ...s, src_in: start, src_out: start + length })!;
  const show = (x: number | null) => {
    liveRef.current = x;
    setLive(x);
  };
  const save = () => {
    clearTimeout(timer.current);
    const to = liveRef.current;
    show(null);
    if (to != null) latest.current.onSlide(to);
  };
  const step = (e: React.PointerEvent<HTMLElement>, type: "down" | "move" | "up" | "cancel") => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    switch (scrubStep(p, { type, x: e.clientX, y: e.clientY })) {
      case "start":
        p.started = true;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        show(s.src_in!);
        break;
      case "seek":
        show(slideStart(s, s.src_in!, e.clientX - p.x0, p.width));
        break;
      case "end":
        press.current = null;
        save();
        break;
      case "abandon":
        press.current = null;
        show(null);
        break;
      case "tap":
      case "ignore":
        press.current = null;
        break;
    }
  };
  const mine = (e: { stopPropagation: () => void }) => e.stopPropagation(); // not the card's drag, nor its seek
  return (
    <span
      className={`range slide${live != null ? " on" : ""}`}
      role="slider"
      tabIndex={0}
      aria-label={`Parte del vídeo que usa el plano ${s.n}`}
      aria-valuemin={0}
      aria-valuemax={Math.round((s.clip_s! - length) * 10) / 10}
      aria-valuenow={Math.round(start * 10) / 10}
      aria-valuetext={windowText(start, length)}
      title="Arrastra para usar otra parte del vídeo"
      onMouseDown={mine}
      onTouchStart={mine}
      onClick={mine}
      onPointerDown={(e) => {
        if (e.button !== 0 || press.current) return;
        e.stopPropagation();
        const touch = e.pointerType !== "mouse";
        if (!touch) e.preventDefault();
        const width = e.currentTarget.getBoundingClientRect().width;
        press.current = { id: e.pointerId, touch, x0: e.clientX, y0: e.clientY, started: false, width };
        step(e, "down");
      }}
      onPointerMove={(e) => step(e, "move")}
      onPointerUp={(e) => step(e, "up")}
      onPointerCancel={(e) => step(e, "cancel")}
      onKeyDown={(e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault(); // not the player's ±1 s
        e.stopPropagation();
        show(nudge(s, liveRef.current ?? s.src_in!, e.key === "ArrowLeft" ? -1 : 1));
        clearTimeout(timer.current);
        timer.current = setTimeout(save, 700);
      }}
      onBlur={() => liveRef.current != null && !press.current && save()}
    >
      <i style={{ left: `min(${range.in}%, calc(100% - 3px))`, width: `${range.out - range.in}%` }} />
      {live != null && (
        <b className="range-time num" style={{ left: `${Math.min(80, Math.max(20, (range.in + range.out) / 2))}%` }}>
          {windowText(start, length)}
        </b>
      )}
    </span>
  );
}

const OUT = "out:";
const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/** A control inside a card: its press, tap or key is its own, not the card's (no drag, no seek). */
const keepToItself = {
  onMouseDown: (e: { stopPropagation: () => void }) => e.stopPropagation(),
  onTouchStart: (e: { stopPropagation: () => void }) => e.stopPropagation(),
  onPointerDown: (e: { stopPropagation: () => void }) => e.stopPropagation(),
  onKeyDown: (e: { stopPropagation: () => void }) => e.stopPropagation(),
};

/** A card's «…»: «Cambiar por…», «Quitar del montaje» and, on shot 1 over a beatless intro, «Hasta que entra el
 * ritmo» (the bars until the beat comes in). Drawn over the page under its button. */
function ShotMenu({
  board,
  shot,
  at,
  onClose,
  onRemove,
  onSwap,
  onIntro,
  onEnd,
  onRegroup,
  onJoining,
}: {
  board: Board;
  shot: Shot;
  at: DOMRect;
  onClose: () => void;
  onRemove: () => void;
  onSwap: () => void;
  /** «Hasta que entra el ritmo»: shot 1 to those whole bars. */
  onIntro: (bars: number) => void;
  /** «Hasta el final de la canción»: the last shot. */
  onEnd: () => void;
  /** «Agrupar con la de…» or «Desagrupar». */
  onRegroup: (r: Regroup) => void;
  /** The cards an entry would join, while it is hovered or focused from the keyboard (null: none). */
  onJoining: (cards: string[] | null) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  useDismiss(box, onClose, true);
  useEffect(() => box.current?.querySelector<HTMLElement>("[role^=menuitem]:not([aria-disabled=true])")?.focus(), []);
  const why = shotActions(board, shot);
  const noneOut = (board.unused ?? []).length === 0 ? "No hay nada fuera del montaje." : null;
  const swapWhy = why.replace ?? noneOut;
  const st = board.needs_normalize ? null : stepper(board, shot);
  const intro = st?.intro ?? null;
  const end = endChip(board, shot);
  const width = 268;
  const regroups = regroupOptions(board, shot);
  // the ring on the two cards: with a mouse over it, or the keyboard on it (not a tap, and not the focus the menu
  // gives its first entry when a click opens it)
  const join = (r: Regroup) => ({
    onPointerEnter: (e: React.PointerEvent) => e.pointerType === "mouse" && !r.blocked && onJoining(r.cards),
    onPointerLeave: () => onJoining(null),
    onFocus: (e: React.FocusEvent<HTMLElement>) => onJoining(!r.blocked && e.currentTarget.matches(":focus-visible") ? r.cards : null),
    onBlur: () => onJoining(null),
  });
  const left = Math.max(8, Math.min(at.right - width, window.innerWidth - width - 8));
  const item = (label: string, blocked: string | null, run: () => void, extra?: { note?: string; checked?: boolean }) => (
    <button
      type="button"
      role={extra?.checked !== undefined ? "menuitemcheckbox" : "menuitem"}
      aria-checked={extra?.checked}
      aria-disabled={blocked ? true : undefined}
      title={blocked ?? undefined}
      onClick={() => {
        if (blocked) return;
        onClose();
        run();
      }}
    >
      {label}
      {(blocked || extra?.note) && <small className="num">{blocked ?? extra?.note}</small>}
    </button>
  );
  return (
    <div ref={box} className="shot-menu" role="menu" aria-label={`Plano ${shot.n}`} style={{ left, top: at.bottom + 6, width }}>
      {regroups.map((r) => (
        <button
          key={r.label}
          type="button"
          role="menuitem"
          className="regroup"
          aria-disabled={r.blocked ? true : undefined}
          {...join(r)}
          onClick={() => {
            if (r.blocked) return;
            onClose();
            onRegroup(r);
          }}
        >
          {r.action === "group" ? (
            <span className="pv" aria-hidden="true">
              {r.thumbs.map((p, i) => (p ? <img key={i} src={p} alt="" /> : <span key={i} />))}
            </span>
          ) : (
            <span className="pv-two" aria-hidden="true">
              {r.thumbs.map((p, i) => (
                <span key={i} className="pv">{p && <img src={p} alt="" />}</span>
              ))}
            </span>
          )}
          <span className="txt">
            {r.label}
            <small className="num">{r.note}</small>
          </span>
        </button>
      ))}
      {regroups.length > 0 && <div className="sep" role="separator" />}
      {intro &&
        item("Hasta que entra el ritmo", null, () => onIntro(intro.bars), {
          note: `${intro.bars} compases · ${secs(intro.seconds)} s`,
          checked: shot.intro === true, // chosen as that, not a length that happens to match
        })}
      {end &&
        item("Hasta el final de la canción", end.block, onEnd, {
          note: `${secs(end.seconds)} s`,
          checked: end.on,
        })}
      {item("Cambiar por…", swapWhy, onSwap)}
      {item("Quitar del montaje", why.remove, onRemove)}
    </div>
  );
}

/** One ring around the cards an entry of the «…» menu would join (the new shots' colour), or one around each when
 * they are on two rows. Drawn over the page, measured from the cards as they are now. */
function JoinRing({ cards }: { cards: string[] }) {
  const [boxes, setBoxes] = useState<DOMRect[]>([]);
  useLayoutEffect(() => {
    const rs = cards
      .map((k) => document.querySelector(`[data-flip="${CSS.escape(k)}"]`)?.getBoundingClientRect())
      .filter((r): r is DOMRect => !!r);
    const oneRow = rs.length === 2 && Math.abs(rs[0].top - rs[1].top) < 2;
    setBoxes(oneRow ? [new DOMRect(rs[0].left, rs[0].top, rs[1].right - rs[0].left, Math.max(rs[0].height, rs[1].height))] : rs);
  }, [cards]);
  return (
    <>
      {boxes.map((r, i) => (
        <div key={i} className="join-ring" aria-hidden="true" style={{ left: r.left - 6, top: r.top - 6, width: r.width + 12, height: r.height + 12 }} />
      ))}
    </>
  );
}

/** «Cambiar por…»: tiles to pick from. A shot's «…» lists «Fuera» (what takes its place); «Fuera»'s big view lists the
 * shots (which one it replaces; a ★ can't be). */
function SwapPicker({
  title,
  tiles,
  onClose,
  onPick,
}: {
  title: string;
  tiles: { key: string; face: ReactNode; label: string; blocked?: string | null }[];
  onClose: () => void;
  onPick: (key: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  useDismiss(box, onClose);
  useEffect(() => box.current?.querySelector<HTMLElement>(".tile button:not(:disabled)")?.focus(), []);
  return (
    <div className="swap-back">
      <div ref={box} className="swap" role="dialog" aria-modal="true" aria-label={title}>
        <header>
          <b>{title}</b>
          <span className="muted">Se queda su sitio, su parte y su duración.</span>
          <button type="button" className="btn sm" onClick={onClose}>
            Cancelar
          </button>
        </header>
        <div className="tiles">
          {tiles.map((x) => (
            <div key={x.key} className="tile">
              <button
                type="button"
                aria-label={x.blocked ? `${x.label}. ${x.blocked}` : x.label}
                title={x.blocked ?? x.label}
                disabled={!!x.blocked}
                onClick={() => onPick(x.key)}
              >
                {x.face}
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

const hourOf = (iso: string) => (iso.length >= 16 ? iso.slice(11, 16) : "");

/** A «Fuera» tile's picture: the thumb, and a video's length. */
function TileFace({ item: x, overlay }: { item: Unused; overlay?: boolean }) {
  return (
    <figure className={overlay ? "tile-face overlay" : "tile-face"}>
      {x.thumb ? <img src={x.thumb} alt="" loading="lazy" draggable={false} /> : <span className="nothumb" />}
      {x.kind === "video" && x.duration != null && <span className="dur num">{fmtClip(x.duration)}</span>}
    </figure>
  );
}

/** «Fuera del montaje»: what the pantry has and no shot uses, by capture time; its picture opens it large, «Añadir» puts
 * it where its date goes, and a drag puts it where it is dropped. */
function Fuera({ board, frozen, onAdd, onLook }: { board: Board; frozen: boolean; onAdd: (uuid: string) => void; onLook: (uuid: string) => void }) {
  const unused = board.unused ?? [];
  // dropped back here, an item stays out
  const { setNodeRef } = useDroppable({ id: "fuera" });
  return (
    <section ref={setNodeRef} className="fuera" aria-labelledby="fuera-h">
      <div className="part">
        <h3 id="fuera-h">Fuera del montaje</h3>
        <span className="num">{unused.length}</span>
      </div>
      {unused.length ? (
        <>
          <p className="muted">
            Lo que elegiste en Material y no ha entrado, por fecha. Tócalo para verlo en grande.{" "}
            {!frozen && "Añadir lo pone donde le toca por su fecha; si lo arrastras al storyboard, entra donde lo sueltes."}
          </p>
          <div className="tiles">
            {unused.map((x) => (
              <FueraTile key={x.uuid} item={x} frozen={frozen} onAdd={onAdd} onLook={onLook} />
            ))}
          </div>
        </>
      ) : (
        <p className="muted">Todo lo que elegiste en Material está en el montaje.</p>
      )}
    </section>
  );
}

function FueraTile({
  item: x,
  frozen,
  onAdd,
  onLook,
}: {
  item: Unused;
  frozen: boolean;
  onAdd: (uuid: string) => void;
  onLook: (uuid: string) => void;
}) {
  const { setNodeRef, listeners, isDragging } = useDraggable({ id: `${OUT}${x.uuid}`, disabled: frozen });
  // the mouse and a long press drag it (from its picture too: a press there is the drag's until it moves); the keyboard
  // uses «Añadir» (no dnd-kit keyboard pick-up for a tile)
  const { onKeyDown: _, ...pointer } = (listeners ?? {}) as Record<string, (e: unknown) => void>;
  const what = `${x.kind === "video" ? "Vídeo" : "Foto"} de las ${hourOf(x.created)}`;
  return (
    <div ref={setNodeRef} className={`tile${isDragging ? " dragging" : ""}`} data-flip={`${OUT}${x.uuid}`} {...pointer}>
      <button type="button" className="tile-pic" data-look={x.uuid} aria-label={`Ver en grande: ${x.what ?? what}`} title="Ver en grande" onClick={() => onLook(x.uuid)}>
        <TileFace item={x} />
      </button>
      <button type="button" className="btn sm" disabled={frozen} aria-label={`Añadir: ${x.what ?? what}`} {...keepToItself} onClick={() => onAdd(x.uuid)}>
        Añadir
      </button>
    </div>
  );
}

const PATHS: Record<string, ReactNode> = {
  star: <path d="M6 .9l1.5 3.2 3.5.4-2.6 2.4.7 3.5L6 8.6 2.9 10.4l.7-3.5L1 4.5l3.5-.4z" fill="currentColor" />,
  photo: (
    <>
      <rect x="1" y="2" width="10" height="8" rx="1.6" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <path d="M1.8 9L4.5 6l2 2 1.5-1.6L10.2 9" fill="none" stroke="currentColor" strokeWidth="1" />
    </>
  ),
  pair: (
    <>
      <rect x="1" y="3.6" width="7.4" height="6.4" rx="1.3" fill="none" stroke="currentColor" strokeWidth="1.1" />
      <path d="M3.4 2h6.3a1.3 1.3 0 0 1 1.3 1.3V8" fill="none" stroke="currentColor" strokeWidth="1.1" />
    </>
  ),
  video: <path d="M2.5 1.8v8.4L10 6z" fill="currentColor" />,
  slow: <circle cx="6" cy="6" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.2" strokeDasharray="1.45 1.45" />,
  fast: <path d="M1 2v8l5-4zm5 0v8l5-4z" fill="currentColor" />,
  hold: <path d="M3 1.5h2v9H3zm4 0h2v9H7z" fill="currentColor" />,
  sound: (
    <>
      <path d="M1 4.2h2.2L6 1.8v8.4L3.2 7.8H1z" fill="currentColor" />
      <path d="M7.8 3.8a3 3 0 0 1 0 4.4M9.4 2.4a5 5 0 0 1 0 7.2" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
    </>
  ),
  muted: (
    <>
      <path d="M1 4.2h2.2L6 1.8v8.4L3.2 7.8H1z" fill="currentColor" />
      <path d="M7.8 4.4l3 3.2m0-3.2l-3 3.2" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
    </>
  ),
};

/** Small monochrome 12x12 glyphs in the style of SF Symbols; they take the chip's text colour. */
function Glyph({ kind }: { kind: string }) {
  return (
    <svg className="glyph" viewBox="0 0 12 12" width="11" height="11" aria-hidden="true" focusable="false">
      {PATHS[kind]}
    </svg>
  );
}

function PendingPill({
  pending,
  onSend,
  say,
}: {
  pending: Pending;
  onSend: (ask: boolean) => Promise<number>;
  say: (text: string) => void;
}) {
  const lines = pendingLines(pending);
  const n = lines.length;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!n) setOpen(false);
  }, [n]);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: globalThis.KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  const send = async (ask: boolean) => {
    setBusy(true);
    setError("");
    try {
      const sent = await onSend(ask);
      setOpen(false);
      say(
        ask
          ? `Le he mandado tus ${sent} ${sent === 1 ? "cambio" : "cambios"} a Claude y le he preguntado qué le parecen.`
          : `Le he contado a Claude tus ${sent} ${sent === 1 ? "cambio" : "cambios"}.`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`pending${n ? " has" : ""}`} ref={box}>
      <button type="button" disabled={!n} aria-expanded={open} onClick={() => setOpen(!open)}>
        <i aria-hidden="true" />
        <span>{n ? `${n} ${n === 1 ? "cambio" : "cambios"} que Claude aún no sabe` : "Claude está al día"}</span>
      </button>
      {open && (
        <div className="pop" role="dialog" aria-label="Cambios que Claude aún no sabe">
          <p className="lead">Ya están guardados. Claude los leerá con tu próximo mensaje, o ahora si quieres:</p>
          <ul>
            {lines.slice(0, PENDING_SHOWN).map((l, i) => (
              <li key={i}>{l}</li>
            ))}
            {n > PENDING_SHOWN && <li>y {n - PENDING_SHOWN} cambios más</li>}
          </ul>
          {error && <p className="error">No se ha podido enviar: {error}</p>}
          <footer>
            <button className="btn" type="button" disabled={busy} onClick={() => void send(false)}>
              Contárselo
            </button>
            <button className="btn primary" type="button" disabled={busy} onClick={() => void send(true)}>
              Preguntarle qué le parece
            </button>
          </footer>
        </div>
      )}
    </div>
  );
}

function Approve({ onApprove, blocked, mode }: { onApprove: () => Promise<unknown>; blocked: string | null; mode: BoardMode }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Claude live but never saying he's done (idle, or his ready lost): the user can approve without him, for this visit
  const [noWait, setNoWait] = useState(false);
  const reviewing = mode === "reviewing" && !noWait;
  const approve = async () => {
    setBusy(true);
    setError("");
    try {
      await onApprove();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };
  return (
    <div className="board-actions">
      <button
        className="btn primary big"
        type="button"
        disabled={busy || !!blocked || reviewing || mode === "early"}
        onClick={() => void approve()}
      >
        Aprobar el storyboard
      </button>
      {mode === "early" ? (
        <span className="muted">Antes tienes que aprobar el guion.</span>
      ) : reviewing ? (
        // Claude goes through it after the script's approval: his ready on board says it's done
        <>
          <span className="muted reading">
            Claude está repasando el storyboard
            <Dots />
          </span>
          <button className="textlink nowait" type="button" onClick={() => setNoWait(true)}>
            Aprobar sin esperar
          </button>
        </>
      ) : blocked ? (
        <span className="refused">{blocked}</span>
      ) : (
        <span className="muted">Después eliges el estilo y Claude renderiza el borrador.</span>
      )}
      {error && <p className="error">No se ha podido enviar: {error}</p>}
    </div>
  );
}
