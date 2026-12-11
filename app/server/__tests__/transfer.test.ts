// A montaje's name (rename, and which name wins), «Exportar» and «Importar un montaje». Same harness as
// collections.test.ts: a fake `uv run tm` and fake sessions; nothing runs for real.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createApp } from "../http.ts";
import { Hub, type ScreenSnapshot, type SessionControl, type SessionInfo } from "../hub.ts";
import type { Run } from "../mac.ts";
import { type Imported, importText, renamedText } from "../transfer.ts";
import { readState, updateState } from "../state.ts";

const TOKEN = "s3cret-token";
const COOKIE = { cookie: `tm_token=${TOKEN}` };
const FAKE_TM = join(import.meta.dirname, "fixtures", "fake-tm.mjs");

class FakeSessions implements SessionControl {
  calls: string[] = [];
  stopping = false;
  states = new Map<string, SessionInfo["state"]>();
  open(slug: string) {
    this.calls.push(`open ${slug}`);
  }
  interrupt(slug: string) {
    this.calls.push(`interrupt ${slug}`);
  }
  async stop(slug: string) {
    this.calls.push(`stop ${slug}`);
  }
  async stopAll() {
    this.stopping = true;
  }
  info(slug: string): SessionInfo {
    return { state: this.states.get(slug) ?? "off", busy: false };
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
const realPath = process.env.PATH;
const fakeRun: Run = async (cmd, args) => {
  macCalls.push([cmd, ...args]);
  return "";
};

const fakeTm = (replies: Record<string, unknown>) => writeFileSync(join(fakeDir, "responses.json"), JSON.stringify(replies));
const tmCalls = () => {
  const file = join(fakeDir, "calls");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
};
const montaje = (slug: string, project: unknown = {}) => {
  const dir = join(home, "colecciones", slug, "montajes", slug);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "project.json"), JSON.stringify(project));
  writeFileSync(join(home, "colecciones", slug, "coleccion.json"), JSON.stringify({ id: slug, title: slug }));
  return dir;
};
const queued = (slug: string) =>
  (((hub as any).queues.get(slug) ?? []) as string[]).map((f) => JSON.parse(f.split("\ndata: ")[1]) as { content: string; meta: Record<string, string> });

beforeEach(async () => {
  fakeDir = mkdtempSync(join(tmpdir(), "tm-fake-"));
  writeFileSync(join(fakeDir, "uv"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_TM}" "$@"\n`, { mode: 0o755 });
  fakeTm({});
  process.env.FAKE_TM = fakeDir;
  process.env.PATH = `${fakeDir}:${realPath}`;
  home = join(mkdtempSync(join(tmpdir(), "tm-tr-")), "home");
  process.env.TM_HOME = home;
  sessions = new FakeSessions();
  macCalls = [];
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

const post = (path: string, body: unknown = {}) =>
  fetch(url + path, { method: "POST", headers: { ...COOKIE, "content-type": "application/json" }, body: JSON.stringify(body) });
const upload = (name: string, bytes: Uint8Array) =>
  fetch(`${url}/api/import?name=${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { ...COOKIE, "content-type": "application/octet-stream" },
    body: new Blob([bytes as Uint8Array<ArrayBuffer>]),
  });
const getJson = async (path: string) => {
  const res = await fetch(url + path, { headers: COOKIE });
  return { status: res.status, body: (await res.json()) as any };
};

// ---- The name ----

test("a rename goes to tm title; Claude hears it in one line when he is next at it, without waking him", async () => {
  montaje("viaje-a-marruecos");
  fakeTm({
    "title viaje-a-marruecos --json -- Marruecos con amigos": { out: { slug: "viaje-a-marruecos", title: "Marruecos con amigos" } },
    "title viaje-a-marruecos --json -- Marruecos y amigos": { out: { slug: "viaje-a-marruecos", title: "Marruecos y amigos" } },
  });
  const res = await post("/api/montajes/viaje-a-marruecos/title", { title: "Marruecos con amigos" });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ title: "Marruecos con amigos" });
  expect(tmCalls()).toEqual(["title viaje-a-marruecos --json -- Marruecos con amigos"]);
  expect(queued("viaje-a-marruecos")).toEqual([{ content: "Albert ha llamado al montaje «Marruecos con amigos».", meta: { kind: "title" } }]);
  expect(sessions.calls).toEqual([]); // not woken for this
  // renamed again before Claude heard it: only the last name is said
  await post("/api/montajes/viaje-a-marruecos/title", { title: "Marruecos y amigos" });
  expect(queued("viaje-a-marruecos").map((f) => f.content)).toEqual([renamedText("Marruecos y amigos")]);
});

test("a name another montaje has is refused with tm's sentence, and Claude hears nothing", async () => {
  montaje("laia");
  fakeTm({ "title laia --json -- Marruecos": { err: "Ya tienes un montaje con ese nombre", code: 2 } });
  const res = await post("/api/montajes/laia/title", { title: "Marruecos" });
  expect(res.status).toBe(409);
  expect(((await res.json()) as any).error).toBe("Ya tienes un montaje con ese nombre");
  expect(queued("laia")).toEqual([]);
  expect((await post("/api/montajes/laia/title", { title: 3 })).status).toBe(400);
  expect((await post("/api/montajes/nope/title", { title: "x" })).status).toBe(404);
});

test("tm's name wins over the user's first words on Inicio and on the montaje; without one, their words stand in", async () => {
  montaje("viaje-a-marruecos");
  montaje("laia");
  updateState("viaje-a-marruecos", (s) => void (s.draft = { text: "viaje a Marruecos con amigos en septiembre", at: "x" }));
  updateState("laia", (s) => void (s.draft = { text: "el cumple de Laia", at: "x" }));
  const col = (slug: string, title: string | null) => ({
    id: slug, title: slug, created: null, legacy: false, folder: join(home, "colecciones", slug), cover: null, bytes: 1, updated: null,
    montajes: [{ slug, title, step: "board", folder: "/m", bytes: 1 }],
  });
  fakeTm({
    "collections --json": { out: [col("viaje-a-marruecos", "Marruecos con amigos"), col("laia", null)] },
    "list --json": { out: [{ slug: "viaje-a-marruecos", title: "Marruecos con amigos", step: "board" }, { slug: "laia", title: null, step: "board" }] },
    "status viaje-a-marruecos --json": { out: { slug: "viaje-a-marruecos", title: "Marruecos con amigos", step: "board" } },
  });
  const { body } = await getJson("/api/collections");
  expect(body.collections.map((c: any) => c.montajes[0].title)).toEqual(["Marruecos con amigos", "el cumple de Laia"]);
  const list = (await getJson("/api/montajes")).body;
  expect(list.map((m: any) => m.title)).toEqual(["Marruecos con amigos", "el cumple de Laia"]);
  expect((await getJson("/api/montajes/viaje-a-marruecos")).body.title).toBe("Marruecos con amigos");
});

// ---- Exportar ----

test("«Exportar» writes the .montaje through tm and shows it in the Finder", async () => {
  montaje("disney");
  const path = "/Users/x/Downloads/El viaje a Disney.montaje";
  fakeTm({ "export disney --json": { out: { path, bytes: 71291 } } });
  const res = await post("/api/montajes/disney/export");
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ path, name: "El viaje a Disney.montaje" });
  expect(macCalls).toEqual([["open", "-R", path]]);
  expect((await post("/api/montajes/nope/export")).status).toBe(404);
});

// ---- Importar ----

const imported = (over: Partial<Imported> = {}): Imported => ({
  slug: "marruecos",
  title: "Marruecos con amigos",
  collection: "marruecos",
  step: "board",
  total: 96,
  found: 95,
  missing_items: [{ uuid: "U1", filename: "IMG_8459.JPG", created: "2026-09-18T14:39:29.055+02:00" }],
  missing_songs: [{ id: "abc", title: "Coldplay – A Sky Full of Stars", url: "https://www.youtube.com/watch?v=abc", window: [94.86, 274.58], chosen: true, why: "sin red" }],
  started: "2026-09-20T10:00:00.000Z",
  from: { slug: "marruecos", title: "Marruecos con amigos", exported_at: "2026-12-08T10:00:00.000Z" },
  ...over,
});

test("an import sends the file to tm, marks it started, and its new Claude hears where it comes from and what is missing", async () => {
  const bytes = new Uint8Array([80, 75, 3, 4, 1, 2, 3]);
  const got = imported();
  montaje("marruecos"); // what tm import made
  fakeTm({ "import * --json": { out: got } });
  const res = await upload("Marruecos con amigos.montaje", bytes);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual(got);
  expect(tmCalls()[0]).toMatch(/^import .*\/Marruecos con amigos\.montaje --json$/);
  expect([...readFileSync(join(fakeDir, "received"))]).toEqual([...bytes]);
  const sent = tmCalls()[0].slice("import ".length, -" --json".length);
  expect(existsSync(sent)).toBe(false); // the temporary copy is gone
  expect(readState("marruecos").started).toBe("2026-09-20T10:00:00.000Z");
  expect(sessions.calls).toEqual(["open marruecos"]);
  expect(queued("marruecos")).toEqual([{ content: importText(got), meta: { kind: "import", step: "board" } }]);
});

test("what Claude hears first: imported from another Mac, the step, the missing items by name and date, the song to download", () => {
  expect(importText(imported())).toBe(
    "Este montaje se ha importado de otro Mac («Marruecos con amigos»): trae todo su estado, pero no el material descargado ni la conversación de antes. Está en el paso Storyboard. " +
      "Faltan 1 de 96 fotos y vídeos, que la fototeca de este Mac no tiene: IMG_8459.JPG (18/09/2026 14:39:29). Siguen en el montaje con su uuid de antes y sin miniatura: díselo a Albert y propón qué hacer con sus planos. " +
      "Falta por descargar la canción «Coldplay – A Sky Full of Stars» (la elegida): bájala con `tm music add marruecos https://www.youtube.com/watch?v=abc --window 94.86,274.58` cuando haya red. " +
      "Mira dónde está con `tm status marruecos` y sigue con Albert desde ese paso.",
  );
  expect(importText(imported({ found: 96, missing_items: [], missing_songs: [], step: "material" }))).toBe(
    "Este montaje se ha importado de otro Mac («Marruecos con amigos»): trae todo su estado, pero no el material descargado ni la conversación de antes. Está en el paso Material. " +
      "Ha encontrado las 96 fotos y vídeos en la fototeca; los vídeos se bajan de iCloud cuando hagan falta. " +
      "Mira dónde está con `tm status marruecos` y sigue con Albert desde ese paso.",
  );
});

test("an import refuses a file that isn't a .montaje before tm, and tm's refusals (a newer version, a broken zip) are the user's to read", async () => {
  const not = await upload("vacaciones.mp4", new Uint8Array([1, 2]));
  expect(not.status).toBe(400);
  expect(((await not.json()) as any).error).toBe("Ese archivo no es un montaje: tiene que acabar en .montaje.");
  expect(tmCalls()).toEqual([]);
  for (const err of [
    "Este montaje viene de una versión más nueva de Montajes: actualiza la app en este Mac para importarlo.",
    "El archivo .montaje está dañado: no se puede abrir.",
  ]) {
    fakeTm({ "import * --json": { err, code: 2 } });
    const res = await upload("x.montaje", new Uint8Array([1]));
    expect(res.status).toBe(409);
    expect(((await res.json()) as any).error).toBe(err);
  }
  expect(sessions.calls).toEqual([]);
});
