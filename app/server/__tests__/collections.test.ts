// Collections on Inicio, deleting, «Otro montaje», the overlap question, tm free after Material, Claude's sessions
// and the repaso. Same harness as http.test.ts: a fake `uv run tm` and fake sessions; nothing runs for real.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createApp } from "../http.ts";
import { Hub, type ScreenSnapshot, type SessionControl, type SessionInfo } from "../hub.ts";
import type { Run } from "../mac.ts";
import { readState, updateState } from "../state.ts";

const TOKEN = "s3cret-token";
const COOKIE = { cookie: `tm_token=${TOKEN}` };
const BRIDGE = { "x-tm-token": TOKEN };
const FAKE_TM = join(import.meta.dirname, "fixtures", "fake-tm.mjs");

class FakeSessions implements SessionControl {
  calls: string[] = [];
  stopping = false;
  states = new Map<string, SessionInfo["state"]>();
  busy = new Set<string>();
  open(slug: string) {
    this.calls.push(`open ${slug}`);
  }
  interrupt(slug: string) {
    this.calls.push(`interrupt ${slug}`);
  }
  async stop(slug: string) {
    this.calls.push(`stop ${slug}`);
    this.states.set(slug, "off");
  }
  async stopAll() {
    this.stopping = true;
  }
  info(slug: string): SessionInfo {
    return { state: this.states.get(slug) ?? "off", busy: this.busy.has(slug) };
  }
  screen(): ScreenSnapshot | null {
    return null;
  }
}

let home: string;
let fakeDir: string;
let sessions: FakeSessions;
let server: http.Server;
let hub: Hub;
let url: string;
let macCalls: string[][];
/** What `ps` answers: the processes running now, one command line each. */
let psOut: string;
const realPath = process.env.PATH;
const fakeRun: Run = async (cmd, args) => {
  macCalls.push([cmd, ...args]);
  return cmd === "ps" ? psOut : "";
};

const fakeTm = (replies: Record<string, unknown>) => writeFileSync(join(fakeDir, "responses.json"), JSON.stringify(replies));
const tmCalls = () => {
  const file = join(fakeDir, "calls");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
};
/** A montaje folder with its project.json, in a collection (`in`) or in the old layout. */
const montaje = (slug: string, where: { in?: string; legacy?: boolean }, project: unknown = {}) => {
  const dir = where.legacy ? join(home, "proyectos", slug) : join(home, "colecciones", where.in!, "montajes", slug);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "project.json"), JSON.stringify(project));
  if (where.in) writeFileSync(join(home, "colecciones", where.in, "coleccion.json"), JSON.stringify({ id: where.in, title: where.in }));
  return dir;
};

beforeEach(async () => {
  fakeDir = mkdtempSync(join(tmpdir(), "tm-fake-"));
  writeFileSync(join(fakeDir, "uv"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_TM}" "$@"\n`, { mode: 0o755 });
  fakeTm({});
  process.env.FAKE_TM = fakeDir;
  process.env.PATH = `${fakeDir}:${realPath}`;
  home = join(mkdtempSync(join(tmpdir(), "tm-col-")), "home");
  process.env.TM_HOME = home;
  sessions = new FakeSessions();
  macCalls = [];
  psOut = "";
  ({ server, hub } = createApp({ token: TOKEN, sessions, hub: new Hub({ pingMs: 50 }), run: fakeRun }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  process.env.PATH = realPath;
  if (!server.listening) return;
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = COOKIE) =>
  fetch(url + path, { method, headers: { ...headers, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const post = (path: string, body: unknown = {}, headers?: Record<string, string>) => send("POST", path, body, headers);
const getJson = async (path: string) => {
  const res = await fetch(url + path, { headers: COOKIE });
  return { status: res.status, body: (await res.json()) as any };
};

/** The web events until (and with) the first that matches. */
async function events() {
  const ctrl = new AbortController();
  const res = await fetch(`${url}/api/events`, { headers: COOKIE, signal: ctrl.signal });
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const seen: any[] = [];
  const until = async (match: (e: any) => boolean) => {
    for (;;) {
      const hit = seen.find(match);
      if (hit) return hit;
      const { value, done } = await reader.read();
      if (done) throw new Error("stream ended");
      buf += dec.decode(value, { stream: true });
      let i = buf.indexOf("\n\n");
      while (i >= 0) {
        const line = buf.slice(0, i).split("\n").find((l) => l.startsWith("data:"));
        if (line) seen.push(JSON.parse(line.slice(5)));
        buf = buf.slice(i + 2);
        i = buf.indexOf("\n\n");
      }
    }
  };
  return { seen, until, close: () => ctrl.abort() };
}

const queued = (slug: string) =>
  (((hub as any).queues.get(slug) ?? []) as string[]).map((f) => JSON.parse(f.split("\ndata: ")[1]) as { content: string; meta: Record<string, string> });

const listing = (folder = (id: string) => join(home, "colecciones", id)) => [
  {
    id: "marruecos",
    title: "Marruecos",
    created: "2026-12-01",
    legacy: false,
    folder: folder("marruecos"),
    cover: "/c.jpg",
    bytes: 9_200_000_000,
    updated: "2026-12-08",
    montajes: [
      { slug: "marruecos", step: "done", kind: "trailer", target_seconds: 60, folder: "/m1", bytes: 300_000_000 },
      { slug: "marruecos-resumen", step: "guion", kind: "summary", target_seconds: 180, folder: "/m2", bytes: 200_000_000 },
    ],
  },
  { id: "sant-pau", title: "Sant Pau", created: null, legacy: true, folder: join(home, "proyectos", "sant-pau"), cover: null, bytes: 7_500_000_000, updated: null, montajes: [{ slug: "sant-pau", step: "done", folder: "/p", bytes: 7_500_000_000 }] },
];

// ---- Inicio by collection ----

test("the list is tm's collections, each montaje with what the app knows of it, and the drafts apart", async () => {
  montaje("marruecos", { in: "marruecos" });
  montaje("marruecos-resumen", { in: "marruecos" });
  montaje("sant-pau", { legacy: true });
  updateState("marruecos", (s) => {
    s.pending = [{ id: "a1", step: "guion", question: "?", options: [], at: "x" }];
    s.repaso = "2026-12-08T10:00:00Z";
  });
  updateState("marruecos-resumen", (s) => {
    s.draft = { text: "Marruecos en 3 minutos", at: "x" };
    s.started = "2026-12-08T09:00:00Z";
  });
  // a draft for this collection («Otro montaje») and one of its own
  updateState("otro", (s) => void (s.draft = { text: "Solo los niños", at: "2026-12-08T11:00:00Z", in: "marruecos" }));
  updateState("roma", (s) => void (s.draft = { text: "Roma", at: "2026-12-08T12:00:00Z" }));
  fakeTm({ "collections --json": { out: listing() } });

  const { status, body } = await getJson("/api/collections");
  expect(status).toBe(200);
  expect(body.drafts).toEqual([{ slug: "roma", draft: true, text: "Roma", step: "nuevo", pending: 0, at: "2026-12-08T12:00:00Z" }]);
  const [mar, sant] = body.collections;
  expect(mar).toMatchObject({ id: "marruecos", title: "Marruecos", legacy: false, bytes: 9_200_000_000, cover: "/c.jpg" });
  expect(mar.montajes.map((m: any) => m.slug)).toEqual(["otro", "marruecos", "marruecos-resumen"]);
  expect(mar.montajes[0]).toMatchObject({ draft: true, text: "Solo los niños", in: "marruecos", step: "nuevo" });
  expect(mar.montajes[1]).toMatchObject({ pending: 1, repaso: "2026-12-08T10:00:00Z", bytes: 300_000_000 });
  expect(mar.montajes[2]).toMatchObject({ pending: 0, title: "Marruecos en 3 minutos", started: "2026-12-08T09:00:00Z" });
  expect(sant).toMatchObject({ id: "sant-pau", legacy: true, montajes: [{ slug: "sant-pau", pending: 0 }] });
});

test("the folder button opens the collection's own folder, as tm gives it; an unknown one is a 404", async () => {
  fakeTm({ "collections --json": { out: listing() } });
  expect((await post("/api/collections/marruecos/finder")).status).toBe(204);
  expect((await post("/api/collections/sant-pau/finder")).status).toBe(204);
  expect(macCalls).toEqual([
    ["open", join(home, "colecciones", "marruecos")],
    ["open", join(home, "proyectos", "sant-pau")],
  ]);
  expect((await post("/api/collections/nope/finder")).status).toBe(404);
  // never a folder outside the home, whatever tm said
  fakeTm({ "collections --json": { out: listing(() => "/etc") } });
  expect((await post("/api/collections/marruecos/finder")).status).toBe(404);
  expect(macCalls).toHaveLength(2);
  expect((await post("/api/collections/marruecos/finder", {}, {})).status).toBe(403);
});

// ---- «Otro montaje» ----

test("«Otro montaje» makes a draft in the collection, and Claude hears to create it there with tm new --in", async () => {
  montaje("marruecos", { in: "marruecos" });
  writeFileSync(join(home, "colecciones", "marruecos", "coleccion.json"), JSON.stringify({ id: "marruecos", title: "Marruecos" }));
  const web = await events();
  const res = await post("/api/collections/marruecos/montajes", { text: "Un resumen solo con los niños" });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ slug: "un-resumen-solo-con-los-ninos" });
  const slug = "un-resumen-solo-con-los-ninos";
  expect(readState(slug).draft).toMatchObject({ text: "Un resumen solo con los niños", in: "marruecos" });
  expect(sessions.calls).toEqual([`open ${slug}`]);
  const start = `Albert quiere otro montaje de la colección «Marruecos»: «Un resumen solo con los niños». El material ya está en la colección: no lo busques. Crea el proyecto con \`tm new ${slug} --in marruecos\` y \`--title\` (con \`--kind\` y \`--seconds\` si lo dice): un nombre corto de 2 a 4 palabras, sacado de lo que pide y de lo que encuentres y distinto del de sus otros montajes (por ejemplo «Marruecos con amigos» o «Cumple de Laia»). Cuando lo tengas, \`ready\` en el paso \`nuevo\`.`;
  expect(queued(slug)).toEqual([{ content: start, meta: { kind: "start", step: "nuevo" } }]);
  await web.until((e) => e.type === "collections");
  web.close();

  // a relaunch rebuilds the same message, never the «busca el material» one
  hub.dropQueued(slug, {});
  expect((await post(`/api/montajes/${slug}/open`)).status).toBe(204);
  expect(queued(slug).map((f) => f.content)).toEqual([start]);
});

test("«Otro montaje»'s draft is born in its collection, so the page hears when Claude makes the project there", async () => {
  // its folder somewhere else would be moved in by `tm new --in`, and the watch on it would go deaf: the page stayed
  // on «Estoy buscando en Fotos», with no «Empezar»
  montaje("marruecos", { in: "marruecos" });
  writeFileSync(join(home, "colecciones", "marruecos", "coleccion.json"), JSON.stringify({ id: "marruecos", title: "Marruecos" }));
  const slug = "un-trailer-de-30-segundos";
  const res = await post("/api/collections/marruecos/montajes", { text: "Un tráiler de 30 segundos" });
  expect(await res.json()).toEqual({ slug });
  const dir = join(home, "colecciones", "marruecos", "montajes", slug);
  expect(existsSync(join(dir, "app.json"))).toBe(true);
  expect(existsSync(join(home, "colecciones", slug))).toBe(false);

  // Claude's `tm new … --in marruecos`: the project in that folder; the page hears its summary
  fakeTm({ [`status ${slug} --json`]: { out: { slug, step: "material", photos: 1386, videos: 241 } } });
  const web = await events();
  writeFileSync(join(dir, "project.json"), "{}");
  const heard = await web.until((e) => e.type === "summary" && e.slug === slug);
  expect(heard.summary).toMatchObject({ photos: 1386, videos: 241 });
  web.close();
});

test("«Otro montaje» needs a real collection: an old montaje or an unknown id is refused, and nothing is made", async () => {
  montaje("sant-pau", { legacy: true });
  const old = await post("/api/collections/sant-pau/montajes", { text: "Otro" });
  expect(old.status).toBe(409);
  expect(((await old.json()) as any).error).toBe("Este montaje es de antes de las colecciones: no puede tener otro montaje del mismo material.");
  expect((await post("/api/collections/nope/montajes", { text: "Otro" })).status).toBe(404);
  expect((await post("/api/collections/sant-pau/montajes", { text: "  " })).status).toBe(400);
  expect(existsSync(join(home, "colecciones", "otro"))).toBe(false);
  expect(sessions.calls).toEqual([]);
});

// ---- Deleting ----

test("deleting a montaje stops its Claude first, then tm delete; every page drops it and reads the list again", async () => {
  montaje("marruecos", { in: "marruecos" });
  montaje("marruecos-resumen", { in: "marruecos" });
  sessions.states.set("marruecos", "ready");
  hub.toSession("marruecos", "algo", { kind: "message" });
  let order: string[] = [];
  sessions.stop = async (slug) => {
    order.push(`stop ${slug}`);
    expect(tmCalls()).toEqual([]);
  };
  fakeTm({ "delete marruecos --json": { out: { deleted: ["/m"] } } });
  const web = await events();
  expect((await post("/api/montajes/marruecos/delete")).status).toBe(204);
  expect(order).toEqual(["stop marruecos"]);
  expect(tmCalls()).toEqual(["delete marruecos --json"]);
  expect(queued("marruecos")).toEqual([]);
  await web.until((e) => e.type === "removed" && e.slug === "marruecos");
  await web.until((e) => e.type === "collections");
  web.close();
  order = [];
});

test("a refused delete is the user's to read: 409 with tm's sentence, and nothing is dropped", async () => {
  montaje("marruecos", { in: "marruecos" });
  montaje("marruecos-resumen", { in: "marruecos" });
  fakeTm({ "delete marruecos --json": { err: "Se está renderizando «marruecos»: espera a que termine.", code: 2 } });
  const res = await post("/api/montajes/marruecos/delete");
  expect(res.status).toBe(409);
  expect(((await res.json()) as any).error).toBe("Se está renderizando «marruecos»: espera a que termine.");
  expect((await post("/api/montajes/nope/delete")).status).toBe(404);
  expect((await post("/api/montajes/marruecos/delete", {}, {})).status).toBe(403);
});

test("deleting a collection stops every montaje in it and its «Otro montaje» drafts, runs tm delete-collection and drops the drafts; an old one, tm delete", async () => {
  montaje("marruecos", { in: "marruecos" });
  montaje("marruecos-resumen", { in: "marruecos" });
  // an «Otro montaje» draft from before lives in its own folder (`tm new --in` would have moved it in)
  updateState("otro", (s) => void (s.draft = { text: "Solo los niños", at: "x", in: "marruecos" }));
  updateState("roma", (s) => void (s.draft = { text: "Roma", at: "x" })); // not this collection's
  expect(existsSync(join(home, "colecciones", "otro", "montajes", "otro", "app.json"))).toBe(true);
  montaje("sant-pau", { legacy: true });
  fakeTm({
    "collections --json": { out: listing() },
    "delete-collection marruecos --json": { out: { deleted: ["/c"] } },
    "delete sant-pau --json": { out: { deleted: ["/p"] } },
  });
  const web = await events();
  expect((await send("DELETE", "/api/collections/marruecos")).status).toBe(204);
  expect(sessions.calls.sort()).toEqual(["stop marruecos", "stop marruecos-resumen", "stop otro"]);
  for (const slug of ["marruecos", "marruecos-resumen", "otro"]) await web.until((e) => e.type === "removed" && e.slug === slug);
  expect(existsSync(join(home, "colecciones", "otro"))).toBe(false);
  expect(readState("roma").draft).toMatchObject({ text: "Roma" });
  expect((await send("DELETE", "/api/collections/sant-pau")).status).toBe(204);
  expect(tmCalls()).toEqual(["collections --json", "delete-collection marruecos --json", "collections --json", "delete sant-pau --json"]);
  await web.until((e) => e.type === "removed" && e.slug === "sant-pau");
  web.close();
  expect((await send("DELETE", "/api/collections/nope")).status).toBe(404);
});

test("deleting the only real montaje of a collection deletes the collection: its «Otro montaje» in progress goes too", async () => {
  montaje("marruecos", { in: "marruecos" });
  updateState("otro", (s) => void (s.draft = { text: "Solo los niños", at: "x", in: "marruecos" }));
  sessions.states.set("otro", "ready");
  fakeTm({ "delete-collection marruecos --json": { out: { deleted: ["/c"] } } });
  const web = await events();
  expect((await post("/api/montajes/marruecos/delete")).status).toBe(204);
  expect(tmCalls()).toEqual(["delete-collection marruecos --json"]);
  expect(sessions.calls.sort()).toEqual(["stop marruecos", "stop otro"]);
  for (const slug of ["marruecos", "otro"]) await web.until((e) => e.type === "removed" && e.slug === slug);
  web.close();
  expect(existsSync(join(home, "colecciones", "otro"))).toBe(false);
});

test("a montaje with a sibling is deleted alone, and the collection's drafts stay", async () => {
  montaje("marruecos", { in: "marruecos" });
  montaje("marruecos-resumen", { in: "marruecos" });
  updateState("otro", (s) => void (s.draft = { text: "Solo los niños", at: "x", in: "marruecos" }));
  fakeTm({ "delete marruecos --json": { out: { deleted: ["/m"] } } });
  expect((await post("/api/montajes/marruecos/delete")).status).toBe(204);
  expect(tmCalls()).toEqual(["delete marruecos --json"]);
  expect(sessions.calls).toEqual(["stop marruecos"]);
  expect(readState("otro").draft).toMatchObject({ in: "marruecos" });
});

test("a render running refuses the delete before anything stops: Claude keeps working and the folder stays followed", async () => {
  const dir = montaje("marruecos", { in: "marruecos" });
  montaje("marruecos-resumen", { in: "marruecos" });
  sessions.states.set("marruecos", "ready");
  writeFileSync(join(dir, "render-draft.json"), JSON.stringify({ state: "running", pid: process.pid }));
  fakeTm({ "collections --json": { out: listing() } });
  for (const res of [await post("/api/montajes/marruecos/delete"), await send("DELETE", "/api/collections/marruecos")]) {
    expect(res.status).toBe(409);
    expect(((await res.json()) as any).error).toBe("Se está renderizando «marruecos»: espera a que termine el render.");
  }
  expect(sessions.calls).toEqual([]);
  expect(tmCalls()).toEqual(["collections --json"]);
  // a render whose process is gone holds nothing
  writeFileSync(join(dir, "render-draft.json"), JSON.stringify({ state: "running", pid: 2 ** 30 }));
  fakeTm({ "delete marruecos --json": { out: { deleted: ["/m"] } } });
  expect((await post("/api/montajes/marruecos/delete")).status).toBe(204);
});

test("when tm refuses after the stop, the sessions that were awake are woken again", async () => {
  montaje("marruecos", { in: "marruecos" });
  montaje("marruecos-resumen", { in: "marruecos" });
  sessions.states.set("marruecos", "ready");
  fakeTm({ "delete marruecos --json": { err: "Algo no se puede borrar.", code: 2 } });
  expect((await post("/api/montajes/marruecos/delete")).status).toBe(409);
  expect(sessions.calls).toEqual(["stop marruecos", "open marruecos"]);
});

// ---- tm free after Material ----

/** `tm pantry --ok` as it saves. */
const pantryOk = (extra: Record<string, unknown> = {}) => ({
  "pantry a --ok --json": {
    out: { count: 14, sure: 3, fit: 12, ok: true, days: [], total: 20, kind: "trailer", target_s: 60, verdict: "fits" },
    write: [join(home, "colecciones", "a", "montajes", "a", "project.json"), JSON.stringify({ assets: [{ uuid: "U1", pantry: true }], pantry_ok: true, must_haves: [], step: "listen" })],
  },
  ...extra,
});

test("approving the material frees the videos that won't go in before Claude hears of it, and says how much", async () => {
  montaje("a", { in: "a" });
  fakeTm(pantryOk({ "free a --json": { out: { files: ["/x.mov"], bytes: 7_600_000_000, dry_run: false } }, "status a --json": { out: { slug: "a", step: "listen" } } }));
  const web = await events();
  expect((await post("/api/montajes/a/pantry/ok")).status).toBe(200);
  expect(tmCalls()).toEqual(["pantry a --ok --json", "free a --json"]);
  expect(readState("a").freed).toBe(7_600_000_000);
  expect((await web.until((e) => e.type === "freed")).bytes).toBe(7_600_000_000);
  expect(queued("a").map((f) => f.meta.kind)).toEqual(["pantry-ok"]);
  web.close();
  const detail = await getJson("/api/montajes/a");
  expect(detail.body.app.freed).toBe(7_600_000_000);
});

test("a refused or failed free changes nothing for the user: the approval stands and nothing is said", async () => {
  montaje("a", { in: "a" });
  fakeTm(pantryOk({ "free a --json": { err: "Se está renderizando.", code: 2 } }));
  expect((await post("/api/montajes/a/pantry/ok")).status).toBe(200);
  expect(readState("a").freed).toBeUndefined();
  montaje("a", { in: "a" }); // not approved yet again
  fakeTm(pantryOk({ "free a --json": { out: { files: [], bytes: 0, dry_run: false } } }));
  expect((await post("/api/montajes/a/pantry/ok")).status).toBe(200);
  expect(readState("a").freed).toBeUndefined();
  montaje("a", { in: "a" });
  fakeTm(pantryOk()); // no reply: tm fails
  expect((await post("/api/montajes/a/pantry/ok")).status).toBe(200);
  expect(queued("a").map((f) => f.meta.kind)).toEqual(["pantry-ok", "pantry-ok", "pantry-ok"]); // one per approval, as always
  expect(readState("a").freed).toBeUndefined();
});

// ---- The overlap question ----

test("a montaje the user started from the app asks tm overlap once its project is there; never an «Otro montaje» one", async () => {
  montaje("dia", { in: "dia" });
  updateState("dia", (s) => void (s.draft = { text: "El día del parque", at: "x" }));
  const best = { id: "parque", title: "Parque", share: 0.8, montajes: ["parque"] };
  fakeTm({ "overlap dia --json": { out: [best] }, "overlap otro --json": { out: [best] } });
  expect((await getJson("/api/montajes/dia/overlap")).body).toEqual({ collections: [best] });
  montaje("otro", { in: "parque" });
  updateState("otro", (s) => void (s.draft = { text: "Otro", at: "x", in: "parque" }));
  expect((await getJson("/api/montajes/otro/overlap")).body).toEqual({ collections: [] });
  // an old montaje (tm refuses) or one tm can't answer: no question
  montaje("viejo", { legacy: true });
  updateState("viejo", (s) => void (s.draft = { text: "Viejo", at: "x" }));
  fakeTm({ "overlap viejo --json": { err: "es de antes de las colecciones", code: 2 } });
  expect((await getJson("/api/montajes/viejo/overlap")).body).toEqual({ collections: [] });
  expect(tmCalls()).toEqual(["overlap dia --json", "overlap viejo --json"]);
});

test("«Sí, júntalos» runs tm join and follows the folder where it went; either answer is kept and not asked again", async () => {
  montaje("dia", { in: "dia" });
  updateState("dia", (s) => void (s.draft = { text: "El día del parque", at: "x" }));
  fakeTm({ "join dia parque": { out: join(home, "colecciones", "parque", "montajes", "dia") } });
  const web = await events();
  const res = await post("/api/montajes/dia/overlap", { join: "parque" });
  expect(res.status).toBe(204);
  expect(tmCalls()).toEqual(["join dia parque"]);
  await web.until((e) => e.type === "collections");
  web.close();
  expect(readState("dia").overlap).toMatchObject({ answer: "joined", id: "parque" });
  expect((await getJson("/api/montajes/dia/overlap")).body).toEqual({ collections: [] });
  expect(tmCalls()).toEqual(["join dia parque"]);

  montaje("otro", { in: "otro" });
  updateState("otro", (s) => void (s.draft = { text: "Otro", at: "x" }));
  expect((await post("/api/montajes/otro/overlap", { join: null, id: "parque" })).status).toBe(204);
  expect(readState("otro").overlap).toMatchObject({ answer: "apart", id: "parque" });
  expect(tmCalls()).toEqual(["join dia parque"]);
});

test("a refused join is the user's to read and the question stays", async () => {
  montaje("dia", { in: "dia" });
  updateState("dia", (s) => void (s.draft = { text: "Día", at: "x" }));
  fakeTm({ "join dia parque": { err: "Se está renderizando.", code: 2 } });
  const res = await post("/api/montajes/dia/overlap", { join: "parque" });
  expect(res.status).toBe(409);
  expect(readState("dia").overlap).toBeUndefined();
  expect((await post("/api/montajes/dia/overlap", { join: "../x" })).status).toBe(400);
});

test("«Sí, júntalos» waits while Claude works on that montaje or a tm command for it runs: 409, and the question says why", async () => {
  montaje("dia", { in: "dia" });
  updateState("dia", (s) => void (s.draft = { text: "Día", at: "x" }));
  const best = { id: "parque", title: "Parque", share: 0.8, montajes: ["parque"] };
  fakeTm({ "overlap dia --json": { out: [best] }, "join dia parque": { out: "/x" } });
  const WAIT = "Claude aún está trayendo el material: júntalos cuando termine.";
  sessions.states.set("dia", "ready");
  sessions.busy.add("dia");
  expect((await getJson("/api/montajes/dia/overlap")).body).toEqual({ collections: [best], wait: WAIT });
  const busy = await post("/api/montajes/dia/overlap", { join: "parque" });
  expect(busy.status).toBe(409);
  expect(((await busy.json()) as any).error).toBe(WAIT);
  // Claude idle, but his `tm fetch-videos` still running in the background (another montaje's doesn't count)
  sessions.busy.delete("dia");
  psOut = "/usr/bin/python3 /x/.venv/bin/tm fetch-videos dia --all\n/usr/bin/python3 /x/.venv/bin/tm story diario\n";
  expect((await getJson("/api/montajes/dia/overlap")).body).toEqual({ collections: [best], wait: WAIT });
  expect((await post("/api/montajes/dia/overlap", { join: "parque" })).status).toBe(409);
  expect(tmCalls()).toEqual(["overlap dia --json", "overlap dia --json"]);
  expect(readState("dia").overlap).toBeUndefined();
  // nothing of his running: it joins
  psOut = "/usr/bin/python3 /x/.venv/bin/tm story diario\n";
  expect((await getJson("/api/montajes/dia/overlap")).body).toEqual({ collections: [best] });
  expect((await post("/api/montajes/dia/overlap", { join: "parque" })).status).toBe(204);
  expect(tmCalls()).toContain("join dia parque");
});

// ---- Claude's sessions on Inicio ----

test("every session that exists, awake or asleep: working, waiting for the user, idle, and its last status", async () => {
  for (const slug of ["work", "wait", "idle", "sleep", "never"]) montaje(slug, { in: slug });
  for (const slug of ["work", "wait", "idle", "sleep"]) updateState(slug, (s) => void (s.session = `id-${slug}`));
  sessions.states.set("work", "ready");
  sessions.busy.add("work");
  sessions.states.set("wait", "ready");
  sessions.states.set("idle", "ready");
  const at = "2026-12-08T10:00:00Z";
  updateState("work", (s) => void s.feed.push({ id: "f1", kind: "status", text: "Describiendo los vídeos", at }));
  updateState("wait", (s) => void s.feed.push({ id: "f2", kind: "ready", text: "El guion", step: "guion", at }));
  updateState("idle", (s) => {
    s.feed.push({ id: "f3", kind: "ready", text: "El guion", step: "guion", at });
    s.feed.push({ id: "f4", kind: "albert", text: "Vale", at });
  });
  updateState("sleep", (s) => void (s.pending = [{ id: "a1", step: "music", question: "?", options: [], at }]));
  const { body } = await getJson("/api/sessions");
  const by = Object.fromEntries(body.map((s: any) => [s.slug, s]));
  expect(Object.keys(by).sort()).toEqual(["idle", "sleep", "wait", "work"]);
  expect(by.work).toMatchObject({ state: "ready", busy: true, pending: 0, ready: null, status: "Describiendo los vídeos" });
  expect(by.wait).toMatchObject({ state: "ready", busy: false, ready: { id: "f2", step: "guion" } });
  expect(by.idle).toMatchObject({ state: "ready", busy: false, ready: null });
  expect(by.sleep).toMatchObject({ state: "off", pending: 1 });
});

test("«Dormir» stops an idle awake session cleanly; a busy one, a sleeping one or a draft still looking is left alone", async () => {
  montaje("idle", { in: "idle" });
  montaje("work", { in: "work" });
  sessions.states.set("idle", "ready");
  sessions.states.set("work", "ready");
  sessions.busy.add("work");
  expect((await post("/api/montajes/idle/sleep")).status).toBe(204);
  expect(sessions.calls).toEqual(["stop idle"]);
  expect((await post("/api/montajes/work/sleep")).status).toBe(409);
  expect((await post("/api/montajes/idle/sleep")).status).toBe(409); // asleep already
  updateState("roma", (s) => void (s.draft = { text: "Roma", at: "x" }));
  sessions.states.set("roma", "ready");
  expect((await post("/api/montajes/roma/sleep")).status).toBe(409);
  expect(sessions.calls).toEqual(["stop idle"]);
});

// ---- Repaso ----

test("«Repasar primero» sends Claude a repaso message and remembers it was asked", async () => {
  montaje("marruecos", { in: "marruecos" });
  expect((await post("/api/montajes/marruecos/repaso")).status).toBe(204);
  expect(sessions.calls).toEqual(["open marruecos"]);
  const [msg] = queued("marruecos").filter((f) => f.meta.kind === "repaso");
  expect(msg.content).toContain("repasa lo aprendido");
  expect(readState("marruecos").repaso).toBeTruthy();
});

test("a repaso Claude did on his own (an ask or a done in the step repaso) is remembered too", async () => {
  montaje("marruecos", { in: "marruecos" });
  const tool = (name: string, args: Record<string, unknown>) =>
    send("POST", "/bridge/tool", { slug: "marruecos", name, args }, BRIDGE).then((r) => r.status);
  expect(await tool("status", { text: "Repasando" })).toBe(200);
  expect(readState("marruecos").repaso).toBeUndefined();
  expect(await tool("done", { step: "repaso" })).toBe(200);
  expect(readState("marruecos").repaso).toBeTruthy();
});
