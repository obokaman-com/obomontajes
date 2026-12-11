// Calls to the local server: same origin, relative URLs, the tm_token cookie set by `/?t=`.
import type { MontageProps } from "../../render/src/types.ts";
import type { Dispatch } from "react";
import { type Board, type Pending, addOnce, notices } from "./board.ts";
import type { Imported } from "./home.ts";
import type { PantryView } from "./pantry.ts";
import type { AudioMode, AudioTransition, DraftView, FinalView, GuionView, ListenView, MusicView, MustsView, StyleView } from "./steps.ts";
import type { Action, CollectionsData, Detail, Format, Row, SendKind, ServerEvent, SessionRow, Summary } from "./store.ts";

let forbidden = () => {};

/** Runs `fn` whenever the server refuses this tab's token (403): it restarted with a new one. */
export function onForbidden(fn: () => void): void {
  forbidden = fn;
}

async function call(method: "GET" | "POST" | "DELETE", url: string, body?: unknown): Promise<Response> {
  const res = await fetch(url, {
    method,
    credentials: "same-origin",
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  if (res.status === 403) forbidden();
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    // `detail`: the technical text behind the user's words (osascript's), for a tooltip
    throw Object.assign(new Error(data.error ?? `error ${res.status}`), {
      status: res.status,
      ...(data.detail ? { detail: String(data.detail) } : {}),
    });
  }
  return res;
}

const montaje = (slug: string) => `/api/montajes/${encodeURIComponent(slug)}`;

export const listMontajes = async (): Promise<Row[]> => (await call("GET", "/api/montajes")).json();
export const getMontaje = async (slug: string): Promise<Detail> => (await call("GET", montaje(slug))).json();
export const openMontaje = (slug: string) => call("POST", `${montaje(slug)}/open`, {});
export const stop = (slug: string) => call("POST", `${montaje(slug)}/stop`, {});
/** Discards a new montaje whose Claude brought no material in: its folder goes, once its Claude has stopped. */
export const remove = (slug: string) => call("DELETE", montaje(slug));
export type Screen = { rows: string[]; ansi: string; cols: number; rows_count: number };

/** Claude's terminal (plain rows and escape sequences), or null when it isn't running (404). */
export async function getScreen(slug: string): Promise<Screen | null> {
  try {
    return (await (await call("GET", `${montaje(slug)}/screen`)).json()) as Screen;
  } catch (e) {
    if ((e as { status?: number }).status === 404) return null;
    throw e;
  }
}

/** Reads the screen now and every `ms` while the tab is visible. Returns a function that stops it. */
export function watchScreen(slug: string, onScreen: (screen: Screen | null) => void, ms = 1000): () => void {
  let stopped = false;
  const tick = () => {
    if (stopped || document.hidden) return;
    getScreen(slug).then(
      (screen) => !stopped && onScreen(screen),
      () => {}, // a failed read keeps the last screen
    );
  };
  tick();
  const timer = setInterval(tick, ms);
  document.addEventListener("visibilitychange", tick); // reads again at once when the tab comes back
  return () => {
    stopped = true;
    clearInterval(timer);
    document.removeEventListener("visibilitychange", tick);
  };
}

export const quit = () => call("POST", "/api/quit", {});

// ---- Inicio by collection ----

const collection = (id: string) => `/api/collections/${encodeURIComponent(id)}`;
export const listCollections = async (): Promise<CollectionsData> => (await call("GET", "/api/collections")).json();
/** Opens the collection's folder in the Finder. */
export const openCollection = (id: string) => call("POST", `${collection(id)}/finder`, {});
/** «Otro montaje»: a new montaje of this collection, from the user's words; Claude makes it with its material. */
export const otherMontaje = async (id: string, text: string): Promise<{ slug: string }> =>
  (await call("POST", `${collection(id)}/montajes`, { text })).json();
/** Deletes a collection and every montaje in it (refused, 409, while a render runs). */
export const deleteCollection = (id: string) => call("DELETE", collection(id));
/** Deletes a montaje (and its collection, when it was the last one). */
export const deleteMontaje = (slug: string) => call("POST", `${montaje(slug)}/delete`, {});
/** Asks Claude to review what was learned before the montaje is deleted. */
export const repaso = (slug: string) => call("POST", `${montaje(slug)}/repaso`, {});
export const listSessions = async (): Promise<SessionRow[]> => (await call("GET", "/api/sessions")).json();
/** Stops an idle Claude: its conversation stays, and it wakes when the montaje is opened. */
export const sleep = (slug: string) => call("POST", `${montaje(slug)}/sleep`, {});
export type Overlap = { id: string; title: string; share: number; montajes: string[] };
/**
 * The collections that already have most of this montaje's material (none once the user has answered), and `wait`:
 * why «Sí, júntalos» has to wait (Claude is still bringing the material).
 */
export const getOverlap = async (slug: string): Promise<{ collections: Overlap[]; wait?: string }> => (await call("GET", `${montaje(slug)}/overlap`)).json();
/** «Sí, júntalos» (`join` the collection) or «No, va aparte» (`join` null, `id` the one asked about). */
export const answerOverlap = (slug: string, join: string | null, id: string) => call("POST", `${montaje(slug)}/overlap`, { join, id });

/** Renames the montaje (`tm title`): refused (409) when another montaje has that name. */
export const renameMontaje = async (slug: string, title: string): Promise<{ title: string }> =>
  (await call("POST", `${montaje(slug)}/title`, { title })).json();
/** «Exportar»: writes `<name>.montaje` to Downloads and shows it in the Finder. */
export const exportMontaje = async (slug: string): Promise<{ path: string; name: string }> =>
  (await call("POST", `${montaje(slug)}/export`, {})).json();
/** «Importar un montaje»: the .montaje's bytes as they are; tm makes the montaje here (it can take minutes). */
export async function importMontaje(file: Blob, name: string): Promise<Imported> {
  const res = await fetch(`/api/import?name=${encodeURIComponent(name)}`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/octet-stream" },
    body: file,
  });
  if (res.status === 403) forbidden();
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw Object.assign(new Error(data.error ?? `error ${res.status}`), { status: res.status });
  }
  return res.json();
}

/** A new montaje from the user's words: a draft whose Claude starts looking for the material at once. */
export const createMontaje = async (text: string): Promise<{ slug: string }> => (await call("POST", "/api/montajes", { text })).json();

export type Changed = { said: string; summary: Summary };

/** Other dates for the material: tm looks again (it can take minutes). Refused: 409 with tm's sentence. */
export const setSource = async (slug: string, from: string, to: string): Promise<Changed> =>
  (await call("POST", `${montaje(slug)}/source`, { from, to })).json();

/** «Empezar»: the kind, the length, the shape and what can't be missing; Claude goes on with the material. */
export const start = (slug: string, body: { kind: "trailer" | "summary" | "other"; seconds: number; musts: string[]; format?: Format }) =>
  call("POST", `${montaje(slug)}/start`, body);

/** «Hazlo de 40 s» (only the length) or the Tráiler/Resumen switch (the kind, and the length that goes with it). */
export const setLength = async (slug: string, body: { seconds?: number; kind?: "trailer" | "summary" }): Promise<Changed> =>
  (await call("POST", `${montaje(slug)}/set`, body)).json();

/** Which of the pantry a page shows: one `day` whole, `limit` a day, and `only` what is in or out (tm's `--only`). */
type Shown = { day?: string; limit?: number; only?: "in" | "out" };
const shown = (o: Shown) => ({ ...(o.day ? { day: o.day } : {}), ...(o.limit ? { limit: o.limit } : {}), ...(o.only ? { only: o.only } : {}) });

/** The pantry by days: the first `limit` a day by time, or the whole of one `day`; with `only`, of what passes. */
export async function getPantry(slug: string, o: Shown = {}): Promise<PantryView> {
  const q = new URLSearchParams(Object.entries(shown(o)).map(([k, v]) => [k, String(v)]));
  return (await call("GET", `${montaje(slug)}/pantry${q.size ? `?${q}` : ""}`)).json();
}

/**
 * A tap, a range or a drag: in, out, «sí o sí» or not, for every uuid at once. Answers the view with the same `limit` and
 * `only`. Refused: 409 with tm's sentence.
 */
export const changePantry = async (
  slug: string,
  order: "add" | "remove" | "sure" | "unsure",
  uuids: string[],
  o: Shown = {},
): Promise<PantryView> => (await call("POST", `${montaje(slug)}/pantry`, { [order]: uuids, ...shown(o) })).json();

/** «Usar esta selección»: Claude hears how many and goes on. Answers the view with the page's `limit`. */
export const pantryOk = async (slug: string, o: Shown = {}): Promise<PantryView> =>
  (await call("POST", `${montaje(slug)}/pantry/ok`, shown(o))).json();

/** «Completa con lo mejor del resto»: asks Claude; nothing changes until he does. */
export const pantryFill = (slug: string) => call("POST", `${montaje(slug)}/pantry/fill`, {});

/** Imprescindibles: where Claude found each. Refused: an error with status 409 and tm's sentence. */
export const getMusts = async (slug: string): Promise<MustsView> => (await call("GET", `${montaje(slug)}/musts`)).json();
/** «Confirmar»: tm saves it and Claude hears which are missing. */
export const mustsOk = async (slug: string): Promise<MustsView> => (await call("POST", `${montaje(slug)}/musts/ok`, {})).json();
/** «Añadir otro»: tm keeps it and Claude goes to look for it. */
export const mustsAdd = async (slug: string, text: string): Promise<MustsView> =>
  (await call("POST", `${montaje(slug)}/musts/add`, { text })).json();
/**
 * «Quitar»: the must at n (from 0) leaves the list; the pantry stays as it is. `text` is what the row shows: a 409 «La
 * lista ha cambiado…» if Claude saved another list meanwhile.
 */
export const mustsRemove = async (slug: string, n: number, text: string): Promise<MustsView> =>
  (await call("POST", `${montaje(slug)}/musts/remove`, { n, text })).json();
/**
 * «No es este»: what Claude found for n is dropped and he looks again, with the user's hint if any. `text` as above.
 */
export const mustsReject = async (slug: string, n: number, text: string, hint: string): Promise<MustsView> =>
  (await call("POST", `${montaje(slug)}/musts/reject`, { n, text, hint })).json();

/** Qué escuchar: Claude's proposal, what was heard, and the listening going on (or the last one). */
export const getListen = async (slug: string): Promise<ListenView> => (await call("GET", `${montaje(slug)}/listen`)).json();
/** Starts listening to these videos here on the Mac (202): the `listen` events tell how it goes. */
export const listenGo = (slug: string, uuids: string[]) => call("POST", `${montaje(slug)}/listen/go`, { uuids });
/** «Usar su sonido» on or off: the user's decision, over Claude's hint. */
export const listenSound = async (slug: string, uuid: string, use: boolean): Promise<ListenView> =>
  (await call("POST", `${montaje(slug)}/listen/sound`, { uuid, use })).json();
/** «Seguir» after listening. */
export const listenOk = async (slug: string): Promise<ListenView> => (await call("POST", `${montaje(slug)}/listen/ok`, {})).json();
/** «No escuchar ninguno», or «Seguir» when there is nothing to hear. */
export const listenSkip = async (slug: string): Promise<ListenView> => (await call("POST", `${montaje(slug)}/listen/skip`, {})).json();

/** Música: the songs Claude proposes, with the stretch each would use. */
export const getMusic = async (slug: string): Promise<MusicView> => (await call("GET", `${montaje(slug)}/music`)).json();
/** «Elegir esta canción». */
export const chooseSong = async (slug: string, id: string): Promise<MusicView> =>
  (await call("POST", `${montaje(slug)}/music/choose`, { id })).json();
/** «Buscar otra»: only a message to Claude (204); empty is fine. */
export const moreSongs = (slug: string, text: string) => call("POST", `${montaje(slug)}/music/more`, { text });
/** «Otros audios»: one more, from the project's songs, from shot `at` (`bar` bars after it, over the song only). */
export const addAudio = async (
  slug: string,
  a: { id: string; at: number; bar?: number; mode: AudioMode; transition: AudioTransition; expect?: string },
): Promise<MusicView> =>
  (await call("POST", `${montaje(slug)}/music/audio`, a)).json();
/** Where or how audio `n` sounds. */
export const setAudio = async (
  slug: string,
  n: number,
  change: { at?: number; mode?: AudioMode; transition?: AudioTransition },
  expect?: string,
): Promise<MusicView> => (await call("POST", `${montaje(slug)}/music/audio/set`, { n, ...change, expect })).json();
/** «Quitar». */
export const removeAudio = async (slug: string, n: number, expect?: string): Promise<MusicView> =>
  (await call("POST", `${montaje(slug)}/music/audio/rm`, { n, expect })).json();

/** Guion: the idea, the story part by part over the song, and the motif. */
export const getGuion = async (slug: string): Promise<GuionView> => (await call("GET", `${montaje(slug)}/guion`)).json();
/** «Aprobar el guion», with the storyboard changes Claude hasn't heard about. Answers the view, approved. */
export const guionOk = async (slug: string, edits: string[] = []): Promise<GuionView> =>
  (await call("POST", `${montaje(slug)}/guion/ok`, edits.length ? { edits } : {})).json();
/** «Comentar»: only a message to Claude (204); the feed keeps it as the user's. */
export const guionComment = (slug: string, text: string) => call("POST", `${montaje(slug)}/guion/comment`, { text });
/** «Aprobar el storyboard», with the changes Claude hasn't heard about. Answers the summary, so the page locks it now. */
/** «Volver a abrir» a step the user passed (tm refuses Final, a step not reached, a render running): the summary after. */
export const reopen = async (slug: string, step: string): Promise<{ summary: Summary }> =>
  (await call("POST", `${montaje(slug)}/reopen`, { step })).json();
/** «Listo»: the reopened step approved again; `edits`, the storyboard changes Claude hasn't heard about. */
export const reopenDone = async (slug: string, edits: string[] = []): Promise<{ summary: Summary }> =>
  (await call("POST", `${montaje(slug)}/reopen/done`, edits.length ? { edits } : {})).json();
export const boardOk = async (slug: string, edits: string[] = []): Promise<{ summary: Summary }> =>
  (await call("POST", `${montaje(slug)}/board/ok`, edits.length ? { edits } : {})).json();

/** Estilo: the theme chosen and the ones there are. */
export const getStyle = async (slug: string): Promise<StyleView> => (await call("GET", `${montaje(slug)}/style`)).json();
/** Another theme: tm redoes the timeline; answers the new board. Refused: 409 with tm's sentence. */
export const setStyle = async (slug: string, name: string): Promise<Change> =>
  (await call("POST", `${montaje(slug)}/style`, { name })).json();
/** «Renderizar el borrador»: tm saves the approval and Claude renders the draft. Answers the view, approved. */
export const styleOk = async (slug: string): Promise<StyleView> => (await call("POST", `${montaje(slug)}/style/ok`, {})).json();

/** Borrador: its versions with their lanes, the comments, the render going on and whether changes are on their way. */
export const getDraft = async (slug: string): Promise<DraftView> => (await call("GET", `${montaje(slug)}/draft`)).json();
/** A comment on `version` at `t` (null: none); saved, nothing to Claude yet. Answers the reading. */
export const draftComment = async (slug: string, version: number, t: number | null, text: string): Promise<DraftView> =>
  (await call("POST", `${montaje(slug)}/draft/comment`, { version, t, text })).json();
/** «Pedir cambios»: the unsent comments (and `text`, as one more) go to Claude. Answers the reading. */
export const draftChanges = async (slug: string, text?: string): Promise<DraftView> =>
  (await call("POST", `${montaje(slug)}/draft/changes`, text ? { text } : {})).json();
/** «Aprobar borrador»: tm saves it and the app renders the final. Answers the reading, approved. */
export const draftOk = async (slug: string): Promise<DraftView> => (await call("POST", `${montaje(slug)}/draft/ok`, {})).json();

/** Final: the finished video (or the render going on), its name, kind, length and whether it is in Fotos. */
export const getFinal = async (slug: string): Promise<FinalView> => (await call("GET", `${montaje(slug)}/final`)).json();
/** «Renderizar el final» / «Volver a renderizar». Answers the reading (running). */
export const finalRender = async (slug: string): Promise<FinalView> => (await call("POST", `${montaje(slug)}/final/render`, {})).json();
/**
 * «Guardar en Fotos, en el álbum Montajes». Answers the reading (saved). Fails with the user's words and a `detail`.
 */
export const finalPhotos = async (slug: string): Promise<FinalView> => (await call("POST", `${montaje(slug)}/final/photos`, {})).json();
/** «Mostrar en el Finder» (204). */
export const finalFinder = (slug: string) => call("POST", `${montaje(slug)}/final/finder`, {});

/** `edits`: the storyboard changes Claude hasn't heard about, ahead of his words in the same message. */
export const send = (slug: string, body: { kind: SendKind; text: string; ask_id?: string; step?: string; edits?: string[] }) =>
  call("POST", `${montaje(slug)}/send`, body);

/** The storyboard. The first read of a montaje rounds it (`said`) and can take ~20 s (one thumbnail per shot). */
export const getBoard = async (slug: string): Promise<Board> => (await call("GET", `${montaje(slug)}/board`)).json();

/**
 * The storyboard read into the store (the Storyboard and Estilo). A first read can round a montaje from before: what tm
 * said goes to the changes Claude hasn't heard about. Gives back what only the storyboard screen shows: why lengths are
 * refused, and the lengths before the rounding.
 */
export const loadBoard = async (slug: string, dispatch: Dispatch<Action>, onPending: (fn: (p: Pending) => Pending) => void) => {
  const { said, before, refused, ...board } = await getBoard(slug);
  // `refused` stays on the board: the length buttons say why they can't be used
  dispatch({ type: "board", slug, board: refused ? { ...board, refused } : board });
  // kept even if the user left the screen already
  if (said) onPending((p) => addOnce(p, [said, ...notices(board.warnings)]));
  return { board, before, refused };
};

export type Change = { said: string; board: Board };

/** Shot `n` to Corto (1), Normal (2) or Largo (3). Refused: an error with status 409 and tm's sentence. */
/** «Ajustar a la canción», or back to the target before it (`undo`). */
export const fitSong = async (slug: string, undo: boolean): Promise<Change> =>
  (await call("POST", `${montaje(slug)}/board/fit`, { undo })).json();

/** A slow-motion clip, slow or at normal speed. */
export const setSlow = async (slug: string, n: number, on: boolean, expect?: string, side?: "left" | "right"): Promise<Change> =>
  (await call("POST", `${montaje(slug)}/board/slow`, { n, on, expect, side })).json();

/** The shot's ★ off: its musts leave the list. */
export const unmust = async (slug: string, n: number, expect?: string): Promise<Change> =>
  (await call("POST", `${montaje(slug)}/board/unmust`, { n, expect })).json();

/** A video's own sound, on (back to its level) or off. */
export const setSound = async (slug: string, n: number, on: boolean, expect?: string, side?: "left" | "right"): Promise<Change> =>
  (await call("POST", `${montaje(slug)}/board/sound`, { n, on, expect, side })).json();

/** «…»: shot `n` to `k` whole bars. */
export const setWholeBars = async (slug: string, n: number, k: number, expect?: string): Promise<Change> =>
  (await call("POST", `${montaje(slug)}/board/bars`, { n, exact: k, expect })).json();

/** «Hasta que entra el ritmo»: shot 1 lasts until the beat comes in, kept as that choice. */
export const setIntro = async (slug: string, n: number, expect?: string): Promise<Change> =>
  (await call("POST", `${montaje(slug)}/board/bars`, { n, intro: true, expect })).json();

/** «Hasta el final de la canción»: the last shot lasts until the song stops sounding. */
export const setEnd = async (slug: string, n: number, expect?: string): Promise<Change> =>
  (await call("POST", `${montaje(slug)}/board/bars`, { n, end: true, expect })).json();

/** Every shot change says which shot the page sees at `n` (`expect`, see `shotKey`): tm refuses if it's another. */
export const setBars = async (slug: string, n: number, bars: number, expect?: string): Promise<Change> =>
  (await call("POST", `${montaje(slug)}/board/bars`, { n, bars, expect })).json();

/** Shot `from` to position `to`, into `part` at a boundary between two parts. */
export const moveShot = async (slug: string, from: number, to: number, part?: string, expect?: string): Promise<Change> =>
  (await call("POST", `${montaje(slug)}/board/move`, { from, to, ...(part !== undefined ? { part } : {}), expect })).json();

/** «Quitar del montaje»: shot `n` out; what it used goes to «Fuera». */
export const removeShot = async (slug: string, n: number, expect?: string): Promise<Change> =>
  (await call("POST", `${montaje(slug)}/board/remove`, { n, expect })).json();

/** «Cambiar por…»: shot `n` swapped for `uuid` of «Fuera» (same place, part and length). */
export const replaceShot = async (slug: string, n: number, uuid: string, expect?: string): Promise<Change> =>
  (await call("POST", `${montaje(slug)}/board/replace`, { n, uuid, expect })).json();

/**
 * «Añadir»: `uuid` of «Fuera» into the montage, at position `to` and/or the end of `part`. Where it doesn't fit in the
 * song, tm shortens other shots to make room for it (as it does for a longer shot or an ungroup).
 */
export const addShot = async (slug: string, uuid: string, at: { to?: number; part?: string; expect?: string }): Promise<Change> =>
  (await call("POST", `${montaje(slug)}/board/add`, { uuid, ...at })).json();

/** «Deshacer» after tm made room: the add, the longer shot or the ungroup undone, and the others get their lengths back. */
export const undoRoom = async (slug: string): Promise<Change> => (await call("POST", `${montaje(slug)}/board/undo-room`, {})).json();

/** A video's window slides along its clip: shot `n` uses the clip from `start` (same length and speed). */
export const slideWindow = async (slug: string, n: number, start: number, expect?: string): Promise<Change> =>
  (await call("POST", `${montaje(slug)}/board/window`, { n, start, expect })).json();

/** «Agrupar con la de la izquierda/derecha»: shot `n` and its neighbour on `side` in one shot (`expect`: «a+b»). */
export const groupShot = async (slug: string, n: number, side: "left" | "right", expect?: string): Promise<Change> =>
  (await call("POST", `${montaje(slug)}/board/group`, { n, side, expect })).json();

/** «Desagrupar»: the pair at `n` back to two shots. */
export const ungroupShot = async (slug: string, n: number, expect?: string): Promise<Change> =>
  (await call("POST", `${montaje(slug)}/board/ungroup`, { n, expect })).json();

/** The Player's props for the montage as saved: the song and the originals as `/media` URLs, trimmed in the Player. */
export const getPreview = async (slug: string): Promise<MontageProps> =>
  (await call("GET", `${montaje(slug)}/preview`)).json();

/** Tells Claude the storyboard changes now; `ask`: and asks what it thinks before it touches anything. */
export const sendEdits = (slug: string, lines: string[], ask = false) =>
  call("POST", `${montaje(slug)}/edits`, { lines, ...(ask ? { ask: true } : {}) });

/** False when the request was no longer pending (409): its card should go. */
export async function answerPermission(slug: string, request_id: string, behavior: "allow" | "deny"): Promise<boolean> {
  try {
    await call("POST", `${montaje(slug)}/permission`, { request_id, behavior });
    return true;
  } catch (e) {
    if ((e as { status?: number }).status === 409) return false;
    throw e;
  }
}

/**
 * Listens to /api/events. The browser retries a dropped stream by itself; when it gives up (the server
 * answered with an error or was down) this opens a new one, backing off up to 10 s. `onReconnect` runs when
 * a stream opens again after a drop, so the caller can re-read what it missed. `onStale(true)` when the server
 * refuses the token (a HEAD probe tells a 403 from a server that is down: EventSource shows neither), and
 * `onStale(false)` whenever a stream opens. Returns a function that stops it.
 */
export function listen(
  onEvent: (ev: ServerEvent) => void,
  onReconnect: () => void,
  onStale: (stale: boolean) => void,
): () => void {
  let source: EventSource | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delay = 1000;
  let stopped = false;
  let opened = false;
  const connect = () => {
    source = new EventSource("/api/events", { withCredentials: true });
    source.onopen = () => {
      delay = 1000;
      onStale(false);
      if (opened) onReconnect();
      opened = true;
    };
    source.onmessage = (m) => {
      try {
        onEvent(JSON.parse(m.data));
      } catch {
        // not JSON: nothing for us
      }
    };
    source.onerror = () => {
      if (stopped || source?.readyState !== EventSource.CLOSED) return;
      fetch("/api/events", { method: "HEAD", credentials: "same-origin" }).then(
        (res) => !stopped && res.status === 403 && onStale(true),
        () => {}, // the server is down: keep retrying
      );
      // keep retrying even when stale: opening Montajes again in this browser refreshes the cookie, and the tab recovers
      timer = setTimeout(connect, delay);
      delay = Math.min(delay * 2, 10_000);
    };
  };
  connect();
  return () => {
    stopped = true;
    clearTimeout(timer);
    source?.close();
  };
}
