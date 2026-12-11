import { describe, expect, test } from "vitest";
import type { Ask, FeedItem } from "../../server/state.ts";
import {
  type Detail,
  type Summary,
  type ViewState,
  approvable,
  approvalFor,
  initialState,
  isThinking,
  nameOf,
  rail,
  reached,
  reduce,
  scrollEdges,
  statusLine,
  clawdSays,
  readSeen,
  writeSeen,
  ago,
  waitingFor,
} from "../store.ts";
import { GREET, SEARCH, THINK, clawdPlan } from "../clawdLife.ts";
import { POSES } from "../clawdPoses.ts";

const summary: Summary = {
  slug: "demo",
  kind: "trailer",
  target_seconds: 60,
  step: "music",
  photos: 3,
  videos: 1,
  music: null,
  shots: 0,
  duration: null,
  renders: [],
  cover: null,
  updated: null,
};
const ask: Ask = {
  id: "a1",
  step: "music",
  question: "¿Qué canción?",
  options: [{ label: "Una" }, { label: "Otra" }],
  recommended: 0,
  at: "2026-12-07T10:00:00Z",
};
const feed = (id: string, kind: FeedItem["kind"], text = id): FeedItem => ({ id, kind, text, at: "2026-12-07T10:00:00Z" });

const detail = (over: Partial<Detail> = {}): Detail => ({
  summary,
  app: { session: null, pending: [], feed: [] },
  session: { state: "ready", busy: false },
  perms: [],
  ...over,
});
const loaded = (over: Partial<Detail> = {}): ViewState =>
  reduce(initialState, { type: "loaded", slug: "demo", detail: detail(over) });

test("loaded takes summary, session, pending, feed and perms from the GET", () => {
  const perm = { request_id: "r1", tool_name: "Bash", description: "x", input_preview: "ls" };
  const s = loaded({ app: { session: "s", pending: [ask], feed: [feed("f1", "status")] }, perms: [perm] });
  expect(s.montajes.demo).toEqual({
    summary,
    session: { state: "ready", busy: false },
    pending: [ask],
    perms: [perm],
    feed: [feed("f1", "status")],
    queued: false,
  });
});

test("an ask event adds a pending card and an answer removes it", () => {
  let s = loaded();
  s = reduce(s, { type: "ask", slug: "demo", ask });
  s = reduce(s, { type: "ask", slug: "demo", ask }); // the same ask twice (refetch + event) stays one card
  expect(s.montajes.demo.pending).toEqual([ask]);
  s = reduce(s, { type: "sent", slug: "demo", kind: "answer", ask_id: "a1" });
  expect(s.montajes.demo.pending).toEqual([]);
});

test("sending while busy marks queued and the next idle state clears it", () => {
  let s = loaded({ session: { state: "ready", busy: true } });
  s = reduce(s, { type: "sent", slug: "demo", kind: "message" });
  expect(s.montajes.demo.queued).toBe(true);
  s = reduce(s, { type: "state", slug: "demo", session: { state: "ready", busy: true } });
  expect(s.montajes.demo.queued).toBe(true);
  s = reduce(s, { type: "state", slug: "demo", session: { state: "ready", busy: false } });
  expect(s.montajes.demo.queued).toBe(false);
});

test("sending while idle does not mark queued", () => {
  const s = reduce(loaded(), { type: "sent", slug: "demo", kind: "message" });
  expect(s.montajes.demo.queued).toBe(false);
});

test("a perm event adds a permission card and perm-done removes it", () => {
  const perm = { request_id: "r1", tool_name: "Bash", description: "ejecutar ls", input_preview: "ls" };
  let s = reduce(loaded(), { type: "perm", slug: "demo", perm });
  expect(s.montajes.demo.perms).toEqual([perm]);
  s = reduce(s, { type: "perm-done", slug: "demo", request_id: "r1" });
  expect(s.montajes.demo.perms).toEqual([]);
});

test("a dead session shows why, and Claude's last screen apart from our words", () => {
  const s = reduce(loaded(), {
    type: "state",
    slug: "demo",
    session: { state: "dead", busy: false, error: "Claude se ha cerrado (código 1).", tail: "Error: boom" },
  });
  // the same line whether it died starting or after an hour of work: the error says which
  expect(statusLine(s.montajes.demo)).toEqual({
    text: "Claude no está en marcha",
    error: "Claude se ha cerrado (código 1).",
    tail: "Error: boom",
    retry: true,
  });
  const trust = reduce(loaded(), { type: "state", slug: "demo", session: { state: "dead", busy: false, error: "Abre un terminal…" } });
  expect(statusLine(trust.montajes.demo)).toEqual({ text: "Claude no está en marcha", error: "Abre un terminal…", retry: true });
});

test("an off session says Claude is not running and offers to retry", () => {
  const s = reduce(loaded(), { type: "state", slug: "demo", session: { state: "off", busy: false } });
  expect(statusLine(s.montajes.demo)).toEqual({ text: "Claude no está en marcha", retry: true });
});

test("the status line is the latest status item when ready, or says Claude is starting", () => {
  let s = loaded({ app: { session: null, pending: [], feed: [feed("f1", "status", "Miro las fotos")] } });
  s = reduce(s, { type: "feed", slug: "demo", item: feed("f2", "reply", "Hola") });
  s = reduce(s, { type: "feed", slug: "demo", item: feed("f3", "status", "Elijo canción") });
  s = reduce(s, { type: "feed", slug: "demo", item: feed("f3", "status", "Elijo canción") }); // deduped
  expect(s.montajes.demo.feed.map((f) => f.id)).toEqual(["f1", "f2", "f3"]);
  expect(statusLine(s.montajes.demo)).toEqual({ text: "Elijo canción", retry: false });
  s = reduce(s, { type: "state", slug: "demo", session: { state: "starting", busy: false } });
  expect(statusLine(s.montajes.demo)).toEqual({ text: "Arrancando Claude…", retry: false });
});

test("a summary event updates the montaje and its row in the list", () => {
  let s = reduce(loaded(), { type: "list", rows: [{ ...summary, pending: 0 }] });
  s = reduce(s, { type: "summary", slug: "demo", summary: { ...summary, step: "guion" } });
  expect(s.montajes.demo.summary?.step).toBe("guion");
  expect(s.list?.[0]).toMatchObject({ step: "guion", pending: 0 });
});

test("a draft: no summary until Claude creates the project, then its row becomes the montaje's", () => {
  const draft = { text: "Roma con Marta", at: "2026-12-07T10:00:00Z" };
  let s = reduce(initialState, { type: "list", rows: [{ slug: "roma", draft: true, text: draft.text, at: draft.at, step: "nuevo", pending: 0 }] });
  s = reduce(s, { type: "loaded", slug: "roma", detail: { ...detail(), summary: null, app: { session: null, pending: [], feed: [], draft } } });
  expect(s.montajes.roma).toMatchObject({ summary: null, draft });
  s = reduce(s, { type: "draft", slug: "roma", draft: { ...draft, notice: "Claude no llegó a crear el montaje." } });
  expect(s.list?.[0]).toMatchObject({ draft: true, notice: "Claude no llegó a crear el montaje." });
  expect(s.montajes.roma.draft?.notice).toBe("Claude no llegó a crear el montaje.");
  s = reduce(s, { type: "summary", slug: "roma", summary: { ...summary, slug: "roma", step: "material" } });
  expect(s.list?.[0]).not.toHaveProperty("draft");
  expect(s.montajes.roma.summary?.step).toBe("material");
});

test("«Empezar» and the pantry's light event reach the montaje", () => {
  let s = reduce(loaded(), { type: "started", slug: "demo", started: "2026-12-07T10:00:00Z" });
  expect(s.montajes.demo.started).toBe("2026-12-07T10:00:00Z");
  s = reduce(s, { type: "pantry", slug: "demo", count: 20, sure: 2, verdict: "short", ok: false });
  s = reduce(s, { type: "pantry", slug: "demo", count: 21, sure: 2, verdict: "short", ok: false });
  expect(s.montajes.demo.pantry).toEqual({ count: 21, sure: 2, verdict: "short", ok: false, n: 2 });
  expect(reduce(loaded(), { type: "loaded", slug: "demo", detail: { ...detail(), app: { ...detail().app, started: "x" } } }).montajes.demo.started).toBe("x");
});

test("a board event keeps the montaje's storyboard, and re-reading the montaje doesn't drop it", () => {
  const board = { ready: false, missing: "Falta elegir la canción.", needs_normalize: false, shots: [], parts: [], song: null, total_s: null, target_s: 60, overflow_s: 0, warnings: [] };
  let s = reduce(loaded(), { type: "board", slug: "demo", board });
  expect(s.montajes.demo.board).toEqual(board);
  s = reduce(s, { type: "loaded", slug: "demo", detail: detail() });
  expect(s.montajes.demo.board).toEqual(board);
});

test("a board older than the one shown is dropped (it would flash the old length back); one without a number is taken", () => {
  const board = { ready: true, missing: null, needs_normalize: false, shots: [], parts: [], song: null, total_s: 10, target_s: 60, overflow_s: 0, warnings: [] };
  let s = reduce(loaded(), { type: "board", slug: "demo", board: { ...board, total_s: 12, seq: 5 } });
  s = reduce(s, { type: "board", slug: "demo", board: { ...board, total_s: 10, seq: 4 } });
  expect(s.montajes.demo.board?.total_s).toBe(12);
  s = reduce(s, { type: "board", slug: "demo", board: { ...board, total_s: 14, seq: 6 } });
  expect(s.montajes.demo.board?.total_s).toBe(14);
  s = reduce(s, { type: "board", slug: "demo", board: { ...board, total_s: 9 } });
  expect(s.montajes.demo.board?.total_s).toBe(9);
});

test("events of a montaje that is not loaded change nothing but Inicio's count of session news", () => {
  const s = loaded();
  for (const ev of [{ type: "ask", slug: "otro", ask }, { type: "state", slug: "otro", session: { state: "dead", busy: false } }] as const) {
    const { ticks, ...rest } = reduce(s, ev);
    const { ticks: before, ...same } = s;
    expect(rest).toEqual(same);
    expect(rest.montajes).toBe(s.montajes);
    expect(ticks).toEqual({ ...before, sessions: before.sessions + 1 });
  }
});

describe("rail", () => {
  const now = (step: string) => rail(step).find((r) => r.now)?.label;
  test("maps each engine step to its app step", () => {
    expect(rail("material").map((r) => r.label)).toEqual([
      "Nuevo montaje",
      "Material",
      "Imprescindibles",
      "Qué escuchar",
      "Música",
      "Guion",
      "Storyboard",
      "Estilo",
      "Borrador",
      "Final",
    ]);
    expect(now("material")).toBe("Material");
    expect(now("must")).toBe("Imprescindibles");
    expect(now("listen")).toBe("Qué escuchar");
    expect(now("music")).toBe("Música");
    expect(now("guion")).toBe("Guion");
    expect(now("board")).toBe("Storyboard");
    expect(now("style")).toBe("Estilo");
    expect(now("draft")).toBe("Borrador");
    expect(now("final")).toBe("Final");
  });
  test("steps before the current one are done; done marks them all", () => {
    expect(rail("guion").map((r) => r.done)).toEqual([true, true, true, true, true, false, false, false, false, false]);
    expect(rail("done").every((r) => r.done)).toBe(true);
    expect(now("done")).toBe("Final");
  });
  test("a step is reached once the montaje is at it or past it", () => {
    expect(reached("listen", "Imprescindibles")).toBe(true);
    expect(reached("listen", "Qué escuchar")).toBe(true);
    expect(reached("listen", "Música")).toBe(false);
    expect(reached("board", "Música")).toBe(true); // a montaje from before: every step up to its own
    expect(reached("done", "Final")).toBe(true);
    expect(reached("style", "Estilo")).toBe(true);
    expect(reached("board", "Estilo")).toBe(false);
  });
  test("Estilo is done once past it, current at its step", () => {
    const estilo = (step: string) => rail(step).find((r) => r.label === "Estilo");
    expect(estilo("style")).toEqual({ label: "Estilo", done: false, now: true });
    expect(estilo("draft")).toEqual({ label: "Estilo", done: true, now: false });
    expect(estilo("board")).toEqual({ label: "Estilo", done: false, now: false });
  });
});

test("approval is offered under the last ready until the user answers it", () => {
  const items = [feed("f1", "ready"), feed("f2", "status"), feed("f3", "ready"), feed("f4", "reply")];
  expect(approvable(items)).toBe("f3");
  expect(approvable([...items, feed("f5", "albert")])).toBeUndefined();
  expect(approvable([feed("f1", "status")])).toBeUndefined();
});

test("the material's ready gets no «Aprobar»: «Usar esta selección» is what approves it (tm pantry --ok)", () => {
  const material = { ...feed("m1", "ready", "Te propongo 24 de 120"), step: "material" };
  expect(approvalFor({ ...loaded().montajes.demo, feed: [material] })).toBeUndefined();
  expect(approvalFor({ ...loaded().montajes.demo, feed: [{ ...material, step: "draft" }] })).toBe("m1");
});

test("nor does the new montaje's: «Empezar» answers it", () => {
  const found = { ...feed("n1", "ready", "He encontrado 120"), step: "nuevo" };
  expect(approvalFor({ ...loaded().montajes.demo, feed: [found] })).toBeUndefined();
});

test("nor do the must-haves', the listening's or the songs': their screens answer them", () => {
  for (const step of ["must", "listen", "music"]) {
    expect(approvalFor({ ...loaded().montajes.demo, feed: [{ ...feed("r1", "ready"), step }] })).toBeUndefined();
  }
});

test("the script's, the storyboard's and the style's: their screens answer them on a montaje of these steps", () => {
  const m = loaded().montajes.demo;
  for (const step of ["guion", "board", "style"]) {
    const ready = [{ ...feed("r1", "ready"), step }];
    expect(approvalFor({ ...m, summary: { ...summary, flow: 2 }, feed: ready })).toBeUndefined();
    // a montaje from before (flow 0, or a tm that doesn't say it) approves them with «Aprobar», as it always did
    expect(approvalFor({ ...m, summary: { ...summary, flow: 0 }, feed: ready })).toBe("r1");
    expect(approvalFor({ ...m, feed: ready })).toBe("r1");
  }
});

test("those readies wait for the user until their answer is saved: musts_ok, listen_ok, a chosen song", () => {
  const m = loaded().montajes.demo;
  const ready = (step: string) => [{ ...feed("r1", "ready"), step }];
  expect(waitingFor({ ...m, feed: ready("must") })).toBe("r1");
  expect(waitingFor({ ...m, summary: { ...summary, musts_ok: true }, feed: ready("must") })).toBeUndefined();
  expect(waitingFor({ ...m, feed: ready("listen") })).toBe("r1");
  expect(waitingFor({ ...m, summary: { ...summary, listen_ok: true }, feed: ready("listen") })).toBeUndefined();
  expect(waitingFor({ ...m, feed: ready("music") })).toBe("r1");
  expect(waitingFor({ ...m, summary: { ...summary, music: "Canción" }, feed: ready("music") })).toBeUndefined();
});

test("the script's, the storyboard's and the style's readies wait until tm has saved the user's approval", () => {
  const m = loaded().montajes.demo;
  const ready = (step: string) => [{ ...feed("r1", "ready"), step }];
  const ok = (approved: Summary["approved"]) => ({ ...summary, flow: 2, approved });
  for (const step of ["guion", "board", "style"] as const) {
    expect(waitingFor({ ...m, summary: ok({}), feed: ready(step) })).toBe("r1");
    expect(waitingFor({ ...m, summary: ok({ [step]: "2026-12-08T10:00:00.000Z" }), feed: ready(step) })).toBeUndefined();
  }
  // another step's approval doesn't answer it
  expect(waitingFor({ ...m, summary: ok({ guion: "2026-12-08T10:00:00.000Z" }), feed: ready("board") })).toBe("r1");
  // a montaje from before: no approvals saved, the storyboard's ready waits for the user's answer in the thread
  expect(waitingFor({ ...m, feed: ready("board") })).toBe("r1");
});

test("the draft's ready: Borrador answers it on a montaje of these steps; it waits until the draft is approved", () => {
  const m = loaded().montajes.demo;
  const ready = [{ ...feed("r1", "ready"), step: "draft" }];
  expect(approvalFor({ ...m, summary: { ...summary, flow: 2 }, feed: ready })).toBeUndefined();
  expect(approvalFor({ ...m, summary: { ...summary, flow: 0 }, feed: ready })).toBe("r1");
  const ok = (approved: Summary["approved"]) => ({ ...summary, flow: 2, approved });
  expect(waitingFor({ ...m, summary: ok({ style: "2026-12-08T10:00:00.000Z" }), feed: ready })).toBe("r1");
  expect(waitingFor({ ...m, summary: ok({ draft: "2026-12-08T11:00:00.000Z" }), feed: ready })).toBeUndefined();
});

test("a render's status: each event keeps the newest per quality and counts, before and after the montaje is read", () => {
  const st = { state: "running", phase: "rendering", frame: 10, frames: 900, pid: 1, pgid: 2, started: "2026-12-08T10:00:00.000Z", ended: null, error: null, path: "/x.mp4", at: null } as const;
  // the event the server sends when the montaje opens can come before the montaje is read: it is kept anyway
  let s = reduce(initialState, { type: "render", slug: "demo", quality: "final", ...st });
  expect(s.renders.demo).toEqual({ final: { ...st, n: 1 } });
  expect(s.montajes).toEqual({});
  s = reduce(s, { type: "loaded", slug: "demo", detail: detail() });
  s = reduce(s, { type: "render", slug: "demo", quality: "final", ...st, frame: 20 });
  s = reduce(s, { type: "render", slug: "demo", quality: "draft", ...st, state: "failed", error: "El render se cortó." });
  expect(s.renders.demo.final).toEqual({ ...st, frame: 20, n: 2 });
  expect(s.renders.demo.draft).toMatchObject({ state: "failed", n: 1 });
  // re-reading the montaje keeps them
  s = reduce(s, { type: "loaded", slug: "demo", detail: detail() });
  expect(s.renders.demo.final?.n).toBe(2);
  // another montaje's render is its own; a discarded montaje leaves none
  s = reduce(s, { type: "render", slug: "otro", quality: "final", ...st });
  expect(Object.keys(s.renders)).toEqual(["demo", "otro"]);
  expect(reduce(s, { type: "removed", slug: "otro" }).renders.otro).toBeUndefined();
});

test("a listening's progress: each event moves the page on", () => {
  const s = reduce(loaded(), { type: "listen", slug: "demo", done: 1, total: 3, running: true });
  expect(s.montajes.demo.listening).toEqual({ done: 1, total: 3, running: true, n: 1 });
  const t = reduce(s, { type: "listen", slug: "demo", done: 3, total: 3, running: false });
  expect(t.montajes.demo.listening).toEqual({ done: 3, total: 3, running: false, n: 2 });
});

test("the ready that waits for the user (amber): until they answer it, «Empezar» or «Usar esta selección»", () => {
  const m = loaded().montajes.demo;
  const found = { ...feed("n1", "ready", "He encontrado 120"), step: "nuevo" };
  const material = { ...feed("m1", "ready", "Te propongo 24"), step: "material" };
  const board = { ...feed("b1", "ready", "El storyboard"), step: "board" };
  expect(waitingFor({ ...m, feed: [found] })).toBe("n1");
  expect(waitingFor({ ...m, feed: [found], started: "2026-12-07T10:00:00Z" })).toBeUndefined();
  const material0 = { ...summary, material: { ok: false } } as Summary;
  expect(waitingFor({ ...m, summary: material0, feed: [material] })).toBe("m1");
  expect(waitingFor({ ...m, summary: { ...material0, material: { ok: true } } as Summary, feed: [material] })).toBeUndefined();
  expect(waitingFor({ ...m, feed: [board] })).toBe("b1");
  expect(waitingFor({ ...m, feed: [board], answered: "b1" })).toBeUndefined();
});

test("a discarded montaje leaves the list and its page; a failed draft's notice reaches its row, project or not", () => {
  let s = reduce(loaded(), {
    type: "list",
    rows: [
      { ...summary, title: "Demo", pending: 0 },
      { slug: "roma", draft: true, text: "Roma", at: "x", step: "nuevo", pending: 0 },
    ],
  });
  s = reduce(s, { type: "draft", slug: "demo", draft: { text: "Demo", at: "x", notice: "Claude no llegó a crear el montaje." } });
  expect(s.list?.[0]).toMatchObject({ slug: "demo", notice: "Claude no llegó a crear el montaje." });
  s = reduce(s, { type: "summary", slug: "demo", summary });
  expect(s.list?.[0]).toMatchObject({ notice: "Claude no llegó a crear el montaje." });
  s = reduce(s, { type: "draft", slug: "demo", draft: { text: "Demo", at: "x" } });
  expect(s.list?.[0]).not.toHaveProperty("notice");
  s = reduce(s, { type: "removed", slug: "demo" });
  expect(s.list?.map((r) => r.slug)).toEqual(["roma"]);
  expect(s.montajes.demo).toBeUndefined();
});

test("the count the user asked Claude to complete comes with the montaje", () => {
  expect(loaded({ app: { session: null, pending: [], feed: [], fillAsked: 24 } }).montajes.demo.fillAsked).toBe(24);
});

test("the songs there were when the user asked for another come with the montaje", () => {
  expect(loaded({ app: { session: null, pending: [], feed: [], songAsked: 3 } }).montajes.demo.songAsked).toBe(3);
});

test("a montaje's name: the words the user wrote, else its slug made readable", () => {
  expect(nameOf("marruecos-resumen")).toBe("Marruecos resumen");
  expect(nameOf("roma_2", "Roma con Marta")).toBe("Roma con Marta");
  expect(nameOf("a")).toBe("A");
});

test("the home row keeps its name and «Empezar» as the montaje changes", () => {
  let s = reduce(loaded(), { type: "list", rows: [{ ...summary, title: "Demo con amigos", pending: 0 }] });
  s = reduce(s, { type: "started", slug: "demo", started: "2026-12-07T10:00:00Z" });
  s = reduce(s, { type: "summary", slug: "demo", summary: { ...summary, step: "material" } });
  expect(s.list?.[0]).toMatchObject({ step: "material", title: "Demo con amigos", started: "2026-12-07T10:00:00Z" });
  // a draft's row keeps what the user wrote as its name once Claude creates the project
  s = reduce(initialState, { type: "list", rows: [{ slug: "roma", draft: true, text: "Roma con Marta", at: "x", step: "nuevo", pending: 0 }] });
  s = reduce(s, { type: "summary", slug: "roma", summary: { ...summary, slug: "roma" } });
  expect(s.list?.[0]).toMatchObject({ slug: "roma", title: "Roma con Marta" });
});

test("a closed step (the done tool's «hecho») offers nothing to approve", () => {
  const items = [feed("f1", "ready", "El borrador"), feed("f2", "albert", "Aprobado."), feed("f3", "ready", "hecho")];
  expect(approvable(items)).toBeUndefined();
  expect(approvable([...items, feed("f4", "ready", "El guion")])).toBe("f4");
});

test("the home list counts asks as they arrive and as they are answered", () => {
  let s = reduce(loaded(), { type: "list", rows: [{ ...summary, pending: 0 }] });
  s = reduce(s, { type: "ask", slug: "demo", ask });
  expect(s.list?.[0].pending).toBe(1);
  s = reduce(s, { type: "sent", slug: "demo", kind: "message" });
  expect(s.list?.[0].pending).toBe(1);
  s = reduce(s, { type: "sent", slug: "demo", kind: "answer", ask_id: "a1" });
  expect(s.list?.[0].pending).toBe(0);
});

test("the home count ignores a repeated ask and an answer to an ask that wasn't pending", () => {
  let s = reduce(loaded({ app: { session: null, pending: [ask], feed: [] } }), { type: "list", rows: [{ ...summary, pending: 1 }] });
  s = reduce(s, { type: "ask", slug: "demo", ask }); // already a card
  expect(s.list?.[0].pending).toBe(1);
  s = reduce(s, { type: "sent", slug: "demo", kind: "answer", ask_id: "a1" });
  s = reduce(s, { type: "sent", slug: "demo", kind: "answer", ask_id: "a1" }); // a second send of the same answer
  expect(s.list?.[0].pending).toBe(0);
  s = reduce(s, { type: "sent", slug: "demo", kind: "answer", ask_id: "zz" });
  expect(s.list?.[0].pending).toBe(0);
});

test("once the user approves or asks for changes, the approval buttons go before their message comes back", () => {
  const items = [feed("f1", "ready", "El borrador")];
  for (const kind of ["approve", "changes"] as const) {
    let s = loaded({ app: { session: null, pending: [], feed: items } });
    expect(approvalFor(s.montajes.demo)).toBe("f1");
    s = reduce(s, { type: "sent", slug: "demo", kind });
    expect(approvalFor(s.montajes.demo)).toBeUndefined();
    s = reduce(s, { type: "feed", slug: "demo", item: feed("f2", "ready", "El borrador v2") });
    expect(approvalFor(s.montajes.demo)).toBe("f2"); // a new ready asks again
  }
});

test("Claude is thinking only while ready and busy", () => {
  const view = (state: "ready" | "starting" | "dead" | "off", busy: boolean) =>
    loaded({ session: { state, busy } }).montajes.demo;
  expect(isThinking(view("ready", true))).toBe(true);
  expect(isThinking(view("ready", false))).toBe(false);
  expect(isThinking(view("starting", true))).toBe(false);
  expect(isThinking(view("dead", false))).toBe(false);
  const s = loaded({ session: { state: "ready", busy: true } });
  const idle = reduce(s, { type: "state", slug: "demo", session: { state: "ready", busy: false } });
  expect(isThinking(idle.montajes.demo)).toBe(false);
});

describe("scrollEdges", () => {
  test("fades only the edges with hidden content", () => {
    expect(scrollEdges({ scrollTop: 0, scrollHeight: 1000, clientHeight: 400 })).toEqual({ top: false, bottom: true });
    expect(scrollEdges({ scrollTop: 300, scrollHeight: 1000, clientHeight: 400 })).toEqual({ top: true, bottom: true });
    expect(scrollEdges({ scrollTop: 600, scrollHeight: 1000, clientHeight: 400 })).toEqual({ top: true, bottom: false });
    expect(scrollEdges({ scrollTop: 0, scrollHeight: 300, clientHeight: 400 })).toEqual({ top: false, bottom: false });
  });
});

test("ask-done removes the card and lowers the home count once", () => {
  let s = reduce(loaded({ app: { session: null, pending: [ask], feed: [] } }), { type: "list", rows: [{ ...summary, pending: 1 }] });
  s = reduce(s, { type: "ask-done", slug: "demo", ask_id: "a1" });
  expect(s.montajes.demo.pending).toEqual([]);
  expect(s.list?.[0].pending).toBe(0);
  s = reduce(s, { type: "ask-done", slug: "demo", ask_id: "a1" });
  expect(s.list?.[0].pending).toBe(0);
});

test("quit closes the app for good, whatever is on screen", () => {
  const s = reduce(loaded(), { type: "quit" });
  expect(s.quit).toBe(true);
  expect(s.montajes.demo).toEqual(loaded().montajes.demo);
  expect(reduce(initialState, { type: "quit" }).quit).toBe(true);
});

test("only Salir closes the window: a quit from a restart leaves it open, saying so", () => {
  expect(reduce(loaded(), { type: "quit", close: true }).closing).toBe(true);
  expect(reduce(loaded(), { type: "quit" }).closing).toBeFalsy();
  // Salir here, then the server's own quit (without close) arrives: still closing
  expect(reduce(reduce(loaded(), { type: "quit", close: true }), { type: "quit" }).closing).toBe(true);
});

test("a refused token marks the tab stale until a stream opens again", () => {
  let s = reduce(loaded(), { type: "stale", stale: true });
  expect(s.stale).toBe(true);
  expect(reduce(s, { type: "stale", stale: true })).toBe(s); // repeats change nothing
  s = reduce(s, { type: "stale", stale: false });
  expect(s.stale).toBe(false);
  expect(s.montajes.demo).toEqual(loaded().montajes.demo);
});

describe("clawdSays", () => {
  const at = (id: string, kind: FeedItem["kind"], text: string, time: string): FeedItem => ({ id, kind, text, at: time });
  const view = (feedItems: FeedItem[], session: Detail["session"] = { state: "ready", busy: false }) =>
    loaded({ app: { session: null, pending: [], feed: feedItems }, session }).montajes.demo;
  const items = [
    at("f1", "status", "Miro las fotos", "2026-12-07T10:00:00Z"),
    at("f2", "reply", "Hola", "2026-12-07T10:01:00Z"),
    at("f3", "status", "Elijo canción", "2026-12-07T10:02:00Z"),
  ];

  test("the newest status is news until its id is the seen one, and the one before shows dimmed", () => {
    expect(clawdSays(view(items), null)).toEqual({
      id: "f3",
      text: "Elijo canción",
      at: "2026-12-07T10:02:00Z",
      previous: { text: "Miro las fotos", at: "2026-12-07T10:00:00Z" },
      state: "news",
      retry: false,
    });
    expect(clawdSays(view(items), "f1").state).toBe("news");
    expect(clawdSays(view(items), "f3").state).toBe("seen");
  });

  test("a single status has no previous; no status says Claude is ready, seen", () => {
    expect(clawdSays(view(items.slice(0, 1)), null).previous).toBeUndefined();
    expect(clawdSays(view([items[1]]), null)).toEqual({ text: "Claude está listo", state: "seen", retry: false });
  });

  test("starting and off or dead sessions say so, whatever was seen", () => {
    expect(clawdSays(view(items, { state: "starting", busy: false }), null)).toEqual({ text: "Arrancando Claude…", state: "starting", retry: false });
    expect(clawdSays(view(items, { state: "off", busy: false }), null)).toEqual({ text: "Claude no está en marcha", state: "off", retry: true });
    expect(clawdSays(view(items, { state: "dead", busy: false, error: "x" }), "f3")).toEqual({ text: "Claude no está en marcha", state: "off", retry: true });
  });
});

describe("seen id per montaje", () => {
  const fake = () => {
    const data = new Map<string, string>();
    return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  };
  test("is stored under tm-seen:<slug> and read back", () => {
    const st = fake();
    expect(readSeen("demo", st)).toBeNull();
    writeSeen("demo", "f3", st);
    expect(st.data.get("tm-seen:demo")).toBe("f3");
    expect(readSeen("demo", st)).toBe("f3");
    expect(readSeen("otro", st)).toBeNull();
  });
  test("a blocked storage never throws", () => {
    const blocked = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(readSeen("demo", blocked)).toBeNull();
    expect(() => writeSeen("demo", "f3", blocked)).not.toThrow();
  });
});

test("ago says seconds, minutes, then the clock time", () => {
  const now = Date.parse("2026-12-07T10:10:00Z");
  expect(ago("2026-12-07T10:09:40Z", now)).toBe("hace 20 s");
  expect(ago("2026-12-07T10:05:00Z", now)).toBe("hace 5 min");
  expect(ago("2026-12-07T08:00:00Z", now)).toMatch(/^\d{2}:\d{2}$/);
  expect(ago("nonsense", now)).toBe("");
});

describe("clawdPlan", () => {
  test("while Claude thinks, Clawd looks up (blinking now and then); still, when motion is reduced", () => {
    expect(clawdPlan("think", "idle", false)).toEqual({ loop: THINK });
    expect(THINK[0].pose).toBe("think");
    expect(THINK.some((s) => s.pose === "blink")).toBe(true);
    expect(clawdPlan("think", "idle", true)).toEqual({});
    // his eyes are the upper pixels of their columns
    expect(POSES.think).toContain('<rect x="5" y="0" width="1" height="2" class="k"/>');
    expect(POSES.think).not.toContain('<rect x="5" y="2" width="1" height="2" class="k"/>');
  });

  test("starting searches in a loop, left/right with default between", () => {
    expect(clawdPlan("starting", undefined, false)).toEqual({ loop: SEARCH });
    expect(SEARCH.map((s) => [s.pose, s.ms])).toEqual([["left", 700], ["default", 300], ["right", 700], ["default", 300]]);
  });
  test("greets once on starting to ready, news or not", () => {
    expect(clawdPlan("idle", "starting", false)).toEqual({ greet: GREET });
    expect(clawdPlan("news", "starting", false)).toEqual({ greet: GREET });
    expect(GREET.map((s) => s.pose)).toEqual(["up", "default", "one-up", "default"]);
  });
  test("no greeting without a start, none for sleep or reduced motion", () => {
    expect(clawdPlan("idle", undefined, false)).toEqual({});
    expect(clawdPlan("idle", "news", false)).toEqual({});
    expect(clawdPlan("sleep", "starting", false)).toEqual({});
    expect(clawdPlan("starting", undefined, true)).toEqual({});
    expect(clawdPlan("idle", "starting", true)).toEqual({});
  });
});

describe("Inicio by collection", () => {
  const data = {
    collections: [
      {
        id: "marruecos",
        title: "Marruecos",
        legacy: false,
        folder: "/h/colecciones/marruecos",
        cover: "/c.jpg",
        bytes: 9_200_000_000,
        montajes: [
          { slug: "otro", draft: true, text: "Solo los niños", at: "x", step: "nuevo", pending: 0, in: "marruecos" },
          { ...summary, slug: "marruecos", pending: 1, bytes: 300, repaso: "2026-12-08" },
        ],
      },
    ],
    drafts: [{ slug: "roma", draft: true, text: "Roma", at: "x", step: "nuevo", pending: 0 }],
  } as never;

  test("the list keeps every montaje as a row and each collection as which montajes it has", () => {
    const s = reduce(initialState, { type: "collections-list", data });
    expect(s.list?.map((r) => r.slug)).toEqual(["roma", "otro", "marruecos"]);
    expect(s.collections).toEqual([
      { id: "marruecos", title: "Marruecos", legacy: false, folder: "/h/colecciones/marruecos", cover: "/c.jpg", bytes: 9_200_000_000, slugs: ["otro", "marruecos"] },
    ]);
  });

  test("a summary event keeps the row's size and repaso", () => {
    const s = reduce(reduce(initialState, { type: "collections-list", data }), { type: "summary", slug: "marruecos", summary: { ...summary, slug: "marruecos", step: "done" } });
    expect(s.list?.find((r) => r.slug === "marruecos")).toMatchObject({ step: "done", bytes: 300, repaso: "2026-12-08", pending: 1 });
  });

  test("what changes the sessions or the collections is counted, so Inicio reads them again", () => {
    let s = reduce(initialState, { type: "collections-list", data });
    const before = { ...s.ticks };
    s = reduce(s, { type: "state", slug: "nadie", session: { state: "ready", busy: true } });
    s = reduce(s, { type: "feed", slug: "nadie", item: feed("f1", "status") });
    expect(s.ticks.sessions).toBe(before.sessions + 2);
    s = reduce(s, { type: "collections" });
    expect(s.ticks.collections).toBe(before.collections + 1);
    s = reduce(s, { type: "sessions", rows: [] });
    expect(s.sessions).toEqual([]);
  });

  test("what tm free removed reaches the montaje, from the GET or its event", () => {
    expect(loaded({ app: { session: null, pending: [], feed: [], freed: 7 } }).montajes.demo.freed).toBe(7);
    expect(reduce(loaded(), { type: "freed", slug: "demo", bytes: 9 }).montajes.demo.freed).toBe(9);
  });
});
