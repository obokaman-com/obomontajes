import { describe, expect, test } from "vitest";
import type { FeedItem } from "../store.ts";
import {
  type ListenItem,
  type ListenView,
  type MustItem,
  type MustsView,
  type Song,
  againLabel,
  audioTransition,
  carousel,
  type GuionView,
  boardMode,
  failText,
  goLabel,
  guionWaits,
  guionWritten,
  motifShown,
  energy,
  clock,
  songBand,
  linkLead,
  type GuionPart,
  stepOpen,
  listenStage,
  listenTitle,
  live,
  missing,
  mustsTitle,
  stillAsking,
  runSlots,
  saidText,
  songFacts,
  songsTitle,
  startSong,
  whereText,
  type DraftComment,
  type DraftVersion,
  type DraftView,
  type FinalView,
  type Lanes,
  type RenderStatus,
  anchorFor,
  approveBlock,
  authorOf,
  changesBlock,
  changesPlan,
  barShown,
  scrubStep,
  olderTag,
  scrubKey,
  thread,
  timeAt,
  isQuestion,
  newestStatus,
  enterKey,
  playKey,
  commentsLine,
  draftOpen,
  finalLine,
  finalStage,
  finalTitle,
  isResolved,
  lanePins,
  laneShots,
  laneSong,
  renderFailure,
  renderProgress,
  activeRender,
  renderPill,
  finalBlock,
  showsRunning,
  replyBy,
  savedHere,
  savedOn,
  timecode,
  toSend,
} from "../steps.ts";
import type { Song as BoardSong } from "../board.ts";

const must = (over: Partial<MustItem> = {}): MustItem => ({
  text: "la cena",
  note: null,
  uuid: "U1",
  kind: "video",
  thumb: null,
  duration: 93.2,
  window: [4, 93],
  found: true,
  ...over,
});
const musts = (items: MustItem[], searched = true): MustsView => ({ searched, ok: false, items });

describe("where each must-have is", () => {
  test("a video with its stretch, a video, a photo, not found", () => {
    expect(whereText(must())).toBe("Vídeo de 1 min 33 s, del 0:04 al 1:33");
    expect(whereText(must({ duration: 20, window: null }))).toBe("Vídeo de 20 s");
    expect(whereText(must({ duration: 120, window: null }))).toBe("Vídeo de 2 min");
    expect(whereText(must({ kind: "photo", duration: null, window: null }))).toBe("Foto");
    expect(whereText(must({ uuid: null, kind: null, found: false, window: null }))).toBe("Sin encontrar");
  });

  test("the note goes after a comma", () => {
    expect(whereText(must({ duration: 20, window: null, note: "dos camellos frente al horizonte" }))).toBe(
      "Vídeo de 20 s, dos camellos frente al horizonte",
    );
    expect(whereText(must({ kind: "photo", note: "la del atardecer" }))).toBe("Foto, la del atardecer");
  });
});

describe("an open «¿Quitar…?» or hint field, after the list is read again", () => {
  const items = [must({ text: "el quad" }), must({ text: "la cena" })];
  test("stays while its row still holds the same must", () => {
    const asking = { n: 1, what: "remove" as const, text: "la cena" };
    expect(stillAsking(asking, items)).toBe(asking);
    expect(stillAsking(null, items)).toBeNull();
  });
  test("goes when Claude saved another list and the row holds another must, or is gone", () => {
    expect(stillAsking({ n: 1, what: "remove", text: "la cena" }, [must({ text: "el quad" }), must({ text: "los fuegos" }), must({ text: "la cena" })])).toBeNull();
    expect(stillAsking({ n: 1, what: "reject", text: "la cena" }, [must({ text: "el quad" })])).toBeNull();
  });
  test("«No es este» goes too when that must has nothing found any more", () => {
    expect(stillAsking({ n: 0, what: "reject", text: "el quad" }, [must({ text: "el quad", found: false, uuid: null })])).toBeNull();
    expect(stillAsking({ n: 0, what: "remove", text: "el quad" }, [must({ text: "el quad", found: false, uuid: null })])).not.toBeNull();
  });
});

describe("the must-haves' title", () => {
  test("still looking, all found, some found", () => {
    expect(mustsTitle(musts([must(), must({ found: false })], false))).toBe("Todavía estoy buscándolos");
    expect(mustsTitle(musts([must(), must()]))).toBe("Los he encontrado todos");
    expect(mustsTitle(musts([must(), must({ found: false }), must()]))).toBe("He encontrado 2 de 3");
  });

  test("one, and none asked for", () => {
    expect(mustsTitle(musts([must()]))).toBe("Lo he encontrado");
    expect(mustsTitle(musts([must({ found: false })]))).toBe("No lo he encontrado");
    expect(mustsTitle(musts([], false))).toBe("No me pediste nada en concreto");
  });
});

const heard = (over: Partial<ListenItem> = {}): ListenItem => ({
  uuid: "U1",
  why: "Brindan en la terraza",
  thumb: null,
  duration: 12,
  heard: false,
  said: [],
  use: false,
  use_sound: null,
  hint: null,
  ...over,
});
const listen = (over: Partial<ListenView> = {}): ListenView => ({ proposed: true, ok: false, items: [heard()], listening: null, ...over });

describe("Qué escuchar", () => {
  test("its title", () => {
    expect(listenTitle(listen({ proposed: false, items: [] }))).toBe("Estoy mirando qué hace falta escuchar");
    expect(listenTitle(listen())).toBe("En estos vídeos parece que se dice algo que importa");
    expect(listenTitle(listen({ items: [] }))).toBe("No he visto nada que haga falta escuchar");
  });

  test("read-only, with nothing heard (skipped), or a montaje from before this step", () => {
    expect(listenTitle(listen({ ok: true }), true)).toBe("No he escuchado ningún vídeo");
    expect(listenTitle(listen({ proposed: false, items: [] }), true)).toBe("No he escuchado ningún vídeo");
    expect(listenTitle(listen({ proposed: false, items: [] }), true, true)).toBe("Este montaje es de antes de este paso");
    expect(listenTitle(listen({ items: [heard({ heard: true })] }), true)).toBe("En estos vídeos parece que se dice algo que importa");
  });

  test("its stage: waiting, nothing to hear, before, while, after", () => {
    expect(listenStage(listen({ proposed: false, items: [] }))).toBe("waiting");
    expect(listenStage(listen({ items: [] }))).toBe("empty");
    expect(listenStage(listen())).toBe("before");
    const running = { done: 1, total: 2, failed: [], running: true };
    expect(listenStage(listen({ listening: running, items: [heard({ heard: true })] }))).toBe("running");
    expect(listenStage(listen({ items: [heard({ heard: true })] }))).toBe("after"); // after a reload: what is saved
    const failed = { done: 1, total: 1, failed: [{ uuid: "U1", why: "x", reason: "sin audio" }], running: false };
    expect(listenStage(listen({ listening: failed }))).toBe("after"); // all failed: still the result of a run
  });

  test("what is said, joined, in latin quotes", () => {
    expect(saidText([{ start: 0, end: 1, text: " Está vivo. " }, { start: 1, end: 2, text: "Y risas." }])).toBe("«Está vivo. Y risas.»");
    expect(saidText([])).toBe("");
    expect(saidText([{ start: 0, end: 1, text: "  " }])).toBe("");
  });

  test("after a run, what is still to hear: failed, switched off or proposed later", () => {
    const v = listen({
      items: [heard({ uuid: "A", heard: true }), heard({ uuid: "B" }), heard({ uuid: "C" })],
      listening: { done: 2, total: 2, failed: [{ uuid: "B", why: "b", reason: "x" }], running: false },
    });
    expect(listenStage(v)).toBe("after");
    expect(missing(v)).toEqual(["B", "C"]);
    // no sound: listening again would fail the same way
    const silent = listen({ ...v, listening: { done: 2, total: 2, failed: [{ uuid: "B", why: "b", reason: "el audio está vacío" }], running: false } });
    expect(missing(silent)).toEqual(["C"]);
    expect(againLabel(2)).toBe("Escuchar los 2 que faltan");
    expect(againLabel(1)).toBe("Escuchar el que falta");
    // listening again: running, then after once more
    expect(listenStage({ ...v, listening: { done: 0, total: 2, failed: [], running: true } })).toBe("running");
  });

  test("why a video couldn't be heard, in the user's words", () => {
    expect(failText("RuntimeError: el audio está vacío")).toEqual({ text: "Este vídeo no tiene sonido", quiet: true });
    expect(failText("Empty audio track")).toEqual({ text: "Este vídeo no tiene sonido", quiet: true });
    expect(failText("no tiene audio")).toEqual({ text: "Este vídeo no tiene sonido", quiet: true });
    expect(failText("no audio stream")).toEqual({ text: "Este vídeo no tiene sonido", quiet: true });
    expect(failText("falta el original (descárgalo con tm fetch-videos)")).toEqual({ text: "No lo tengo descargado", quiet: false });
    expect(failText("se cortó")).toEqual({ text: "No he podido oírlo", quiet: false });
  });

  test("while listening: heard, the one in progress, the ones queued", () => {
    const items = ["A", "B", "C", "D", "E"].map((uuid) => heard({ uuid }));
    items[0] = heard({ uuid: "A", heard: true });
    const v = listen({ items, listening: { done: 2, total: 4, failed: [{ uuid: "B", why: "b", reason: "x" }], running: true } });
    expect([...runSlots(v)]).toEqual([["A", "heard"], ["C", "now"], ["D", "queued"]]);
    // switched off here: not in the run
    expect([...runSlots(v, new Set(["C"]))]).toEqual([["A", "heard"], ["D", "now"], ["E", "queued"]]);
    expect(runSlots(listen()).size).toBe(0);
  });

  test("the button counts the ones switched on", () => {
    expect(goLabel(4)).toBe("Escuchar estos 4");
    expect(goLabel(1)).toBe("Escuchar este");
  });
});

const song = (over: Partial<Song> = {}): Song => ({
  id: "a",
  title: "A",
  reason: "r",
  status: "proposed",
  bpm: 127.6,
  window: [10, 52.4],
  window_s: 42.4,
  env: [],
  file: null,
  duration: 200,
  image: null,
  ...over,
});

describe("Música", () => {
  test("the title says how many, in words up to six", () => {
    expect(songsTitle(3)).toBe("Tres canciones para lo que se ve");
    expect(songsTitle(1)).toBe("Una canción para lo que se ve");
    expect(songsTitle(6)).toBe("Seis canciones para lo que se ve");
    expect(songsTitle(7)).toBe("7 canciones para lo que se ve");
  });

  test("the facts: tempo and the stretch it would use", () => {
    expect(songFacts(song())).toBe("128 ppm, el tramo que usaría dura 42 s");
    expect(songFacts(song({ bpm: null }))).toBe("El tramo que usaría dura 42 s");
  });

  test("the carousel goes round", () => {
    expect(carousel(0, 3, 1)).toBe(1);
    expect(carousel(2, 3, 1)).toBe(0);
    expect(carousel(0, 3, -1)).toBe(2);
    expect(carousel(0, 0, 1)).toBe(0);
  });

  test("it opens on the chosen song, else the favourite", () => {
    const items = [song({ id: "a" }), song({ id: "b" }), song({ id: "c" })];
    expect(startSong({ chosen: "c", favorite: "a", items })).toBe(2);
    expect(startSong({ chosen: null, favorite: "b", items })).toBe(1);
    expect(startSong({ chosen: null, favorite: null, items })).toBe(0);
  });
});

test("a screen is live only on its own step, until the user has answered it", () => {
  expect(live("must", "must", false)).toBe(true);
  expect(live("must", "must", true)).toBe(false);
  expect(live("listen", "must", false)).toBe(false); // already past it
  expect(live("board", "music", false)).toBe(false); // a montaje from before: what was decided
  expect(live(null, "music", false)).toBe(false);
});

describe("Guion", () => {
  const view = (over: Partial<GuionView> = {}): GuionView => ({ idea: null, parts: [], motif: null, shots: 0, total_s: null, approved: false, ...over });

  // the mockup's six roles and the levels Albert saw (`.playwright-mcp/mock/guion.html`)
  test("energy: four levels from the part's music role; the first word of the scale in the role decides", () => {
    expect(energy("Parte tranquila")).toBe(1);
    expect(energy("El golpe")).toBe(4);
    expect(energy("Subida")).toBe(3);
    expect(energy("Respiro y segundo golpe")).toBe(2); // respiro comes first
    expect(energy("Fiesta final")).toBe(4);
    expect(energy("Final · tema de los Vengadores")).toBe(2);
    expect(energy("Intro")).toBe(1);
    expect(energy("El cierre")).toBe(2);
    expect(energy("El ESTALLIDO")).toBe(4);
    expect(energy("Tranquilo, sin batería")).toBe(1); // by the word's start, any ending
    expect(energy("La súbida")).toBe(3); // accents don't count
    expect(energy("Puente")).toBe(2); // unknown
    expect(energy(null)).toBe(2);
    expect(energy("")).toBe(2);
    expect(energy("Golpeteo")).toBe(4); // a word that starts like one
    expect(energy("Sinfinal")).toBe(2); // not inside a word
  });

  test("clock: whole seconds as m:ss, rounded before splitting", () => {
    expect(clock(0)).toBe("0:00");
    expect(clock(16)).toBe("0:16");
    expect(clock(59.6)).toBe("1:00");
    expect(clock(59.4)).toBe("0:59");
    expect(clock(168)).toBe("2:48");
    expect(clock(605.2)).toBe("10:05");
  });

  const part = (over: Partial<GuionPart> = {}): GuionPart => ({
    title: "x", music: null, what: null, link: null, thumb: null, start: 0, seconds: 10, ...over,
  });

  test("the song band: one segment a part, as wide as its seconds, the widths adding up to 100 %", () => {
    const parts = [
      part({ title: "Disneyland París", music: "Parte tranquila", start: 0, seconds: 16 }),
      part({ title: "¡Nos vamos!", music: "El golpe", start: 16, seconds: 44 }),
      part({ title: "Segundo día", music: "Subida", start: 60, seconds: 36 }),
      part({ title: null, music: null, start: 96, seconds: 72 }),
    ];
    const band = songBand(parts, 168)!;
    expect(band.total).toBe(168);
    expect(band.segments.map((s) => s.part)).toEqual([0, 1, 2, 3]);
    expect(band.segments.map((s) => s.left.toFixed(3))).toEqual(["0.000", "9.524", "35.714", "57.143"]);
    expect(band.segments.map((s) => s.width.toFixed(3))).toEqual(["9.524", "26.190", "21.429", "42.857"]);
    expect(band.segments.reduce((a, s) => a + s.width, 0)).toBeCloseTo(100, 9);
    expect(band.segments.map((s) => s.energy)).toEqual([1, 4, 3, 2]);
    expect(band.segments[1].label).toBe("¡Nos vamos! · El golpe · 0:16–1:00");
    expect(band.segments[3].label).toBe("Parte 4 · 1:36–2:48"); // no title, no role
  });

  test("the song band: a part tm couldn't place loses only its own segment; the others keep their place", () => {
    const parts = [
      part({ start: 0, seconds: 16 }),
      part({ title: "Sin plano", start: null, seconds: null }), // a typo, or its only shot gone in the Storyboard
      part({ start: 40, seconds: 60 }), // 16–40: an act the spine doesn't name, left as a gap
    ];
    const band = songBand(parts, 100)!;
    expect(band.segments.map((s) => [s.part, s.left, s.width])).toEqual([[0, 0, 16], [2, 40, 60]]);
  });

  test("the song band: in time order, whatever the spine's order", () => {
    const band = songBand([part({ start: 50, seconds: 50 }), part({ start: 0, seconds: 50 })], 100)!;
    expect(band.segments.map((s) => s.part)).toEqual([1, 0]);
  });

  test("the song band: none with no timeline, or with no part placed", () => {
    expect(songBand([], 168)).toBeNull();
    expect(songBand([part()], null)).toBeNull();
    expect(songBand([part({ start: null, seconds: null })], 20)).toBeNull();
    expect(songBand([part({ start: undefined, seconds: undefined })], 20)).toBeNull(); // a tm from before
    expect(songBand([part({ seconds: 0 })], 0)).toBeNull();
  });

  test("the link: its connective stands apart («por eso», «así que»…), else its first word", () => {
    expect(linkLead("por eso, cuando entra la música")).toEqual(["por eso", ", cuando entra la música"]);
    expect(linkLead("Por eso cuesta tanto irse")).toEqual(["Por eso", " cuesta tanto irse"]);
    expect(linkLead("  pero un día no da para todo ")).toEqual(["pero", " un día no da para todo"]);
    expect(linkLead("así que volvimos")).toEqual(["así que", " volvimos"]);
    expect(linkLead("y entonces, la noche")).toEqual(["y entonces", ", la noche"]);
    expect(linkLead("hasta que se acaba")).toEqual(["hasta que", " se acaba"]);
    expect(linkLead("porque sí")).toEqual(["porque", " sí"]); // «por» only as a whole word
    expect(linkLead("y al final")).toEqual(["y", " al final"]); // not in the list: the first word
    expect(linkLead("Entonces")).toEqual(["Entonces", ""]);
    expect(linkLead("   ")).toBeNull();
    expect(linkLead(null)).toBeNull();
  });

  test("written once there is a script; tm's read with no edit is Claude still writing it", () => {
    expect(guionWritten(view())).toBe(false);
    expect(guionWritten(view({ shots: 12 }))).toBe(true);
    expect(guionWritten(view({ idea: "Subir para ver el mar." }))).toBe(true);
  });

  test("the motif: with its text or one of its shots; an edit with no motif reads as all nulls", () => {
    const shot = { uuid: "u", n: 1, thumb: null, caption: null };
    expect(motifShown(null)).toBe(false);
    expect(motifShown({ text: null, from: null, to: null })).toBe(false);
    expect(motifShown({ text: "  ", from: null, to: null })).toBe(false);
    expect(motifShown({ text: "la gorra roja", from: null, to: null })).toBe(true);
    expect(motifShown({ text: null, from: shot, to: shot })).toBe(true);
  });
});

test("Guion and Estilo take decisions only on their step, on a montaje of these steps, until approved", () => {
  expect(stepOpen({ step: "guion", flow: 2 }, "guion", false)).toBe(true);
  expect(stepOpen({ step: "guion", flow: 2 }, "guion", true)).toBe(false); // approved, the watcher not there yet
  expect(stepOpen({ step: "board", flow: 2 }, "guion", false)).toBe(false); // past it
  expect(stepOpen({ step: "guion", flow: 0 }, "guion", false)).toBe(false); // from before: read-only
  expect(stepOpen({ step: "guion" }, "guion", false)).toBe(false); // a tm that doesn't say the flow
  expect(stepOpen({ step: "style", flow: 2 }, "style", false)).toBe(true);
  expect(stepOpen({ step: "draft", flow: 2 }, "style", false)).toBe(false);
});

test("Guion's «Aprobar» waits on the user's comment only with Claude live, until «Aprobar sin esperar»", () => {
  expect(guionWaits(true, true, false)).toBe(true);
  expect(guionWaits(true, true, true)).toBe(false); // «Aprobar sin esperar», for this visit
  expect(guionWaits(true, false, false)).toBe(false); // Claude off: nobody would change it
  expect(guionWaits(false, true, false)).toBe(false); // no comment waiting
});

describe("the storyboard's approval", () => {
  const approvedGuion = "2026-12-08T10:00:00.000Z";
  const ready = (at: string, step = "board"): FeedItem => ({ id: at, kind: "ready", text: "Listo", step, at });
  const at = (step: string, approved: Record<string, string> = { guion: approvedGuion }, flow = 2) => ({ step, flow, approved });

  test("a montaje from before keeps today's storyboard", () => {
    expect(boardMode({ summary: at("final", {}, 0), feed: [], claudeLive: true })).toBe("old");
    expect(boardMode({ summary: { step: "board" }, feed: [], claudeLive: true })).toBe("old");
    expect(boardMode({ summary: null, feed: [], claudeLive: true })).toBe("old");
  });

  test("while Claude's session is live, it waits for his ready on board after the script's approval", () => {
    expect(boardMode({ summary: at("board"), feed: [], claudeLive: true })).toBe("reviewing");
    // a ready before the approval, or on another step, isn't his review of this storyboard
    expect(boardMode({ summary: at("board"), feed: [ready("2026-12-08T09:59:00.000Z")], claudeLive: true })).toBe("reviewing");
    expect(boardMode({ summary: at("board"), feed: [ready("2026-12-08T10:05:00.000Z", "guion")], claudeLive: true })).toBe("reviewing");
    expect(boardMode({ summary: at("board"), feed: [ready("2026-12-08T10:05:00.000Z")], claudeLive: true })).toBe("open");
    // with Claude off nothing is coming: the user can approve it as it is
    expect(boardMode({ summary: at("board"), feed: [], claudeLive: false })).toBe("open");
  });

  test("opened from the rail before the script is approved, it can't be approved yet", () => {
    expect(boardMode({ summary: at("guion", {}), feed: [], claudeLive: false })).toBe("early");
  });

  test("approved: locked, whatever step the montaje is at", () => {
    const all = { guion: approvedGuion, board: "2026-12-08T10:20:00.000Z" };
    expect(boardMode({ summary: at("style", all), feed: [], claudeLive: true })).toBe("locked");
    expect(boardMode({ summary: at("draft", { ...all, style: "2026-12-08T10:30:00.000Z" }), feed: [], claudeLive: false })).toBe("locked");
  });
});

describe("Borrador", () => {
  const song: BoardSong = {
    title: "Verano",
    bpm: 120,
    bpb: 4,
    offset: 10,
    duration: 20,
    sections: [
      { label: "A", start: 0, end: 6, kind: "calm" },
      { label: "B", start: 6, end: 8, kind: "calm" },
      { label: "C", start: 8, end: 16, kind: "high" },
      { label: "D", start: 16, end: 24, kind: "calm" },
    ],
    drop: 8,
  };
  const lanes: Lanes = {
    duration: 20,
    shots: [
      { n: 1, t_in: 0, t_out: 5, thumb: "/media?p=1" },
      { n: 2, t_in: 5, t_out: 20, thumb: null },
    ],
    song,
  };
  const c = (id: number, over: Partial<DraftComment> = {}): DraftComment => ({
    id,
    version: 2,
    t: 4,
    text: `c${id}`,
    by: "albert",
    at: "2026-12-08T10:00:00.000Z",
    sent: false,
    reply: null,
    resolved_in: null,
    ...over,
  });
  const version = (n: number, over: Partial<DraftVersion> = {}): DraftVersion => ({
    version: n,
    path: `/media?p=v${n}`,
    at: "2026-12-08T10:00:00.000Z",
    rev: n,
    lanes,
    exists: true,
    ...over,
  });
  const view = (over: Partial<DraftView> = {}): DraftView => ({
    versions: [version(1), version(2)],
    comments: [],
    current: 2,
    approved: null,
    status: null,
    waiting: false,
    ...over,
  });
  const running = (over: Partial<RenderStatus> = {}): RenderStatus => ({
    state: "running",
    phase: "rendering",
    frame: 120,
    frames: 900,
    error: null,
    ...over,
  });

  test("the time as mm:ss,cc, and with tenths for a comment", () => {
    expect(timecode(0)).toBe("00:00,00");
    expect(timecode(11.04)).toBe("00:11,04");
    expect(timecode(71.5)).toBe("01:11,50");
    expect(timecode(59.999)).toBe("00:59,99"); // never ahead of the video
    expect(timecode(-1)).toBe("00:00,00");
    expect(timecode(11.04, 1)).toBe("00:11,0");
    expect(timecode(6.25, 1)).toBe("00:06,2");
  });

  test("the shots lane: each picture where its shot is, as wide as it lasts", () => {
    expect(laneShots(lanes)).toEqual([
      { n: 1, thumb: "/media?p=1", left: 0, width: 25 },
      { n: 2, thumb: null, left: 25, width: 75 },
    ]);
    expect(laneShots({ ...lanes, duration: 0 })).toEqual([]);
  });

  test("the song lane: neighbours of a kind merged, cut at the montage's end, named as in the storyboard", () => {
    expect(laneSong(lanes)).toEqual([
      { left: 0, width: 40, kind: "calm", label: "Tranquila" },
      { left: 40, width: 40, kind: "high", label: "Intensa" },
      { left: 80, width: 20, kind: "calm", label: "Tranquila" },
    ]);
    expect(laneSong({ ...lanes, song: null })).toEqual([]);
  });

  test("the comments lane: a pin for each comment of this version with an instant, amber until resolved, Claude's questions apart", () => {
    const comments = [
      c(1, { t: 5 }),
      c(2, { t: 10, reply: "Hecho", resolved_in: 3 }),
      c(3, { t: null }), // no instant: no pin
      c(4, { version: 1, t: 2 }), // another version
      c(5, { t: 15, by: "claude", reply: "No lo aplico: se perdería el salto" }),
      c(6, { t: 18, by: "claude", sent: true }), // his question: never amber, nothing he owes
    ];
    expect(lanePins(comments, 2, 20)).toEqual([
      { id: 1, left: 25, kind: "open", t: 5 },
      { id: 2, left: 50, kind: "done", t: 10 },
      { id: 5, left: 75, kind: "done", t: 15 },
      { id: 6, left: 90, kind: "note", t: 18 },
    ]);
    expect(isQuestion(c(6, { by: "claude" }))).toBe(true);
    expect(isQuestion(c(6))).toBe(false);
  });

  test("the thread's line: Claude's questions, pending and resolved, only what there is", () => {
    expect(commentsLine([])).toBe("Sin comentarios");
    expect(commentsLine([c(1)])).toBe("1 pendiente");
    expect(commentsLine([c(1), c(2), c(3, { resolved_in: 3, reply: "Hecho" })])).toBe("2 pendientes, 1 resuelto");
    expect(commentsLine([c(1, { resolved_in: 2, reply: "Hecho" }), c(2, { resolved_in: 2, reply: "Hecho" })])).toBe("2 resueltos");
    // the mockup's «1 pregunta, 2 resueltos»: his question is no change he owes
    expect(commentsLine([c(1, { by: "claude", sent: true }), c(2, { reply: "Hecho" }), c(3, { reply: "No" })])).toBe("1 pregunta, 2 resueltos");
    expect(commentsLine([c(1, { by: "claude" }), c(2, { by: "claude" }), c(3)])).toBe("2 preguntas, 1 pendiente");
    expect(isResolved(c(1, { reply: "No lo cambio: es el único plano del faro" }))).toBe(true);
    expect(isResolved(c(1))).toBe(false);
  });

  test("who said it, and who answered", () => {
    expect(authorOf(c(1))).toBe("Tú");
    expect(authorOf(c(1, { by: "claude" }))).toBe("Claude");
    expect(replyBy(c(1, { reply: "Hecho", resolved_in: 3 }))).toBe("Claude, resuelto en v3");
    expect(replyBy(c(1, { reply: "No lo cambio" }))).toBe("Claude");
  });

  test("«Pedir cambios»: the words in the field are saved first, then everything unsent goes; while Claude owes the next version, his last request again; else words", () => {
    const v = (over: Partial<DraftView> = {}) => ({ comments: [c(1, { sent: true })], current: 2, waiting: false, ...over });
    expect(changesPlan(" más corto ", v())).toEqual(["save", "send"]);
    expect(changesPlan("", v({ comments: [c(1)] }))).toEqual(["send"]);
    expect(changesPlan(" ", v({ waiting: true }))).toEqual(["send"]);
    expect(changesPlan("", v())).toEqual(["ask"]);
  });

  test("a comment is about the instant of its first letter, kept while it is written; none once the field is empty", () => {
    expect(anchorFor("", "L", null, 15.39)).toBe(15.39);
    expect(anchorFor("La", "La t", 15.39, 2.79)).toBe(15.39);
    expect(anchorFor("La t", "", 15.39, 2.79)).toBeNull();
    expect(anchorFor("", "", null, 3)).toBeNull();
  });

  test("a render event newer than the screen's own read wins; an older one doesn't", () => {
    const news = { ...running({ frame: 640 }), n: 3 };
    const own = running({ frame: 412 });
    expect(newestStatus(news, 2, own)).toBe(news);
    expect(newestStatus(news, 3, own)).toBe(own);
    expect(newestStatus(undefined, 0, own)).toBe(own);
    expect(newestStatus(undefined, 0, null)).toBeNull();
  });

  test("keys on the draft's video: Space on the page plays; ←/→ a second (⇧ five) anywhere but a field", () => {
    const k = (key: string, over: Record<string, boolean> = {}) => ({ key, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...over });
    expect(playKey(k(" "), "page")).toEqual({ toggle: true });
    expect(playKey(k(" "), "other")).toBeNull(); // a button presses itself
    expect(playKey(k(" "), "player")).toEqual({ toggle: true }); // the player's own buttons, or full screen
    expect(playKey(k("ArrowRight"), "page")).toEqual({ by: 1 });
    expect(playKey(k("ArrowLeft"), "other")).toEqual({ by: -1 });
    expect(playKey(k("ArrowLeft", { shiftKey: true }), "page")).toEqual({ by: -5 });
    expect(playKey(k("ArrowRight", { shiftKey: true }), "page")).toEqual({ by: 5 });
    for (const key of [" ", "ArrowLeft", "ArrowRight"]) expect(playKey(k(key), "field")).toBeNull();
    expect(playKey(k("ArrowRight", { metaKey: true }), "page")).toBeNull();
    expect(playKey(k("a"), "page")).toBeNull();
  });

  test("«Pedir cambios» sends the user's unsent comments, an older version's too; none: it asks for words", () => {
    const comments = [c(1), c(2, { sent: true }), c(3, { version: 1 }), c(4, { by: "claude" }), c(5, { t: null })];
    expect(toSend(comments, 2)).toEqual([1, 3, 5]);
    expect(toSend(comments, 1)).toEqual([3]);
    expect(toSend([c(2, { sent: true })], 2)).toEqual([]);
    expect(toSend(comments, null)).toEqual([]);
  });

  test("it takes comments and an approval only on its step, on a montaje of these steps, until approved", () => {
    expect(draftOpen({ step: "draft", flow: 2 }, view())).toBe(true);
    expect(draftOpen({ step: "draft", flow: 2 }, view({ approved: "2026-12-08T11:00:00.000Z" }))).toBe(false);
    expect(draftOpen({ step: "final", flow: 2 }, view())).toBe(false);
    expect(draftOpen({ step: "draft", flow: 0 }, view())).toBe(false);
    expect(draftOpen({ step: "draft" }, view())).toBe(false);
  });

  test("«Aprobar borrador» is off, saying why, whenever tm or the server would refuse it", () => {
    const ok = [{ kind: "ready" as const, step: "draft", at: "2026-12-08T10:05:00.000Z" }];
    expect(approveBlock(view(), 2, ok)).toBeNull();
    expect(approveBlock(view({ waiting: true }), 2, ok)).toBe("Claude está haciendo la versión siguiente…");
    // the version the user asked for failed: its own reason
    expect(approveBlock(view({ waiting: true, status: running({ state: "failed", error: "x" }) }), 2, ok)).toBe(
      "La versión que pediste no se ha podido renderizar: Claude tiene que volver a hacerla",
    );
    expect(approveBlock(view({ status: running() }), 2, ok)).toBe("Claude está haciendo la versión siguiente…");
    expect(approveBlock(view(), 1, ok)).toBe("Este no es el último borrador");
    // a render that ended is no reason
    expect(approveBlock(view({ status: running({ state: "failed", error: "x" }) }), 2, ok)).toBeNull();
    // Claude reviews each version and says ready on it before the user can approve it
    expect(approveBlock(view(), 2, [])).toBe("Claude lo está revisando…");
    expect(approveBlock(view(), 2, [{ kind: "ready", step: "draft", at: "2026-12-08T09:59:00.000Z" }])).toBe("Claude lo está revisando…");
    expect(approveBlock(view(), 2, [{ kind: "ready", step: "board", at: "2026-12-08T10:05:00.000Z" }])).toBe("Claude lo está revisando…");
  });

  test("«Pedir cambios» is off while the next version renders, saying why", () => {
    expect(changesBlock(running())).toBe("Claude está renderizando la versión siguiente: espera a que termine para pedir más cambios.");
    expect(changesBlock(running({ state: "done" }))).toBeNull();
    expect(changesBlock(null)).toBeNull();
  });

  test("a version's thread: its comments in video order, then the user's left on an older one (unsent on the last, or sent with this one)", () => {
    const comments = [
      c(1, { t: 9 }),
      c(2, { version: 1, t: 3 }), // left unsent on v1
      c(3, { t: 2 }),
      c(4, { version: 1, t: 5, sent: true, sent_in: 1 }), // v1's own request
      c(5, { version: 1, t: 1, sent: true, sent_in: 2 }), // left on v1, sent with v2
      c(6, { version: 1, by: "claude", sent: true }),
      c(7, { t: null }),
    ];
    expect(thread(comments, 2, 2).map((x) => x.id)).toEqual([3, 1, 7, 2, 5]);
    expect(thread(comments, 1, 2).map((x) => x.id)).toEqual([5, 2, 6, 4]);
    expect(thread([...comments, c(8, { version: 3 })], 2, 3).map((x) => x.id)).toEqual([3, 1, 7, 5]); // unsent ones go on the last
    expect(olderTag(c(2, { version: 1 }), 2)).toBe("En la v1, sin enviar");
    expect(olderTag(c(5, { version: 1, sent: true, sent_in: 2 }), 2)).toBe("De la v1");
    expect(olderTag(c(1), 2)).toBeNull();
  });

  test("a scrub bar's pointer: its instant across the width, inside the video", () => {
    expect(timeAt(150, 100, 200, 20)).toBe(5);
    expect(timeAt(300, 100, 200, 20)).toBe(19.99);
    expect(timeAt(50, 100, 200, 20)).toBe(0);
    expect(timeAt(400, 100, 200, 20)).toBe(19.99);
    expect(timeAt(150, 100, 0, 20)).toBe(0);
    expect(timeAt(150, 100, 200, 0)).toBe(0);
  });

  test("a scrub bar's keys: ←/→ a second (⇧ five), Home/End, PageUp/Down ten; others aren't its", () => {
    const k = (key: string, shiftKey = false) => ({ key, shiftKey });
    expect(scrubKey(k("ArrowRight"), 4, 20)).toBe(5);
    expect(scrubKey(k("ArrowLeft"), 4, 20)).toBe(3);
    expect(scrubKey(k("ArrowUp"), 4, 20)).toBe(5);
    expect(scrubKey(k("ArrowDown", true), 4, 20)).toBe(0);
    expect(scrubKey(k("ArrowRight", true), 18, 20)).toBe(19.95);
    expect(scrubKey(k("Home"), 4, 20)).toBe(0);
    expect(scrubKey(k("End"), 4, 20)).toBe(19.95);
    expect(scrubKey(k("PageUp"), 4, 20)).toBe(14);
    expect(scrubKey(k("PageDown"), 4, 20)).toBe(0);
    expect(scrubKey(k(" "), 4, 20)).toBeNull();
    expect(scrubKey(k("ArrowRight"), 4, 0)).toBeNull();
  });

  test("a scrub surface: a mouse seeks on press; a finger only once it moves sideways, or on a tap; a scroll abandons", () => {
    const g = (touch: boolean, started = false) => ({ touch, x0: 100, y0: 50, started });
    // the mouse: as before, the press seeks, a drag follows, the release ends it
    expect(scrubStep(g(false), { type: "down", x: 100, y: 50 })).toBe("start");
    expect(scrubStep(g(false, true), { type: "move", x: 140, y: 50 })).toBe("seek");
    expect(scrubStep(g(false, true), { type: "up", x: 140, y: 50 })).toBe("end");
    // a finger: nothing on the press; a vertical move is the page scrolling, a small one is nothing yet
    expect(scrubStep(g(true), { type: "down", x: 100, y: 50 })).toBe("wait");
    expect(scrubStep(g(true), { type: "move", x: 103, y: 50 })).toBe("wait");
    expect(scrubStep(g(true), { type: "move", x: 104, y: 70 })).toBe("wait");
    expect(scrubStep(g(true), { type: "move", x: 100, y: 20 })).toBe("wait");
    // sideways past a few pixels: the drag begins
    expect(scrubStep(g(true), { type: "move", x: 108, y: 52 })).toBe("start");
    expect(scrubStep(g(true), { type: "move", x: 92, y: 49 })).toBe("start");
    expect(scrubStep(g(true, true), { type: "move", x: 160, y: 90 })).toBe("seek");
    // a tap (no move, no cancel): one seek where it lifted
    expect(scrubStep(g(true), { type: "up", x: 101, y: 51 })).toBe("tap");
    expect(scrubStep(g(true, true), { type: "up", x: 160, y: 50 })).toBe("end");
    // the browser takes the touch to scroll: nothing happened, or what happened is undone
    expect(scrubStep(g(true), { type: "cancel", x: 100, y: 80 })).toBe("ignore");
    expect(scrubStep(g(true, true), { type: "cancel", x: 160, y: 80 })).toBe("abandon");
    expect(scrubStep(g(false, true), { type: "cancel", x: 160, y: 80 })).toBe("abandon");
  });

  test("a video's bar: always while paused or scrubbing, while playing only until it is idle", () => {
    expect(barShown({ playing: false, idle: true, scrubbing: false })).toBe(true);
    expect(barShown({ playing: true, idle: false, scrubbing: false })).toBe(true);
    expect(barShown({ playing: true, idle: true, scrubbing: false })).toBe(false);
    expect(barShown({ playing: true, idle: true, scrubbing: true })).toBe(true);
  });

  test("a render's progress: frames when there are, else its phase with an indeterminate bar", () => {
    expect(renderProgress(running())).toEqual({ text: "Fotograma 120 de 900", pct: 120 / 900 });
    expect(renderProgress(running({ frame: null, frames: null, phase: "preparing" }))).toEqual({ text: "Preparando los planos…", pct: null });
    expect(renderProgress(running({ frame: null, frames: 900 }))).toEqual({ text: "Renderizando…", pct: null });
    expect(renderProgress(running({ frame: 1200, frames: 900 }))).toEqual({ text: "Fotograma 900 de 900", pct: 1 });
  });

  test("a render that fell back to Remotion says so, since it takes longer", () => {
    const fallback = "El render nativo falló (Error: no se puede leer a.jpg); se rehace con Remotion.";
    expect(renderProgress(running({ fallback }))).toEqual({
      text: "Fotograma 120 de 900 · con Remotion, más lento: el render nativo falló", pct: 120 / 900 });
    expect(renderProgress(running({ frame: null, fallback }))).toEqual({
      text: "Renderizando… · con Remotion, más lento: el render nativo falló", pct: null });
  });
});

describe("Final", () => {
  const T = "2026-12-08T14:00:00.000Z";
  const fin = (over: Partial<FinalView> = {}): FinalView => ({
    path: "/media?p=a.mp4",
    exists: true,
    bytes: 48_400_000,
    width: 1920,
    height: 1080,
    seconds: 61.248,
    at: T,
    saved: null,
    status: { state: "done", phase: "rendering", frame: 900, frames: 900, error: null, started: "2026-12-08T13:58:00.000Z" },
    approved_at: "2026-12-08T13:57:00.000Z",
    name: "Costa Brava",
    kind: "trailer",
    target_seconds: 60,
    resolution: "1080p",
    ...over,
  });
  const run: RenderStatus = { state: "running", phase: "rendering", frame: 10, frames: 900, error: null, started: "2026-12-08T15:00:00.000Z" };
  const failed = (started = "2026-12-08T15:00:00.000Z"): RenderStatus => ({ ...run, state: "failed", error: "El render se cortó.", started });

  test("what it shows: rendering, failed, ready, or nothing yet", () => {
    expect(finalStage(fin())).toBe("ready");
    expect(finalStage(fin({ status: run }))).toBe("running");
    expect(finalStage(fin({ path: null, exists: false, at: null, status: failed() }))).toBe("failed");
    // a failed re-render over a good final: the failure, with «Volver a renderizar»
    expect(finalStage(fin({ status: failed() }))).toBe("failed");
    // an old failure the final came after: the final
    expect(finalStage(fin({ status: failed("2026-12-08T12:00:00.000Z") }))).toBe("ready");
    expect(finalStage(fin({ path: null, exists: false, at: null, status: null }))).toBe("none"); // Marruecos
    expect(finalStage(fin({ exists: false }))).toBe("none"); // the file is gone
  });

  test("the title: rendering in its resolution, or ready with its name", () => {
    expect(finalTitle("running", fin())).toBe("Renderizando en 1080p");
    expect(finalTitle("running", fin({ resolution: "4k" }))).toBe("Renderizando en 4K");
    expect(finalTitle("ready", fin())).toBe("Costa Brava está listo");
    expect(finalTitle("ready", fin({ name: null }), "sant-pau")).toBe("Sant pau está listo");
    expect(finalTitle("failed", fin())).toBe("El final no se ha podido renderizar");
    expect(finalTitle("none", fin())).toBe("Falta renderizar el final");
  });

  test("the finished video's line: its name, the montage's kind and length, size and weight", () => {
    expect(finalLine(fin())).toBe("Costa Brava, tráiler de 60 s, 1920×1080, 48 MB");
    expect(finalLine(fin({ kind: "summary", target_seconds: 180, bytes: 152_600_000 }))).toBe("Costa Brava, resumen de 3 min, 1920×1080, 153 MB");
    // a montaje from before has no name: its slug, made readable; no target: the video's own length
    expect(finalLine(fin({ name: null, target_seconds: null }), "sant-pau")).toBe("Sant pau, tráiler de 61 s, 1920×1080, 48 MB");
  });

  test("saved in Fotos: only this very render", () => {
    expect(savedHere(fin())).toBe(false);
    expect(savedHere(fin({ saved: { at: T, saved: "2026-12-08T15:00:00.000Z" } }))).toBe(true);
    expect(savedHere(fin({ saved: { at: "2026-12-08T09:00:00.000Z", saved: "2026-12-08T10:00:00.000Z" } }))).toBe(false);
    expect(savedOn("2026-12-08T15:00:00.000Z")).toBe("el 8 de diciembre");
  });

  test("why it failed, in the user's words; tm's own text goes in the tooltip", () => {
    expect(renderFailure("El render se cortó.\n…npx remotion…")).toBe("El render se cortó antes de acabar.");
    expect(renderFailure("Remotion falló: Error: ENOSPC")).toBe("Remotion no ha podido hacer el vídeo.");
    expect(renderFailure("El render se paró.")).toBe("El render se paró antes de acabar.");
    expect(renderFailure("la canción de la línea de tiempo no está descargada")).toBe("La canción de la línea de tiempo no está descargada.");
    expect(renderFailure(null)).toBe("El render ha fallado.");
  });
});

describe("a render going on, in the user's words", () => {
  const st = (over: Record<string, unknown> = {}) =>
    ({ state: "running", phase: "rendering", frame: 340, frames: 1000, error: null, n: 1, ...over }) as never;

  test("the one running: the draft, else the final; none once they end", () => {
    expect(activeRender(undefined)).toBeNull();
    expect(activeRender({ draft: st({ state: "done" }), final: st({ state: "failed" }) })).toBeNull();
    expect(activeRender({ final: st() })?.quality).toBe("final");
    expect(activeRender({ draft: st(), final: st() })?.quality).toBe("draft");
  });

  test("the pill: the share done, or the phase while there is no frame count", () => {
    expect(renderPill({ quality: "draft", status: st() })).toBe("Renderizando el borrador 34 %");
    expect(renderPill({ quality: "final", status: st({ frame: 1000 }) })).toBe("Renderizando el final 100 %");
    expect(renderPill({ quality: "draft", status: st({ frame: null, frames: null, phase: "preparing" }) })).toBe("Renderizando el borrador · preparando los planos");
    expect(renderPill({ quality: "final", status: st({ frame: null, frames: null }) })).toBe("Renderizando el final");
  });

  test("«Renderizar el final» waits while a draft renders", () => {
    expect(finalBlock(st())).toBe("Claude está renderizando un borrador: espera a que termine.");
    expect(finalBlock(st({ state: "done" }))).toBeNull();
    expect(finalBlock(undefined)).toBeNull();
  });

  test("Borrador shows the render going on when it is open or the montaje is an old one, with or without versions", () => {
    expect(showsRunning({ open: true, versions: 0, running: true })).toBe(true);
    expect(showsRunning({ open: false, versions: 0, running: true })).toBe(true);
    expect(showsRunning({ open: false, versions: 3, running: true })).toBe(true);
    expect(showsRunning({ open: true, versions: 3, running: true })).toBe(false); // flow 2 keeps its video and its hint
    expect(showsRunning({ open: false, versions: 3, running: false })).toBe(false);
  });
});

describe("Otros audios", () => {
  test("a theme that replaces the song fades in by default; an effect over it cuts, so its attack stays sharp", () => {
    expect(audioTransition("replace")).toBe("crossfade");
    expect(audioTransition("over")).toBe("cut");
  });
});

// Enter sends a message; ⇧ or ⌥ with it break the line, as in Messages, Slack or Claude.ai. Writing with an input
// method (a word still being composed) is left alone, and so are ⌘ and ⌃.
test("enterKey: Enter sends, Shift+Enter and Alt+Enter break the line", () => {
  const k = (o: Partial<{ key: string; shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean; isComposing: boolean }>) =>
    enterKey({ key: "Enter", shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, isComposing: false, ...o });
  expect(k({})).toBe("send");
  expect(k({ shiftKey: true })).toBe("newline");
  expect(k({ altKey: true })).toBe("newline");
  expect(k({ altKey: true, shiftKey: true })).toBe("newline");
  expect(k({ isComposing: true })).toBe(null);
  expect(k({ key: "a" })).toBe(null);
});
