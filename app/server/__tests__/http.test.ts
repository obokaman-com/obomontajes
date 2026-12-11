import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { commentWaiting, draftReviewed, forWeb, isNotice, previewForWeb } from "../board.ts";
import { createApp, staticCache } from "../http.ts";
import { Hub, type ScreenSnapshot, type SessionControl, type SessionInfo } from "../hub.ts";
import { PHOTOS_SCRIPT, type Run, RunError } from "../mac.ts";
import { REPO, projectDir } from "../paths.ts";
import { readState, updateState } from "../state.ts";

const TOKEN = "s3cret-token";
const COOKIE = { cookie: `tm_token=${TOKEN}` };
const BRIDGE = { "x-tm-token": TOKEN };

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
    this.calls.push("stopAll");
    this.stopping = true;
  }
  busy = new Set<string>();
  info(slug: string): SessionInfo {
    return { state: this.states.get(slug) ?? "off", busy: this.busy.has(slug) };
  }
  screens = new Map<string, string[]>();
  screen(slug: string): ScreenSnapshot | null {
    const rows = this.screens.get(slug);
    return rows ? { rows, ansi: rows.join("\r\n"), cols: 160, rows_count: 50 } : null;
  }
}

let base: string;
let home: string;
let sessions: FakeSessions;
let appParts: ReturnType<typeof createApp>;
let server: http.Server;
let hub: Hub;
let url: string;
let port: number;
let fakeDir: string;
const realPath = process.env.PATH;
/** What the app asked the Mac to run (osascript, open): never run for real, answered by `macReply`. */
let macCalls: string[][] = [];
let macReply: (cmd: string, args: string[]) => Promise<string>;
const fakeRun: Run = (cmd, args) => {
  macCalls.push([cmd, ...args]);
  return macReply(cmd, args);
};
const FAKE_TM = join(import.meta.dirname, "fixtures", "fake-tm.mjs");

/** What the fake `tm` answers, by its args (see fixtures/fake-tm.mjs). */
const fakeTm = (replies: Record<string, unknown>) =>
  writeFileSync(join(fakeDir, "responses.json"), JSON.stringify(replies));
/** The tm calls so far, one string of args each. */
const tmCalls = () => {
  const file = join(fakeDir, "calls");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
};

beforeEach(async () => {
  // every test talks to a fake `uv run tm`; the one that needs the real tm puts PATH back
  fakeDir = mkdtempSync(join(tmpdir(), "tm-fake-"));
  writeFileSync(join(fakeDir, "uv"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_TM}" "$@"\n`, { mode: 0o755 });
  fakeTm({});
  process.env.FAKE_TM = fakeDir;
  process.env.PATH = `${fakeDir}:${realPath}`;
  base = mkdtempSync(join(tmpdir(), "tm-http-"));
  home = join(base, "home");
  process.env.TM_HOME = home;
  for (const slug of ["a", "b"]) {
    mkdirSync(projectDir(slug), { recursive: true });
    writeFileSync(join(projectDir(slug), "project.json"), "{}");
  }
  sessions = new FakeSessions();
  macCalls = [];
  macReply = async () => {
    throw new Error("ningún test ejecuta osascript ni open");
  };
  appParts = createApp({ token: TOKEN, sessions, hub: new Hub({ pingMs: 50 }), run: fakeRun });
  ({ server, hub } = appParts);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
  url = `http://127.0.0.1:${port}`;
});

afterEach(async () => {
  process.env.PATH = realPath;
  if (!server.listening) return;
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

const post = (path: string, body: unknown, headers: Record<string, string> = COOKIE) =>
  fetch(url + path, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(body),
  });

type Ev = { event: string; data: any };

/** Opens an SSE stream; resolves once the server has sent the headers (the stream is registered). */
async function sse(path: string, headers: Record<string, string>) {
  const ctrl = new AbortController();
  const res = await fetch(url + path, { headers, signal: ctrl.signal });
  expect(res.status).toBe(200);
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const block = async (): Promise<string | null> => {
    for (;;) {
      const i = buf.indexOf("\n\n");
      if (i >= 0) {
        const b = buf.slice(0, i);
        buf = buf.slice(i + 2);
        return b;
      }
      const { value, done } = await reader.read();
      if (done) return null;
      buf += dec.decode(value, { stream: true });
    }
  };
  /** Next event with data; comments (`: ok`, `: ping`) are skipped. */
  const next = async (): Promise<Ev | null> => {
    for (let b = await block(); b !== null; b = await block()) {
      let event = "message";
      const data: string[] = [];
      for (const line of b.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).trim());
      }
      if (data.length) return { event, data: JSON.parse(data.join("\n")) };
    }
    return null;
  };
  /** Resolves when a `: ping` comment arrives. */
  const ping = async (): Promise<void> => {
    for (let b = await block(); b !== null; b = await block()) if (b === ": ping") return;
    throw new Error("stream ended without a ping");
  };
  return { next, ping, close: () => ctrl.abort() };
}

const waitFor = async (cond: () => boolean, ms = 3000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timeout waiting for condition");
    await new Promise((r) => setTimeout(r, 10));
  }
};

/** A request through node:http, which lets the test set any Host header and a raw path. */
const raw = (path: string, headers: Record<string, string>) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, headers }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode!, body }));
    });
    req.on("error", reject);
    req.end();
  });

test("GET screen returns the rows of the live process, 404 without one, 403 without token", async () => {
  sessions.screens.set("a", ["Claude Code", "> hola"]);
  const ok = await raw("/api/montajes/a/screen", COOKIE);
  expect(ok.status).toBe(200);
  expect(JSON.parse(ok.body)).toEqual({ rows: ["Claude Code", "> hola"], ansi: "Claude Code\r\n> hola", cols: 160, rows_count: 50 });
  expect((await raw("/api/montajes/b/screen", COOKIE)).status).toBe(404);
  expect((await raw("/api/montajes/nope/screen", COOKIE)).status).toBe(404);
  expect((await raw("/api/montajes/a/screen", {})).status).toBe(403);
});

test("rejects requests without token, with a foreign Origin or a foreign Host", async () => {
  expect((await post("/api/montajes/a/open", {}, {})).status).toBe(403);
  expect((await post("/api/montajes/a/open", {}, { cookie: "tm_token=wrong" })).status).toBe(403);
  expect((await post("/api/montajes/a/open", {}, { ...COOKIE, origin: "http://evil.example" })).status).toBe(403);
  expect((await raw("/api/montajes", { ...COOKIE, host: `evil.example:${port}` })).status).toBe(403);
  expect((await raw("/health", { host: `evil.example:${port}` })).status).toBe(403);
  // the bridge authenticates with its header, not with the web cookie
  expect((await post("/bridge/tool", { slug: "a", name: "status", args: { text: "x" } }, COOKIE)).status).toBe(403);
  expect(sessions.calls).toEqual([]);

  expect((await fetch(`${url}/health`)).status).toBe(200);
  const ok = await post("/api/montajes/a/open", {}, { ...COOKIE, origin: `http://localhost:${port}` });
  expect(ok.status).toBe(204);
  expect(sessions.calls).toEqual(["open a"]);
});

test("/?t= sets the cookie only with the right token, and static files stay inside dist", async () => {
  expect((await fetch(`${url}/?t=wrong`, { redirect: "manual" })).status).toBe(403);
  const res = await fetch(`${url}/?t=${TOKEN}`, { redirect: "manual" });
  expect(res.status).toBe(302);
  expect(res.headers.get("location")).toBe("/");
  const cookie = res.headers.get("set-cookie")!;
  expect(cookie).toContain(`tm_token=${TOKEN}`);
  expect(cookie).toMatch(/HttpOnly/);
  expect(cookie).toMatch(/SameSite=Strict/);
  expect(cookie).toMatch(/Path=\//);
  // it lasts (Chrome's longest, 400 days): the installed app keeps it, and the token is the same at every start
  expect(cookie).toMatch(/Max-Age=34560000/);

  expect((await fetch(`${url}/`)).status).toBe(403);
  expect((await fetch(`${url}/`, { headers: COOKIE })).status).toBe(200);
  // `%2F` keeps the URL parser from collapsing the dots; decoded it is /../../package.json
  const escape = await raw("/..%2F..%2Fpackage.json", { ...COOKIE, host: `127.0.0.1:${port}` });
  expect(escape.status).toBe(404);
  expect(escape.body).not.toContain("obomontajes-app");
});

test("what installing the app needs is served without the cookie: the manifest, the service worker and the icons", async () => {
  for (const path of ["/manifest.webmanifest", "/sw.js", "/icon-192.png", "/icon-512.png"]) {
    const res = await fetch(`${url}${path}`);
    expect(res.status, path).toBe(200);
  }
  expect((await fetch(`${url}/manifest.webmanifest`)).headers.get("content-type")).toBe("application/manifest+json");
  // the service worker is asked again every time: a new one takes over as soon as it is built
  expect((await fetch(`${url}/sw.js`)).headers.get("cache-control")).toBe("no-cache");
  // the rest of the web still needs it
  expect((await fetch(`${url}/assets/x.js`)).status).toBe(403);
});

test("the offline page says how to start the server, with this repository's path", async () => {
  const page = await (await fetch(`${url}/offline.html`, { headers: COOKIE })).text();
  expect(page).toContain(`cd ${REPO.replace(homedir(), "~")} &amp;&amp; uv run tm app`); // HTML: shown and copied as &&
  expect(page).toContain("montajes://start");
  expect(page).not.toContain("{{");
});

test("without the cookie, the page says how to get in instead of a blank window", async () => {
  const res = await fetch(`${url}/`, { headers: { accept: "text/html" } });
  expect(res.status).toBe(403);
  expect(await res.text()).toContain("Montajes.app");
});

test("the page is asked again after every rebuild; Vite's hashed files are kept for good", async () => {
  expect(staticCache("index.html")).toBe("no-cache");
  expect(staticCache("logo.svg")).toBe("no-cache");
  expect(staticCache("assets/index-B3IP1m1l.js")).toBe("public, max-age=31536000, immutable");
  expect(staticCache("assets/ScreenPanel-BrP-ENHg.css")).toBe("public, max-age=31536000, immutable");
  expect(staticCache("assets/plain.js")).toBe("no-cache"); // no hash: it may change
  expect(staticCache("index-B3IP1m1l.js")).toBe("no-cache"); // only under assets/
  // the page itself (and a route of the app, which is the page too), built or not
  for (const path of ["/", "/m/roma"]) {
    const res = await fetch(`${url}${path}`, { headers: COOKIE });
    expect([res.status, res.headers.get("cache-control")], path).toEqual([200, "no-cache"]);
  }
});

test("slugs that are not plain names are refused", async () => {
  expect((await post("/api/montajes/Bad_Slug/open", {})).status).toBe(400);
  expect((await post("/api/montajes/..%2Fx/send", { kind: "message", text: "x" })).status).toBe(400);
  expect((await fetch(`${url}/bridge/stream?slug=..%2Fx`, { headers: BRIDGE })).status).toBe(400);
  expect((await post("/bridge/tool", { slug: "../x", name: "status", args: { text: "x" } }, BRIDGE)).status).toBe(400);
  expect(
    (await post("/bridge/permission-request", { slug: "/etc", request_id: "r", tool_name: "t" }, BRIDGE)).status,
  ).toBe(400);
  expect(sessions.calls).toEqual([]);
});

test("/media refuses paths outside the allowed roots and traversal", async () => {
  writeFileSync(join(base, "x.jpg"), "outside");
  writeFileSync(join(home, "a.jpg"), "0123456789");
  writeFileSync(join(home, "a.txt"), "text");
  symlinkSync(join(base, "x.jpg"), join(home, "link.jpg"));
  symlinkSync(join(home, "a.txt"), join(home, "txt.jpg"));
  const media = (p: string, headers: Record<string, string> = {}) =>
    fetch(`${url}/media?p=${encodeURIComponent(p)}`, { headers: { ...COOKIE, ...headers } });

  for (const p of ["/etc/passwd", `${home}/../x.jpg`, `${home}/a.txt`, `${home}/link.jpg`, `${home}/txt.jpg`, "a.jpg"]) {
    const res = await media(p);
    expect(res.status, p).toBe(403);
    await res.arrayBuffer();
  }
  expect((await fetch(`${url}/media?p=${encodeURIComponent(`${home}/a.jpg`)}`)).status).toBe(403);
  expect((await media(`${home}/missing.jpg`)).status).toBe(404);

  const ok = await media(`${home}/a.jpg`);
  expect(ok.status).toBe(200);
  expect(ok.headers.get("content-type")).toBe("image/jpeg");
  expect(ok.headers.get("accept-ranges")).toBe("bytes");
  expect(await ok.text()).toBe("0123456789");

  const part = await media(`${home}/a.jpg`, { range: "bytes=2-5" });
  expect(part.status).toBe(206);
  expect(part.headers.get("content-range")).toBe("bytes 2-5/10");
  expect(await part.text()).toBe("2345");
  const tail = await media(`${home}/a.jpg`, { range: "bytes=-3" });
  expect(tail.status).toBe(206);
  expect(await tail.text()).toBe("789");
  const bad = await media(`${home}/a.jpg`, { range: "bytes=20-" });
  expect(bad.status).toBe(416);
  expect(bad.headers.get("content-range")).toBe("bytes */10");
});

test("/media serves a storyboard .html sandboxed, under the same root rules", async () => {
  writeFileSync(join(home, "storyboard.html"), "<!DOCTYPE html><p>hola</p>");
  writeFileSync(join(base, "fuera.html"), "<p>fuera</p>");
  symlinkSync(join(base, "fuera.html"), join(home, "link.html"));
  const media = (p: string) => fetch(`${url}/media?p=${encodeURIComponent(p)}`, { headers: COOKIE });

  const ok = await media(`${home}/storyboard.html`);
  expect(ok.status).toBe(200);
  expect(ok.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(ok.headers.get("content-security-policy")).toBe("sandbox"); // opaque origin: no cookie, no API
  expect(ok.headers.get("x-content-type-options")).toBe("nosniff");
  expect(await ok.text()).toBe("<!DOCTYPE html><p>hola</p>");

  for (const p of [join(base, "fuera.html"), `${home}/link.html`, `${home}/../fuera.html`]) {
    const res = await media(p);
    expect(res.status, p).toBe(403);
    await res.arrayBuffer();
  }
});

test("an answer reaches only the bridge of its montaje", async () => {
  sessions.states.set("a", "ready").set("b", "ready");
  const a = await sse("/bridge/stream?slug=a", BRIDGE);
  const b = await sse("/bridge/stream?slug=b", BRIDGE);
  expect(hub.bridgeConnected("a") && hub.bridgeConnected("b")).toBe(true);

  const res = await post("/api/montajes/a/send", { kind: "answer", text: "la 2", ask_id: "a123456", step: "music" });
  expect(res.status).toBe(204);
  expect(await a.next()).toEqual({
    event: "channel",
    data: { content: "la 2", meta: { kind: "answer", step: "music", ask_id: "a123456" } },
  });
  await post("/api/montajes/b/send", { kind: "message", text: "hola b" });
  expect(await b.next()).toEqual({ event: "channel", data: { content: "hola b", meta: { kind: "message" } } });

  expect(readState("a").feed).toMatchObject([{ kind: "albert", text: "la 2" }]);
  expect(sessions.calls).toEqual([]);
  a.close();
  b.close();
});

test("an answer for a montaje without session opens it and is delivered after the open event", async () => {
  // what Sessions does: hold at launch, release with the open event once Claude can hear it
  hub.hold("a");
  hub.onBridgeConnect((slug) => hub.release(slug, "abierto", { kind: "open" }));
  expect((await post("/api/montajes/a/send", { kind: "message", text: "empieza" })).status).toBe(204);
  expect(sessions.calls).toEqual(["open a"]);
  expect(hub.bridgeConnected("a")).toBe(false);

  sessions.states.set("a", "dead");
  await post("/api/montajes/a/send", { kind: "changes", text: "otra vez", step: "guion" });
  expect(sessions.calls).toEqual(["open a", "open a"]);

  const a = await sse("/bridge/stream?slug=a", BRIDGE);
  expect((await a.next())?.data).toEqual({ content: "abierto", meta: { kind: "open" } });
  expect((await a.next())?.data).toEqual({ content: "empieza", meta: { kind: "message" } });
  expect((await a.next())?.data).toEqual({ content: "otra vez", meta: { kind: "changes", step: "guion" } });

  // a second bridge for the same montaje replaces the first; the queue was already delivered
  const again = await sse("/bridge/stream?slug=a", BRIDGE);
  expect(await a.next()).toBeNull();
  expect((await again.next())?.data).toEqual({ content: "abierto", meta: { kind: "open" } });
  await post("/api/montajes/a/send", { kind: "message", text: "sigue" });
  expect((await again.next())?.data.content).toBe("sigue");
  again.close();
});

test("ask from the bridge is stored as pending and answering removes it", async () => {
  sessions.states.set("a", "ready");
  const web = await sse("/api/events", COOKIE);
  const res = await post(
    "/bridge/tool",
    {
      slug: "a",
      name: "ask",
      args: {
        step: "music",
        question: "¿Cuál?",
        options: [{ label: "A" }, { label: "B", detail: "más lenta" }],
        recommended: 1,
        why: "encaja",
        evidence: ["bpm 92"],
      },
    },
    BRIDGE,
  );
  expect(res.status).toBe(200);
  const { text } = (await res.json()) as { text: string };
  const id = text.match(/^ask_id=(a[0-9a-z]{6})$/)?.[1];
  expect(id).toBeTruthy();

  const [ask] = readState("a").pending;
  expect(ask).toMatchObject({ id, step: "music", question: "¿Cuál?", recommended: 1, why: "encaja", evidence: ["bpm 92"] });
  expect(ask.at).toBeTruthy();
  expect(await web.next()).toEqual({ event: "message", data: { type: "ask", slug: "a", ask } });

  await post("/api/montajes/a/send", { kind: "answer", text: "B", ask_id: id, step: "music" });
  expect(readState("a").pending).toEqual([]);
  expect((await web.next())?.data).toMatchObject({ type: "feed", slug: "a", item: { kind: "albert", text: "B" } });
  // other tabs drop the card too, so nobody answers it twice
  expect((await web.next())?.data).toEqual({ type: "ask-done", slug: "a", ask_id: id });
  web.close();
});

test("a new ask withdraws older pending asks of the same step", async () => {
  const web = await sse("/api/events", COOKIE);
  const ask = async (step: string) => {
    const res = await post("/bridge/tool", { slug: "a", name: "ask", args: { step, question: "?", options: [] } }, BRIDGE);
    return ((await res.json()) as { text: string }).text;
  };
  const first = (await ask("draft")).match(/^ask_id=(\S+)$/)![1];
  expect((await web.next())?.data).toMatchObject({ type: "ask" });
  const second = await ask("draft");
  expect(second).toContain(`(retiradas: ${first})`);
  const secondId = second.match(/^ask_id=(\S+)/)![1];
  expect((await web.next())?.data).toEqual({ type: "ask-done", slug: "a", ask_id: first });
  expect((await web.next())?.data).toMatchObject({ type: "ask", ask: { id: secondId } });
  const music = await ask("music");
  expect(music).not.toContain("retiradas");
  const musicId = music.match(/^ask_id=(\S+)/)![1];
  expect(readState("a").pending.map((a) => a.id)).toEqual([secondId, musicId]);
  web.close();
});

test("the other bridge tools write the feed", async () => {
  const web = await sse("/api/events", COOKIE);
  const tool = async (name: string, args: unknown) => {
    const res = await post("/bridge/tool", { slug: "a", name, args }, BRIDGE);
    return ((await res.json()) as { text: string }).text;
  };
  expect(await tool("status", { text: "analizando", busy: true })).toBe("ok");
  expect((await web.next())?.data).toMatchObject({ type: "feed", slug: "a", item: { kind: "status", text: "analizando" } });
  await tool("ready", { step: "board", what: "el storyboard", path: "/x/board.html" });
  await tool("reply", { text: "hecho así", to: "f1" });
  await tool("done", { step: "board" });
  expect(readState("a").feed.map(({ kind, text, step, path }) => ({ kind, text, step, path }))).toEqual([
    { kind: "status", text: "analizando", step: undefined, path: undefined },
    { kind: "ready", text: "el storyboard", step: "board", path: "/x/board.html" },
    { kind: "reply", text: "hecho así", step: undefined, path: undefined },
    { kind: "ready", text: "hecho", step: "board", path: undefined },
  ]);
  expect(readState("a").feed.every((f) => /^f[0-9a-z]+$/.test(f.id) && f.at)).toBe(true);
  web.close();
});

test("a permission request reaches the web and the answer reaches the bridge", async () => {
  const web = await sse("/api/events", COOKIE);
  const a = await sse("/bridge/stream?slug=a", BRIDGE);
  const perm = { request_id: "abcde", tool_name: "Bash", description: "run ls", input_preview: "ls" };
  expect((await post("/bridge/permission-request", { slug: "a", ...perm }, BRIDGE)).status).toBe(204);
  expect((await web.next())?.data).toEqual({ type: "perm", slug: "a", perm });
  expect(hub.perms("a")).toEqual([perm]);

  expect((await post("/api/montajes/a/permission", { request_id: "abcde", behavior: "maybe" })).status).toBe(400);
  expect((await post("/api/montajes/a/permission", { request_id: "abcde", behavior: "allow" })).status).toBe(204);
  expect(await a.next()).toEqual({ event: "permission", data: { request_id: "abcde", behavior: "allow" } });
  expect((await web.next())?.data).toEqual({ type: "perm-done", slug: "a", request_id: "abcde" });
  expect(hub.perms("a")).toEqual([]);
  web.close();
  a.close();
});

test("a permission answer that cannot reach a pending request is refused and not queued", async () => {
  const perm = { request_id: "abcde", tool_name: "Bash", description: "run ls", input_preview: "ls" };
  await post("/bridge/permission-request", { slug: "a", ...perm }, BRIDGE);
  // no bridge connected: it would replay into the next session
  expect((await post("/api/montajes/a/permission", { request_id: "abcde", behavior: "allow" })).status).toBe(409);
  const a = await sse("/bridge/stream?slug=a", BRIDGE);
  // a request that is not pending
  expect((await post("/api/montajes/a/permission", { request_id: "zzzzz", behavior: "deny" })).status).toBe(409);
  await post("/api/montajes/a/send", { kind: "message", text: "primero" });
  expect(await a.next()).toEqual({ event: "channel", data: { content: "primero", meta: { kind: "message" } } });
  a.close();
});

test("a bridge that replaces another clears the permissions of the old session", async () => {
  const web = await sse("/api/events", COOKIE);
  const first = await sse("/bridge/stream?slug=a", BRIDGE);
  const perm = { request_id: "abcde", tool_name: "Bash", description: "run ls", input_preview: "ls" };
  await post("/bridge/permission-request", { slug: "a", ...perm }, BRIDGE);
  expect((await web.next())?.data.type).toBe("perm");
  const second = await sse("/bridge/stream?slug=a", BRIDGE);
  expect((await web.next())?.data).toEqual({ type: "perm-done", slug: "a", request_id: "abcde" });
  expect(hub.perms("a")).toEqual([]);
  expect(await first.next()).toBeNull();
  web.close();
  second.close();
});

test("sessionEnded closes the montaje's watcher and clears its permissions", async () => {
  const watchers = () => process.getActiveResourcesInfo().filter((r) => r === "FSEventWrap").length;
  const before = watchers();
  const web = await sse("/api/events", COOKIE);
  expect((await post("/api/montajes/a/open", {})).status).toBe(204);
  expect(watchers()).toBe(before + 1);
  await post("/bridge/permission-request", { slug: "a", request_id: "r1", tool_name: "Bash" }, BRIDGE);
  expect((await web.next())?.data.type).toBe("perm");

  hub.sessionEnded("a");
  expect((await web.next())?.data).toEqual({ type: "perm-done", slug: "a", request_id: "r1" });
  expect(hub.perms("a")).toEqual([]);
  await waitFor(() => watchers() === before);
  web.close();
});

test("every SSE stream gets a ping so idle streams are not dropped", async () => {
  const web = await sse("/api/events", COOKIE);
  const a = await sse("/bridge/stream?slug=a", BRIDGE);
  await Promise.all([web.ping(), a.ping()]);
  web.close();
  a.close();
});

test("stop sends the stop event and interrupts", async () => {
  sessions.states.set("a", "ready");
  const a = await sse("/bridge/stream?slug=a", BRIDGE);
  expect((await post("/api/montajes/a/stop", {})).status).toBe(204);
  expect(await a.next()).toEqual({
    event: "channel",
    data: { content: "Para lo que estés haciendo.", meta: { kind: "stop" } },
  });
  expect(sessions.calls).toEqual(["interrupt a"]);
  a.close();
});

test("a held montaje queues channel messages even with its bridge connected; release sends open first", async () => {
  const a = await sse("/bridge/stream?slug=a", BRIDGE);
  hub.hold("a"); // a new Claude is starting behind this bridge
  sessions.states.set("a", "starting");
  await post("/api/montajes/a/send", { kind: "answer", text: "la 1", ask_id: "a1", step: "music" });
  // stop is not queued: it would stop the session the moment it opens
  expect((await post("/api/montajes/a/stop", {})).status).toBe(204);
  expect(hub.deliverable("a")).toBe(false);
  hub.release("a", "abierto", { kind: "open" });
  expect(hub.deliverable("a")).toBe(true);
  expect((await a.next())?.data).toEqual({ content: "abierto", meta: { kind: "open" } });
  expect((await a.next())?.data).toEqual({ content: "la 1", meta: { kind: "answer", step: "music", ask_id: "a1" } });
  await post("/api/montajes/a/send", { kind: "message", text: "después" });
  expect((await a.next())?.data.content).toBe("después");
  a.close();
});

test("stop without a bridge only interrupts and is not replayed into the next session", async () => {
  expect((await post("/api/montajes/a/stop", {})).status).toBe(204);
  expect(sessions.calls).toEqual(["interrupt a"]);
  const a = await sse("/bridge/stream?slug=a", BRIDGE);
  await post("/api/montajes/a/send", { kind: "message", text: "hola" });
  expect((await a.next())?.data.content).toBe("hola");
  a.close();
});

test("actions on a montaje that does not exist answer 404 and create nothing", async () => {
  for (const action of ["open", "send", "stop", "permission"]) {
    const body = { kind: "message", text: "x", request_id: "r", behavior: "allow" };
    expect((await post(`/api/montajes/zzz/${action}`, body)).status, action).toBe(404);
  }
  expect((await post("/bridge/tool", { slug: "zzz", name: "status", args: { text: "x" } }, BRIDGE)).status).toBe(404);
  expect(existsSync(projectDir("zzz"))).toBe(false);
  expect(sessions.calls).toEqual([]);
});

test("while quitting, every tab hears quit and open and send are refused without touching the montaje", async () => {
  let finish!: () => void;
  sessions.stopAll = async () => {
    sessions.calls.push("stopAll");
    sessions.stopping = true;
    await new Promise<void>((r) => (finish = r)); // stopping takes a while: processes are being killed
  };
  const web = await sse("/api/events", COOKIE);
  const closed = new Promise((r) => server.once("close", r));
  expect((await post("/api/quit", {})).status).toBe(200);
  expect((await web.next())?.data).toEqual({ type: "quit", close: true });

  const open = await post("/api/montajes/a/open", {});
  expect(open.status).toBe(503);
  expect(await open.json()).toEqual({ error: "Montajes se está cerrando." });
  expect((await post("/api/montajes/a/send", { kind: "answer", text: "B", ask_id: "a1" })).status).toBe(503);
  expect(readState("a").feed).toEqual([]);
  expect(sessions.calls).toEqual(["stopAll"]);

  finish();
  await closed;
});

test("quit answers, stops every session and closes the server with streams open", async () => {
  const web = await sse("/api/events", COOKIE);
  const closed = new Promise((r) => server.once("close", r));
  expect((await post("/api/quit", {})).status).toBe(200);
  await closed;
  expect(sessions.calls).toEqual(["stopAll"]);
  expect((await web.next())?.data).toEqual({ type: "quit", close: true });
  expect(await web.next()).toBeNull();
});

test("stopped by a signal (a restart), the pages hear quit without closing their windows: only Salir closes them", async () => {
  const web = await sse("/api/events", COOKIE);
  const { shutdown } = appParts;
  const closed = new Promise((r) => server.once("close", r));
  await shutdown();
  await closed;
  expect((await web.next())?.data).toEqual({ type: "quit" });
});

test("montajes are read through tm and a change to project.json broadcasts the summary", async () => {
  process.env.PATH = realPath; // the real tm, on the temporary TM_HOME
  execFileSync("uv", ["run", "tm", "new", "demo", "--from", "2026-11-29", "--to", "2026-11-29"], {
    cwd: REPO,
    env: process.env,
    stdio: "pipe",
  });
  const web = await sse("/api/events", COOKIE);
  expect((await post("/api/montajes/demo/open", {})).status).toBe(204);
  updateState("demo", (s) => void (s.session = "u1")); // app.json in the same folder is not a summary change
  const file = join(projectDir("demo"), "project.json");
  writeFileSync(`${file}.tmp`, readFileSync(file)); // tm saves with os.replace: a new inode each time
  renameSync(`${file}.tmp`, file);
  const ev = await web.next();
  expect(ev?.data).toMatchObject({ type: "summary", slug: "demo", summary: { slug: "demo", step: "nuevo" } });
  web.close();

  const one = await fetch(`${url}/api/montajes/demo`, { headers: COOKIE });
  expect(one.status).toBe(200);
  expect(await one.json()).toMatchObject({
    summary: { slug: "demo", step: "nuevo" },
    app: { session: "u1", pending: [], feed: [] },
    session: { state: "off", busy: false },
    perms: [],
  });
  expect((await fetch(`${url}/api/montajes/nope`, { headers: COOKIE })).status).toBe(404);
  const list = (await (await fetch(`${url}/api/montajes`, { headers: COOKIE })).json()) as any[];
  expect(list.find((m) => m.slug === "demo")).toMatchObject({ step: "nuevo", pending: 0 });

  // the storyboard routes against the real tm: what it is missing, and its refusals as 409 with only its sentence
  const board = await fetch(`${url}/api/montajes/demo/board`, { headers: COOKIE });
  expect(board.status).toBe(200);
  expect(await board.json()).toMatchObject({ ready: false, missing: "Falta elegir la canción." });
  const refused = { error: "Falta elegir la canción." };
  const preview = await fetch(`${url}/api/montajes/demo/preview`, { headers: COOKIE });
  expect([preview.status, await preview.json()]).toEqual([409, refused]);
  const bars = await post("/api/montajes/demo/board/bars", { n: 1, bars: 1 });
  expect([bars.status, await bars.json()]).toEqual([409, refused]);
  const move = await post("/api/montajes/demo/board/move", { from: 1, to: 2, part: "-x" }); // `--part=-x` parses
  expect([move.status, await move.json()]).toEqual([409, refused]);

  // Guion and Estilo read through the real tm; the step the server goes by is the one tm's save() wrote
  expect(JSON.parse(readFileSync(file, "utf8")).step).toBe("nuevo");
  expect(await getJson("/api/montajes/demo/guion")).toEqual({
    status: 200,
    body: { idea: null, parts: [], motif: null, shots: 0, total_s: null, approved: false },
  });
  const style = await getJson("/api/montajes/demo/style");
  expect(style.status).toBe(200);
  expect(style.body).toMatchObject({ style: null, approved: false });
  expect(style.body.styles.map((s: { name: string }) => s.name)).toEqual(expect.arrayContaining(["epic-trailer", "ritmo", "calido"]));
  for (const path of ["guion/ok", "board/ok", "style/ok"]) {
    const closed = await post(`/api/montajes/demo/${path}`, {});
    expect([closed.status, await closed.json()], path).toEqual([409, { error: "Este paso ya está cerrado." }]);
  }
});

// ---- Storyboard (fake tm) ----

const NOTICE = "El plano 2 pasa a Normal: con la canción nueva, el vídeo no da para Largo.";
const shot = (n: number, extra: Record<string, unknown> = {}) => ({
  n, uuid: `u${n}`, kind: "photo", bars: 2, beats: 8, seconds: 4, t_in: (n - 1) * 4, t_out: n * 4, act: null,
  hero: false, must: false, thumb: `/fotos/${n}.jpg` as string | null, why: "", shot: "", footage_s: null, speed: null,
  hold_s: null, max_bars: 3, ...extra,
});
/** A Board as `tm board --json` prints it. */
const tmBoard = (over: Record<string, unknown> = {}) => ({
  ready: true, missing: null, needs_normalize: false, shots: [shot(1), shot(2)], parts: [], song: null, total_s: 8,
  target_s: 30, overflow_s: 0, warnings: [] as string[], ...over,
});
/** The same board as the web gets it: thumbs as /media URLs, and when it was read (`seq`). */
const webBoard = (b: Record<string, any>) => ({
  ...b,
  seq: expect.any(Number),
  ...("unused" in b ? { unused: b.unused.map((x: any) => ({ ...x, thumb: x.thumb && `/media?p=${encodeURIComponent(x.thumb)}`, ...("original" in x ? { original: x.original && `/media?p=${encodeURIComponent(x.original)}` } : {}) })) } : {}),
  shots: b.shots.map((s: any) => ({
    ...s,
    thumb: s.thumb && `/media?p=${encodeURIComponent(s.thumb)}`,
    ...("pair_thumb" in s ? { pair_thumb: s.pair_thumb && `/media?p=${encodeURIComponent(s.pair_thumb)}` } : {}),
  })),
});
const getJson = async (path: string) => {
  const res = await fetch(url + path, { headers: COOKIE });
  return { status: res.status, body: (await res.json()) as any };
};
const HEADER = "Mientras tanto, Albert ha tocado el storyboard (solo para que lo sepas; el montaje ya está guardado así):";
const ASK = "¿Qué te parece? Si ves algo que no funciona, dímelo antes de tocarlo.";
/** Rewrites a file the way tm saves project.json (os.replace: a new inode). */
const resave = (file: string, content?: string) => {
  writeFileSync(`${file}.tmp`, content ?? readFileSync(file));
  renameSync(`${file}.tmp`, file);
};
/**
 * tm's status for the watcher tests, by the state of project.json, not by order: no script until Claude's change
 * (`resave(file, CLAUDE_SAVED)`), so the status on opening reads no board ahead of time whenever it happens.
 */
const CLAUDE_SAVED = '{"saved":"by claude"}';
const scriptOnceClaudeSaved = (file: string) => [
  { whenFile: [file, "by claude"], out: { slug: "a", step: "board", shots: 2 } },
  { out: { slug: "a", step: "board", shots: 0 } },
];
/** Nothing reached Claude before this: the marker sent now is the next thing its bridge hears. */
const nothingSentBefore = async (bridge: Awaited<ReturnType<typeof sse>>) => {
  hub.toSession("a", "marca", { kind: "message" });
  expect((await bridge.next())?.data.content).toBe("marca");
};

test("GET board forwards tm's board with thumbs as /media URLs", async () => {
  const b = tmBoard({
    shots: [shot(1), shot(2, { thumb: null }), shot(3, { kind: "pair", pair_thumb: "/fotos/3b.jpg" })],
    warnings: [NOTICE],
  });
  fakeTm({ "board a --json": { out: b } });
  const res = await getJson("/api/montajes/a/board");
  expect(res.status).toBe(200);
  expect(res.body).toEqual(webBoard(b));
  expect(res.body.shots[0].thumb).toBe("/media?p=%2Ffotos%2F1.jpg");
  expect(res.body.shots[1].thumb).toBeNull();
  expect(res.body.shots[2].pair_thumb).toBe("/media?p=%2Ffotos%2F3b.jpg"); // a pair's second photo too
  expect(res.body.warnings).toEqual([NOTICE]); // tm's one-time notice reaches the page
});

test("the storyboard routes need the token and a same-origin page, and a montaje that exists", async () => {
  fakeTm({ "board a --json": { out: tmBoard() }, "props a --preview --json": { out: { items: [] } } });
  for (const path of ["/api/montajes/a/board", "/api/montajes/a/preview"]) {
    expect((await raw(path, {})).status, path).toBe(403);
    expect((await fetch(url + path, { headers: { ...COOKIE, origin: "http://evil.example" } })).status, path).toBe(403);
    expect((await fetch(url + path, { headers: COOKIE })).status, path).toBe(200);
  }
  for (const [path, body] of [
    ["/api/montajes/a/board/bars", { n: 1, bars: 1 }],
    ["/api/montajes/a/board/move", { from: 1, to: 2 }],
    ["/api/montajes/a/edits", { lines: ["x"] }],
  ] as const) {
    expect((await post(path, body, {})).status, path).toBe(403);
    expect((await post(path, body, { ...COOKIE, origin: "http://evil.example" })).status, path).toBe(403);
  }
  expect((await fetch(`${url}/api/montajes/zzz/board`, { headers: COOKIE })).status).toBe(404);
  expect((await post("/api/montajes/zzz/board/bars", { n: 1, bars: 1 })).status).toBe(404);
  expect((await post("/api/montajes/zzz/edits", { lines: ["x"] })).status).toBe(404);
  expect(tmCalls().filter((c) => !c.startsWith("board a") && !c.startsWith("props a"))).toEqual([]);
  expect(sessions.calls).toEqual([]);
});

test("the first board normalizes, says so on the status line and to the page, and sends nothing to Claude", async () => {
  sessions.states.set("a", "ready");
  const bridge = await sse("/bridge/stream?slug=a", BRIDGE);
  const web = await sse("/api/events", COOKIE);
  const rounded = tmBoard({ warnings: ["Algún aviso del guion."] });
  // plano 1 was 3,1 s and is now Normal (4 s); plano 2 had no step but already lasted 4 s: it doesn't count
  const first = tmBoard({
    needs_normalize: true, warnings: [NOTICE],
    shots: [shot(1, { bars: 1.3, seconds: 3.1 }), shot(2, { bars: null, seconds: 4.04 })],
  });
  fakeTm({
    "board a --json": [{ out: first }, { out: rounded }],
    "board a normalize --json": {
      out: { changed: [{ n: 1, from: 1.3, to: 2 }, { n: 2, from: null, to: 2 }], board: rounded },
    },
  });
  const res = await getJson("/api/montajes/a/board");
  expect(res.status).toBe(200);
  // the notice of the first read (tm hands it out once) is kept; `said` is for the page's list of changes, `before`
  // for its cards
  const board = webBoard({ ...rounded, warnings: [NOTICE, "Algún aviso del guion."] });
  expect(res.body).toEqual({
    ...board,
    said: "Duraciones redondeadas a Corto, Normal o Largo: plano 1 a Normal.",
    before: { 1: 3.1 },
  });
  expect(tmCalls()).toEqual(["board a --json", "board a normalize --json"]);
  expect((await web.next())?.data).toEqual({ type: "board", slug: "a", board });
  expect((await web.next())?.data).toMatchObject({
    type: "feed", slug: "a",
    item: { kind: "status", text: "He redondeado la duración de 1 plano a Corto, Normal o Largo." },
  });

  // already rounded: one plain read
  expect((await getJson("/api/montajes/a/board")).body).toEqual(webBoard(rounded));
  expect(tmCalls()).toEqual(["board a --json", "board a normalize --json", "board a --json"]);
  await nothingSentBefore(bridge);
  bridge.close();
  web.close();
});

test("more than three rounded shots make one short line; a rounding that changes no length says nothing", async () => {
  const shots = (secs: number[]) => secs.map((s, i) => shot(i + 1, { bars: null, seconds: s }));
  const rounded = tmBoard({ shots: [1, 2, 3, 4, 5].map((n) => shot(n)) });
  const changed = [1, 2, 3, 4, 5].map((n) => ({ n, from: null, to: 2 }));
  fakeTm({
    "board a --json": { out: tmBoard({ needs_normalize: true, shots: shots([3, 5, 4.6, 3.5, 4]) }) },
    "board a normalize --json": { out: { changed, board: rounded } },
    "board b --json": { out: tmBoard({ needs_normalize: true, shots: shots([4, 4.03]) }) },
    "board b normalize --json": { out: { changed: changed.slice(0, 2), board: tmBoard() } },
  });
  const a = (await getJson("/api/montajes/a/board")).body;
  expect(a.said).toBe("He redondeado la duración de 4 planos a Corto, Normal o Largo.");
  expect(a.before).toEqual({ 1: 3, 2: 5, 3: 4.6, 4: 3.5 });
  const b = (await getJson("/api/montajes/b/board")).body;
  expect(b).toEqual(webBoard(tmBoard()));
});

test("a normalize tm refuses or fails leaves the board as it was, its notices kept and why in refused", async () => {
  const first = tmBoard({ needs_normalize: true, warnings: [NOTICE] });
  const why = "La canción se acaba 6 s antes que el montaje: acorta algún plano.";
  fakeTm({ "board a --json": { out: first }, "board a normalize --json": { err: why, code: 2 } });
  const res = await getJson("/api/montajes/a/board");
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ ...webBoard(first), refused: why });

  fakeTm({ "board b --json": { out: first }, "board b normalize --json": { err: "error: roto", code: 1 } });
  const failed = await getJson("/api/montajes/b/board");
  expect(failed).toEqual({ status: 200, body: { ...webBoard(first), refused: "error: roto" } });
});

test("a board read an app change overtook is read again: the last board the pages get is the newer one", async () => {
  const old = tmBoard({ total_s: 1 });
  const newer = tmBoard({ total_s: 9 });
  fakeTm({
    "status a --json": scriptOnceClaudeSaved(join(projectDir("a"), "project.json")),
    "board a --json": [{ out: old, sleep: 800 }, { out: newer }],
    "shot a 1 --bars 1 --json": { out: { said: "Plano 1 pasa a Corto (4 tiempos).", board: newer } },
  });
  const web = await sse("/api/events", COOKIE);
  expect((await openQuiet()).status).toBe(204);
  await waitFor(() => tmCalls().includes("status a --json")); // the one on opening has read project.json: before Claude saves
  resave(join(projectDir("a"), "project.json"), CLAUDE_SAVED); // Claude's change: the watcher starts a (slow) board read
  expect((await web.next())?.data).toMatchObject({ type: "summary" });
  await waitFor(() => tmCalls().includes("board a --json"));
  // the app's change lands while that read is in flight
  expect((await post("/api/montajes/a/board/bars", { n: 1, bars: 1 })).status).toBe(200);
  expect((await web.next())?.data).toEqual({ type: "board", slug: "a", board: webBoard(newer) });
  // the watcher's read comes back with the board from before: it is read again, never sent
  expect((await web.next())?.data).toEqual({ type: "board", slug: "a", board: webBoard(newer) });
  expect(tmCalls().filter((c) => c === "board a --json")).toHaveLength(2);
  // and a page that opens the storyboard now gets the newer one too
  expect((await getJson("/api/montajes/a/board")).body.total_s).toBe(9);
  web.close();
});

test("the notice sentence the server recognises is the one tm's lowered() prints", () => {
  process.env.PATH = realPath; // the real engine
  const out = execFileSync(
    "uv",
    ["run", "python", "-c", "import json; from tm.board import lowered; print(json.dumps(lowered([(6, 3, 2), (0, 2, 1)], \"move\")))"],
    { cwd: REPO, env: process.env, encoding: "utf8" },
  );
  const lines = JSON.parse(out) as string[];
  expect(lines).toHaveLength(2);
  for (const line of lines) expect(isNotice(line), line).toBe(true);
  expect(isNotice("La canción se acaba 6 s antes que el montaje: acorta algún plano.")).toBe(false);
  expect(isNotice("Plano 7 pasa a Normal (8 tiempos).")).toBe(false); // a said, not a notice
  expect(isNotice("El plano 3 pasa a Muy corto: donde cae ahora, el vídeo no da para Corto.")).toBe(true);
});

test("overlapping board reads of a montaje share one tm call", async () => {
  fakeTm({ "board a --json": { out: tmBoard(), sleep: 400 }, "board b --json": { out: tmBoard({ total_s: 3 }) } });
  const [one, two, other] = await Promise.all([
    getJson("/api/montajes/a/board"),
    getJson("/api/montajes/a/board"),
    getJson("/api/montajes/b/board"),
  ]);
  expect(one.body).toEqual(webBoard(tmBoard()));
  expect(two.body).toEqual(one.body);
  expect(other.body.total_s).toBe(3);
  expect(tmCalls().filter((c) => c === "board a --json")).toHaveLength(1);
});

test("a length change answers said and the new board, tells every page and sends nothing to Claude", async () => {
  sessions.states.set("a", "ready");
  const bridge = await sse("/bridge/stream?slug=a", BRIDGE);
  const web = await sse("/api/events", COOKIE);
  const after = tmBoard({ shots: [shot(1), shot(2, { bars: 3 })], warnings: [NOTICE] });
  const said = "Plano 2 pasa a Largo (12 tiempos).";
  fakeTm({ "shot a 2 --bars 3 --json": { out: { said, board: after } } });
  const res = await post("/api/montajes/a/board/bars", { n: 2, bars: 3 });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ said, board: webBoard(after) });
  expect((await web.next())?.data).toEqual({ type: "board", slug: "a", board: webBoard(after) });
  expect(tmCalls()).toEqual(["shot a 2 --bars 3 --json"]);

  for (const body of [{ n: 2, bars: 4 }, { n: 2, bars: 1.5 }, { n: 0, bars: 1 }, { n: "2", bars: 1 }, { n: 1.5, bars: 1 }, {}]) {
    expect((await post("/api/montajes/a/board/bars", body)).status, JSON.stringify(body)).toBe(400);
  }
  expect(tmCalls()).toEqual(["shot a 2 --bars 3 --json"]);
  // «Muy corto» is half a Corto: 0.5
  fakeTm({ "shot a 2 --bars 0.5 --json": { out: { said: "Plano 2 pasa a Muy corto (4 tiempos).", board: after } } });
  expect((await post("/api/montajes/a/board/bars", { n: 2, bars: 0.5 })).status).toBe(200);
  // «Muy muy corto» is half a bar: 0.25 steps when Corto is two bars (tm refuses it where it isn't offered)
  fakeTm({ "shot a 2 --bars 0.25 --json": { out: { said: "Plano 2 pasa a Muy muy corto (2 tiempos).", board: after } } });
  expect((await post("/api/montajes/a/board/bars", { n: 2, bars: 0.25 })).status).toBe(200);
  expect((await post("/api/montajes/a/board/bars", { n: 2, bars: 0.75 })).status).toBe(400);
  // «Otro»: a whole number of bars
  fakeTm({ "shot a 2 --bars-exact 7 --json": { out: { said: "Plano 2 pasa a 7 compases (28 tiempos).", board: after } } });
  expect((await post("/api/montajes/a/board/bars", { n: 2, exact: 7 })).status).toBe(200);
  for (const body of [{ n: 2, exact: 0 }, { n: 2, exact: 2.5 }, { n: 2, exact: "7" }, { n: 2, exact: 65 }, { n: 2, bars: 1, exact: 2 }]) {
    expect((await post("/api/montajes/a/board/bars", body)).status, JSON.stringify(body)).toBe(400);
  }
  expect(tmCalls().at(-1)).toBe("shot a 2 --bars-exact 7 --json");
  // «Hasta que entra el ritmo»: shot 1, a choice tm keeps (not a length that happens to match)
  fakeTm({ "shot a 1 --intro --json": { out: { said: "Plano 1 dura hasta que entra el ritmo (4 compases).", board: after } } });
  expect((await post("/api/montajes/a/board/bars", { n: 1, intro: true })).status).toBe(200);
  expect(tmCalls().at(-1)).toBe("shot a 1 --intro --json");
  for (const body of [{ n: 1, intro: "yes" }, { n: 1, intro: true, exact: 4 }, { n: 1, intro: true, bars: 1 }]) {
    expect((await post("/api/montajes/a/board/bars", body)).status, JSON.stringify(body)).toBe(400);
  }
  // «Hasta el final de la canción»: the last shot, whatever its bars
  fakeTm({ "shot a 2 --to-end --json": { out: { said: "Plano 2 dura hasta el final de la canción (6,5 s).", board: after } } });
  expect((await post("/api/montajes/a/board/bars", { n: 2, end: true })).status).toBe(200);
  expect(tmCalls().at(-1)).toBe("shot a 2 --to-end --json");
  for (const body of [{ n: 2, end: "yes" }, { n: 2, end: true, bars: 1 }, { n: 2, end: true, intro: true }]) {
    expect((await post("/api/montajes/a/board/bars", body)).status, JSON.stringify(body)).toBe(400);
  }
  // every board the pages get carries when it was read (`seq`, only going up): a page drops one older than its own
  fakeTm({ "shot a 2 --bars 3 --json": { out: { said, board: after } } });
  const one = (await (await post("/api/montajes/a/board/bars", { n: 2, bars: 3 })).json()).board.seq;
  const two = (await (await post("/api/montajes/a/board/bars", { n: 2, bars: 3 })).json()).board.seq;
  expect([typeof one, two > one]).toEqual(["number", true]);
  await nothingSentBefore(bridge);
  bridge.close();
  web.close();
});

test("a move passes from, to and the part to tm and sends nothing to Claude", async () => {
  sessions.states.set("a", "ready");
  const bridge = await sse("/bridge/stream?slug=a", BRIDGE);
  const after = tmBoard({ shots: [shot(2, { n: 1 }), shot(1, { n: 2 })] });
  fakeTm({
    "shot a 2 --to 1 --json": { out: { said: "Plano 2 pasa a ser el 1.", board: after } },
    "shot a 3 --to 2 --part=-Llegada a Fez --json": { out: { said: "", board: after } },
  });
  const res = await post("/api/montajes/a/board/move", { from: 2, to: 1 });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ said: "Plano 2 pasa a ser el 1.", board: webBoard(after) });
  const noop = await post("/api/montajes/a/board/move", { from: 3, to: 2, part: "-Llegada a Fez" });
  expect(((await noop.json()) as any).said).toBe(""); // tm changed nothing
  expect(tmCalls()).toEqual(["shot a 2 --to 1 --json", "shot a 3 --to 2 --part=-Llegada a Fez --json"]);
  for (const body of [{ from: 1 }, { from: 1, to: -1 }, { from: 1, to: 2, part: 3 }]) {
    expect((await post("/api/montajes/a/board/move", body)).status, JSON.stringify(body)).toBe(400);
  }
  await nothingSentBefore(bridge);
  bridge.close();
});

test("tm makes room by itself; «Deshacer» of what it shortened goes to tm, and what doesn't fit is refused", async () => {
  sessions.states.set("a", "ready");
  const after = tmBoard({ shots: [shot(1)] });
  const why = "La canción se acaba 1,9 s antes que el montaje: acorta algún plano.";
  fakeTm({
    "shot a --add=u2 --json": { out: { said: "u2 entra como plano 2. Para hacerle sitio: plano 1 a Normal.", board: after } },
    "shot a --undo-room --json": { out: { said: "Deshecho: fuera el plano 2; los demás vuelven a su duración.", board: after } },
    "shot a --add=u3 --json": { code: 2, err: `${why}\n` },
  });
  expect((await post("/api/montajes/a/board/add", { uuid: "u2" })).status).toBe(200);
  expect((await post("/api/montajes/a/board/undo-room", {})).status).toBe(200);
  const plain = await post("/api/montajes/a/board/add", { uuid: "u3" }); // nothing to shorten
  expect([plain.status, await plain.json()]).toEqual([409, { error: why }]);
  expect(tmCalls()).toEqual(["shot a --add=u2 --json", "shot a --undo-room --json", "shot a --add=u3 --json"]);
});

test("«Fuera del montaje»: remove, replace and add pass the shot, the uuid, the part and the place to tm", async () => {
  sessions.states.set("a", "ready");
  const bridge = await sse("/bridge/stream?slug=a", BRIDGE);
  const web = await sse("/api/events", COOKIE);
  const after = tmBoard({
    shots: [shot(1)],
    unused: [
      { uuid: "u2", kind: "photo", thumb: "/fotos/2.jpg", created: "x", duration: null, original: null },
      { uuid: "u4", kind: "video", thumb: "/fotos/4.jpg", created: "y", duration: 9, original: "/fotos/4.mov" },
    ],
  });
  fakeTm({
    "shot a 2 --remove --json": { out: { said: "Plano 2 (u2) fuera del montaje.", board: after } },
    "shot a 1 --replace=u3abc --json": { out: { said: "Plano 1 cambiado: ahora es u3abc (antes u1).", board: after } },
    "shot a --add=u2 --part=-Llegada --json": { out: { said: "u2 entra como plano 2, en «-Llegada».", board: after } },
    "shot a --add=u2 --to 1 --json": { out: { said: "u2 entra como plano 1.", board: after } },
    "shot a --add=u2 --part=Cumbre --to 3 --json": { out: { said: "u2 entra como plano 3, en «Cumbre».", board: after } },
  });
  const res = await post("/api/montajes/a/board/remove", { n: 2 });
  expect(res.status).toBe(200);
  const got = (await res.json()) as any;
  expect(got).toEqual({ said: "Plano 2 (u2) fuera del montaje.", board: webBoard(after) });
  expect(got.board.unused[0].thumb).toBe("/media?p=%2Ffotos%2F2.jpg"); // «Fuera»'s tiles as /media URLs too
  expect([got.board.unused[0].original, got.board.unused[1].original]).toEqual([null, "/media?p=%2Ffotos%2F4.mov"]); // plays in the preview
  expect((await web.next())?.data).toEqual({ type: "board", slug: "a", board: webBoard(after) });
  expect((await post("/api/montajes/a/board/replace", { n: 1, uuid: "u3abc" })).status).toBe(200);
  expect((await post("/api/montajes/a/board/add", { uuid: "u2", part: "-Llegada" })).status).toBe(200);
  expect((await post("/api/montajes/a/board/add", { uuid: "u2", to: 1 })).status).toBe(200);
  expect((await post("/api/montajes/a/board/add", { uuid: "u2", part: "Cumbre", to: 3 })).status).toBe(200);
  const calls = [
    "shot a 2 --remove --json",
    "shot a 1 --replace=u3abc --json",
    "shot a --add=u2 --part=-Llegada --json",
    "shot a --add=u2 --to 1 --json",
    "shot a --add=u2 --part=Cumbre --to 3 --json",
  ];
  expect(tmCalls()).toEqual(calls);
  for (const [path, body] of [
    ["remove", {}],
    ["remove", { n: 0 }],
    ["replace", { n: 1 }],
    ["replace", { n: 1, uuid: "-x" }],
    ["replace", { n: 1, uuid: "a b" }],
    ["add", {}],
    ["add", { uuid: "--json" }],
    ["add", { uuid: "u2", to: 0 }],
    ["add", { uuid: "u2", part: 3 }],
  ] as const) {
    expect((await post(`/api/montajes/a/board/${path}`, body)).status, `${path} ${JSON.stringify(body)}`).toBe(400);
  }
  expect(tmCalls()).toEqual(calls);
  await nothingSentBefore(bridge);
  bridge.close();
  web.close();
});

test("a video's window slides: n and the new start go to tm as --window-start", async () => {
  sessions.states.set("a", "ready");
  const bridge = await sse("/bridge/stream?slug=a", BRIDGE);
  const after = tmBoard();
  const said = "Plano 2 (u2) usa ahora de 41,5 a 45,5 s del vídeo.";
  fakeTm({ "shot a 2 --window-start=41.5 --json": { out: { said, board: after } }, "shot a 1 --window-start=0 --json": { out: { said: "x", board: after } } });
  const res = await post("/api/montajes/a/board/window", { n: 2, start: 41.5 });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ said, board: webBoard(after) });
  expect((await post("/api/montajes/a/board/window", { n: 1, start: 0 })).status).toBe(200);
  for (const body of [{ n: 2 }, { n: 2, start: -1 }, { n: 2, start: "3" }, { n: 0, start: 1 }, { n: 2, start: Infinity }]) {
    expect((await post("/api/montajes/a/board/window", body)).status, JSON.stringify(body)).toBe(400);
  }
  expect(tmCalls()).toEqual(["shot a 2 --window-start=41.5 --json", "shot a 1 --window-start=0 --json"]);
  await nothingSentBefore(bridge);
  bridge.close();
});

test("a slow-motion clip, slow or at normal speed: n and on/off go to tm as --slow", async () => {
  sessions.states.set("a", "ready");
  const after = tmBoard();
  const said = "Plano 2 (u2) a velocidad normal.";
  fakeTm({ "shot a 2 --slow off --expect=u2 --json": { out: { said, board: after } } });
  const res = await post("/api/montajes/a/board/slow", { n: 2, on: false, expect: "u2" });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ said, board: webBoard(after) });
  for (const body of [{ n: 2 }, { n: 2, on: "on" }, { n: 0, on: true }]) {
    expect((await post("/api/montajes/a/board/slow", body)).status, JSON.stringify(body)).toBe(400);
  }
  expect(tmCalls()).toEqual(["shot a 2 --slow off --expect=u2 --json"]);
  fakeTm({ "shot a 2 --slow on --side left --expect=u2 --json": { out: { said, board: after } } });
  expect((await post("/api/montajes/a/board/slow", { n: 2, on: true, side: "left", expect: "u2" })).status).toBe(200);
  expect((await post("/api/montajes/a/board/slow", { n: 2, on: true, side: 1 })).status).toBe(400);
});

test("a shot's ★ comes off: n goes to tm as --unmust, with the shot the page sees", async () => {
  sessions.states.set("a", "ready");
  const after = tmBoard();
  const said = "Plano 2 (u2) ya no es imprescindible: «la cumbre».";
  fakeTm({ "shot a 2 --unmust --expect=u2 --json": { out: { said, board: after } } });
  const res = await post("/api/montajes/a/board/unmust", { n: 2, expect: "u2" });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ said, board: webBoard(after) });
  expect((await post("/api/montajes/a/board/unmust", { n: 0 })).status).toBe(400);
  expect(tmCalls()).toEqual(["shot a 2 --unmust --expect=u2 --json"]);
});

test("a clip's own sound goes on or off: n and on/off go to tm as --sound", async () => {
  sessions.states.set("a", "ready");
  const bridge = await sse("/bridge/stream?slug=a", BRIDGE);
  const after = tmBoard();
  const said = "Plano 2 (u2) sin su sonido: solo la música.";
  fakeTm({
    "shot a 2 --sound off --json": { out: { said, board: after } },
    "shot a 2 --sound on --json": { out: { said: "x", board: after } },
  });
  const res = await post("/api/montajes/a/board/sound", { n: 2, on: false });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ said, board: webBoard(after) });
  expect((await post("/api/montajes/a/board/sound", { n: 2, on: true })).status).toBe(200);
  for (const body of [{ n: 2 }, { n: 2, on: "on" }, { n: 0, on: true }, { on: true }]) {
    expect((await post("/api/montajes/a/board/sound", body)).status, JSON.stringify(body)).toBe(400);
  }
  expect(tmCalls()).toEqual(["shot a 2 --sound off --json", "shot a 2 --sound on --json"]);
  // a pair: the side whose sound it is
  fakeTm({ "shot a 2 --sound on --side right --json": { out: { said, board: after } } });
  expect((await post("/api/montajes/a/board/sound", { n: 2, on: true, side: "right" })).status).toBe(200);
  expect((await post("/api/montajes/a/board/sound", { n: 2, on: true, side: "up" })).status).toBe(400);
  await nothingSentBefore(bridge);
  bridge.close();
});

test("«Ajustar a la canción» and «Volver a…» go to tm as music fit, under the storyboard's rules", async () => {
  sessions.states.set("a", "ready");
  const bridge = await sse("/bridge/stream?slug=a", BRIDGE);
  const web = await sse("/api/events", COOKIE);
  const after = tmBoard();
  const said = "El objetivo pasa a 3:41, lo que dura la canción entera desde donde empieza el montaje (antes 3:00): faltan 41 s de planos.";
  fakeTm({
    "music fit a --json": { out: { said, board: after } },
    "music fit a --undo --json": { out: { said: "El objetivo vuelve a 3:00; la canción, al tramo de antes.", board: after } },
  });
  const res = await post("/api/montajes/a/board/fit", {});
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ said, board: webBoard(after) });
  expect((await web.next())?.data).toEqual({ type: "board", slug: "a", board: webBoard(after) });
  expect((await post("/api/montajes/a/board/fit", { undo: true })).status).toBe(200);
  expect((await post("/api/montajes/a/board/fit", { undo: "yes" })).status).toBe(400);
  expect(tmCalls()).toEqual(["music fit a --json", "music fit a --undo --json"]);
  await nothingSentBefore(bridge);
  bridge.close();
  web.close();
});

test("the shot the page sees goes to tm as --expect, on every shot change", async () => {
  sessions.states.set("a", "ready");
  const after = tmBoard();
  const out = { out: { said: "x", board: after } };
  fakeTm({
    "shot a 2 --remove --expect=u2 --json": out,
    "shot a 2 --replace=u9 --expect=u2+u7 --json": out,
    "shot a 2 --bars 3 --expect=u2 --json": out,
    "shot a 2 --bars-exact 7 --expect=u2 --json": out,
    "shot a 1 --intro --expect=u1 --json": out,
    "shot a 2 --to 4 --expect=u2 --json": out,
    "shot a --add=u9 --to 2 --expect=u2 --json": out,
    "shot a --add=u9 --expect=u3 --json": out, // by date: the last shot the page sees
    "shot a 2 --window-start=1 --expect=u2 --json": out,
    "shot a 2 --sound on --expect=u2 --json": out,
    "shot a 2 --group right --expect=u2+u3 --json": out, // the two photos the page sees together
    "shot a 2 --ungroup --expect=u2+u3 --json": out,
  });
  for (const [action, body] of [
    ["remove", { n: 2, expect: "u2" }],
    ["replace", { n: 2, uuid: "u9", expect: "u2+u7" }],
    ["bars", { n: 2, bars: 3, expect: "u2" }],
    ["bars", { n: 2, exact: 7, expect: "u2" }],
    ["bars", { n: 1, intro: true, expect: "u1" }],
    ["move", { from: 2, to: 4, expect: "u2" }],
    ["add", { uuid: "u9", to: 2, expect: "u2" }],
    ["add", { uuid: "u9", expect: "u3" }],
    ["window", { n: 2, start: 1, expect: "u2" }],
    ["sound", { n: 2, on: true, expect: "u2" }],
    ["group", { n: 2, side: "right", expect: "u2+u3" }],
    ["ungroup", { n: 2, expect: "u2+u3" }],
  ] as const) {
    expect((await post(`/api/montajes/a/board/${action}`, body)).status, action).toBe(200);
  }
  expect(tmCalls()).toHaveLength(12);
  for (const expectBad of [3, "-u2", "u2+", "u2 u3"]) {
    expect((await post("/api/montajes/a/board/remove", { n: 2, expect: expectBad })).status, String(expectBad)).toBe(400);
  }
  // tm's refusal reaches the page as 409 with its sentence
  fakeTm({ "shot a 2 --remove --expect=u5 --json": { code: 2, err: "El storyboard ha cambiado: vuelve a mirarlo." } });
  const stale = await post("/api/montajes/a/board/remove", { n: 2, expect: "u5" });
  expect(stale.status).toBe(409);
  expect(tmCalls()).toHaveLength(13);
  // group: a side, left or right; ungroup: only the shot
  for (const [action, body] of [
    ["group", { n: 2, side: "up", expect: "u2" }],
    ["group", { n: 2, expect: "u2" }],
    ["group", { n: 0, side: "left", expect: "u2" }],
    ["ungroup", { n: "2", expect: "u2" }],
  ] as const) {
    expect((await post(`/api/montajes/a/board/${action}`, body)).status, JSON.stringify(body)).toBe(400);
  }
  expect(tmCalls()).toHaveLength(13);
});

const QUIET = "Un cartel o un negro solo puede ir en el silencio entre la canción y el tema.";

test("a card or a black (no uuid) goes to tm by its key: moved, removed, and a shot added after it", async () => {
  sessions.states.set("a", "ready");
  const out = { out: { said: "x", board: tmBoard() } };
  fakeTm({
    "shot a 6 --to 5 --expect=card-0f9e8d7c --json": out,
    "shot a 7 --remove --expect=black-1a2b3c4d --json": out,
    "shot a --add=u9 --expect=black-1a2b3c4d --json": out, // by date, after the last shot: a black
    "shot a 6 --to 1 --expect=card-0f9e8d7c --json": { code: 2, err: `${QUIET}\n` },
  });
  for (const [action, body] of [
    ["move", { from: 6, to: 5, expect: "card-0f9e8d7c" }],
    ["remove", { n: 7, expect: "black-1a2b3c4d" }],
    ["add", { uuid: "u9", expect: "black-1a2b3c4d" }],
  ] as const) {
    expect((await post(`/api/montajes/a/board/${action}`, body)).status, action).toBe(200);
  }
  expect(tmCalls()).toHaveLength(3);
  // onto the song: tm refuses (nothing saved) and the page gets its sentence
  const onSong = await post("/api/montajes/a/board/move", { from: 6, to: 1, expect: "card-0f9e8d7c" });
  expect(onSong.status).toBe(409);
  expect(await onSong.json()).toEqual({ error: QUIET });
  // an empty key (what a card sent before it had one) is not a shot
  expect((await post("/api/montajes/a/board/remove", { n: 7, expect: "" })).status).toBe(400);
});

test("a change tm refuses answers 409 with its sentence and tells no page", async () => {
  const web = await sse("/api/events", COOKIE);
  const why = "El vídeo del plano 2 solo da para 4,0 s: como mucho Normal.";
  fakeTm({ "shot a 2 --bars 3 --json": { err: `${why}\n`, code: 2 }, "shot a 2 --to 1 --json": { err: "boom", code: 1 } });
  const res = await post("/api/montajes/a/board/bars", { n: 2, bars: 3 });
  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({ error: why });
  // a failure that is not a refusal stays a 500
  expect((await post("/api/montajes/a/board/move", { from: 2, to: 1 })).status).toBe(500);
  // the next event is the one this sends, not a board
  await post("/bridge/tool", { slug: "a", name: "status", args: { text: "sigo" } }, BRIDGE);
  expect((await web.next())?.data).toMatchObject({ type: "feed", item: { text: "sigo" } });
  web.close();
});

test("preview turns the song and every file into /media URLs and leaves mediaBase unset", async () => {
  const props = {
    fps: 30, mediaBase: "/x/", audio: "/musica/cancion.webm", audioTrimBefore: 12,
    items: [
      { uuid: "u1", kind: "video", file: "/p/cache/originals/a b.mov", trimBefore: 30 },
      { uuid: "u2", kind: "pair", file: "/fotos/1.jpg", pair_file: "/fotos/2.jpg" },
      { uuid: "u3", kind: "video", file: null },
    ],
  };
  fakeTm({ "props a --preview --json": { out: props } });
  const res = await getJson("/api/montajes/a/preview");
  expect(res.status).toBe(200);
  expect(res.body).toEqual({
    fps: 30, audio: "/media?p=%2Fmusica%2Fcancion.webm", audioTrimBefore: 12,
    items: [
      { uuid: "u1", kind: "video", file: "/media?p=%2Fp%2Fcache%2Foriginals%2Fa%20b.mov", trimBefore: 30 },
      { uuid: "u2", kind: "pair", file: "/media?p=%2Ffotos%2F1.jpg", pair_file: "/media?p=%2Ffotos%2F2.jpg" },
      { uuid: "u3", kind: "video", file: null },
    ],
  });
  fakeTm({ "props a --preview --json": { err: "Falta elegir la canción.", code: 2 } });
  expect(await getJson("/api/montajes/a/preview")).toEqual({ status: 409, body: { error: "Falta elegir la canción." } });
});

test("edits sends the page's storyboard changes to Claude as one message, with ask asking for a review", async () => {
  sessions.states.set("a", "ready");
  const bridge = await sse("/bridge/stream?slug=a", BRIDGE);
  const lines = ["Plano 4 pasa a Corto (4 tiempos).", "Plano 7 pasa a ser el 3."];
  expect((await post("/api/montajes/a/edits", { lines })).status).toBe(204);
  expect(await bridge.next()).toEqual({
    event: "channel",
    data: { content: `${HEADER}\n- ${lines[0]}\n- ${lines[1]}`, meta: { kind: "edited", step: "board" } },
  });
  expect((await post("/api/montajes/a/edits", { lines: [lines[0]], ask: true })).status).toBe(204);
  expect((await bridge.next())?.data.content).toBe(`${HEADER}\n- ${lines[0]}\n\n${ASK}`);

  for (const body of [{}, { lines: [] }, { lines: "x" }, { lines: ["ok", 3] }, { lines: ["  "] }]) {
    expect((await post("/api/montajes/a/edits", body)).status, JSON.stringify(body)).toBe(400);
  }
  expect(tmCalls()).toEqual([]); // nothing of this goes through tm or into the server's state
  expect(readState("a").feed).toEqual([]);
  expect(sessions.calls).toEqual([]);
  await nothingSentBefore(bridge);
  bridge.close();
});

test("each edit is one line of at most 300 characters, in the edits route and ahead of a message", async () => {
  sessions.states.set("a", "ready");
  const bridge = await sse("/bridge/stream?slug=a", BRIDGE);
  const long = "x".repeat(400);
  expect((await post("/api/montajes/a/edits", { lines: ["Plano 1\n\n pasa   a\tCorto.\n", long] })).status).toBe(204);
  expect((await bridge.next())?.data.content).toBe(`${HEADER}\n- Plano 1 pasa a Corto.\n- ${"x".repeat(300)}`);
  await post("/api/montajes/a/send", { kind: "message", text: "hola", edits: ["Plano 2\npasa a Largo."] });
  expect((await bridge.next())?.data.content).toBe(`${HEADER}\n- Plano 2 pasa a Largo.\n\nhola`);
  expect((await post("/api/montajes/a/edits", { lines: ["\n\t "] })).status).toBe(400);
  bridge.close();
});

test("edits shows at most 15 changes and says how many more there are", async () => {
  sessions.states.set("a", "ready");
  const bridge = await sse("/bridge/stream?slug=a", BRIDGE);
  const lines = Array.from({ length: 18 }, (_, i) => `Plano ${i + 1} pasa a Corto (4 tiempos).`);
  expect((await post("/api/montajes/a/edits", { lines })).status).toBe(204);
  const content: string = (await bridge.next())?.data.content;
  expect(content.split("\n")).toEqual([
    HEADER,
    ...lines.slice(0, 15).map((l) => `- ${l}`),
    "- y 3 cambios más (tm board a para verlo entero)",
  ]);
  bridge.close();
});

test("edits opens a closed session and is refused while quitting", async () => {
  expect((await post("/api/montajes/a/edits", { lines: ["Plano 1 pasa a Corto (4 tiempos)."] })).status).toBe(204);
  expect(sessions.calls).toEqual(["open a"]);
  sessions.stopping = true;
  expect((await post("/api/montajes/a/edits", { lines: ["x"] })).status).toBe(503);
});

test("a message can carry the page's storyboard changes ahead of it, in the same channel message", async () => {
  sessions.states.set("a", "ready");
  const bridge = await sse("/bridge/stream?slug=a", BRIDGE);
  const edits = ["Plano 2 pasa a Largo (12 tiempos)."];
  const res = await post("/api/montajes/a/send", { kind: "approve", text: "Storyboard aprobado.", step: "board", edits });
  expect(res.status).toBe(204);
  expect(await bridge.next()).toEqual({
    event: "channel",
    data: { content: `${HEADER}\n- ${edits[0]}\n\nStoryboard aprobado.`, meta: { kind: "approve", step: "board" } },
  });
  expect(readState("a").feed.map((f) => f.text)).toEqual(["Storyboard aprobado."]); // the feed keeps his words

  // no changes, or an empty list: the message goes alone
  await post("/api/montajes/a/send", { kind: "message", text: "uno", edits: [] });
  expect((await bridge.next())?.data.content).toBe("uno");
  // a malformed list is refused before anything is written or sent
  expect((await post("/api/montajes/a/send", { kind: "message", text: "dos", edits: "x" })).status).toBe(400);
  expect(readState("a").feed.map((f) => f.text)).toEqual(["Storyboard aprobado.", "uno"]);
  await nothingSentBefore(bridge);
  bridge.close();
});

test("Claude's changes to project.json reach the pages as a board; an app change is not sent twice", async () => {
  const file = join(projectDir("a"), "project.json");
  const first = tmBoard();
  const claude = tmBoard({ total_s: 12, warnings: [NOTICE] });
  fakeTm({
    "status a --json": scriptOnceClaudeSaved(join(projectDir("a"), "project.json")),
    "shot a 1 --bars 1 --json": { out: { said: "Plano 1 pasa a Corto (4 tiempos).", board: first }, touch: file },
    "board a --json": { out: claude },
  });
  const web = await sse("/api/events", COOKIE);
  expect((await openQuiet()).status).toBe(204);
  await waitFor(() => tmCalls().includes("status a --json")); // the one on opening has read project.json: before Claude saves

  // the app's own change: its board goes out once; the watcher sees the save and only re-reads the summary
  expect((await post("/api/montajes/a/board/bars", { n: 1, bars: 1 })).status).toBe(200);
  expect((await web.next())?.data).toMatchObject({ type: "board", board: { total_s: 8 } });
  expect((await web.next())?.data).toMatchObject({ type: "summary", slug: "a" });

  // Claude's change: summary, then the board as tm gave it (with its one-time notice)
  resave(file, CLAUDE_SAVED);
  expect((await web.next())?.data).toMatchObject({ type: "summary", slug: "a" });
  expect((await web.next())?.data).toEqual({ type: "board", slug: "a", board: webBoard(claude) });
  expect(tmCalls().filter((c) => c === "board a --json")).toHaveLength(1);
  web.close();
});

test("the watcher reads no board for a montaje without a script yet", async () => {
  fakeTm({ "status a --json": { out: { slug: "a", step: "music", shots: 0 } } });
  const web = await sse("/api/events", COOKIE);
  expect((await openQuiet()).status).toBe(204);
  resave(join(projectDir("a"), "project.json"));
  expect((await web.next())?.data).toMatchObject({ type: "summary", slug: "a" });
  await new Promise((r) => setTimeout(r, 300));
  expect(new Set(tmCalls())).toEqual(new Set(["status a --json"])); // (once on opening, once for the watcher)
  web.close();
});

test("/media serves the songs (.webm) as audio", async () => {
  mkdirSync(join(home, "musica"), { recursive: true });
  writeFileSync(join(home, "musica", "cancion.webm"), "webm");
  const res = await fetch(`${url}/media?p=${encodeURIComponent(join(home, "musica", "cancion.webm"))}`, {
    headers: COOKIE,
  });
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("audio/webm");
  expect(await res.text()).toBe("webm");
});

test("/media serves the previews of shared photos, and nothing a link there points to outside it", async () => {
  const realHome = process.env.HOME;
  const fakeHome = realpathSync(mkdtempSync(join(tmpdir(), "tm-home-"))); // compared as a literal, real path
  const library = join(fakeHome, "Pictures", "Photos Library.photoslibrary");
  const shared = join(library, "scopes", "syndication", "resources", "derivatives", "masters");
  const album = join(library, "scopes", "cloudsharing", "resources", "derivatives", "masters");
  // macOS 26 keeps a shared album's previews as a CollectionShare (tm/photos_source.py, _collectionshare_masters)
  const share = join(library, "scopes", "collectionshare", "resources", "derivatives", "masters", "8");
  const originals = join(library, "originals");
  mkdirSync(shared, { recursive: true });
  mkdirSync(album, { recursive: true });
  mkdirSync(share, { recursive: true });
  writeFileSync(join(share, "82ABB9DE_4_5005_c.jpeg"), "share");
  mkdirSync(originals, { recursive: true });
  writeFileSync(join(shared, "foto.jpeg"), "shared");
  writeFileSync(join(album, "foto.jpeg"), "album");
  writeFileSync(join(originals, "foto.heic"), "original");
  symlinkSync(join(originals, "foto.heic"), join(shared, "link.heic"));
  const media = (p: string) => fetch(`${url}/media?p=${encodeURIComponent(p)}`, { headers: COOKIE });
  process.env.HOME = fakeHome;
  try {
    const ok = await media(join(shared, "foto.jpeg"));
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("shared");
    const fromAlbum = await media(join(album, "foto.jpeg")); // a shared album's photo
    expect(fromAlbum.status).toBe(200);
    expect(await fromAlbum.text()).toBe("album");
    const fromShare = await media(join(share, "82ABB9DE_4_5005_c.jpeg"));
    expect([fromShare.status, await fromShare.text()]).toEqual([200, "share"]);
    for (const p of [join(shared, "link.heic"), join(originals, "foto.heic")]) {
      const res = await media(p);
      expect(res.status, p).toBe(403);
      await res.arrayBuffer();
    }
  } finally {
    process.env.HOME = realHome;
  }
});

test("a path that already is a /media URL is not turned into one again", () => {
  const board = { ready: true, missing: null, needs_normalize: false, warnings: [], shots: [shot(1)] } as any;
  const once = forWeb(board);
  expect(once.shots[0].thumb).toBe("/media?p=%2Ffotos%2F1.jpg");
  expect(forWeb(once)).toEqual(once);
  const props = previewForWeb({ audio: "/a.webm", items: [{ file: "/v.mov", pair_file: null }] });
  expect(previewForWeb(props)).toEqual(props);
});

// ---- Storyboard prepared on open (fake tm) ----

/** Waits (up to 3 s) until `ok()` holds: the background read runs after the open answered. */
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 120 && !ok(); i++) await new Promise((r) => setTimeout(r, 25));
};
const boardCalls = () => tmCalls().filter((c) => c === "board a --json");
/** Opens montaje a once its folder is quiet: macOS still reports the file written a moment ago to a new watcher. */
const openQuiet = async () => {
  await new Promise((r) => setTimeout(r, 400));
  return post("/api/montajes/a/open", {});
};

test("opening a montaje with a script reads its board once in the background, and a GET during the read shares it", async () => {
  fakeTm({ "status a --json": { out: { shots: 3 } }, "board a --json": { out: tmBoard(), sleep: 500 } });
  expect((await openQuiet()).status).toBe(204);
  expect(sessions.calls).toEqual(["open a"]);
  await until(() => boardCalls().length === 1);
  const res = await getJson("/api/montajes/a/board"); // while tm is still working
  expect(res.body).toEqual(webBoard(tmBoard()));
  expect(boardCalls()).toHaveLength(1);
});

test("the board read ahead of time is what the first GET gets, with tm's one-time notices", async () => {
  fakeTm({
    "status a --json": { out: { shots: 3 } },
    "board a --json": [{ out: tmBoard({ warnings: [NOTICE] }) }, { out: tmBoard() }],
  });
  await openQuiet();
  await until(() => boardCalls().length === 1);
  await new Promise((r) => setTimeout(r, 200)); // the read is over
  const first = await getJson("/api/montajes/a/board");
  expect(first.body.warnings).toEqual([NOTICE]); // tm hands it out once: the read ahead must not eat it
  expect(tmCalls()).toEqual(["status a --json", "board a --json"]);
});

test("a change to the project drops the board read ahead of time", async () => {
  fakeTm({
    "status a --json": { out: { shots: 3 } },
    "board a --json": [{ out: tmBoard({ total_s: 8 }) }, { out: tmBoard({ total_s: 9 }) }],
    "shot a 1 --bars 1 --json": { out: { said: "", board: tmBoard({ total_s: 9 }) } },
  });
  await openQuiet();
  await until(() => boardCalls().length === 1);
  await new Promise((r) => setTimeout(r, 200));
  await post("/api/montajes/a/board/bars", { n: 1, bars: 1 });
  const res = await getJson("/api/montajes/a/board");
  expect(res.body.total_s).toBe(9);
});

test("a project.json change after the board was read ahead of time still leaves tm's notice to the next GET", async () => {
  fakeTm({
    "status a --json": { out: { shots: 3 } },
    "board a --json": [{ out: tmBoard({ warnings: [NOTICE] }) }, { out: tmBoard({ total_s: 9 }) }],
  });
  await openQuiet();
  await until(() => boardCalls().length === 1);
  await new Promise((r) => setTimeout(r, 300)); // warm is filled
  const web = await sse("/api/events", COOKIE);
  resave(join(projectDir("a"), "project.json")); // the watcher drops it and reads on its own
  expect((await web.next())?.data).toMatchObject({ type: "summary" });
  await until(() => boardCalls().length === 2);
  const res = await getJson("/api/montajes/a/board");
  expect(res.body.warnings).toEqual([NOTICE]);
  expect(res.body.total_s).toBe(9);
  web.close();
});

test("a notice the watcher's board took stays owed to the Storyboard's GET on mount", async () => {
  fakeTm({
    "status a --json": { out: { shots: 3 } },
    "board a --json": [{ out: tmBoard() }, { out: tmBoard({ warnings: [NOTICE] }) }, { out: tmBoard({ total_s: 9 }) }],
  });
  await openQuiet();
  await until(() => boardCalls().length === 1);
  await new Promise((r) => setTimeout(r, 300));
  const web = await sse("/api/events", COOKIE);
  resave(join(projectDir("a"), "project.json")); // tm music choose: the user is in Conversación, nobody reads the board
  expect((await web.next())?.data).toMatchObject({ type: "summary" });
  expect((await web.next())?.data).toMatchObject({ type: "board", board: { warnings: [NOTICE] } });
  const res = await getJson("/api/montajes/a/board"); // he opens the Storyboard
  expect(res.body.warnings).toEqual([NOTICE]);
  expect((await getJson("/api/montajes/a/board")).body.warnings).toEqual([]); // once
  web.close();
});

test("opening again reads again, and a board read before a stopped watcher leaves its notice to the next GET", async () => {
  fakeTm({
    "status a --json": { out: { shots: 3 } },
    "board a --json": [{ out: tmBoard({ warnings: [NOTICE] }) }, { out: tmBoard({ total_s: 9 }) }],
  });
  await openQuiet();
  await until(() => boardCalls().length === 1);
  await new Promise((r) => setTimeout(r, 300));
  hub.sessionEnded("a"); // the session (and its watcher) is gone
  await post("/api/montajes/a/open", {});
  await until(() => boardCalls().length === 2);
  await new Promise((r) => setTimeout(r, 300));
  const res = await getJson("/api/montajes/a/board");
  expect(res.body).toMatchObject({ total_s: 9, warnings: [NOTICE] });
  expect(boardCalls()).toHaveLength(2);
});

test("opening a montaje without a script reads no board", async () => {
  fakeTm({ "status a --json": { out: { shots: 0 } } });
  expect((await openQuiet()).status).toBe(204);
  await until(() => tmCalls().length >= 1);
  await new Promise((r) => setTimeout(r, 300));
  expect(tmCalls()).toEqual(["status a --json"]);
});

test("a failed read ahead of time is silent, and the next GET reads again", async () => {
  fakeTm({ "status a --json": { out: { shots: 3 } }, "board a --json": [{ code: 1, err: "boom" }, { out: tmBoard() }] });
  expect((await openQuiet()).status).toBe(204);
  await until(() => boardCalls().length === 1);
  await new Promise((r) => setTimeout(r, 200));
  expect((await getJson("/api/montajes/a/board")).status).toBe(200);
  expect(boardCalls()).toHaveLength(2);
});

// ---- a new montaje (draft), Empezar and the pantry ----

const del = (path: string) => fetch(url + path, { method: "DELETE", headers: COOKIE });
const startedAs = (text: string, slug: string) =>
  `Albert quiere un montaje nuevo: «${text}». Busca el material (paso 1 de la skill) y crea el proyecto como ${slug} con \`--title\`: un nombre corto de 2 a 4 palabras, sacado de lo que pide y de lo que encuentres y distinto del de sus otros montajes (por ejemplo «Marruecos con amigos» o «Cumple de Laia»); cuando lo tengas, \`ready\` en el paso \`nuevo\`.`;

test("a new montaje: the slug comes from the text (no accents, hyphens, 40 characters) and clashes get -2, -3", async () => {
  const slugs: string[] = [];
  for (const text of ["Escapada a Sóller: ¡Mallorca!", "Escapada a Sóller: ¡Mallorca!", "Escapada a Sóller: ¡Mallorca!"]) {
    const res = await post("/api/montajes", { text });
    expect(res.status).toBe(200);
    slugs.push(((await res.json()) as any).slug);
  }
  expect(slugs).toEqual(["escapada-a-soller-mallorca", "escapada-a-soller-mallorca-2", "escapada-a-soller-mallorca-3"]);
  const long = "Un viaje larguísimo por toda la costa del Mediterráneo en verano";
  const one = ((await (await post("/api/montajes", { text: long })).json()) as any).slug;
  expect(one).toBe("un-viaje-larguisimo-por-toda-la-costa-de");
  expect(one.length).toBeLessThanOrEqual(40);
  const two = ((await (await post("/api/montajes", { text: long })).json()) as any).slug;
  expect(two).toBe("un-viaje-larguisimo-por-toda-la-costa-2");
  expect(two.length).toBeLessThanOrEqual(40);
  expect(((await (await post("/api/montajes", { text: "¿¿??" })).json()) as any).slug).toBe("montaje");
  // a montaje that already exists is a clash too
  expect(((await (await post("/api/montajes", { text: "a" })).json()) as any).slug).toBe("a-2");
});

test("a new montaje needs text, a token and an allowed Origin", async () => {
  for (const body of [{}, { text: "" }, { text: "   " }, { text: 3 }]) {
    expect((await post("/api/montajes", body)).status, JSON.stringify(body)).toBe(400);
  }
  expect((await post("/api/montajes", { text: "x" }, {})).status).toBe(403);
  expect((await post("/api/montajes", { text: "x" }, { ...COOKIE, origin: "http://evil.example" })).status).toBe(403);
  expect(sessions.calls).toEqual([]);
});

test("a new montaje is a draft: its session opens and Claude is told to look for the material", async () => {
  const res = await post("/api/montajes", { text: "Roma con Marta" });
  expect(((await res.json()) as any).slug).toBe("roma-con-marta");
  expect(sessions.calls).toEqual(["open roma-con-marta"]);
  expect(readState("roma-con-marta").draft).toMatchObject({ text: "Roma con Marta" });
  const bridge = await sse("/bridge/stream?slug=roma-con-marta", BRIDGE);
  expect(await bridge.next()).toEqual({
    event: "channel",
    data: { content: startedAs("Roma con Marta", "roma-con-marta"), meta: { kind: "start", step: "nuevo" } },
  });
  bridge.close();
});

test("a draft is listed as a montaje, opens without a project and the bridge may talk for it", async () => {
  fakeTm({ "list --json": { out: [{ slug: "a", step: "board" }] } });
  await post("/api/montajes", { text: "Roma" });
  const list = await getJson("/api/montajes");
  expect(list.body).toMatchObject([
    { slug: "roma", draft: true, text: "Roma", step: "nuevo", pending: 0 },
    { slug: "a", step: "board", pending: 0 },
  ]);
  expect(list.body[1].draft).toBeUndefined();
  const open = await getJson("/api/montajes/roma");
  expect(open.status).toBe(200);
  expect(open.body).toMatchObject({ summary: null, app: { draft: { text: "Roma" } }, session: { state: "off" } });
  expect((await post("/api/montajes/roma/open", {})).status).toBe(204);
  const tool = await post("/bridge/tool", { slug: "roma", name: "status", args: { text: "Buscando" } }, BRIDGE);
  expect(tool.status).toBe(200);
  expect(readState("roma").feed).toMatchObject([{ kind: "status", text: "Buscando" }]);
  // once the project exists it is a montaje, not a draft
  writeFileSync(join(projectDir("roma"), "project.json"), "{}");
  fakeTm({ "list --json": { out: [{ slug: "roma", step: "nuevo" }] }, "status roma --json": { out: { slug: "roma", step: "nuevo" } } });
  const later = await getJson("/api/montajes");
  expect(later.body).toMatchObject([{ slug: "roma", step: "nuevo" }]);
  expect(later.body[0].draft).toBeUndefined();
  expect((await getJson("/api/montajes/roma")).body.summary).toEqual({ slug: "roma", step: "nuevo" });
  expect((await getJson("/api/montajes/nope")).status).toBe(404);
});

test("a draft whose session ends without a project keeps a notice, tells the pages and can be deleted", async () => {
  await post("/api/montajes", { text: "Roma" });
  const web = await sse("/api/events", COOKIE);
  hub.sessionEnded("roma");
  expect((await web.next())?.data).toEqual({
    type: "draft",
    slug: "roma",
    draft: expect.objectContaining({ text: "Roma", notice: "Claude no llegó a crear el montaje." }),
  });
  web.close();
  fakeTm({ "list --json": { out: [] } });
  expect((await getJson("/api/montajes")).body[0]).toMatchObject({ slug: "roma", draft: true, notice: "Claude no llegó a crear el montaje." });
  await post("/api/montajes/roma/open", {}); // trying again clears it
  expect(readState("roma").draft?.notice).toBeUndefined();
  hub.sessionEnded("a"); // a montaje with a project is not a draft: nothing is written
  expect(existsSync(join(projectDir("a"), "app.json"))).toBe(false);

  const gone = await del("/api/montajes/roma");
  expect(gone.status).toBe(204);
  expect(existsSync(projectDir("roma"))).toBe(false);
  expect(sessions.calls).toContain("stop roma");
  expect((await del("/api/montajes/roma")).status).toBe(404);
});

test("only a draft without material can be deleted", async () => {
  expect((await del("/api/montajes/a")).status).toBe(409); // not one the user started from the app
  expect(existsSync(join(projectDir("a"), "project.json"))).toBe(true);
  await post("/api/montajes", { text: "Roma" });
  writeFileSync(join(projectDir("roma"), "project.json"), JSON.stringify({ assets: [{ uuid: "U1" }] }));
  expect((await del("/api/montajes/roma")).status).toBe(409);
  expect(existsSync(projectDir("roma"))).toBe(true);
  expect((await fetch(`${url}/api/montajes/b`, { method: "DELETE" })).status).toBe(403);
});

test("source passes the dates to tm and answers its words and the summary; a refusal is a 409", async () => {
  fakeTm({
    "source a --from 2026-05-01 --to 2026-05-04": { out: "12 elementos nuevos\nEl plano 2 se queda aunque es de fuera de las fechas.\n" },
    "status a --json": { out: { slug: "a", step: "nuevo" } },
    "source a --from 2026-06-05 --to 2026-06-01": { code: 2, err: "Las fechas no pueden ser al revés: «desde» tiene que ser anterior a «hasta»." },
  });
  const ok = await post("/api/montajes/a/source", { from: "2026-05-01", to: "2026-05-04" });
  expect(ok.status).toBe(200);
  expect(await ok.json()).toEqual({
    said: "12 elementos nuevos\nEl plano 2 se queda aunque es de fuera de las fechas.",
    summary: { slug: "a", step: "nuevo" },
  });
  const refused = await post("/api/montajes/a/source", { from: "2026-06-05", to: "2026-06-01" });
  expect(refused.status).toBe(409);
  expect(((await refused.json()) as any).error).toBe("Las fechas no pueden ser al revés: «desde» tiene que ser anterior a «hasta».");
  for (const body of [{}, { from: "ayer", to: "2026-05-04" }, { from: "2026-05-01" }]) {
    expect((await post("/api/montajes/a/source", body)).status, JSON.stringify(body)).toBe(400);
  }
  expect((await post("/api/montajes/zzz/source", { from: "2026-05-01", to: "2026-05-04" })).status).toBe(404);
});

const startReplies = (extra: Record<string, unknown> = {}) => {
  const file = join(projectDir("a"), "musts.json");
  fakeTm({
    "set a --kind trailer --seconds 60": { out: "Tráiler de 60 s" },
    "set a --kind summary --seconds 180": { out: "Resumen de 180 s" },
    "set a --kind trailer --seconds 45": { out: "Tráiler de 45 s" },
    "set a --kind summary --seconds 150": { out: "Resumen de 150 s" },
    [`must a ${file}`]: { out: "ok" },
    ...extra,
  });
  return file;
};

test("start sets the kind, saves the musts and then tells Claude, with and without musts", async () => {
  const file = startReplies();
  sessions.states.set("a", "ready");
  const bridge = await sse("/bridge/stream?slug=a", BRIDGE);
  const musts = ["La Sagrada Familia", "  ", "El atardecer\nLa paella"];
  expect((await post("/api/montajes/a/start", { kind: "trailer", seconds: 60, musts })).status).toBe(204);
  expect(tmCalls()).toEqual(["set a --kind trailer --seconds 60", `must a ${file}`]);
  expect(JSON.parse(readFileSync(join(fakeDir, "files"), "utf8"))).toEqual([
    { text: "La Sagrada Familia" },
    { text: "El atardecer" },
    { text: "La paella" },
  ]);
  expect(existsSync(file)).toBe(false);
  const said = (what: string, list: string) =>
    `Albert empieza: ${what}. No puede faltar: ${list}. Sigue con el material (paso 2): descríbelo todo y propón la despensa con \`tm pantry --propose\`; cuando la tengas, \`ready\` en el paso \`material\`.`;
  expect((await bridge.next())?.data).toEqual({
    content: said("Tráiler de 60 s", "La Sagrada Familia; El atardecer; La paella"),
    meta: { kind: "start", step: "material" },
  });
  const again = () => updateState("a", (s) => void delete s.started); // a second start is refused (own test)
  again();
  await post("/api/montajes/a/start", { kind: "summary", seconds: 180 });
  expect((await bridge.next())?.data.content).toBe(said("Resumen de 3 min", "nada en concreto"));
  again();
  await post("/api/montajes/a/start", { kind: "other", seconds: 45, musts: [] });
  expect((await bridge.next())?.data.content).toBe(said("Tráiler de 45 s", "nada en concreto"));
  again();
  await post("/api/montajes/a/start", { kind: "other", seconds: 150, musts: [] });
  expect((await bridge.next())?.data.content).toBe(said("Resumen de 150 s", "nada en concreto"));
  expect(tmCalls().filter((c) => c.startsWith("set "))).toEqual([
    "set a --kind trailer --seconds 60",
    "set a --kind summary --seconds 180",
    "set a --kind trailer --seconds 45", // «other»: a trailer under two minutes, a summary from there on
    "set a --kind summary --seconds 150",
  ]);
  bridge.close();
});

test("start with «Vertical» sets the format with the kind, and Claude hears it", async () => {
  startReplies({ "set a --kind trailer --seconds 60 --format vertical": { out: "Tráiler de 60 s, vertical (9:16)" } });
  sessions.states.set("a", "ready");
  const bridge = await sse("/bridge/stream?slug=a", BRIDGE);
  expect((await post("/api/montajes/a/start", { kind: "trailer", seconds: 60, musts: [], format: "vertical" })).status).toBe(204);
  expect(tmCalls()[0]).toBe("set a --kind trailer --seconds 60 --format vertical");
  expect((await bridge.next())?.data.content).toMatch(
    /^Albert empieza: Tráiler de 60 s, en vertical \(9:16, para historias de Instagram\)\. No puede faltar: nada en concreto\./,
  );
  bridge.close();
  for (const format of ["cuadrado", 1]) {
    updateState("a", (s) => void delete s.started);
    expect((await post("/api/montajes/a/start", { kind: "trailer", seconds: 60, format })).status).toBe(400);
  }
});

// what Claude hears to start the material of a montaje made with «Otro montaje» (its draft says the collection)
const SIBLING_BEGIN =
  "Albert empieza: Tráiler de 30 s. No puede faltar: nada en concreto. Sigue con el material (paso 2): ya está descrito, completa solo lo que falte. Propón la despensa partiendo de la que Albert dio por buena en un montaje hermano de la colección marruecos (`tm collections --json` los lista; su despensa, con `tm pantry <hermano> --json --only in`), recortada a la duración de este (su `fit`), con `tm pantry --propose`; cuando la tengas, `ready` en el paso `material`.";

test("«Otro montaje» starts its despensa from the one the user approved in a sibling, cut to its own length", async () => {
  startReplies({ "set a --kind trailer --seconds 30": { out: "Tráiler de 30 s" } });
  updateState("a", (s) => void (s.draft = { text: "Un tráiler de 30 segundos", at: "x", in: "marruecos" }));
  sessions.states.set("a", "ready");
  const bridge = await sse("/bridge/stream?slug=a", BRIDGE);
  expect((await post("/api/montajes/a/start", { kind: "trailer", seconds: 30, musts: [] })).status).toBe(204);
  expect((await bridge.next())?.data.content).toBe(SIBLING_BEGIN);
  bridge.close();
});

test("a started «Otro montaje» gets the same «Albert empieza» again, from its sibling's despensa", async () => {
  writeProject("a", begun({ kind: "trailer", target_seconds: 30 }));
  updateState("a", (s) => {
    s.draft = { text: "Un tráiler de 30 segundos", at: "x", in: "marruecos" };
    s.started = "2026-12-01T10:00:00Z";
  });
  expect((await post("/api/montajes/a/open", {})).status).toBe(204);
  const frames = (hub as any).queues.get("a") as string[];
  expect(frameOf(frames[0]).content).toBe(SIBLING_BEGIN.replace("nada en concreto", "La cena; El salto")); // begun()'s musts
});

test("start with «Horizontal» on a montage Claude made vertical makes it horizontal again", async () => {
  startReplies({ "set a --kind trailer --seconds 60 --format horizontal": { out: "Tráiler de 60 s" } });
  expect((await post("/api/montajes/a/start", { kind: "trailer", seconds: 60, musts: [], format: "horizontal" })).status).toBe(204);
  expect(tmCalls()[0]).toBe("set a --kind trailer --seconds 60 --format horizontal");
});

test("a started vertical montage gets «Albert empieza» again, still vertical, from what tm saved", async () => {
  writeProject("a", begun({ kind: "trailer", target_seconds: 60, format: "vertical" }));
  updateState("a", (s) => void (s.started = "2026-12-01T10:00:00Z"));
  expect((await post("/api/montajes/a/open", {})).status).toBe(204);
  const frames = (hub as any).queues.get("a") as string[];
  expect(frameOf(frames[0]).content).toMatch(/^Albert empieza: Tráiler de 60 s, en vertical \(9:16/);
});

test("start rejects what is not a kind and seconds, and sends nothing when tm refuses", async () => {
  startReplies({ "set a --kind trailer --seconds 60": { code: 2, err: "La duración tiene que ser un número de segundos mayor que 0." } });
  const bad = [{}, { kind: "movie", seconds: 60 }, { kind: "trailer", seconds: 0 }, { kind: "trailer", seconds: "60" }, { kind: "trailer", seconds: 60, musts: "x" }];
  for (const body of bad) expect((await post("/api/montajes/a/start", body)).status, JSON.stringify(body)).toBe(400);
  expect(tmCalls()).toEqual([]);
  const res = await post("/api/montajes/a/start", { kind: "trailer", seconds: 60 });
  expect(res.status).toBe(409);
  expect(tmCalls()).toEqual(["set a --kind trailer --seconds 60"]); // must was not called
  expect(sessions.calls).toEqual([]);
});

test("start records when the user started, in app.json and to the pages; a refused start records nothing", async () => {
  startReplies({ "set a --kind summary --seconds 180": { code: 2, err: "No." } });
  expect((await post("/api/montajes/a/start", { kind: "summary", seconds: 180 })).status).toBe(409);
  expect(readState("a").started).toBeUndefined();
  const web = await sse("/api/events", COOKIE);
  expect((await post("/api/montajes/a/start", { kind: "trailer", seconds: 60 })).status).toBe(204);
  const { started } = readState("a");
  expect(Number.isNaN(Date.parse(started ?? ""))).toBe(false);
  expect((await web.next())?.data).toEqual({ type: "started", slug: "a", started });
  web.close();
  fakeTm({ "status a --json": { out: { slug: "a", step: "material" } } });
  expect((await getJson("/api/montajes/a")).body.app.started).toBe(started); // the page reads it with the montaje
});

test("a second start is refused with a 409, touches nothing and tells Claude nothing", async () => {
  startReplies();
  expect((await post("/api/montajes/a/start", { kind: "trailer", seconds: 60 })).status).toBe(204);
  const { started } = readState("a");
  const calls = tmCalls().length;
  sessions.calls.length = 0;
  const res = await post("/api/montajes/a/start", { kind: "summary", seconds: 180 });
  expect(res.status).toBe(409);
  expect(((await res.json()) as any).error).toBe("Ya has empezado este montaje.");
  expect(tmCalls()).toHaveLength(calls);
  expect(sessions.calls).toEqual([]);
  expect(readState("a").started).toBe(started);
});

test("two starts at once (two tabs, a double tap): one starts, the other is a 409, Claude hears it once", async () => {
  // the first start's tm call is slow, so both pass the check before either has recorded anything
  startReplies({ "set a --kind trailer --seconds 60": { out: "Tráiler de 60 s", sleep: 300 } });
  sessions.states.set("a", "ready");
  const bridge = await sse("/bridge/stream?slug=a", BRIDGE);
  const [one, two] = await Promise.all([
    post("/api/montajes/a/start", { kind: "trailer", seconds: 60 }),
    post("/api/montajes/a/start", { kind: "summary", seconds: 180 }),
  ]);
  expect([one.status, two.status].sort()).toEqual([204, 409]);
  expect(((await (one.status === 409 ? one : two).json()) as any).error).toBe("Ya has empezado este montaje.");
  expect(tmCalls().filter((c) => c.startsWith("set "))).toEqual(["set a --kind trailer --seconds 60"]);
  expect((await bridge.next())?.data.content).toMatch(/^Albert empieza: Tráiler de 60 s\./);
  await post("/api/montajes/a/send", { kind: "message", text: "fin" }); // the next thing Claude hears is this, not a second start
  expect((await bridge.next())?.data.content).toBe("fin");
  bridge.close();
});

test("the list and the detail carry the name the user gave the montaje and whether they started it", async () => {
  fakeTm({ "list --json": { out: [{ slug: "a", step: "material" }, { slug: "b", step: "board" }] }, "status a --json": { out: { slug: "a" } } });
  updateState("a", (s) => {
    s.draft = { text: "Roma con los primos", at: "2026-12-01T10:00:00Z" };
    s.started = "2026-12-02T10:00:00Z";
  });
  writeFileSync(join(projectDir("a"), "project.json"), "{}");
  const list = await getJson("/api/montajes");
  expect(list.body).toEqual([
    { slug: "a", step: "material", pending: 0, title: "Roma con los primos", started: "2026-12-02T10:00:00Z" },
    { slug: "b", step: "board", pending: 0 },
  ]);
  expect((await getJson("/api/montajes/a")).body.title).toBe("Roma con los primos");
});

test("set changes only the length: tm's words and the summary back, nothing to Claude; a refusal is a 409", async () => {
  fakeTm({
    "set a --seconds 40": { out: "Tráiler de 40 s\n" },
    "status a --json": { out: { slug: "a", target_seconds: 40 } },
    "set a --seconds 7": { code: 2, err: "No se puede." },
  });
  const ok = await post("/api/montajes/a/set", { seconds: 40 });
  expect(ok.status).toBe(200);
  expect(await ok.json()).toEqual({ said: "Tráiler de 40 s", summary: { slug: "a", target_seconds: 40 } });
  expect(sessions.calls).toEqual([]);
  const refused = await post("/api/montajes/a/set", { seconds: 7 });
  expect(refused.status).toBe(409);
  expect(((await refused.json()) as any).error).toBe("No se puede.");
  for (const body of [{}, { seconds: "40" }, { seconds: 0 }, { seconds: -3 }, { kind: "movie" }, { kind: "other" }]) {
    expect((await post("/api/montajes/a/set", body)).status, JSON.stringify(body)).toBe(400);
  }
  expect(tmCalls()).toEqual(["set a --seconds 40", "status a --json", "set a --seconds 7"]);
  expect((await post("/api/montajes/a/set", { seconds: 40 }, {})).status).toBe(403);
});

test("set also switches the kind (Tráiler / Resumen), alone or with the length", async () => {
  fakeTm({
    "set a --kind summary": { out: "Resumen de 60 s\n" },
    "set a --kind trailer --seconds 60": { out: "Tráiler de 60 s\n" },
    "status a --json": { out: { slug: "a", kind: "summary" } },
  });
  const res = await post("/api/montajes/a/set", { kind: "summary" });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ said: "Resumen de 60 s", summary: { slug: "a", kind: "summary" } });
  expect((await post("/api/montajes/a/set", { kind: "trailer", seconds: 60 })).status).toBe(200);
  expect(tmCalls()).toEqual(["set a --kind summary", "status a --json", "set a --kind trailer --seconds 60", "status a --json"]);
  expect(sessions.calls).toEqual([]);
});

const thumbOf = (p: string) => `/media?p=${encodeURIComponent(p)}`;
const pantryView = (over: Record<string, unknown> = {}, thumb: string | null = "/tmp/t/1.jpg") => ({
  kind: "trailer", target_s: 60, fit: 12, total: 30, photos: 20, videos: 10, count: 14, sure: 3, verdict: "just", ok: false,
  days: [{ day: "2026-05-01", total: 30, count: 14, items: [{ uuid: "U1", kind: "photo", thumb, pantry: true, sure: false, group: "g1", best: true, duration: null }] }],
  ...over,
});
const pantryWeb = (v: ReturnType<typeof pantryView>) => ({
  ...v,
  days: [{ ...v.days[0], items: [{ ...v.days[0].items[0], thumb: v.days[0].items[0].thumb ? thumbOf(v.days[0].items[0].thumb) : null }] }],
});

test("GET pantry forwards tm's view with thumbs as /media URLs, and the day and limit", async () => {
  fakeTm({
    "pantry a --json": { out: pantryView() },
    "pantry a --json --day 2026-05-01 --limit 20": { out: pantryView({ count: 1 }, null) },
  });
  const all = await getJson("/api/montajes/a/pantry");
  expect(all.body).toEqual(pantryWeb(pantryView()));
  expect(all.body.fit).toBe(12); // tm's own, not recomputed
  const day = await getJson("/api/montajes/a/pantry?day=2026-05-01&limit=20");
  expect(day.body.days[0].items[0].thumb).toBeNull();
  expect((await getJson("/api/montajes/a/pantry?limit=0")).status).toBe(400);
  expect((await getJson("/api/montajes/a/pantry?day=--add")).status).toBe(400);
  expect((await getJson("/api/montajes/zzz/pantry")).status).toBe(404);
});

test("GET pantry passes the filter (only in or out) to tm, and refuses any other", async () => {
  fakeTm({ "pantry a --json --limit 10 --only out": { out: pantryView({ count: 3 }) } });
  expect((await getJson("/api/montajes/a/pantry?limit=10&only=out")).body.count).toBe(3);
  expect((await getJson("/api/montajes/a/pantry?only=todo")).status).toBe(400);
  expect(tmCalls()).toEqual(["pantry a --json --limit 10 --only out"]);
});

test("pantry changes: one order each, in series, the view for the page and an event for all", async () => {
  const first = pantryView({ count: 15 });
  fakeTm({
    "pantry a --add U1 U2 --json": { out: first, sleep: 200 },
    "pantry a --sure U1 --json": { out: pantryView({ sure: 4 }) },
    "pantry a --remove U9 --json": { code: 2, err: "U9 es de un plano del montaje: quítalo antes del plano." },
  });
  const web = await sse("/api/events", COOKIE);
  const [one, two] = await Promise.all([
    post("/api/montajes/a/pantry", { add: ["U1", "U2"] }),
    post("/api/montajes/a/pantry", { sure: ["U1"] }),
  ]);
  expect(await one.json()).toEqual(pantryWeb(first));
  expect(((await two.json()) as any).sure).toBe(4);
  expect(tmCalls()).toEqual(["pantry a --add U1 U2 --json", "pantry a --sure U1 --json"]);
  expect((await web.next())?.data).toEqual({ type: "pantry", slug: "a", count: 15, sure: 3, verdict: "just", ok: false });
  web.close();

  const refused = await post("/api/montajes/a/pantry", { remove: ["U9"] });
  expect(refused.status).toBe(409);
  expect(((await refused.json()) as any).error).toBe("U9 es de un plano del montaje: quítalo antes del plano.");
  for (const body of [{}, { add: [] }, { add: "U1" }, { add: ["U1"], sure: ["U2"] }, { add: ["--ok"] }, { add: [1] }]) {
    expect((await post("/api/montajes/a/pantry", body)).status, JSON.stringify(body)).toBe(400);
  }
  expect(tmCalls()).toHaveLength(3);
});

test("ok marks the pantry done and tells Claude how many, how many for sure and how many shots fit", async () => {
  fakeTm(pantryOk([{ text: "La cena" }]));
  sessions.states.set("a", "ready");
  const bridge = await sse("/bridge/stream?slug=a", BRIDGE);
  const res = await post("/api/montajes/a/pantry/ok", {});
  expect(res.status).toBe(200);
  expect(((await res.json()) as any).ok).toBe(true);
  expect((await bridge.next())?.data).toEqual({
    content:
      "Albert da por buena la despensa: 14 elementos (3 sí o sí) para 12 planos. Mírala con `tm pantry a --json` y sigue con los imprescindibles: localízalos y guárdalos con `tm must a archivo --searched`.",
    meta: { kind: "pantry-ok", step: "material" },
  });
  bridge.close();
});

/** `tm pantry --ok` as it saves: the pantry settled, with these musts. */
const pantryOk = (musts: { text: string }[]) => ({
  "pantry a --ok --json": {
    out: pantryView({ ok: true }),
    write: [join(projectDir("a"), "project.json"), JSON.stringify({ assets: [{ uuid: "U1", pantry: true }], pantry_ok: true, must_haves: musts, step: musts.length ? "must" : "listen" })],
  },
});

test("without musts, ok sends Claude on to Qué escuchar, which tm's step skips to", async () => {
  fakeTm(pantryOk([]));
  sessions.states.set("a", "ready");
  const bridge = await sse("/bridge/stream?slug=a", BRIDGE);
  expect((await post("/api/montajes/a/pantry/ok", {})).status).toBe(200);
  expect(((await bridge.next())?.data as any).content).toBe(
    "Albert da por buena la despensa: 14 elementos (3 sí o sí) para 12 planos. Mírala con `tm pantry a --json` y sigue con Qué escuchar: propón qué escuchar con `tm listen a --propose archivo`.",
  );
  bridge.close();
});

test("ok with Claude off opens him with the pantry message alone, without a step message rebuilt next to it", async () => {
  fakeTm(pantryOk([{ text: "La cena" }]));
  expect((await post("/api/montajes/a/pantry/ok", {})).status).toBe(200);
  expect(sessions.calls).toEqual(["open a"]);
  const frames = ((hub as any).queues.get("a") as string[]).map((f) => JSON.parse(f.split("\ndata: ")[1]).meta.kind);
  expect(frames).toEqual(["pantry-ok"]);
});

test("fill asks Claude to complete the pantry up to three times what fits, and changes nothing itself", async () => {
  fakeTm({ "pantry a --json": { out: pantryView() } });
  sessions.states.set("a", "ready");
  const bridge = await sse("/bridge/stream?slug=a", BRIDGE);
  expect((await post("/api/montajes/a/pantry/fill", {})).status).toBe(204);
  expect((await bridge.next())?.data).toEqual({
    content:
      "Completa la despensa con lo mejor del resto hasta unos 36 elementos, sin quitar nada de lo que Albert ha dejado, y avísame con `ready` en el paso `material`.",
    meta: { kind: "pantry-fill", step: "material" },
  });
  expect(tmCalls()).toEqual(["pantry a --json"]);
  bridge.close();
});

test("the new routes need the token and an allowed Origin, and a message for Claude wakes its session", async () => {
  for (const path of ["source", "start", "pantry", "pantry/ok", "pantry/fill"]) {
    expect((await post(`/api/montajes/a/${path}`, {}, {})).status, path).toBe(403);
    expect((await post(`/api/montajes/a/${path}`, {}, { ...COOKIE, origin: "http://evil.example" })).status, path).toBe(403);
  }
  expect((await fetch(`${url}/api/montajes/a/pantry`)).status).toBe(403);
  expect(tmCalls()).toEqual([]);
  fakeTm({ "pantry a --ok --json": { out: pantryView() } });
  await post("/api/montajes/a/pantry/ok", {});
  expect(sessions.calls).toEqual(["open a"]);
});

// ---- fix round 1 ----

test("opening a draft again after its session ended queues the start message once, from the saved text", async () => {
  await post("/api/montajes", { text: "Roma" });
  const queued = () => (hub as any).queues.get("roma") as string[] | undefined;
  expect(queued()).toHaveLength(1);
  const first = queued()![0];
  expect(first).toContain(startedAs("Roma", "roma"));
  hub.sessionEnded("roma");
  const bridge = await sse("/bridge/stream?slug=roma", BRIDGE); // drains the first one
  expect((await bridge.next())?.data.content).toBe(startedAs("Roma", "roma"));
  expect(sessions.calls).toEqual(["open roma"]);
  fakeTm({ "status roma --json": { code: 1, err: "no existe" } });
  expect((await post("/api/montajes/roma/open", {})).status).toBe(204); // retry: a new launch
  expect((await bridge.next())?.data).toEqual({
    content: startedAs("Roma", "roma"),
    meta: { kind: "start", step: "nuevo" },
  });
  sessions.states.set("roma", "ready"); // the session is up: opening again (a page reload) sends nothing
  await post("/api/montajes/roma/open", {});
  await nothingSentBefore2(bridge);
  expect(sessions.calls).toEqual(["open roma", "open roma", "open roma"]);
  expect(tmCalls()).toEqual([]); // a draft has no board to read ahead
  bridge.close();
});

const nothingSentBefore2 = async (bridge: Awaited<ReturnType<typeof sse>>) => {
  hub.toSession("roma", "marca", { kind: "message" });
  expect((await bridge.next())?.data.content).toBe("marca");
};

test("a new montaje's text is one line without «», cut at 400 characters, and the list shows what Claude got", async () => {
  const res = await post("/api/montajes", { text: `  Roma\n con «Marta»\t y ${"x".repeat(500)}` });
  const { slug } = (await res.json()) as any;
  const saved = readState(slug).draft!.text;
  expect(saved.startsWith('Roma con "Marta" y xxx')).toBe(true);
  expect(saved).toHaveLength(400);
  fakeTm({ "list --json": { out: [] } });
  expect((await getJson("/api/montajes")).body[0].text).toBe(saved);
  const bridge = await sse(`/bridge/stream?slug=${slug}`, BRIDGE);
  expect((await bridge.next())?.data.content).toBe(startedAs(saved, slug));
  bridge.close();
});

test("start cuts the musts: one line each without «», 200 characters, at most 12", async () => {
  const file = startReplies();
  const musts = [`«El atardecer»\n   en  la playa`, "y".repeat(300), ...Array.from({ length: 20 }, (_, i) => `m${i}`)];
  expect((await post("/api/montajes/a/start", { kind: "trailer", seconds: 60, musts })).status).toBe(204);
  const saved = JSON.parse(readFileSync(join(fakeDir, "files"), "utf8")) as { text: string }[];
  expect(saved).toHaveLength(12);
  expect(saved[0]).toEqual({ text: '"El atardecer"' });
  expect(saved[1]).toEqual({ text: "en la playa" });
  expect(saved[2].text).toHaveLength(200);
  expect(tmCalls()).toEqual(["set a --kind trailer --seconds 60", `must a ${file}`]);
});

test("start says what stayed saved when the musts fail", async () => {
  const file = startReplies();
  fakeTm({ "set a --kind trailer --seconds 60": { out: "ok" }, [`must a ${file}`]: { code: 2, err: "«x» no corresponde a un único elemento." } });
  const res = await post("/api/montajes/a/start", { kind: "trailer", seconds: 60, musts: ["x"] });
  expect(res.status).toBe(409);
  expect(((await res.json()) as any).error).toBe(
    "Guardé el tipo y la duración, pero no los imprescindibles: «x» no corresponde a un único elemento. Vuelve a pulsar Empezar.",
  );
  expect(existsSync(file)).toBe(false);
  expect(sessions.calls).toEqual([]);
});

test("pantry changes pass day and limit to tm and return the view with them", async () => {
  fakeTm({ "pantry a --sure U1 --day 2026-05-01 --limit 5 --json": { out: pantryView({ sure: 4 }) } });
  const res = await post("/api/montajes/a/pantry", { sure: ["U1"], day: "2026-05-01", limit: 5 });
  expect(res.status).toBe(200);
  expect(((await res.json()) as any).sure).toBe(4);
  expect((await post("/api/montajes/a/pantry", { sure: ["U1"], limit: 0 })).status).toBe(400);
  expect((await post("/api/montajes/a/pantry", { sure: ["U1"], day: "--ok" })).status).toBe(400);
  expect(tmCalls()).toHaveLength(1);
});

test("a range of changes is one order with every uuid, and answers with the page's filter", async () => {
  fakeTm({ "pantry a --remove U1 U2 U3 --limit 10 --only in --json": { out: pantryView({ count: 2 }) } });
  const res = await post("/api/montajes/a/pantry", { remove: ["U1", "U2", "U3"], limit: 10, only: "in" });
  expect(res.status).toBe(200);
  expect((await post("/api/montajes/a/pantry", { remove: ["U1"], only: "x" })).status).toBe(400);
  expect(tmCalls()).toEqual(["pantry a --remove U1 U2 U3 --limit 10 --only in --json"]);
});

test("ok answers with the page's own view: its limit, not every thumbnail", async () => {
  fakeTm({ "pantry a --ok --limit 10 --json": { out: pantryView({ ok: true }) } });
  const res = await post("/api/montajes/a/pantry/ok", { limit: 10 });
  expect(res.status).toBe(200);
  expect(((await res.json()) as any).ok).toBe(true);
  expect(tmCalls()).toEqual(["pantry a --ok --limit 10 --json", "free a --json"]); // then the videos that won't go in (collections.test.ts)
});

test("fill without a numeric fit is a 400 and tells Claude nothing", async () => {
  fakeTm({ "pantry a --json": { out: pantryView({ fit: null }) } });
  const res = await post("/api/montajes/a/pantry/fill", {});
  expect(res.status).toBe(400);
  expect(((await res.json()) as any).error).toBe("No sé cuánto material hace falta todavía.");
  expect(sessions.calls).toEqual([]);
});

// ---- fix round 2 ----

test("a start message a dead session never delivered is replaced, not doubled, when the draft is reopened", async () => {
  await post("/api/montajes", { text: "Roma" });
  hub.sessionEnded("roma"); // died before its bridge connected
  expect((await post("/api/montajes/roma/open", {})).status).toBe(204);
  const frames = (hub as any).queues.get("roma") as string[];
  expect(frames).toHaveLength(1);
  expect(frames[0]).toContain(startedAs("Roma", "roma"));
});

test("a cut never splits an emoji: text and musts are cut by code points", async () => {
  const { slug } = (await (await post("/api/montajes", { text: "a".repeat(399) + "😀bbb" })).json()) as any;
  expect(readState(slug).draft!.text).toBe("a".repeat(399) + "😀");
  startReplies();
  await post("/api/montajes/a/start", { kind: "trailer", seconds: 60, musts: ["b".repeat(199) + "😀ccc"] });
  expect(JSON.parse(readFileSync(join(fakeDir, "files"), "utf8"))).toEqual([{ text: "b".repeat(199) + "😀" }]);
});

// ---- final fix wave ----

/** project.json as tm would leave it, with only what the app reads. */
const writeProject = (slug: string, p: Record<string, unknown>) => {
  mkdirSync(projectDir(slug), { recursive: true });
  writeFileSync(join(projectDir(slug), "project.json"), JSON.stringify(p));
};
const APPROVED = "La selección ya está aprobada. Si quieres cambiarla, vuelve a abrir Material.";
const frameOf = (frame: string) => JSON.parse(frame.split("\ndata: ")[1]);

for (const [why, p] of [
  ["the pantry is approved", { assets: [{ uuid: "U1", pantry: true }], pantry_ok: true, edit: null }],
  ["an older montaje already has a script", { assets: [{ uuid: "U1" }], pantry_ok: false, edit: { items: [] } }],
] as const) {
  test(`once ${why}, the material is settled: taps, ok, fill and set are a 409 that touch nothing`, async () => {
    writeProject("a", p);
    fakeTm({ "pantry a --json": { out: pantryView() } });
    sessions.states.set("a", "ready");
    for (const [path, body] of [
      ["pantry", { add: ["U1"] }],
      ["pantry", { sure: ["U1"] }],
      ["pantry/ok", {}],
      ["pantry/fill", {}],
      ["set", { seconds: 40 }],
      ["set", { kind: "summary" }],
    ] as const) {
      const res = await post(`/api/montajes/a/${path}`, body);
      expect(res.status, `${path} ${JSON.stringify(body)}`).toBe(409);
      expect(((await res.json()) as any).error).toBe(APPROVED);
    }
    expect(tmCalls()).toEqual([]);
    expect(sessions.calls).toEqual([]);
    expect((hub as any).queues.get("a") ?? []).toEqual([]);
  });

  test(`once ${why}, a start is refused too, even without «started»`, async () => {
    writeProject("a", p);
    startReplies();
    const res = await post("/api/montajes/a/start", { kind: "trailer", seconds: 60 });
    expect(res.status).toBe(409);
    expect(((await res.json()) as any).error).toBe("Ya has empezado este montaje.");
    expect(tmCalls()).toEqual([]);
    expect(readState("a").started).toBeUndefined();
  });
}

test("fill remembers how many were in when the user asked, in app.json and with the montaje", async () => {
  fakeTm({ "pantry a --json": { out: pantryView({ count: 14 }) }, "status a --json": { out: { slug: "a" } } });
  expect((await post("/api/montajes/a/pantry/fill", {})).status).toBe(204);
  expect(readState("a").fillAsked).toBe(14);
  expect((await getJson("/api/montajes/a")).body.app.fillAsked).toBe(14);
});

test("a draft whose project has no material yet is still a draft: its notice, and its start message on reopening", async () => {
  await post("/api/montajes", { text: "Roma" });
  writeProject("roma", { assets: [] }); // Claude made the project, then stopped before tm ingest
  hub.sessionEnded("roma");
  expect(readState("roma").draft?.notice).toBe("Claude no llegó a crear el montaje.");
  expect((await post("/api/montajes/roma/open", {})).status).toBe(204);
  const frames = (hub as any).queues.get("roma") as string[];
  expect(frames).toHaveLength(1); // the one the dead session never had was replaced
  expect(frameOf(frames[0])).toEqual({ content: startedAs("Roma", "roma"), meta: { kind: "start", step: "nuevo" } });
  sessions.states.set("roma", "ready"); // busy or idle, a live Claude has it already: a page opening sends nothing
  await post("/api/montajes/roma/open", {});
  expect((hub as any).queues.get("roma")).toHaveLength(1);

  updateState("roma", (s) => void (s.draft && delete s.draft.notice));
  writeProject("roma", { assets: [{ uuid: "U1" }] }); // with its material, an ended session leaves no notice
  hub.sessionEnded("roma");
  expect(readState("roma").draft?.notice).toBeUndefined();
});

const begun = (over: Record<string, unknown> = {}) => ({
  assets: [{ uuid: "U1", pantry: null }],
  kind: "trailer",
  target_seconds: 60,
  pantry_ok: false,
  edit: null,
  must_haves: [{ text: "La cena" }, { text: "El salto", uuid: "U1" }],
  ...over,
});
const beginAs = (what: string, list: string) =>
  `Albert empieza: ${what}. No puede faltar: ${list}. Sigue con el material (paso 2): descríbelo todo y propón la despensa con \`tm pantry --propose\`; cuando la tengas, \`ready\` en el paso \`material\`.`;

test("a started montaje whose Claude stopped before proposing gets «Albert empieza» again on a new launch, from what tm saved", async () => {
  writeProject("a", begun({ kind: "summary", target_seconds: 180 }));
  updateState("a", (s) => void (s.started = "2026-12-01T10:00:00Z"));
  hub.toSession("a", "una vieja", { kind: "start", step: "material" }); // what the dead session never got
  expect((await post("/api/montajes/a/open", {})).status).toBe(204);
  const frames = (hub as any).queues.get("a") as string[];
  expect(frames).toHaveLength(1);
  expect(frameOf(frames[0])).toEqual({
    content: beginAs("Resumen de 3 min", "La cena; El salto"),
    meta: { kind: "start", step: "material" },
  });
  sessions.states.set("a", "ready"); // a live Claude (busy or not) is on it: reopening the page sends nothing more
  await post("/api/montajes/a/open", {});
  expect((hub as any).queues.get("a")).toHaveLength(1);
});

test("nothing is sent again once Claude proposed, said his material is ready, or the user never started", async () => {
  const startedNow = (s: string) => updateState(s, (x) => void (x.started = "2026-12-01T10:00:00Z"));
  const cases: [Record<string, unknown>, (slug: string) => void][] = [
    [begun({ assets: [{ uuid: "U1", pantry: true }] }), startedNow],
    [
      begun(),
      (s) => {
        startedNow(s);
        updateState(s, (x) => void x.feed.push({ id: "f1", kind: "ready", step: "material", text: "Te propongo 24", at: "2026-12-01T11:00:00Z" }));
      },
    ],
    [begun(), () => {}],
    [begun({ pantry_ok: true, musts_searched: true }), startedNow], // the musts are the user's to confirm now
  ];
  for (const [p, prep] of cases) {
    writeProject("a", p);
    updateState("a", (s) => {
      delete s.started;
      s.feed = [];
    });
    prep("a");
    (hub as any).queues.delete("a");
    await post("/api/montajes/a/open", {});
    expect((hub as any).queues.get("a") ?? [], JSON.stringify(p)).toEqual([]);
  }
});

test("a start with Claude off reaches him once", async () => {
  writeProject("a", begun({ must_haves: [] }));
  const file = startReplies();
  expect((await post("/api/montajes/a/start", { kind: "trailer", seconds: 60 })).status).toBe(204);
  expect(tmCalls()).toEqual(["set a --kind trailer --seconds 60", `must a ${file}`]);
  expect(sessions.calls).toEqual(["open a"]);
  const frames = (hub as any).queues.get("a") as string[];
  expect(frames).toHaveLength(1);
  expect(frameOf(frames[0]).content).toBe(beginAs("Tráiler de 60 s", "nada en concreto"));
});

test("a failed new montaje can be discarded, project and all, once its Claude has stopped; the pages drop it", async () => {
  await post("/api/montajes", { text: "Roma" });
  writeProject("roma", { assets: [] });
  let stopped = false;
  sessions.stop = async (slug: string) => {
    sessions.calls.push(`stop ${slug}`);
    await new Promise((r) => setTimeout(r, 100));
    expect(existsSync(projectDir("roma"))).toBe(true); // not removed under a Claude still writing
    stopped = true;
  };
  const web = await sse("/api/events", COOKIE);
  expect((await del("/api/montajes/roma")).status).toBe(204);
  expect(stopped).toBe(true);
  expect(existsSync(projectDir("roma"))).toBe(false);
  expect((hub as any).queues.get("roma") ?? []).toEqual([]); // a new «Roma» gets this slug: none of the old messages
  let ev = await web.next();
  while (ev && ev.data.type !== "removed") ev = await web.next();
  expect(ev?.data).toEqual({ type: "removed", slug: "roma" });
  web.close();
});

test("only a montaje with no material and not started can be discarded; an unreadable project is kept", async () => {
  await post("/api/montajes", { text: "Roma" });
  writeProject("roma", { assets: [{ uuid: "U1" }] });
  expect((await del("/api/montajes/roma")).status).toBe(409);
  writeFileSync(join(projectDir("roma"), "project.json"), "{ a medio escribir");
  expect((await del("/api/montajes/roma")).status).toBe(409);
  writeProject("roma", { assets: [] });
  updateState("roma", (s) => void (s.started = "2026-12-01T10:00:00Z"));
  expect((await del("/api/montajes/roma")).status).toBe(409);
  expect(existsSync(join(projectDir("roma"), "project.json"))).toBe(true);
  expect(sessions.calls.filter((c) => c.startsWith("stop"))).toEqual([]);
});

test("the list carries a failed draft's notice once its project exists", async () => {
  await post("/api/montajes", { text: "Roma" });
  writeProject("roma", { assets: [] });
  hub.sessionEnded("roma");
  fakeTm({ "list --json": { out: [{ slug: "roma", step: "nuevo" }] } });
  expect((await getJson("/api/montajes")).body[0]).toMatchObject({ slug: "roma", title: "Roma", notice: "Claude no llegó a crear el montaje." });
});

test("«Otra duración» of 45 s is a trailer, and the message rebuilt after a relaunch is the one the user's start sent", async () => {
  const file = startReplies();
  sessions.states.set("a", "ready");
  expect((await post("/api/montajes/a/start", { kind: "other", seconds: 45, musts: ["La cena"] })).status).toBe(204);
  expect(tmCalls()).toEqual(["set a --kind trailer --seconds 45", `must a ${file}`]);
  const original = frameOf(((hub as any).queues.get("a") as string[])[0]);
  expect(original.content).toBe(beginAs("Tráiler de 45 s", "La cena"));
  // what tm saved from that start; the session dies before proposing and is launched again
  writeProject("a", begun({ kind: "trailer", target_seconds: 45, must_haves: [{ text: "La cena" }] }));
  sessions.states.set("a", "dead");
  await post("/api/montajes/a/open", {});
  const frames = (hub as any).queues.get("a") as string[];
  expect(frames).toHaveLength(1);
  expect(frameOf(frames[0])).toEqual(original);
});

// ---- must-haves, listening and songs ----

/** A project.json on one of the three steps, as tm's summary.py reads it. */
const stepProject = (step: "must" | "listen" | "music", over: Record<string, unknown> = {}) => ({
  assets: [{ uuid: "U1", pantry: true }],
  pantry_ok: true,
  edit: null,
  must_haves: step === "must" ? [{ text: "La cena" }] : [],
  musts_ok: false,
  musts_searched: false,
  listen: step === "music" ? [] : null,
  listen_ok: step === "music",
  music: [],
  step, // what tm's save() writes
  ...over,
});
const onStep = (step: "must" | "listen" | "music", over: Record<string, unknown> = {}) => writeProject("a", stepProject(step, over));
const mustsRaw = (items: Record<string, unknown>[]) => ({ searched: true, ok: false, items });
const mustItem = (text: string, found: boolean, thumb: string | null = null) => ({ text, note: "", uuid: found ? "U1" : null, kind: found ? "photo" : null, thumb, duration: null, window: null, found });
const listenRaw = (uuids: string[], over: Record<string, unknown> = {}) => ({
  proposed: true,
  ok: false,
  items: uuids.map((uuid) => ({ uuid, why: `el brindis ${uuid}`, thumb: `/tmp/t/${uuid}.jpg`, duration: 8, heard: false, said: [], use: null, use_sound: false, hint: null })),
  ...over,
});
const musicRaw = () => ({
  chosen: "m1",
  favorite: null,
  items: [
    { id: "m1", title: "Sol", reason: "", status: "chosen", bpm: 100, window: [0, 60], window_s: 60, env: [], file: "/tmp/m/1.webm", duration: 200, image: "/tmp/m/1.jpg" },
    { id: "m2", title: "Luna «azul»", reason: "", status: "proposed", bpm: 90, window: null, window_s: null, env: [], file: null, duration: 180, image: null },
  ],
});
/** Claude's bridge, ready, and a way to take the next n messages it receives. */
const heardBy = async (n: number) => {
  sessions.states.set("a", "ready");
  const bridge = await sse("/bridge/stream?slug=a", BRIDGE);
  return { bridge, take: async () => {
      const got = [];
      for (let i = 0; i < n; i++) got.push((await bridge.next())?.data);
      return got;
    },
  };
};

test("musts: GET gives tm's reading with thumbs as /media; ok and add tell Claude, and a refusal is a 409", async () => {
  onStep("must");
  const items = [mustItem("la puesta de sol", true, "/tmp/t/1.jpg"), mustItem("el brindis", false)];
  fakeTm({
    "must a --json": { out: mustsRaw(items) },
    "must a --ok": { out: "imprescindibles dados por buenos" },
    "must a --add=paella": { out: "3 imprescindibles guardados" },
    "must a --add=mucho": { code: 2, err: "Ya hay 12 imprescindibles: quita alguno antes de añadir otro." },
  });
  const got = await getJson("/api/montajes/a/musts");
  expect(got.body.items[0].thumb).toBe(thumbOf("/tmp/t/1.jpg"));
  expect(got.body.items[1].thumb).toBeNull();
  const { bridge, take } = await heardBy(2);
  expect((await post("/api/montajes/a/musts/ok", {})).status).toBe(200);
  expect((await post("/api/montajes/a/musts/add", { text: "  paella \n" })).status).toBe(200);
  expect(await take()).toEqual([
    { content: "Albert confirma los imprescindibles. Faltan por encontrar: «el brindis».", meta: { kind: "musts-ok", step: "must" } },
    {
      content: "Albert añade un imprescindible: «paella». Búscalo en el material, relee la lista con `tm must a --json` y guárdala entera con `tm must a archivo --searched`.",
      meta: { kind: "musts-add", step: "must" },
    },
  ]);
  const refused = await post("/api/montajes/a/musts/add", { text: "mucho" });
  expect(refused.status).toBe(409);
  expect(((await refused.json()) as any).error).toBe("Ya hay 12 imprescindibles: quita alguno antes de añadir otro.");
  expect((await post("/api/montajes/a/musts/add", { text: "  " })).status).toBe(400);
  bridge.close();
});

test("musts: remove runs tm quietly; «No es este» runs tm and sends Claude looking again, with the hint if any; both name the row's text", async () => {
  onStep("must");
  const after = mustsRaw([{ ...mustItem("el quad", false), rejected: ["U1"] }, mustItem("la cena", true)]);
  fakeTm({
    "must a --remove 1 --expect=la cena": { out: "quitado «la cena»: quedan 1" },
    "must a --json": { out: after },
    "must a --reject 0 --expect=el quad --hint=es el rojo": { out: "descartado lo encontrado para «el quad»" },
    "must a --reject 0 --expect=el quad": { out: "descartado lo encontrado para «el quad»" },
    "must a --remove 7 --expect=x": { code: 2, err: "No hay imprescindible 7: la lista va del 0 al 1." },
    // Claude saved another list meanwhile: row 1 is not «la cena» any more
    "must a --reject 1 --expect=la cena": { code: 2, err: "La lista ha cambiado: vuelve a mirarla." },
  });
  const { bridge, take } = await heardBy(2);
  const removed = await post("/api/montajes/a/musts/remove", { n: 1, text: "la cena" });
  expect(removed.status).toBe(200);
  expect(((await removed.json()) as any).items[0].text).toBe("el quad");
  const stale = await post("/api/montajes/a/musts/reject", { n: 1, text: "la cena" });
  expect(stale.status).toBe(409);
  expect(((await stale.json()) as any).error).toBe("La lista ha cambiado: vuelve a mirarla.");
  expect((await post("/api/montajes/a/musts/reject", { n: 0, text: "el quad", hint: "  es el\n rojo " })).status).toBe(200);
  expect((await post("/api/montajes/a/musts/reject", { n: 0, text: "el quad", hint: "" })).status).toBe(200);
  const tail = "Relee la lista con `tm must a --json` (en `rejected`, los que ya descartó: ninguno de esos) y guárdala entera con `tm must a archivo --searched`.";
  expect(await take()).toEqual([
    { content: `Albert dice que lo que encontraste para «el quad» no es. Su pista: «es el rojo». ${tail}`, meta: { kind: "musts-reject", step: "must" } },
    { content: `Albert dice que lo que encontraste para «el quad» no es. Búscalo otra vez. ${tail}`, meta: { kind: "musts-reject", step: "must" } },
  ]);
  const refused = await post("/api/montajes/a/musts/remove", { n: 7, text: "x" });
  expect(refused.status).toBe(409);
  expect(((await refused.json()) as any).error).toBe("No hay imprescindible 7: la lista va del 0 al 1.");
  for (const bad of [{}, { n: -1, text: "x" }, { n: 1.5, text: "x" }, { n: "1", text: "x" }, { n: 1 }, { n: 1, text: 3 }, { n: 1, text: "" }]) {
    expect((await post("/api/montajes/a/musts/remove", bad)).status).toBe(400);
    expect((await post("/api/montajes/a/musts/reject", bad)).status).toBe(400);
  }
  expect((await post("/api/montajes/a/musts/reject", { n: 0, text: "el quad", hint: 3 })).status).toBe(400);
  bridge.close();
});

test("musts: removing the last one tells Claude to go on to Qué escuchar, which tm's step skips to", async () => {
  onStep("must");
  fakeTm({
    "must a --remove 0 --expect=La cena": { out: "quitado «La cena»: quedan 0", write: [join(projectDir("a"), "project.json"), JSON.stringify(stepProject("listen"))] },
    "must a --json": { out: { searched: true, ok: false, items: [] } },
  });
  const { bridge, take } = await heardBy(1);
  expect((await post("/api/montajes/a/musts/remove", { n: 0, text: "La cena" })).status).toBe(200);
  expect(await take()).toEqual([
    {
      content: "Albert ha quitado todos los imprescindibles. Sigue con Qué escuchar: propón qué escuchar con `tm listen a --propose archivo`.",
      meta: { kind: "musts-remove", step: "must" },
    },
  ]);
  bridge.close();
});

test("a downloaded video's original reaches the web as /media on the pantry, the musts and the listen list", async () => {
  onStep("listen");
  const video = { uuid: "U1", kind: "video", thumb: "/tmp/t/1.jpg", original: "/tmp/m/a b.mov", created: "2026-05-01T10:00:00", place: "Fez" };
  fakeTm({
    "pantry a --json": { out: pantryView({ days: [{ day: "2026-05-01", total: 2, count: 0, items: [video, { ...video, uuid: "U2", original: null }] }] }) },
    "must a --json": { out: mustsRaw([{ ...mustItem("el quad", true, "/tmp/t/1.jpg"), original: "/tmp/m/a b.mov" }]) },
    "listen a --json": { out: listenRaw(["U1"], { items: [{ ...listenRaw(["U1"]).items[0], original: "/tmp/m/a b.mov" }] }) },
  });
  const items = (await getJson("/api/montajes/a/pantry")).body.days[0].items;
  expect(items[0]).toMatchObject({ original: thumbOf("/tmp/m/a b.mov"), created: "2026-05-01T10:00:00", place: "Fez" });
  expect(items[1].original).toBeNull();
  expect((await getJson("/api/montajes/a/musts")).body.items[0].original).toBe(thumbOf("/tmp/m/a b.mov"));
  expect((await getJson("/api/montajes/a/listen")).body.items[0].original).toBe(thumbOf("/tmp/m/a b.mov"));
});

test("listen: sound, ok and skip run tm and tell Claude what is heard", async () => {
  onStep("listen");
  const raw = listenRaw(["U1", "U2"]);
  raw.items[0].use_sound = true;
  fakeTm({
    "listen a --sound U1 --json": { out: raw },
    "listen a --mute U1 --json": { out: listenRaw(["U1", "U2"]) },
    "listen a --ok --json": [{ out: raw }, { out: listenRaw(["U1"]) }, { out: raw }],
  });
  const sound = await post("/api/montajes/a/listen/sound", { uuid: "U1", use: true });
  expect(((await sound.json()) as any).items[0].thumb).toBe(thumbOf("/tmp/t/U1.jpg"));
  await post("/api/montajes/a/listen/sound", { uuid: "U1", use: false });
  expect((await post("/api/montajes/a/listen/sound", { uuid: "U1", use: "sí" })).status).toBe(400);
  const { bridge, take } = await heardBy(3);
  await post("/api/montajes/a/listen/ok", {});
  await post("/api/montajes/a/listen/ok", {});
  await post("/api/montajes/a/listen/skip", {});
  expect(await take()).toEqual([
    { content: "Albert da por buena la escucha: se oye «el brindis U1».", meta: { kind: "listen-ok", step: "listen" } },
    { content: "Albert da por buena la escucha: no se oye ninguno.", meta: { kind: "listen-ok", step: "listen" } },
    { content: "Albert prefiere no escuchar ningún vídeo.", meta: { kind: "listen-skip", step: "listen" } },
  ]);
  expect(tmCalls().slice(0, 2)).toEqual(["listen a --sound U1 --json", "listen a --mute U1 --json"]);
  bridge.close();
});

test("listen/go: one story process, progress video by video, kept for the next GET, failure named to Claude", async () => {
  onStep("listen");
  fakeTm({
    "listen a --json": { out: listenRaw(["U1", "U2", "U3"]) },
    "story a --listen U1 U2 U3": {
      lines: ["U1 escuchado: 0s hola", "U2 ya escuchado", "U3 no se pudo escuchar: falta el original"],
      lineSleep: 60,
      code: 2,
      err: "No se pudo escuchar U3.",
    },
  });
  const web = await sse("/api/events", COOKIE);
  const { bridge, take } = await heardBy(1);
  const res = await post("/api/montajes/a/listen/go", { uuids: ["U1", "U2", "U3"] });
  expect(res.status).toBe(202);
  expect((await getJson("/api/montajes/a/listen")).body.listening).toMatchObject({ total: 3, running: true });
  expect((await post("/api/montajes/a/listen/go", { uuids: ["U1"] })).status).toBe(409);
  expect((await web.next())?.data).toEqual({ type: "listen", slug: "a", done: 1, total: 3, running: true });
  expect((await getJson("/api/montajes/a/listen")).body.listening.done).toBeGreaterThanOrEqual(1); // a reload mid-way
  expect((await web.next())?.data).toEqual({ type: "listen", slug: "a", done: 2, total: 3, running: true });
  expect((await web.next())?.data).toEqual({ type: "listen", slug: "a", done: 3, total: 3, running: true });
  expect((await web.next())?.data).toEqual({ type: "listen", slug: "a", done: 3, total: 3, running: false }); // always a last one
  expect(await take()).toEqual([
    {
      content:
        "Albert ha escuchado 2 vídeos. Lee lo que se dice con `tm listen a --json` y sugiere cuáles se oyen en el montaje con `tm listen a --hint archivo`. No se pudo escuchar «el brindis U3» (falta el original).",
      meta: { kind: "listen-done", step: "listen" },
    },
  ]);
  const after = (await getJson("/api/montajes/a/listen")).body;
  expect(after.listening).toEqual({ done: 3, total: 3, failed: [{ uuid: "U3", why: "el brindis U3", reason: "falta el original" }], running: false });
  expect(after.items).toHaveLength(3);
  expect(tmCalls().filter((c) => c.startsWith("story"))).toEqual(["story a --listen U1 U2 U3"]);
  expect((await post("/api/montajes/a/listen/go", { uuids: ["U1", "U2", "U3"] })).status).toBe(202); // a new one replaces it
  bridge.close();
  web.close();
});

test("listen/go: a tm that dies before naming a video fails it with the last line of stderr; the message carries each reason", async () => {
  onStep("listen");
  fakeTm({
    "listen a --json": { out: listenRaw(["U1", "U2"]) },
    "story a --listen U1 U2": { lines: ["U1 escuchado: hola"], code: 1, err: "Traceback\nOSError: disco lleno\n" },
  });
  const web = await sse("/api/events", COOKIE);
  const { bridge, take } = await heardBy(1);
  await post("/api/montajes/a/listen/go", { uuids: ["U1", "U2"] });
  expect((await web.next())?.data).toMatchObject({ done: 1, running: true });
  expect((await web.next())?.data).toEqual({ type: "listen", slug: "a", done: 2, total: 2, running: false });
  expect(((await take())[0] as any).content).toMatch(/ No se pudo escuchar «el brindis U2» \(OSError: disco lleno\)\.$/);
  expect((await getJson("/api/montajes/a/listen")).body.listening.failed).toEqual([{ uuid: "U2", why: "el brindis U2", reason: "OSError: disco lleno" }]);
  bridge.close();
  web.close();
});

test("listen/go: a reason that already has parentheses goes after a colon, not in nested ones", async () => {
  onStep("listen");
  fakeTm({
    "listen a --json": { out: listenRaw(["U1"]) },
    "story a --listen U1": { lines: ["U1 no se pudo escuchar: no se pudo leer el vídeo (moov atom not found)"], code: 2, err: "No se pudo escuchar U1." },
  });
  const web = await sse("/api/events", COOKIE);
  const { bridge, take } = await heardBy(1);
  await post("/api/montajes/a/listen/go", { uuids: ["U1"] });
  expect(((await take())[0] as any).content).toMatch(/ No se pudo escuchar «el brindis U1»: no se pudo leer el vídeo \(moov atom not found\)\.$/);
  bridge.close();
  web.close();
});

test("listen/go, ok and skip: while it runs ok and skip are a 409; a shutdown kills the listening process", async () => {
  onStep("listen");
  fakeTm({
    "listen a --json": { out: listenRaw(["U1"]) },
    "story a --listen U1": { lines: ["U1 escuchado: hola"], lineSleep: 30_000 },
  });
  await post("/api/montajes/a/listen/go", { uuids: ["U1"] });
  await waitFor(() => existsSync(join(fakeDir, "pids")) && readFileSync(join(fakeDir, "pids"), "utf8").includes("story"));
  for (const path of ["listen/ok", "listen/skip"]) {
    const res = await post(`/api/montajes/a/${path}`, {});
    expect(res.status, path).toBe(409);
    expect(((await res.json()) as any).error).toBe("Aún estoy escuchando.");
  }
  const pid = Number(readFileSync(join(fakeDir, "pids"), "utf8").split("\n").find((l) => l.includes("story"))!.split(" ")[0]);
  expect(() => process.kill(pid, 0)).not.toThrow();
  expect((await post("/api/quit", {})).status).toBe(200);
  await waitFor(() => {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  });
  expect(sessions.calls).not.toContain("open a"); // nothing was told to Claude
});

test("an id or a text that starts with a dash reaches tm as an argument, not as a flag", async () => {
  fakeTm({
    "must a --add=-paella": { out: "ok" },
    "must a --json": { out: mustsRaw([]) },
    "music choose a -- -abc": { out: "elegida" },
    "music list a --json": { out: musicRaw() },
  });
  onStep("must");
  expect((await post("/api/montajes/a/musts/add", { text: "-paella" })).status).toBe(200);
  onStep("music");
  expect((await post("/api/montajes/a/music/choose", { id: "-abc" })).status).toBe(200);
  expect(tmCalls()).toContain("must a --add=-paella");
  expect(tmCalls()).toContain("music choose a -- -abc");
});

test("musts/add cuts the text at 200 characters, like tm", async () => {
  onStep("must");
  fakeTm({ [`must a --add=${"p".repeat(200)}`]: { out: "ok" }, "must a --json": { out: mustsRaw([]) } });
  expect((await post("/api/montajes/a/musts/add", { text: "p".repeat(500) })).status).toBe(200);
});

test("listen/go refuses a uuid that was not proposed, and a bad list, without starting anything", async () => {
  onStep("listen");
  fakeTm({ "listen a --json": { out: listenRaw(["U1"]) } });
  expect((await post("/api/montajes/a/listen/go", { uuids: ["U1", "U9"] })).status).toBe(400);
  expect((await post("/api/montajes/a/listen/go", { uuids: [] })).status).toBe(400);
  expect((await post("/api/montajes/a/listen/go", {})).status).toBe(400);
  expect(tmCalls().some((c) => c.startsWith("story"))).toBe(false);
  expect((await getJson("/api/montajes/a/listen")).body.listening).toBeNull();
});

test("music: GET turns file and image into /media; choose tells Claude by title; more cuts and flattens the text", async () => {
  onStep("music");
  fakeTm({
    "music list a --json": { out: musicRaw() },
    "music choose a -- m2": { out: "elegida Luna" },
    "music choose a -- zz": { code: 2, err: "La canción «zz» no está entre las propuestas." },
  });
  const got = (await getJson("/api/montajes/a/music")).body;
  expect(got.items[0].file).toBe(thumbOf("/tmp/m/1.webm"));
  expect(got.items[0].image).toBe(thumbOf("/tmp/m/1.jpg"));
  expect(got.items[1].file).toBeNull();
  const { bridge, take } = await heardBy(3);
  const chose = await post("/api/montajes/a/music/choose", { id: "m2" });
  expect(((await chose.json()) as any).items).toHaveLength(2);
  expect((await post("/api/montajes/a/music/more", { text: "algo\nmás «alegre» " + "y".repeat(400) })).status).toBe(204);
  expect((await post("/api/montajes/a/music/more", {})).status).toBe(204);
  const [c, more, none] = (await take()) as { content: string; meta: unknown }[];
  expect(c).toEqual({ content: 'Albert elige «Luna "azul"».', meta: { kind: "music-choose", step: "music" } });
  expect(more.content).toBe(`Albert quiere otra canción: «algo más "alegre" ${"y".repeat(300 - 'algo más "alegre" '.length)}».`);
  expect(none.content).toBe("Albert quiere ver otra canción.");
  const refused = await post("/api/montajes/a/music/choose", { id: "zz" });
  expect(refused.status).toBe(409);
  expect(((await refused.json()) as any).error).toBe("La canción «zz» no está entre las propuestas.");
  bridge.close();
});

const audioRaw = (items: Record<string, unknown>[] = []) => ({
  items,
  songs: [{ id: "x", title: "Avengers", duration: 120 }],
  shots: 34,
  parts: [{ title: "Final", first: 31 }],
  fixed: true,
});
const avengers = { n: 1, id: "x", title: "Avengers", window: [100, 120], at: { shot: 31 }, mode: "replace", transition: "cut", gain: 0, span: [60, 74], problem: null };

test("Otros audios: on the storyboard's step, through tm audio; Claude hears what it is and that the shots are his", async () => {
  writeProject("a", flowProject("board"));
  fakeTm({
    "music list a --json": { out: musicRaw() },
    "audio ls a --json": [{ out: audioRaw() }, { out: audioRaw([avengers]) }, { out: audioRaw([{ ...avengers, transition: "crossfade" }]) }, { out: audioRaw([{ ...avengers, transition: "crossfade" }]) }, { out: audioRaw() }],
    "audio add --at=31 --mode=replace --transition=cut --expect=U31 -- a x": { out: "1\naudio 1" },
    "audio set --transition=crossfade --expect=x -- a 1": { out: "audio 1" },
    "audio rm --expect=x -- a 1": { out: "quitado" },
    "board a --json": { out: tmBoard() },
  });
  expect((await getJson("/api/montajes/a/music")).body.audio.songs).toHaveLength(1);
  const { bridge, take } = await heardBy(3);
  const added = await post("/api/montajes/a/music/audio", { id: "x", at: 31, mode: "replace", transition: "cut", expect: "U31" });
  expect(added.status).toBe(200);
  expect(((await added.json()) as any).audio.items).toHaveLength(1);
  expect((await post("/api/montajes/a/music/audio/set", { n: 1, transition: "crossfade", expect: "x" })).status).toBe(200);
  expect((await post("/api/montajes/a/music/audio/rm", { n: 1, expect: "x" })).status).toBe(200);
  const [a, s, r] = (await take()) as { content: string; meta: unknown }[];
  expect(a).toEqual({
    content: "Albert añade otro audio, «Avengers»: sustituye a la canción desde el plano 31, con corte. Mira con `tm audio ls` y `tm board` que los planos de encima lleguen justo al final de su tramo.",
    meta: { kind: "music-audio", step: "music" },
  });
  expect(s.content).toMatch(/^Albert cambia el audio 1 \(«Avengers»\): sustituye a la canción desde el plano 31, con fundido\./);
  expect(r.content).toBe("Albert quita el audio 1 («Avengers»).");
  bridge.close();
});

test("Otros audios: an audio added at a pair sends the pair's key (73 characters) to tm", async () => {
  writeProject("a", flowProject("board"));
  const pair = "C4AA830A-1111-2222-3333-444455556666+9E09F6A9-1111-2222-3333-444455556666";
  fakeTm({
    "music list a --json": { out: musicRaw() },
    "audio ls a --json": { out: audioRaw([avengers]) },
    [`audio add --at=31 --mode=over --transition=cut --expect=${pair} -- a x`]: { out: "1\naudio 1" },
    "board a --json": { out: tmBoard() },
  });
  const res = await post("/api/montajes/a/music/audio", { id: "x", at: 31, mode: "over", transition: "cut", expect: pair });
  expect(res.status).toBe(200);
  expect((await post("/api/montajes/a/music/audio", { id: "x", at: 31, expect: `${pair}+X` })).status).toBe(400);
});

test("Otros audios: closed once the storyboard is approved, and bad bodies are a 400, without calling tm", async () => {
  writeProject("a", flowProject("style", { approved: { guion: T_GUION, board: T_BOARD } }));
  const res = await post("/api/montajes/a/music/audio", { id: "x", at: 31, mode: "replace", transition: "cut" });
  expect(res.status).toBe(409);
  writeProject("a", flowProject("board"));
  for (const body of [{ id: "x" }, { id: "x", at: 0 }, { id: "x", at: 3, mode: "loud" }, { id: "x", at: 3, transition: "wipe" }, { id: "x", at: 3, bar: -1 }]) {
    expect((await post("/api/montajes/a/music/audio", body)).status, JSON.stringify(body)).toBe(400);
  }
  expect((await post("/api/montajes/a/music/audio/set", { n: 1 })).status).toBe(400);
  expect((await post("/api/montajes/a/music/audio", { id: "x", at: 3, expect: "bad\nkey" })).status).toBe(400);
  expect((await post("/api/montajes/a/music/audio/rm", { n: 1, expect: 7 })).status).toBe(400);
  expect((await post("/api/montajes/a/music/audio/rm", {})).status).toBe(400);
  expect(tmCalls()).toEqual([]);
});

test("«Buscar otra» remembers how many songs there were, in app.json and with the montaje", async () => {
  onStep("music");
  fakeTm({ "music list a --json": { out: musicRaw() }, "status a --json": { out: { slug: "a" } } });
  expect((await post("/api/montajes/a/music/more", { text: "más tranquila" })).status).toBe(204);
  expect(readState("a").songAsked).toBe(2);
  expect((await getJson("/api/montajes/a")).body.app.songAsked).toBe(2);
});

test("the step routes answer 503 to changes while the app closes, and 403 without credentials", async () => {
  fakeTm({ "must a --ok": { out: "" } });
  expect((await post("/api/montajes/a/musts/ok", {}, {})).status).toBe(403);
  sessions.stopping = true;
  for (const path of ["musts/ok", "musts/add", "listen/go", "listen/sound", "listen/ok", "listen/skip", "music/choose", "music/more"]) {
    expect((await post(`/api/montajes/a/${path}`, {})).status, path).toBe(503);
  }
  expect(tmCalls()).toEqual([]);
});

test("each step's changes are refused once the montaje is on another step, without calling tm or telling Claude", async () => {
  const bodies: Record<string, unknown> = {
    "musts/ok": {},
    "musts/add": { text: "paella" },
    "listen/go": { uuids: ["U1"] },
    "listen/sound": { uuid: "U1", use: true },
    "listen/ok": {},
    "listen/skip": {},
    "music/choose": { id: "m1" },
    "music/more": { text: "otra" },
  };
  const own = (path: string) => (path.startsWith("musts/") ? "must" : path.startsWith("listen/") ? "listen" : "music");
  for (const step of ["must", "listen", "music"] as const) {
    onStep(step);
    for (const path of Object.keys(bodies).filter((p) => own(p) !== step)) {
      const res = await post(`/api/montajes/a/${path}`, bodies[path]);
      expect(res.status, `${path} on ${step}`).toBe(409);
      expect(((await res.json()) as any).error).toBe("Este paso ya está cerrado.");
    }
  }
  writeProject("a", stepProject("music", { music: [{ id: "m1", status: "chosen", window: [0, 60] }], step: "guion" })); // on to Guion
  expect((await post("/api/montajes/a/music/more", {})).status).toBe(409);
  expect(tmCalls()).toEqual([]);
  expect(sessions.calls).toEqual([]);
});

test("a double tap on «Confirmar» confirms once: the second one finds the step closed", async () => {
  onStep("must", { musts_searched: true });
  fakeTm({
    "must a --ok": { out: "imprescindibles dados por buenos", write: [join(projectDir("a"), "project.json"), JSON.stringify(stepProject("must", { musts_ok: true, step: "listen" }))] },
    "must a --json": { out: mustsRaw([]) },
  });
  sessions.states.set("a", "ready");
  const [one, two] = await Promise.all([post("/api/montajes/a/musts/ok", {}), post("/api/montajes/a/musts/ok", {})]);
  expect([one.status, two.status].sort()).toEqual([200, 409]);
  expect(tmCalls().filter((c) => c === "must a --ok")).toHaveLength(1);
});

test("«Seguir» with nothing proposed to listen to says so; «No escuchar ninguno» says he prefers not to", async () => {
  onStep("listen", { listen: [] });
  fakeTm({ "listen a --ok --json": { out: listenRaw([]) } });
  const { bridge, take } = await heardBy(1);
  expect((await post("/api/montajes/a/listen/skip", {})).status).toBe(200);
  expect(await take()).toEqual([{ content: "Albert sigue: no hay nada que escuchar.", meta: { kind: "listen-skip", step: "listen" } }]);
  bridge.close();
});

// ---- A new launch picks Imprescindibles, Qué escuchar and Música up again from what is saved ----

const queued = () => (((hub as any).queues.get("a") ?? []) as string[]).map(frameOf);

test("a new launch on Imprescindibles, not yet searched, tells Claude to find them, once and in place of an old copy", async () => {
  onStep("must");
  hub.toSession("a", "una vieja", { kind: "start", step: "must" }); // what a dead session never got
  expect((await post("/api/montajes/a/open", {})).status).toBe(204);
  const nudge = {
    content: "Sigue con los imprescindibles: localízalos y guárdalos con `tm must a archivo --searched`.",
    meta: { kind: "start", step: "must" },
  };
  expect(queued()).toEqual([nudge]);
  sessions.states.set("a", "starting"); // the launch is under way: a second page open sends nothing
  await post("/api/montajes/a/open", {});
  expect(queued()).toEqual([nudge]);

  (hub as any).queues.delete("a");
  sessions.states.set("a", "off");
  onStep("must", { musts_searched: true }); // searched: the user's turn, nothing to say
  await post("/api/montajes/a/open", {});
  expect(queued()).toEqual([]);
});

test("a new launch on Qué escuchar with nothing proposed tells Claude to propose", async () => {
  onStep("listen");
  await post("/api/montajes/a/open", {});
  expect(queued()).toEqual([
    {
      content: "Sigue con Qué escuchar: propón qué escuchar con `tm listen a --propose archivo`.",
      meta: { kind: "start", step: "listen" },
    },
  ]);
});

test("a new launch after the user listened, with no hints yet, sends «Albert ha escuchado» again, rebuilt from tm", async () => {
  onStep("listen", { listen: [{ uuid: "U1", why: "el brindis U1" }, { uuid: "U2", why: "el brindis U2" }] });
  const raw = listenRaw(["U1", "U2"]);
  raw.items[0].heard = true;
  fakeTm({ "listen a --json": { out: raw } });
  hub.toSession("a", "la de antes", { kind: "listen-done", step: "listen" });
  await post("/api/montajes/a/open", {});
  await waitFor(() => queued().length === 1 && queued()[0].content !== "la de antes");
  expect(queued()).toEqual([
    {
      content:
        "Albert ha escuchado 1 vídeo. Lee lo que se dice con `tm listen a --json` y sugiere cuáles se oyen en el montaje con `tm listen a --hint archivo`.",
      meta: { kind: "listen-done", step: "listen" },
    },
  ]);
  sessions.states.set("a", "starting");
  await post("/api/montajes/a/open", {});
  await new Promise((r) => setTimeout(r, 300));
  expect(tmCalls().filter((c) => c.startsWith("listen"))).toEqual(["listen a --json"]); // the second open read nothing and sent nothing
  expect(queued()).toHaveLength(1);
});

test("nothing is rebuilt on Qué escuchar once Claude hinted, before anything is heard, or while a listening runs", async () => {
  const proposal = { listen: [{ uuid: "U1", why: "el brindis U1" }] };
  onStep("listen", proposal);
  const hinted = listenRaw(["U1"]);
  hinted.items[0].heard = true;
  (hinted.items[0] as Record<string, unknown>).hint = false;
  fakeTm({ "listen a --json": [{ out: hinted }, { out: listenRaw(["U1"]) }] });
  const reads = () => tmCalls().filter((c) => c === "listen a --json").length;
  await post("/api/montajes/a/open", {});
  await waitFor(() => reads() === 1);
  await post("/api/montajes/a/open", {}); // still off: a launch that failed, opened again; nothing heard this time
  await waitFor(() => reads() === 2);
  await new Promise((r) => setTimeout(r, 200));
  expect(queued()).toEqual([]);

  fakeTm({ "listen a --json": { out: listenRaw(["U1"]) }, "story a --listen U1": { lines: ["U1 escuchado: hola"], lineSleep: 30_000 } });
  sessions.states.set("a", "ready");
  expect((await post("/api/montajes/a/listen/go", { uuids: ["U1"] })).status).toBe(202);
  sessions.states.set("a", "off");
  const before = reads();
  await post("/api/montajes/a/open", {});
  await new Promise((r) => setTimeout(r, 200));
  expect(reads()).toBe(before); // a run is going: not even read
  expect(queued()).toEqual([]);
  await post("/api/quit", {});
});

test("a listening that ends with Claude off reaches him once, not again rebuilt next to it", async () => {
  onStep("listen", { listen: [{ uuid: "U1", why: "el brindis U1" }] });
  const heard = listenRaw(["U1"]);
  heard.items[0].heard = true;
  fakeTm({ "listen a --json": [{ out: listenRaw(["U1"]) }, { out: heard }], "story a --listen U1": { lines: ["U1 escuchado: hola"] } });
  expect((await post("/api/montajes/a/listen/go", { uuids: ["U1"] })).status).toBe(202);
  await waitFor(() => queued().length > 0);
  await new Promise((r) => setTimeout(r, 300));
  expect(sessions.calls).toEqual(["open a"]);
  expect(queued().map((f) => f.meta.kind)).toEqual(["listen-done"]);
  expect(tmCalls().filter((c) => c === "listen a --json")).toHaveLength(1); // only listen/go's read of the proposal
});

test("a new launch on Música with no songs tells Claude to propose three; with songs, or a script, nothing", async () => {
  onStep("music");
  await post("/api/montajes/a/open", {});
  expect(queued()).toEqual([
    { content: "Sigue con Música: propón tres canciones con `tm music add`, la favorita primero.", meta: { kind: "start", step: "music" } },
  ]);
  for (const over of [{ music: [{ id: "m1", status: "proposed", window: [0, 60] }] }, { edit: { items: [] } }]) {
    (hub as any).queues.delete("a");
    onStep("music", over);
    await post("/api/montajes/a/open", {});
    expect(queued(), JSON.stringify(over)).toEqual([]);
  }
});

test("a busy Claude gets nothing rebuilt on any step, and tm is not even asked", async () => {
  sessions.states.set("a", "ready");
  sessions.busy.add("a");
  for (const [step, over] of [
    ["must", {}],
    ["listen", {}],
    ["listen", { listen: [{ uuid: "U1", why: "x" }] }],
    ["music", {}],
  ] as const) {
    onStep(step, over);
    await post("/api/montajes/a/open", {});
  }
  await new Promise((r) => setTimeout(r, 200));
  expect(queued()).toEqual([]);
  expect(tmCalls().filter((c) => c.startsWith("listen"))).toEqual([]);
});

// ---- Guion, Storyboard and Estilo: the user's approvals, saved by tm ----

const PROJECT_A = () => join(projectDir("a"), "project.json");
/** A project.json of a montaje made by today's tm (flow 2) on one of the steps after the song, as tm saves it. */
const flowProject = (step: string, over: Record<string, unknown> = {}) => ({
  assets: [{ uuid: "U1", pantry: true }],
  pantry_ok: true,
  flow: 2,
  music: [{ id: "m1", status: "chosen", window: [0, 60] }],
  edit: step === "guion" ? null : { items: [], style: "ritmo" },
  approved: {},
  renders: [],
  step,
  ...over,
});
const onFlow = (step: string, over: Record<string, unknown> = {}) => writeProject("a", flowProject(step, over));
const T_GUION = "2026-12-08T10:00:00.000Z";
const T_BOARD = "2026-12-08T11:00:00.000Z";
const T_STYLE = "2026-12-08T12:00:00.000Z";
const GUION_OK =
  "Albert aprueba el guion. Sigue con el storyboard: `tm timeline`, `tm storyboard` y el crítico; cuando esté, `ready` en el paso `board`.";
const BOARD_OK = "Albert aprueba el storyboard. Espera a que elija el estilo.";
const styleOk = (title: string) =>
  `Albert aprueba el estilo «${title}». Renderiza el borrador: ${RENDER_DRAFT}`;
/** How Claude renders a draft: in the background, then waits for it, as the skill says. */
const RENDER_DRAFT =
  "`tm render a draft --background` y espéralo con `tm render-status a draft --wait`; revísalo con `tm review` y avísale con `ready` en el paso `draft`.";
const GUION_NEXT = "Sigue con el guion: escríbelo y guárdalo con `tm edit`; cuando esté, `ready` en el paso `guion`.";
const CLOSED = "Este paso ya está cerrado.";
const guionRaw = (approved = false) => ({
  idea: "Volver a casa",
  parts: [
    { title: "Llegada", music: "Parte tranquila", what: "llegamos", link: "pero", thumb: "/tmp/t/1.jpg", start: 0, seconds: 16.5 },
    { title: "Fin", music: "Final", what: "nos vamos", link: null, thumb: null, start: 16.5, seconds: 8 },
  ],
  motif: { text: "la puerta", from: { uuid: "U1", n: 1, thumb: "/tmp/t/1.jpg", caption: "entra" }, to: { uuid: "U2", n: 2, thumb: null, caption: null } },
  shots: 2,
  total_s: 24.5,
  approved,
});
const styleRaw = (style = "ritmo", approved = false) => ({
  style,
  styles: [
    { name: "epic-trailer", title: "Épico", line: "Cortes al ritmo y golpes de zoom en el estallido" },
    { name: "ritmo", title: "Ritmo", line: "Rápido, planos cortos, rótulos grandes" },
    { name: "calido", title: "Cálido", line: "Sereno, fundidos largos" },
  ],
  approved,
});
/** What `tm approve a <step>` saves: the approval, and the step after it. */
const approves = (next: string, approved: Record<string, string>) => ({
  out: "",
  write: [PROJECT_A(), JSON.stringify(flowProject(next, { approved }))],
});

test("guion: GET gives tm's reading (parts' times, shots' numbers) with every thumb as /media; a comment and ok tell Claude, ok after tm approves", async () => {
  onFlow("guion", { edit: { items: [] } }); // written, waiting for the user
  fakeTm({
    "guion a --json": [{ out: guionRaw() }, { out: guionRaw(true) }],
    "approve a guion": approves("board", { guion: T_GUION }),
  });
  const got = await getJson("/api/montajes/a/guion");
  expect(got.status).toBe(200);
  expect(got.body).toEqual({
    ...guionRaw(),
    parts: [{ ...guionRaw().parts[0], thumb: thumbOf("/tmp/t/1.jpg") }, guionRaw().parts[1]],
    motif: { text: "la puerta", from: { uuid: "U1", n: 1, thumb: thumbOf("/tmp/t/1.jpg"), caption: "entra" }, to: { uuid: "U2", n: 2, thumb: null, caption: null } },
  });
  expect(got.body.parts.map((p: { start: number; seconds: number }) => [p.start, p.seconds])).toEqual([[0, 16.5], [16.5, 8]]);
  expect(got.body.total_s).toBe(24.5);

  const { bridge, take } = await heardBy(3);
  expect((await post("/api/montajes/a/guion/comment", { text: "  Más\n «corto»  al  final " })).status).toBe(204);
  expect((await post("/api/montajes/a/guion/comment", { text: "x".repeat(700) })).status).toBe(204);
  expect((await post("/api/montajes/a/guion/comment", { text: " \n " })).status).toBe(400);
  const ok = await post("/api/montajes/a/guion/ok", {});
  expect(ok.status).toBe(200);
  expect(((await ok.json()) as any).approved).toBe(true);
  const commented = (text: string) =>
    `Albert comenta el guion: «${text}». Cámbialo con \`tm edit\` y avísale con \`ready\` en el paso \`guion\`.`;
  expect(await take()).toEqual([
    { content: commented('Más "corto" al final'), meta: { kind: "guion-comment", step: "guion" } },
    { content: commented("x".repeat(600)), meta: { kind: "guion-comment", step: "guion" } },
    { content: GUION_OK, meta: { kind: "guion-ok", step: "guion" } },
  ]);
  expect(tmCalls()).toEqual(["guion a --json", "approve a guion", "guion a --json"]);
  bridge.close();
});

test("board/ok approves the storyboard, answers the summary and tells Claude to wait; then lengths and moves are closed", async () => {
  onFlow("board", { approved: { guion: T_GUION } });
  const after = { guion: T_GUION, board: T_BOARD };
  fakeTm({
    "approve a board": approves("style", after),
    "status a --json": { out: { slug: "a", step: "style", flow: 2, approved: after } },
  });
  const { bridge, take } = await heardBy(1);
  const res = await post("/api/montajes/a/board/ok", {});
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ summary: { slug: "a", step: "style", flow: 2, approved: after } });
  expect(await take()).toEqual([{ content: BOARD_OK, meta: { kind: "board-ok", step: "board" } }]);

  for (const [path, body] of [
    ["board/bars", { n: 1, bars: 1 }],
    ["board/move", { from: 2, to: 1 }],
    ["board/remove", { n: 1 }],
    ["board/replace", { n: 1, uuid: "u2" }],
    ["board/add", { uuid: "u2" }],
    ["board/window", { n: 1, start: 0 }],
    ["board/sound", { n: 1, on: true }],
    ["board/fit", {}],
  ] as const) {
    const refused = await post(`/api/montajes/a/${path}`, body);
    expect([refused.status, await refused.json()], path).toEqual([409, { error: CLOSED }]);
  }
  expect(tmCalls()).toEqual(["approve a board", "status a --json"]);
  bridge.close();
});

test("lengths and moves stay open before the storyboard is approved, and on a montaje from before", async () => {
  const said = "Plano 1 pasa a Corto (4 tiempos).";
  fakeTm({ "shot a 1 --bars 1 --json": { out: { said, board: tmBoard() } } });
  for (const p of [
    flowProject("board", { approved: { guion: T_GUION } }),
    { ...flowProject("final", { flow: 0, approved: { board: T_BOARD } }), step: undefined }, // old: no step saved yet
  ]) {
    writeProject("a", p);
    const res = await post("/api/montajes/a/board/bars", { n: 1, bars: 1 });
    expect(res.status, JSON.stringify(p)).toBe(200);
  }
});

test("style: GET is tm's reading; a theme goes through tm and answers said and the new board to every page, nothing to Claude", async () => {
  onFlow("style", { approved: { guion: T_GUION, board: T_BOARD } });
  const board = tmBoard({ total_s: 9 });
  const said = "El estilo pasa a «Cálido».";
  fakeTm({
    "style a --json": { out: styleRaw() },
    "style a --json -- calido": { out: { said, board }, touch: PROJECT_A() },
    "style a --json -- -x": { err: "No hay ningún estilo «-x».\n", code: 2 },
  });
  expect(await getJson("/api/montajes/a/style")).toEqual({ status: 200, body: styleRaw() });
  sessions.states.set("a", "ready");
  const bridge = await sse("/bridge/stream?slug=a", BRIDGE);
  const web = await sse("/api/events", COOKIE);
  const res = await post("/api/montajes/a/style", { name: "calido" });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ said, board: webBoard(board) });
  expect((await web.next())?.data).toEqual({ type: "board", slug: "a", board: webBoard(board) });
  const refused = await post("/api/montajes/a/style", { name: "-x" }); // after `--`: a name, never a flag
  expect([refused.status, await refused.json()]).toEqual([409, { error: "No hay ningún estilo «-x»." }]);
  for (const body of [{}, { name: "" }, { name: 3 }]) {
    expect((await post("/api/montajes/a/style", body)).status, JSON.stringify(body)).toBe(400);
  }
  expect(tmCalls()).toEqual(["style a --json", "style a --json -- calido", "style a --json -- -x"]);
  await nothingSentBefore(bridge);
  bridge.close();
  web.close();
});

test("style/ok reads the chosen theme's title, approves it and tells Claude to render the draft", async () => {
  onFlow("style", { approved: { guion: T_GUION, board: T_BOARD }, edit: { items: [], style: "calido" } });
  fakeTm({
    "style a --json": [{ out: styleRaw("calido") }, { out: styleRaw("calido", true) }],
    "approve a style": approves("draft", { guion: T_GUION, board: T_BOARD, style: T_STYLE }),
  });
  const { bridge, take } = await heardBy(1);
  const res = await post("/api/montajes/a/style/ok", {});
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual(styleRaw("calido", true));
  expect(await take()).toEqual([{ content: styleOk("Cálido"), meta: { kind: "style-ok", step: "style" } }]);
  expect(tmCalls()).toEqual(["style a --json", "approve a style", "style a --json"]);
  bridge.close();
});

test("guion/ok and board/ok carry the page's storyboard changes ahead of the message; style/ok never does; each drops its ask", async () => {
  const cases = [
    ["guion/ok", flowProject("guion", { edit: { items: [] } }), GUION_OK, "guion"],
    ["board/ok", flowProject("board", { approved: { guion: T_GUION } }), BOARD_OK, "board"],
    ["style/ok", flowProject("style", { approved: { guion: T_GUION, board: T_BOARD } }), styleOk("Ritmo"), "style"],
  ] as const;
  const carries = (step: string) => step !== "style"; // at Estilo the storyboard is approved: no changes of the user's
  fakeTm({
    "guion a --json": { out: guionRaw(true) },
    "approve a guion": { out: "" },
    "approve a board": { out: "" },
    "status a --json": { out: { slug: "a" } },
    "style a --json": { out: styleRaw() },
    "approve a style": { out: "" },
  });
  const { bridge, take } = await heardBy(cases.length);
  const web = await sse("/api/events", COOKIE);
  const edits = ["Plano 2\npasa a Largo (12 tiempos)."];
  for (const [path, project, , step] of cases) {
    writeProject("a", project);
    updateState("a", (s) => void (s.pending = [{ id: `a-${step}`, step, question: "¿Sigo?", options: [], at: T_GUION }]));
    if (carries(step)) expect((await post(`/api/montajes/a/${path}`, { edits: "x" })).status, path).toBe(400); // before tm
    const res = await post(`/api/montajes/a/${path}`, { edits, ask_id: `a-${step}` });
    expect(res.status, path).toBe(200);
    expect(readState("a").pending, path).toEqual([]);
    expect((await web.next())?.data, path).toEqual({ type: "ask-done", slug: "a", ask_id: `a-${step}` });
  }
  const content = (text: string) => `${HEADER}\n- Plano 2 pasa a Largo (12 tiempos).\n\n${text}`;
  expect(await take()).toEqual(
    cases.map(([, , text, step]) => ({ content: carries(step) ? content(text) : text, meta: { kind: `${step}-ok`, step } })),
  );
  expect(tmCalls().filter((c) => c.startsWith("approve"))).toEqual(["approve a guion", "approve a board", "approve a style"]);
  bridge.close();
  web.close();
});

test("outside their step the new routes are a 409 that calls no tm and tells Claude nothing; the reads answer on any step", async () => {
  const bodies: Record<string, unknown> = {
    "guion/ok": {},
    "guion/comment": { text: "más corto" },
    "board/ok": {},
    style: { name: "calido" },
    "style/ok": {},
  };
  const own = (path: string) => path.split("/")[0];
  for (const step of ["music", "guion", "board", "style", "draft"]) {
    onFlow(step);
    for (const path of Object.keys(bodies).filter((p) => own(p) !== step)) {
      const res = await post(`/api/montajes/a/${path}`, bodies[path]);
      expect([res.status, await res.json()], `${path} on ${step}`).toEqual([409, { error: CLOSED }]);
    }
  }
  expect(tmCalls()).toEqual([]);
  expect(sessions.calls).toEqual([]);
  fakeTm({ "guion a --json": { out: guionRaw(true) }, "style a --json": { out: styleRaw("ritmo", true) } });
  expect((await getJson("/api/montajes/a/guion")).status).toBe(200);
  expect((await getJson("/api/montajes/a/style")).status).toBe(200);
});

test("a double tap on «Aprobar el guion» approves once: the second one finds the step closed", async () => {
  onFlow("guion", { edit: { items: [] } });
  fakeTm({ "approve a guion": approves("board", { guion: T_GUION }), "guion a --json": { out: guionRaw(true) } });
  sessions.states.set("a", "ready");
  const [one, two] = await Promise.all([post("/api/montajes/a/guion/ok", {}), post("/api/montajes/a/guion/ok", {})]);
  expect([one.status, two.status].sort()).toEqual([200, 409]);
  expect(tmCalls().filter((c) => c === "approve a guion")).toHaveLength(1);
});

test("the new routes answer 503 to changes while the app closes, and 403 without credentials", async () => {
  onFlow("guion", { edit: { items: [] } });
  expect((await post("/api/montajes/a/guion/ok", {}, {})).status).toBe(403);
  expect((await raw("/api/montajes/a/guion", {})).status).toBe(403);
  sessions.stopping = true;
  for (const path of ["guion/ok", "guion/comment", "board/ok", "style", "style/ok"]) {
    expect((await post(`/api/montajes/a/${path}`, {})).status, path).toBe(503);
  }
  expect(tmCalls()).toEqual([]);
});

test("the step: project.json's own, else the one tm status gave for this very file, else unknown (a 409)", async () => {
  const comment = () => post("/api/montajes/a/guion/comment", { text: "más corto" });
  const later = (s: number) => {
    const t = new Date(Math.floor(Date.now() / 1000) * 1000 + s * 1000);
    utimesSync(PROJECT_A(), t, t);
    return t;
  };
  const statusCalls = () => tmCalls().filter((c) => c === "status a --json").length;
  // a montaje from before that tm has not saved since: no step in project.json, nothing cached
  writeProject("a", { ...flowProject("guion", { flow: 0 }), step: undefined });
  expect((await comment()).status).toBe(409);
  // the montaje's GET reads tm status: its step, for this project.json
  fakeTm({ "status a --json": { out: { slug: "a", step: "guion" } } });
  expect((await getJson("/api/montajes/a")).status).toBe(200);
  expect((await comment()).status).toBe(204);
  // the file changed since: what was cached is another file's step
  later(10);
  expect((await comment()).status).toBe(409);
  // the watcher's re-read after a change caches it again (a live Claude: opening the page sends nothing)
  sessions.states.set("a", "ready");
  await post("/api/montajes/a/open", {});
  await waitFor(() => statusCalls() === 2); // the read ahead of time on opening
  const web = await sse("/api/events", COOKIE);
  resave(PROJECT_A());
  const t = later(20);
  expect((await web.next())?.data).toMatchObject({ type: "summary", slug: "a", summary: { step: "guion" } });
  expect(statusCalls()).toBe(3);
  expect((await comment()).status).toBe(204);
  web.close();
  // with the same mtime, a file with no step still gets the cached one; a saved step wins over it
  writeProject("a", { ...flowProject("board", { flow: 0 }), step: undefined });
  utimesSync(PROJECT_A(), t, t);
  expect((await comment()).status).toBe(204);
  writeProject("a", flowProject("board", { flow: 0 }));
  utimesSync(PROJECT_A(), t, t);
  expect((await comment()).status).toBe(409);
});

test("a new launch on Guion with no script tells Claude to write it, once and in place of an old copy; with a script, nothing", async () => {
  onFlow("guion");
  hub.toSession("a", "una vieja", { kind: "start", step: "guion" });
  await post("/api/montajes/a/open", {});
  const nudge = { content: GUION_NEXT, meta: { kind: "start", step: "guion" } };
  expect(queued()).toEqual([nudge]);
  sessions.states.set("a", "starting");
  await post("/api/montajes/a/open", {});
  expect(queued()).toEqual([nudge]);

  (hub as any).queues.delete("a");
  sessions.states.set("a", "off");
  onFlow("guion", { edit: { items: [] } }); // written: the user's turn
  await post("/api/montajes/a/open", {});
  expect(queued()).toEqual([]);
  onFlow("guion", { flow: 0 }); // a montaje from before: none of the new messages
  await post("/api/montajes/a/open", {});
  expect(queued()).toEqual([]);
});

test("a new launch on Guion with the user's comment unanswered sends their last comment again, once, never over a queued one", async () => {
  onFlow("guion", { edit: { items: [] } }); // written: the user commented it
  const item = (id: string, kind: "ready" | "albert", text: string, at: string) => ({ id, kind, text, step: "guion", at });
  updateState("a", (s) => {
    s.feed.push(item("f1", "ready", "listo", "2026-12-08T09:00:00.000Z"));
    s.feed.push(item("f2", "albert", "más corto", "2026-12-08T09:01:00.000Z"));
    s.feed.push(item("f3", "albert", "y otro final", "2026-12-08T09:02:00.000Z"));
  });
  const commented = (text: string) =>
    `Albert comenta el guion: «${text}». Cámbialo con \`tm edit\` y avísale con \`ready\` en el paso \`guion\`.`;
  const nudge = { content: commented("y otro final"), meta: { kind: "guion-comment", step: "guion" } };
  await post("/api/montajes/a/open", {});
  expect(queued()).toEqual([nudge]);
  sessions.states.set("a", "starting"); // up: opening again (a reload) sends nothing
  await post("/api/montajes/a/open", {});
  expect(queued()).toEqual([nudge]);

  // the comment's own message, still waiting, is kept and not doubled
  (hub as any).queues.delete("a");
  sessions.states.set("a", "off");
  hub.toSession("a", "la del comentario", { kind: "guion-comment", step: "guion" });
  await post("/api/montajes/a/open", {});
  expect(queued()).toEqual([{ content: "la del comentario", meta: { kind: "guion-comment", step: "guion" } }]);

  // a busy Claude gets nothing
  (hub as any).queues.delete("a");
  sessions.states.set("a", "ready");
  sessions.busy.add("a");
  await post("/api/montajes/a/open", {});
  expect(queued()).toEqual([]);
  sessions.busy.delete("a");

  // Claude's ready after it answers the comment: nothing
  sessions.states.set("a", "off");
  updateState("a", (s) => void s.feed.push(item("f4", "ready", "cambiado", "2026-12-08T09:03:00.000Z")));
  await post("/api/montajes/a/open", {});
  expect(queued()).toEqual([]);
  // a montaje from before gets none of the new messages
  updateState("a", (s) => void s.feed.pop());
  onFlow("guion", { flow: 0, edit: { items: [] } });
  await post("/api/montajes/a/open", {});
  expect(queued()).toEqual([]);
});

test("a new launch on Storyboard before Claude's ready for it sends «Albert aprueba el guion» again; after it, nothing", async () => {
  onFlow("board", { approved: { guion: T_GUION } });
  const ready = (id: string, at: string) => ({ id, kind: "ready" as const, text: "listo", step: "board", at });
  updateState("a", (s) => void s.feed.push(ready("f1", "2026-12-08T09:59:59.999Z"))); // a board from before the approval
  await post("/api/montajes/a/open", {});
  expect(queued()).toEqual([{ content: GUION_OK, meta: { kind: "guion-ok", step: "guion" } }]);

  // the approval's own message, still waiting (it may carry the user's storyboard changes), is kept and not doubled
  (hub as any).queues.delete("a");
  const own = `${HEADER}\n- Plano 2 pasa a Largo (12 tiempos).\n\n${GUION_OK}`;
  hub.toSession("a", own, { kind: "guion-ok", step: "guion" });
  await post("/api/montajes/a/open", {});
  expect(queued()).toEqual([{ content: own, meta: { kind: "guion-ok", step: "guion" } }]);

  (hub as any).queues.delete("a");
  updateState("a", (s) => void s.feed.push(ready("f2", "2026-12-08T10:00:00.001Z")));
  await post("/api/montajes/a/open", {});
  expect(queued()).toEqual([]);
  // a montaje from before on its Storyboard has no approval to go by: nothing
  updateState("a", (s) => void (s.feed = []));
  writeProject("a", flowProject("board", { flow: 0 }));
  await post("/api/montajes/a/open", {});
  expect(queued()).toEqual([]);
});

test("a new launch on Borrador sends «Albert aprueba el estilo» again with tm's title; a montaje from before gets nothing", async () => {
  const all = { guion: T_GUION, board: T_BOARD, style: T_STYLE };
  onFlow("draft", { approved: all, edit: { items: [], style: "calido" } });
  fakeTm({ "style a --json": { out: styleRaw("calido", true) } });
  await post("/api/montajes/a/open", {});
  await waitFor(() => queued().length === 1);
  expect(queued()).toEqual([{ content: styleOk("Cálido"), meta: { kind: "style-ok", step: "style" } }]);

  // the approval's own message, still waiting, is kept and not doubled
  (hub as any).queues.delete("a");
  sessions.states.set("a", "off");
  hub.toSession("a", "la de la aprobación", { kind: "style-ok", step: "style" });
  await post("/api/montajes/a/open", {});
  await waitFor(() => tmCalls().filter((c) => c === "style a --json").length === 2);
  await new Promise((r) => setTimeout(r, 300));
  expect(queued()).toEqual([{ content: "la de la aprobación", meta: { kind: "style-ok", step: "style" } }]);

  (hub as any).queues.delete("a");
  onFlow("draft", { flow: 0 });
  await post("/api/montajes/a/open", {});
  await new Promise((r) => setTimeout(r, 300));
  expect(queued()).toEqual([]);
  expect(tmCalls().filter((c) => c === "style a --json")).toHaveLength(2);
});

test("a busy Claude, or a step nobody knows, gets nothing rebuilt on Guion, Storyboard or Borrador", async () => {
  fakeTm({ "style a --json": { out: styleRaw("calido", true) }, "status a --json": { code: 1, err: "boom" } });
  const steps = [
    flowProject("guion"),
    flowProject("board", { approved: { guion: T_GUION } }),
    flowProject("draft", { approved: { guion: T_GUION, board: T_BOARD, style: T_STYLE } }),
  ];
  sessions.states.set("a", "ready");
  sessions.busy.add("a");
  for (const p of steps) {
    writeProject("a", p);
    await post("/api/montajes/a/open", {});
  }
  sessions.states.set("a", "off");
  for (const p of steps) {
    writeProject("a", { ...p, step: undefined });
    await post("/api/montajes/a/open", {});
  }
  await new Promise((r) => setTimeout(r, 300));
  expect(queued()).toEqual([]);
  expect(tmCalls().filter((c) => c.startsWith("style"))).toEqual([]);
});

test("a comment that arrives while the script is being approved finds it closed and tells Claude nothing", async () => {
  onFlow("guion", { edit: { items: [] } });
  fakeTm({ "approve a guion": { ...approves("board", { guion: T_GUION }), sleep: 300 }, "guion a --json": { out: guionRaw(true) } });
  const { bridge, take } = await heardBy(1);
  const ok = post("/api/montajes/a/guion/ok", {});
  await waitFor(() => tmCalls().includes("approve a guion")); // the approval holds the montaje's turn
  const comment = await post("/api/montajes/a/guion/comment", { text: "más corto" });
  expect([comment.status, await comment.json()]).toEqual([409, { error: CLOSED }]);
  expect((await ok).status).toBe(200);
  expect(await take()).toEqual([{ content: GUION_OK, meta: { kind: "guion-ok", step: "guion" } }]);
  expect(readState("a").feed).toEqual([]);
  await nothingSentBefore(bridge);
  bridge.close();
});

test("a theme chosen while the style is being approved finds it closed and calls no tm", async () => {
  onFlow("style", { approved: { guion: T_GUION, board: T_BOARD } });
  fakeTm({
    "style a --json": { out: styleRaw() },
    "approve a style": { ...approves("draft", { guion: T_GUION, board: T_BOARD, style: T_STYLE }), sleep: 300 },
  });
  sessions.states.set("a", "ready");
  const ok = post("/api/montajes/a/style/ok", {});
  await waitFor(() => tmCalls().includes("approve a style"));
  const chosen = await post("/api/montajes/a/style", { name: "calido" });
  expect([chosen.status, await chosen.json()]).toEqual([409, { error: CLOSED }]);
  expect((await ok).status).toBe(200);
  expect(tmCalls().filter((c) => c.includes(" -- "))).toEqual([]);
});

test("once the storyboard is approved, the page's changes for Claude are a 409 and nothing is sent", async () => {
  sessions.states.set("a", "ready");
  const bridge = await sse("/bridge/stream?slug=a", BRIDGE);
  const lines = ["Plano 1 pasa a Corto (4 tiempos)."];
  onFlow("board", { approved: { guion: T_GUION } }); // not yet: they go
  expect((await post("/api/montajes/a/edits", { lines })).status).toBe(204);
  expect((await bridge.next())?.data.meta).toEqual({ kind: "edited", step: "board" });
  for (const step of ["style", "draft"]) {
    onFlow(step, { approved: { guion: T_GUION, board: T_BOARD } });
    const res = await post("/api/montajes/a/edits", { lines });
    expect([res.status, await res.json()], step).toEqual([409, { error: CLOSED }]);
  }
  writeProject("a", flowProject("final", { flow: 0, approved: { board: T_BOARD } })); // from before: as today
  expect((await post("/api/montajes/a/edits", { lines })).status).toBe(204);
  expect((await bridge.next())?.data.meta).toEqual({ kind: "edited", step: "board" });
  await nothingSentBefore(bridge);
  bridge.close();
});

test("once the storyboard is approved, a message still reaches Claude, without the page's storyboard changes", async () => {
  sessions.states.set("a", "ready");
  const bridge = await sse("/bridge/stream?slug=a", BRIDGE);
  const edits = ["Plano 1 pasa a Corto (4 tiempos)."];
  onFlow("style", { approved: { guion: T_GUION, board: T_BOARD } });
  expect((await post("/api/montajes/a/send", { kind: "message", text: "hola", edits })).status).toBe(204);
  expect((await bridge.next())?.data).toEqual({ content: "hola", meta: { kind: "message" } });
  writeProject("a", flowProject("final", { flow: 0, approved: { board: T_BOARD } })); // from before: as today
  expect((await post("/api/montajes/a/send", { kind: "message", text: "adiós", edits })).status).toBe(204);
  expect((await bridge.next())?.data.content).toBe(`${HEADER}\n- ${edits[0]}\n\nadiós`);
  expect(readState("a").feed.map((f) => f.text)).toEqual(["hola", "adiós"]);
  bridge.close();
});

test("a comment on the script goes to the feed as the user's, on step guion, until Claude's next ready on it", async () => {
  onFlow("guion", { edit: { items: [] } });
  sessions.states.set("a", "ready");
  const web = await sse("/api/events", COOKIE);
  expect((await post("/api/montajes/a/guion/comment", { text: " Más\n«corto» " })).status).toBe(204);
  const [item] = readState("a").feed;
  expect(item).toMatchObject({ kind: "albert", text: 'Más "corto"', step: "guion" });
  expect((await web.next())?.data).toEqual({ type: "feed", slug: "a", item });
  expect(commentWaiting(readState("a").feed, "guion")).toBe(true);
  await post("/bridge/tool", { slug: "a", name: "ready", args: { step: "guion", what: "otra versión" } }, BRIDGE);
  expect(commentWaiting(readState("a").feed, "guion")).toBe(false);
  web.close();
});

test("commentWaiting: the user's last word on a step after its last ready; other steps don't count", () => {
  const f = (kind: "albert" | "ready" | "status", step?: string) => ({ kind, step });
  expect(commentWaiting([], "guion")).toBe(false);
  expect(commentWaiting([f("albert", "guion")], "guion")).toBe(true);
  expect(commentWaiting([f("albert", "guion"), f("ready", "guion")], "guion")).toBe(false);
  expect(commentWaiting([f("ready", "guion"), f("albert", "guion"), f("ready", "board"), f("albert")], "guion")).toBe(true);
  expect(commentWaiting([f("albert", "guion"), f("ready", "guion"), f("albert", "board")], "guion")).toBe(false);
});

// ---- Borrador y Final: the draft's review, the final the app renders, Fotos and the Finder ----

const T_V1 = "2026-12-08T12:30:00.000Z";
const T_V2 = "2026-12-08T12:50:00.000Z";
const T_DRAFT = "2026-12-08T13:00:00.000Z";
const T_FINAL = "2026-12-08T14:00:00.000Z";
const FINAL = "/tmp/m/a.mp4";
const vPath = (v: number) => `/tmp/m/a-borrador-v${v}.mp4`;
const ALL_STYLE = { guion: T_GUION, board: T_BOARD, style: T_STYLE };
const draftEntry = (version: number, at: string) => ({ quality: "draft", path: vPath(version), seconds: 30, at, rev: version, version });
const finalEntry = { quality: "final", path: FINAL, seconds: 30, at: T_FINAL, rev: 2 };
const LENGTH = { kind: "trailer", target_seconds: 30 };
/** A montaje of today's tm on Borrador with two versions. */
const onDraft = (over: Record<string, unknown> = {}) =>
  onFlow("draft", { ...LENGTH, approved: ALL_STYLE, renders: [draftEntry(1, T_V1), draftEntry(2, T_V2)], ...over });
/** The draft approved: on Final, or Terminado with its final render. */
const onFinal = (step: "final" | "done" = "final", over: Record<string, unknown> = {}) =>
  onFlow(step, {
    ...LENGTH,
    approved: { ...ALL_STYLE, draft: T_DRAFT },
    renders: [draftEntry(1, T_V1), draftEntry(2, T_V2), ...(step === "done" ? [finalEntry] : [])],
    ...over,
  });
const comment = (id: number, version: number, t: number | null, text: string, over: Record<string, unknown> = {}) => ({
  id, version, t, text, by: "albert", at: T_V2, sent: false, reply: null, resolved_in: null, ...over,
});
/** `tm draft --json`: v1 from before the lanes, v2 with them. */
const draftRaw = (over: Record<string, unknown> = {}) => ({
  versions: [1, 2].map((v) => ({
    version: v,
    path: vPath(v),
    at: v === 1 ? T_V1 : T_V2,
    rev: v,
    lanes: v === 1 ? null : {
      duration: 8,
      shots: [{ n: 1, t_in: 0, t_out: 4, thumb: "/tmp/c/drafts/v2/001.jpg" }, { n: 2, t_in: 4, t_out: 8, thumb: null }],
      song: null,
    },
    exists: true,
  })),
  comments: [] as unknown[],
  current: 2,
  approved: null as string | null,
  status: null,
  waiting: false,
  ...over,
});
/** The same reading as the page gets it: each version's file and every lane thumb as /media URLs. */
const draftWeb = (raw: Record<string, any>) => ({
  ...raw,
  versions: raw.versions.map((v: any) => ({
    ...v,
    path: thumbOf(v.path),
    lanes: v.lanes && { ...v.lanes, shots: v.lanes.shots.map((s: any) => ({ ...s, thumb: s.thumb && thumbOf(s.thumb) })) },
  })),
});
const renderStatus = (over: Record<string, unknown> = {}) => ({
  state: "done", phase: "rendering", frame: 900, frames: 900, pid: 4242, pgid: 4243, started: T_DRAFT, ended: T_FINAL,
  error: null as string | null, path: FINAL, at: T_FINAL as string | null, ...over,
});
const RUNNING = { state: "running", frame: 120, ended: null, at: null };
/** `tm final --json` of a finished final. */
const finalRaw = (over: Record<string, unknown> = {}) => ({
  path: FINAL as string | null, exists: true, bytes: 52_000_000, width: 1920, height: 1080, seconds: 30.04, at: T_FINAL as string | null,
  saved: null as unknown, status: renderStatus() as unknown, approved_at: T_DRAFT, ...over,
});
const finalWeb = (raw: Record<string, any>, name: string | null = null, resolution = "1080p") => ({
  ...raw, path: raw.path && thumbOf(raw.path), name, kind: "trailer", target_seconds: 30, resolution,
});
/** Claude's `ready` on the draft at `at` (after v2's render: he reviewed it). */
const reviewed = (at = "2026-12-08T12:55:00.000Z") =>
  updateState("a", (s) => void s.feed.push({ id: `r-${at}`, kind: "ready", text: "el borrador", step: "draft", path: vPath(2), at }));
const changesTail = (n: number) =>
  `Aplícalos, contesta cada uno con \`tm comment a reply <id> --resolved-in ${n + 1} -- <texto>\` (sin \`--resolved-in\` si no lo aplicas, con el motivo), renderiza la versión siguiente, revísala con \`tm review\` y avísale con \`ready\` en el paso \`draft\`.`;
const draftOk = (n: number) =>
  `Albert aprueba el borrador v${n}. La app renderiza el final; no lo lances tú. Convierte en reglas sus comentarios de este montaje (paso 8) y espera.`;
const IN_PHOTOS = "Ya está en Fotos, en el álbum Montajes.";
const PHOTOS_RUN = ["osascript", ...PHOTOS_SCRIPT.flatMap((l) => ["-e", l]), FINAL];
const SAVED_AT = `final a --saved --at=${T_FINAL}`;
const pidOf = (args: string) =>
  Number(readFileSync(join(fakeDir, "pids"), "utf8").split("\n").find((l) => l.endsWith(` ${args}`))!.split(" ")[0]);
const ran = (args: string) => existsSync(join(fakeDir, "pids")) && readFileSync(join(fakeDir, "pids"), "utf8").includes(` ${args}\n`);
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** A render status file as tm writes it: a temporary file renamed over it. */
const writeRender = (quality: string, st: unknown) => {
  const tmp = join(projectDir("a"), `.render-${quality}.1.2.json`);
  writeFileSync(tmp, JSON.stringify(st));
  renameSync(tmp, join(projectDir("a"), `render-${quality}.json`));
};

test("GET draft is tm's reading with each version's file and lane thumbs as /media; GET final adds the name, kind and target", async () => {
  onDraft();
  updateState("a", (s) => void (s.draft = { text: "Sant Pau", at: T_GUION }));
  fakeTm({ "draft a --json": { out: draftRaw() }, "final a --json": { out: finalRaw() } });
  const draft = await getJson("/api/montajes/a/draft");
  expect(draft).toEqual({ status: 200, body: draftWeb(draftRaw()) });
  expect(draft.body.versions[1].lanes.shots[0].thumb).toBe(thumbOf("/tmp/c/drafts/v2/001.jpg"));
  expect(await getJson("/api/montajes/a/final")).toEqual({ status: 200, body: finalWeb(finalRaw(), "Sant Pau") });
  // the resolution it renders at, for «Renderizando en 4K» before any file says it
  onDraft({ resolution: "4k" });
  expect(await getJson("/api/montajes/a/final")).toEqual({ status: 200, body: finalWeb(finalRaw(), "Sant Pau", "4k") });

  // a montaje from before (Sant Pau): no name, read-only on any step
  writeProject("a", { ...flowProject("done", { flow: 0, ...LENGTH }), step: undefined });
  updateState("a", (s) => void delete s.draft);
  expect(await getJson("/api/montajes/a/final")).toEqual({ status: 200, body: finalWeb(finalRaw()) });
  expect((await getJson("/api/montajes/a/draft")).status).toBe(200);
  for (const path of ["draft", "final"]) expect((await post(`/api/montajes/a/${path}`, {})).status, path).toBe(405);
  expect((await raw("/api/montajes/a/draft", {})).status).toBe(403);
});

test("draft/comment saves the user's comment at its instant through tm, answers the reading and tells Claude nothing", async () => {
  onDraft();
  const added = draftRaw({ comments: [comment(3, 2, 11, 'Más "corto" aquí')] });
  fakeTm({
    'comment a add --version 2 --t 11.04 -- Más "corto" aquí': { out: "3\n" },
    [`comment a add --version 2 -- ${"x".repeat(600)}`]: { out: "4\n" },
    "comment a add --version 9 --t 1 -- otra": { err: "No hay versión 9 del borrador.\n", code: 2 },
    "draft a --json": { out: added },
  });
  sessions.states.set("a", "ready");
  const bridge = await sse("/bridge/stream?slug=a", BRIDGE);
  const res = await post("/api/montajes/a/draft/comment", { version: 2, t: 11.04, text: "  Más\n «corto»  aquí " });
  expect([res.status, await res.json()]).toEqual([200, draftWeb(added)]);
  expect((await post("/api/montajes/a/draft/comment", { version: 2, text: "x".repeat(700) })).status).toBe(200);
  const refused = await post("/api/montajes/a/draft/comment", { version: 9, t: 1, text: "otra" });
  expect([refused.status, await refused.json()]).toEqual([409, { error: "No hay versión 9 del borrador." }]);
  for (const body of [
    { version: 0, t: 1, text: "x" },
    { version: "2", t: 1, text: "x" },
    { version: 2, t: -1, text: "x" },
    { version: 2, t: "1", text: "x" },
    { version: 2, t: 1, text: " \n " },
    { version: 2, t: 1 },
  ]) {
    expect((await post("/api/montajes/a/draft/comment", body)).status, JSON.stringify(body)).toBe(400);
  }
  expect(tmCalls()).toEqual([
    'comment a add --version 2 --t 11.04 -- Más "corto" aquí',
    "draft a --json",
    `comment a add --version 2 -- ${"x".repeat(600)}`,
    "draft a --json",
    "comment a add --version 9 --t 1 -- otra",
  ]);
  await nothingSentBefore(bridge);
  expect(sessions.calls).toEqual([]);
  bridge.close();
});

test("draft/changes sends the user's unsent comments (an older version's too, marked), with ids and instants, marks them sent and tells Claude", async () => {
  onDraft();
  const comments = [
    comment(1, 1, 5, "de la v1"), // left unsent on v1: it goes now, with its version
    comment(2, 2, 3, "ya enviado", { sent: true }),
    comment(8, 1, 6, "enviado con la v1", { sent: true, sent_in: 1 }),
    comment(3, 2, 11, "más corto"),
    comment(4, 2, 59.96, "otra «canción»"),
    comment(5, 2, 71.5, "una nota", { by: "claude", sent: true }),
    comment(6, 2, null, "sin instante"),
  ];
  const after = draftRaw({ comments, waiting: true });
  fakeTm({
    "draft a --json": [{ out: draftRaw({ comments }) }, { out: after }],
    "comment a add --version 2 -- y el final más largo": { out: "7\n" },
    "comment a sent 1 3 4 6 7": { out: "5 enviados\n" },
  });
  const { bridge, take } = await heardBy(1);
  const res = await post("/api/montajes/a/draft/changes", { text: " y el  final\n más largo " });
  expect([res.status, await res.json()]).toEqual([200, draftWeb(after)]);
  expect(await take()).toEqual([
    {
      content: `Albert pide cambios en el borrador v2: [#1 de la v1 en 0:05,0] «de la v1»; [#3 en 0:11,0] «más corto»; [#4 en 1:00,0] «otra "canción"»; [#6] «sin instante»; [#7] «y el final más largo». ${changesTail(2)}`,
      meta: { kind: "draft-changes", step: "draft" },
    },
  ]);
  expect(tmCalls()).toEqual(["draft a --json", "comment a add --version 2 -- y el final más largo", "comment a sent 1 3 4 6 7", "draft a --json"]);
  bridge.close();
});

test("draft/changes with only a text saves it without an instant and sends it; with nothing to send, a 400 that tells nobody", async () => {
  onDraft();
  const old = [comment(2, 2, 3, "ya enviado", { sent: true }), comment(5, 1, 7, "de la v1", { sent: true, sent_in: 1 })];
  fakeTm({
    "draft a --json": { out: draftRaw({ comments: old }) },
    "comment a add --version 2 -- -más ritmo": { out: "8\n" },
    "comment a sent 8": { out: "1 enviados\n" },
  });
  const { bridge, take } = await heardBy(1);
  expect((await post("/api/montajes/a/draft/changes", { text: "-más ritmo" })).status).toBe(200);
  expect(await take()).toEqual([
    { content: `Albert pide cambios en el borrador v2: [#8] «-más ritmo». ${changesTail(2)}`, meta: { kind: "draft-changes", step: "draft" } },
  ]);
  for (const body of [{}, { text: " \n " }]) {
    const res = await post("/api/montajes/a/draft/changes", body);
    expect([res.status, await res.json()], JSON.stringify(body)).toEqual([400, { error: "No hay ningún comentario que mandar." }]);
  }
  expect((await post("/api/montajes/a/draft/changes", { text: 3 })).status).toBe(400);
  expect(tmCalls()).toEqual(["draft a --json", "comment a add --version 2 -- -más ritmo", "comment a sent 8", "draft a --json", "draft a --json", "draft a --json"]);
  await nothingSentBefore(bridge);
  bridge.close();
});

test("draft/ok approves through tm, launches the final and a detached watch on it, and tells Claude not to launch it", async () => {
  onDraft();
  reviewed();
  const approved = draftRaw({ approved: T_DRAFT });
  fakeTm({
    "approve a draft": { out: "", write: [PROJECT_A(), JSON.stringify(flowProject("final", { approved: { ...ALL_STYLE, draft: T_DRAFT } }))] },
    "render a final --background": { out: "renderizando en segundo plano → /tmp/m/a.mp4 (registro: x)\n" },
    "render-status a final --wait": { sleep: 10_000, out: "" },
    "draft a --json": { out: approved },
  });
  updateState("a", (s) => void (s.pending = [{ id: "a-draft", step: "draft", question: "¿Lo apruebas?", options: [], at: T_V2 }]));
  const { bridge, take } = await heardBy(1);
  const res = await post("/api/montajes/a/draft/ok", { ask_id: "a-draft" });
  expect([res.status, await res.json()]).toEqual([200, draftWeb(approved)]);
  expect(await take()).toEqual([{ content: draftOk(2), meta: { kind: "draft-ok", step: "draft" } }]);
  expect(readState("a").pending).toEqual([]); // the approval settles Claude's ask, as milestone 5's do
  await waitFor(() => ran("render-status a final --wait"));
  expect(tmCalls().slice(0, 2)).toEqual(["approve a draft", "render a final --background"]);
  expect(tmCalls().slice(2).sort()).toEqual(["draft a --json", "render-status a final --wait"]);
  const pid = pidOf("render-status a final --wait");
  expect(execFileSync("ps", ["-o", "pgid=", "-p", String(pid)]).toString().trim()).toBe(String(pid)); // its own group
  process.kill(pid, "SIGKILL");
  bridge.close();
});

test("draft/ok that tm refuses is a 409 with its sentence, launches nothing and tells nobody; a lost launch still tells Claude", async () => {
  onDraft();
  reviewed();
  fakeTm({ "approve a draft": { err: "Claude aún no ha traído los cambios que pediste.\n", code: 2 } });
  const { bridge, take } = await heardBy(1);
  const refused = await post("/api/montajes/a/draft/ok", {});
  expect([refused.status, await refused.json()]).toEqual([409, { error: "Claude aún no ha traído los cambios que pediste." }]);
  expect(tmCalls()).toEqual(["approve a draft"]);

  // approved, but the launch fails: the approval stands, Claude hears it, and Final offers «Renderizar el final»
  fakeTm({
    "approve a draft": { out: "" },
    "render a final --background": { err: "boom\n", code: 1 },
    "draft a --json": { out: draftRaw({ approved: T_DRAFT }) },
  });
  const res = await post("/api/montajes/a/draft/ok", {});
  expect(res.status).toBe(200);
  expect(await take()).toEqual([{ content: draftOk(2), meta: { kind: "draft-ok", step: "draft" } }]);
  await new Promise((r) => setTimeout(r, 300));
  expect(tmCalls().filter((c) => c.startsWith("render-status"))).toEqual([]);
  bridge.close();
});

test("the draft routes need the step draft on a montaje of today's tm: elsewhere or from before, a 409 that calls no tm", async () => {
  const routes = [
    ["draft/comment", { version: 1, t: 1, text: "x" }],
    ["draft/changes", { text: "x" }],
    ["draft/ok", {}],
  ] as const;
  for (const p of [
    flowProject("draft", { flow: 0 }),
    { ...flowProject("draft", { flow: 0 }), step: undefined },
    flowProject("style"),
    flowProject("final", { approved: { ...ALL_STYLE, draft: T_DRAFT } }),
  ]) {
    writeProject("a", p);
    for (const [path, body] of routes) {
      const res = await post(`/api/montajes/a/${path}`, body);
      expect([res.status, await res.json()], `${path} ${JSON.stringify(p)}`).toEqual([409, { error: CLOSED }]);
    }
  }
  expect(tmCalls()).toEqual([]);
  expect(sessions.calls).toEqual([]);
});

test("Final's buttons go by the render, not the step: photos and finder work when done and on a montaje from before", async () => {
  macReply = async (cmd) => (cmd === "osascript" ? "1\n" : "");
  fakeTm({ "final a --json": { out: finalRaw() }, [SAVED_AT]: { out: "guardado en Fotos\n" } });
  for (const p of [
    flowProject("done", { approved: { ...ALL_STYLE, draft: T_DRAFT }, renders: [finalEntry] }),
    flowProject("done", { flow: 0, renders: [finalEntry] }),
    { ...flowProject("final", { flow: 0, renders: [finalEntry] }), step: undefined },
    flowProject("draft", { flow: 0, renders: [finalEntry] }),
  ]) {
    writeProject("a", p);
    expect((await post("/api/montajes/a/final/photos", {})).status, JSON.stringify(p)).toBe(200);
    expect((await post("/api/montajes/a/final/finder", {})).status, JSON.stringify(p)).toBe(204);
  }
  expect(macCalls.map((c) => c[0])).toEqual(["osascript", "open", "osascript", "open", "osascript", "open", "osascript", "open"]);
});

test("final/render needs the step final (any flow), or a finished montaje without its final; elsewhere a 409 that launches nothing", async () => {
  fakeTm({
    "render a final --background": { out: "renderizando…\n" },
    "render-status a final --wait": { out: "" },
    "final a --json": { out: finalRaw() },
  });
  for (const p of [flowProject("draft", { approved: ALL_STYLE }), flowProject("done", { approved: { ...ALL_STYLE, draft: T_DRAFT } })]) {
    writeProject("a", p);
    const res = await post("/api/montajes/a/final/render", {});
    expect([res.status, await res.json()], JSON.stringify(p)).toEqual([409, { error: CLOSED }]);
  }
  expect(tmCalls()).toEqual(["final a --json"]); // Terminado with its final there: that one stays
  writeProject("a", flowProject("final", { flow: 0 })); // Marruecos: no final yet
  expect((await post("/api/montajes/a/final/render", {})).status).toBe(200);
  await waitFor(() => ran("render-status a final --wait"));
});

test("final/render is a 409 while a draft renders, and launches nothing", async () => {
  onFinal();
  fakeTm({ "render a final --background": { out: "renderizando…\n" }, "final a --json": { out: finalRaw() } });
  writeFileSync(join(projectDir("a"), "render-draft.json"), JSON.stringify({ ...renderStatus(RUNNING), pid: process.pid, started: "2026-12-08T10:00:00.000Z" }));
  const res = await post("/api/montajes/a/final/render", {});
  expect([res.status, await res.json()]).toEqual([409, { error: "Claude está renderizando un borrador: espera a que termine." }]);
  expect(tmCalls().filter((c) => c.startsWith("render"))).toEqual([]);
});

test("final/render on a finished montaje whose final is gone or failed renders it again", async () => {
  for (const raw of [finalRaw({ exists: false }), finalRaw({ path: null, at: null, status: renderStatus({ state: "failed", error: "boom", at: null }) })]) {
    onFinal("done");
    fakeTm({
      "final a --json": { out: raw },
      "render a final --background": { out: "renderizando…\n" },
      "render-status a final --wait": { out: "" },
    });
    const before = tmCalls().filter((c) => c === "render a final --background").length;
    expect((await post("/api/montajes/a/final/render", {})).status, JSON.stringify(raw)).toBe(200);
    expect(tmCalls().filter((c) => c === "render a final --background")).toHaveLength(before + 1);
  }
});

test("final/render launches the final and a detached watch on it that outlives the app; one already running is a 409", async () => {
  onFinal();
  const running = finalRaw({ status: renderStatus(RUNNING) });
  fakeTm({
    "render a final --background": [{ out: "renderizando en segundo plano → /tmp/m/a.mp4\n" }, { err: "Ya se está renderizando.\n", code: 2 }],
    "render-status a final --wait": { sleep: 10_000, out: "" },
    "final a --json": { out: running },
  });
  const res = await post("/api/montajes/a/final/render", {});
  expect([res.status, await res.json()]).toEqual([200, finalWeb(running)]);
  await waitFor(() => ran("render-status a final --wait"));
  const again = await post("/api/montajes/a/final/render", {});
  expect([again.status, await again.json()]).toEqual([409, { error: "Ya se está renderizando." }]);
  expect(tmCalls().filter((c) => c.startsWith("render"))).toEqual(["render a final --background", "render-status a final --wait", "render a final --background"]);

  const pid = pidOf("render-status a final --wait");
  expect(execFileSync("ps", ["-o", "pgid=", "-p", String(pid)]).toString().trim()).toBe(String(pid)); // its own group
  expect((await post("/api/quit", {})).status).toBe(200);
  await new Promise((r) => setTimeout(r, 200));
  expect(alive(pid)).toBe(true); // Salir doesn't end it: it still writes `failed` if the render dies
  process.kill(pid, "SIGKILL");
  expect(sessions.calls).toEqual(["stopAll"]); // nothing to Claude
});

test("photos imports the final from renders into Montajes, then tm marks that render saved; two taps at once import once", async () => {
  onFinal("done");
  const saved = { at: T_FINAL, saved: "2026-12-08T15:00:00.000Z" };
  fakeTm({ "final a --json": [{ out: finalRaw() }, { out: finalRaw({ saved }) }], [SAVED_AT]: { out: "guardado en Fotos\n" } });
  macReply = () => new Promise((r) => setTimeout(() => r("1\n"), 150));
  const [one, two] = await Promise.all([
    post("/api/montajes/a/final/photos", { path: "/etc/passwd" }), // the page's path is never used
    post("/api/montajes/a/final/photos", {}),
  ]);
  const got = [[one.status, await one.json()], [two.status, await two.json()]].sort((x, y) => (x[0] as number) - (y[0] as number));
  expect(got).toEqual([[200, finalWeb(finalRaw({ saved }))], [409, { error: IN_PHOTOS }]]);
  expect(macCalls).toEqual([PHOTOS_RUN]);
  expect(tmCalls().filter((c) => c.startsWith("final a --saved"))).toEqual([SAVED_AT]);
});

test("photos refuses a final still rendering, missing or already saved, and marks nothing when Fotos imports nothing", async () => {
  onFinal("done");
  const cases: [Record<string, unknown>, string][] = [
    [finalRaw({ status: renderStatus(RUNNING) }), "Se está renderizando el final: espera a que termine."],
    [finalRaw({ path: null, exists: false, at: null, status: null }), "Todavía no hay ningún vídeo final."],
    [finalRaw({ exists: false }), "Todavía no hay ningún vídeo final."],
    [finalRaw({ saved: { at: T_FINAL, saved: T_FINAL } }), IN_PHOTOS],
  ];
  for (const [view, error] of cases) {
    fakeTm({ "final a --json": { out: view } });
    const res = await post("/api/montajes/a/final/photos", {});
    expect([res.status, await res.json()], error).toEqual([409, { error }]);
  }
  expect(macCalls).toEqual([]);
  // a render saved before is not this one: it goes in
  fakeTm({ "final a --json": { out: finalRaw({ saved: { at: "2026-12-07T17:16:02", saved: T_V1 } }) }, [SAVED_AT]: { out: "" } });
  macReply = async () => "1\n";
  expect((await post("/api/montajes/a/final/photos", {})).status).toBe(200);
  // Fotos answers an empty list: not saved, and the user is told
  macReply = async () => "0\n";
  const none = await post("/api/montajes/a/final/photos", {});
  expect([none.status, await none.json()]).toEqual([
    409,
    { error: "Fotos no ha importado nada. Si te ha avisado de que ya lo tenías, no hace falta guardarlo otra vez." },
  ]);
  expect(tmCalls().filter((c) => c.startsWith("final a --saved"))).toEqual([SAVED_AT]);
  expect(macCalls).toHaveLength(2);
});

test("photos says osascript's failures in the user's words: permission, a timeout, and anything else with its detail", async () => {
  onFinal("done");
  fakeTm({ "final a --json": { out: finalRaw() } });
  const TIMEOUT = { error: "Fotos no ha contestado a tiempo. Mira si te está preguntando algo y vuelve a probar." };
  const cases: [Error, Record<string, string>][] = [
    [
      new RunError("execution error: Not authorized to send Apple events to Photos. (-1743)"),
      { error: "Dale permiso para controlar Fotos en Ajustes del Sistema → Privacidad y seguridad → Automatización." },
    ],
    [new RunError("execution error: Photos got an error: AppleEvent timed out. (-1712)"), TIMEOUT],
    [new RunError("osascript no ha respondido en 660 s", true), TIMEOUT],
    [new RunError("execution error: File /tmp/m/a.mp4 wasn’t found. (-43)"), { error: "No encuentro el vídeo terminado." }],
    [
      new RunError("execution error: Photos got an error: Can't make album. (-10000)"),
      { error: "No he podido guardarlo en Fotos.", detail: "execution error: Photos got an error: Can't make album. (-10000)" },
    ],
  ];
  for (const [e, body] of cases) {
    macReply = () => Promise.reject(e);
    const res = await post("/api/montajes/a/final/photos", {});
    expect([res.status, await res.json()], e.message).toEqual([502, body]);
  }
  expect(tmCalls().filter((c) => c.startsWith("final a --saved"))).toEqual([]);
});

test("photos tells the user when the video went into Fotos but tm could not mark it", async () => {
  onFinal("done");
  fakeTm({ "final a --json": { out: finalRaw() }, [SAVED_AT]: { err: "disco lleno\n", code: 1 } });
  macReply = async () => "1\n";
  const res = await post("/api/montajes/a/final/photos", {});
  expect([res.status, await res.json()]).toEqual([500, { error: "Ya está en Fotos, pero no he podido apuntarlo: disco lleno" }]);
});

test("finder shows the final from renders with open -R; not while it renders; a failure says so with its detail", async () => {
  onFinal("done");
  fakeTm({ "final a --json": { out: finalRaw() } });
  macReply = async () => "";
  expect((await post("/api/montajes/a/final/finder", { path: "/etc/passwd" })).status).toBe(204);
  expect(macCalls).toEqual([["open", "-R", FINAL]]);
  macReply = () => Promise.reject(new RunError("The file does not exist."));
  const failed = await post("/api/montajes/a/final/finder", {});
  expect([failed.status, await failed.json()]).toEqual([502, { error: "No he podido mostrarlo en el Finder.", detail: "The file does not exist." }]);
  fakeTm({ "final a --json": { out: finalRaw({ status: renderStatus(RUNNING) }) } });
  const running = await post("/api/montajes/a/final/finder", {});
  expect([running.status, await running.json()]).toEqual([409, { error: "Se está renderizando el final: espera a que termine." }]);
  expect(macCalls).toHaveLength(2);
});

test("the Final and Borrador routes answer 503 while the app closes, and 403 without credentials", async () => {
  onFinal("done");
  const paths = ["draft/comment", "draft/changes", "draft/ok", "final/render", "final/photos", "final/finder"];
  for (const path of paths) expect((await post(`/api/montajes/a/${path}`, {}, {})).status, path).toBe(403);
  sessions.stopping = true;
  for (const path of paths) expect((await post(`/api/montajes/a/${path}`, {})).status, path).toBe(503);
  expect(tmCalls()).toEqual([]);
  expect(macCalls).toEqual([]);
});

test("a render status file tm writes reaches every page as a render event, read from disk; also after the server restarts", async () => {
  onFinal();
  sessions.states.set("a", "ready"); // up: no step message on opening
  let web = await sse("/api/events", COOKIE);
  await post("/api/montajes/a/open", {});
  const running = renderStatus(RUNNING);
  writeRender("final", running);
  expect((await web.next())?.data).toEqual({ type: "render", slug: "a", quality: "final", ...running });
  const done = renderStatus();
  writeRender("final", done);
  expect((await web.next())?.data).toEqual({ type: "render", slug: "a", quality: "final", ...done });
  expect(tmCalls().filter((c) => c.startsWith("render"))).toEqual([]); // read from disk, not through tm
  web.close();

  // the app quits while a render runs and it dies: the file still says running; on opening, tm render-status says
  // what happened (and saves it), and the watcher goes on with the next render
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  writeRender("final", running);
  const failed = renderStatus({ state: "failed", error: "El render se cortó.\nRendered 120/900", ended: T_FINAL, at: null });
  fakeTm({ "render-status a final --json": { out: failed } });
  ({ server, hub } = createApp({ token: TOKEN, sessions, hub: new Hub({ pingMs: 50 }), run: fakeRun }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
  url = `http://127.0.0.1:${port}`;
  web = await sse("/api/events", COOKIE);
  await post("/api/montajes/a/open", {});
  // (the file system may still tell the new watcher about the write from before it started: that `running` is the
  // file's, tm's reading is the one that counts)
  let ev = await web.next();
  if (ev?.data.state === "running") ev = await web.next();
  expect(ev?.data).toEqual({ type: "render", slug: "a", quality: "final", ...failed });
  expect(tmCalls().filter((c) => c.startsWith("render"))).toEqual(["render-status a final --json"]); // only one said running
  const draft = renderStatus({ ...RUNNING, path: vPath(3) });
  writeRender("draft", draft);
  do ev = await web.next(); while (ev?.data.quality === "final"); // (that late `running` of the file's, if it comes)
  expect(ev?.data).toEqual({ type: "render", slug: "a", quality: "draft", ...draft });
  web.close();
});

test("a montaje's watcher outlives its Claude while a render runs, and closes with it otherwise", async () => {
  onFinal();
  writeRender("final", renderStatus(RUNNING));
  fakeTm({ "render-status a final --json": { out: renderStatus({ ...RUNNING, frame: 121 }) } });
  sessions.states.set("a", "ready");
  const web = await sse("/api/events", COOKIE);
  await post("/api/montajes/a/open", {});
  // tm's check on opening (the file system may tell the new watcher about the write before it, too)
  for (let ev = await web.next(); ev?.data.frame !== 121; ev = await web.next()) expect(ev?.data).toMatchObject({ frame: 120 });
  hub.sessionEnded("a");
  writeRender("final", renderStatus());
  let ev = await web.next();
  while (ev?.data.state === "running") ev = await web.next(); // that late `running` of the file's, if it comes now
  expect(ev?.data).toMatchObject({ type: "render", quality: "final", state: "done" });
  // nothing running now: the next session end closes the watcher, and a later write tells nobody
  hub.sessionEnded("a");
  writeRender("final", renderStatus({ ...RUNNING, frame: 7 }));
  await new Promise((r) => setTimeout(r, 300));
  hub.broadcast({ type: "removed", slug: "marca" });
  expect((await web.next())?.data).toEqual({ type: "removed", slug: "marca" });
  web.close();
});

test("a new launch on Borrador with the user's changes waiting sends their last request again from the saved comments", async () => {
  onDraft();
  const comments = [
    comment(1, 1, 5, "de la v1", { sent: true }),
    comment(3, 2, 11, "más corto", { sent: true }),
    comment(4, 2, null, "sin instante", { sent: true }),
    comment(5, 2, 20, "aún sin mandar"),
    comment(6, 2, 30, "una nota", { by: "claude", sent: true }),
  ];
  fakeTm({ "draft a --json": { out: draftRaw({ comments, waiting: true }) } });
  const meta = { kind: "draft-changes", step: "draft" };
  await post("/api/montajes/a/open", {});
  await waitFor(() => queued().length === 1);
  expect(queued()).toEqual([{ content: `Albert pide cambios en el borrador v2: [#3 en 0:11,0] «más corto»; [#4] «sin instante». ${changesTail(2)}`, meta }]);

  // the request's own message, still waiting, is kept and not doubled
  (hub as any).queues.delete("a");
  hub.toSession("a", "la de los cambios", meta);
  await post("/api/montajes/a/open", {});
  await waitFor(() => tmCalls().filter((c) => c === "draft a --json").length === 2);
  await new Promise((r) => setTimeout(r, 300));
  expect(queued()).toEqual([{ content: "la de los cambios", meta }]);

  // nothing asked (or the next version is in) and reviewed: the user's turn, nothing sent; never «Albert aprueba el
  // estilo» again
  (hub as any).queues.delete("a");
  reviewed();
  fakeTm({ "draft a --json": { out: draftRaw({ comments, waiting: false }) } });
  await post("/api/montajes/a/open", {});
  await waitFor(() => tmCalls().filter((c) => c === "draft a --json").length === 3);
  await new Promise((r) => setTimeout(r, 300));
  expect(queued()).toEqual([]);
  expect(tmCalls().filter((c) => c.startsWith("style"))).toEqual([]);
});

test("a draft render is watched by this server: one that dies shows failed on an open page; one watch per render", async () => {
  onDraft();
  sessions.states.set("a", "ready");
  const web = await sse("/api/events", COOKIE);
  await post("/api/montajes/a/open", {});
  const running = renderStatus({ ...RUNNING, path: vPath(3), pid: 5151, started: T_V2 });
  const failed = { ...running, state: "failed", error: "El render se cortó.", ended: T_V2 };
  // what tm's `render-status --wait` does when the render's process is gone: it saves `failed`
  fakeTm({ "render-status a draft --wait": { sleep: 500, write: [join(projectDir("a"), "render-draft.json"), JSON.stringify(failed)], out: "" } });
  writeRender("draft", running);
  expect((await web.next())?.data).toEqual({ type: "render", slug: "a", quality: "draft", ...running });
  writeRender("draft", { ...running, frame: 121 }); // progress of the same render: no second watch
  expect((await web.next())?.data).toMatchObject({ quality: "draft", state: "running", frame: 121 });
  expect((await web.next())?.data).toEqual({ type: "render", slug: "a", quality: "draft", ...failed });
  expect(tmCalls().filter((c) => c === "render-status a draft --wait")).toHaveLength(1);
  web.close();
});

test("a draft render that fails tells Claude why, once per render, and to render it again", async () => {
  onDraft();
  sessions.states.set("a", "ready");
  const web = await sse("/api/events", COOKIE);
  await post("/api/montajes/a/open", {});
  const now = new Date().toISOString();
  const failed = renderStatus({
    state: "failed", pid: 6161, started: now, ended: now, at: null, path: vPath(3), error: "Remotion falló: sin navegador\nRendered 3/900",
  });
  writeRender("draft", failed);
  expect((await web.next())?.data).toMatchObject({ quality: "draft", state: "failed", pid: 6161 });
  writeRender("draft", { ...failed, phase: "encoding" }); // the same render saved again: no second message
  expect((await web.next())?.data).toMatchObject({ pid: 6161, phase: "encoding" });
  const told = {
    content: `El render del borrador ha fallado: «Remotion falló: sin navegador». Arregla lo que lo para y vuelve a renderizarlo: ${RENDER_DRAFT}`,
    meta: { kind: "draft-failed", step: "draft" },
  };
  expect(queued()).toEqual([told]);
  // another render that fails is told too (once Claude took the first); one that ended before this server started is old news
  (hub as any).queues.delete("a");
  writeRender("draft", { ...failed, pid: 6262 });
  expect((await web.next())?.data).toMatchObject({ pid: 6262 });
  writeRender("draft", { ...failed, pid: 6363, ended: "2020-01-01T00:00:00.000Z" });
  expect((await web.next())?.data).toMatchObject({ pid: 6363 });
  expect(queued()).toEqual([told]);
  web.close();
});

test("a draft render that fails while Claude is off wakes him with it", async () => {
  onDraft();
  await openQuiet();
  await new Promise((r) => setTimeout(r, 200)); // the new watcher is listening before the write
  const opens = sessions.calls.filter((c) => c === "open a").length;
  const now = new Date().toISOString();
  writeRender("draft", renderStatus({ state: "failed", pid: 7171, started: now, ended: now, at: null, error: "" }));
  const failedOnes = () => queued().filter((m: any) => m.meta.kind === "draft-failed");
  await waitFor(() => failedOnes().length > 0);
  expect(failedOnes()).toEqual([
    { content: `El render del borrador ha fallado. Arregla lo que lo para y vuelve a renderizarlo: ${RENDER_DRAFT}`, meta: { kind: "draft-failed", step: "draft" } },
  ]);
  expect(sessions.calls.filter((c) => c === "open a").length).toBe(opens + 1);
});

test("a new launch on Borrador with no draft because its render failed tells Claude why, not the style again", async () => {
  onDraft({ renders: [] });
  writeRender("draft", renderStatus({ state: "failed", pid: 8181, started: T_V1, ended: T_V1, at: null, error: "El render se cortó.\nRendered 9/900" }));
  await post("/api/montajes/a/open", {});
  await waitFor(() => queued().length > 0);
  await new Promise((r) => setTimeout(r, 300));
  expect(queued()).toEqual([
    { content: `El render del borrador ha fallado: «El render se cortó.». Arregla lo que lo para y vuelve a renderizarlo: ${RENDER_DRAFT}`, meta: { kind: "draft-failed", step: "draft" } },
  ]);
  expect(tmCalls().filter((c) => c.startsWith("style"))).toEqual([]);
});

test("draft/changes with nothing new while Claude owes the next version sends the last request again", async () => {
  onDraft();
  const comments = [
    comment(3, 2, 11, "más corto", { sent: true }),
    comment(4, 2, null, "sin instante", { sent: true }),
    comment(5, 1, 2, "de la v1", { sent: true }),
    comment(9, 1, 4, "olvidado en la v1", { sent: true, sent_in: 2 }),
  ];
  const raw = draftRaw({ comments, waiting: true });
  fakeTm({ "draft a --json": { out: raw } });
  const { bridge, take } = await heardBy(1);
  const res = await post("/api/montajes/a/draft/changes", {});
  expect([res.status, await res.json()]).toEqual([200, draftWeb(raw)]);
  expect(await take()).toEqual([
    { content: `Albert pide cambios en el borrador v2: [#3 en 0:11,0] «más corto»; [#4] «sin instante»; [#9 de la v1 en 0:04,0] «olvidado en la v1». ${changesTail(2)}`, meta: { kind: "draft-changes", step: "draft" } },
  ]);
  expect(tmCalls().filter((c) => c.startsWith("comment"))).toEqual([]); // nothing marked: it was all sent
  bridge.close();
});

test("a draft watch ends with the app (Salir), unlike the final's", async () => {
  onDraft();
  sessions.states.set("a", "ready");
  await post("/api/montajes/a/open", {});
  fakeTm({ "render-status a draft --wait": { sleep: 30_000, out: "" } });
  writeRender("draft", renderStatus({ ...RUNNING, pid: 5252 }));
  await waitFor(() => ran("render-status a draft --wait"));
  const pid = pidOf("render-status a draft --wait");
  expect((await post("/api/quit", {})).status).toBe(200);
  await waitFor(() => !alive(pid));
});

test("final/render waits for an import into Fotos to end", async () => {
  onFinal();
  fakeTm({ "final a --json": { out: finalRaw() }, [SAVED_AT]: { out: "" } });
  let release = () => {};
  macReply = () => new Promise((r) => (release = () => r("1\n")));
  const photos = post("/api/montajes/a/final/photos", {});
  await waitFor(() => macCalls.length === 1);
  const res = await post("/api/montajes/a/final/render", {});
  expect([res.status, await res.json()]).toEqual([409, { error: "Espera a que termine de guardarse en Fotos." }]);
  release();
  expect((await photos).status).toBe(200);
  expect(tmCalls().filter((c) => c.startsWith("render"))).toEqual([]);
});

test("draft/changes with a comment tm saved without saying its id sends nothing", async () => {
  onDraft();
  fakeTm({ "draft a --json": { out: draftRaw() }, "comment a add --version 2 -- más ritmo": { out: "\n" } });
  sessions.states.set("a", "ready");
  const bridge = await sse("/bridge/stream?slug=a", BRIDGE);
  expect((await post("/api/montajes/a/draft/changes", { text: "más ritmo" })).status).toBe(500);
  expect(tmCalls()).toEqual(["draft a --json", "comment a add --version 2 -- más ritmo"]);
  await nothingSentBefore(bridge);
  bridge.close();
});

test("Final sends nothing on a new launch, and asks tm nothing for it", async () => {
  for (const step of ["final", "done"] as const) {
    onFinal(step);
    await post("/api/montajes/a/open", {});
  }
  await new Promise((r) => setTimeout(r, 300));
  expect(queued()).toEqual([]);
  expect(tmCalls().filter((c) => !c.startsWith("status"))).toEqual([]);
});


test("draft/changes while the next version renders is a 409 that saves nothing and tells nobody; a comment is still saved", async () => {
  onDraft();
  writeRender("draft", renderStatus({ ...RUNNING, path: vPath(3), pid: 5353, started: T_V2 }));
  fakeTm({ "comment a add --version 2 --t 1 -- luego": { out: "3\n" }, "draft a --json": { out: draftRaw() } });
  const { bridge } = await heardBy(1);
  for (const body of [{}, { text: "más corto" }]) {
    const res = await post("/api/montajes/a/draft/changes", body);
    expect([res.status, await res.json()], JSON.stringify(body)).toEqual([
      409,
      { error: "Claude está renderizando la versión siguiente: espera a que termine para pedir más cambios." },
    ]);
  }
  expect(tmCalls()).toEqual([]);
  expect((await post("/api/montajes/a/draft/comment", { version: 2, t: 1, text: "luego" })).status).toBe(200);
  expect(tmCalls()).toEqual(["comment a add --version 2 --t 1 -- luego", "draft a --json"]);
  await nothingSentBefore(bridge);
  bridge.close();
});

test("draft/ok before Claude's ready on the last version is a 409 that calls no tm", async () => {
  onDraft();
  reviewed("2026-12-08T12:40:00.000Z"); // his ready on v1, before v2 came
  updateState("a", (s) => void s.feed.push({ id: "x", kind: "ready", text: "otro", step: "board", at: "2026-12-08T12:59:00.000Z" }));
  const res = await post("/api/montajes/a/draft/ok", {});
  expect([res.status, await res.json()]).toEqual([409, { error: "Claude lo está revisando: espera a que te avise." }]);
  expect(tmCalls()).toEqual([]);
  expect(draftReviewed([], T_V2)).toBe(false);
  expect(draftReviewed([{ kind: "ready", step: "draft", at: "2026-12-08T12:50:00.001Z" }], T_V2)).toBe(true);
  expect(draftReviewed([{ kind: "ready", step: "draft", at: T_V2 }, { kind: "ready", step: "board", at: T_DRAFT }], T_V2)).toBe(false);
});

test("a new launch on Borrador with the last version not reviewed asks Claude to review it", async () => {
  onDraft();
  fakeTm({ "draft a --json": { out: draftRaw() } });
  await post("/api/montajes/a/open", {});
  await waitFor(() => queued().length === 1);
  expect(queued()).toEqual([
    {
      content: "El borrador v2 ya está renderizado y Albert no puede aprobarlo hasta que lo revises: revísalo con `tm review` y avísale con `ready` en el paso `draft`.",
      meta: { kind: "draft-review", step: "draft" },
    },
  ]);
});

test("a new launch on Borrador while a draft renders waits for tm's reading: nothing while it lives; once it lands, to review it", async () => {
  onDraft({ renders: [] });
  const running = renderStatus({ ...RUNNING, path: vPath(1), pid: 5454, started: T_V1 });
  writeRender("draft", running);
  fakeTm({
    "render-status a draft --json": { out: running },
    "render-status a draft --wait": { sleep: 30_000, out: "" },
    "style a --json": { out: { style: "x" } },
    "draft a --json": { out: draftRaw() },
  });
  await post("/api/montajes/a/open", {});
  await waitFor(() => tmCalls().includes("render-status a draft --json"));
  await new Promise((r) => setTimeout(r, 400));
  expect(queued()).toEqual([]);
  expect(tmCalls().filter((c) => c.startsWith("style") || c.startsWith("draft"))).toEqual([]);
  // that render lands (tm saves its version, then `done`): the relaunched Claude didn't launch it, so he hears it
  onDraft();
  writeRender("draft", { ...running, state: "done", frame: 900, ended: T_V2, at: T_V2 });
  await waitFor(() => queued().length > 0);
  writeRender("draft", { ...running, state: "done", frame: 900, ended: T_V2, at: T_V2, phase: "x" }); // saved again: once
  await new Promise((r) => setTimeout(r, 400));
  expect(queued()).toEqual([
    {
      content: "El borrador v2 ya está renderizado y Albert no puede aprobarlo hasta que lo revises: revísalo con `tm review` y avísale con `ready` en el paso `draft`.",
      meta: { kind: "draft-review", step: "draft" },
    },
  ]);
  await post("/api/quit", {});
});

test("a draft render Claude launched himself lands with no message from the app", async () => {
  onDraft();
  sessions.states.set("a", "ready");
  await openQuiet();
  await new Promise((r) => setTimeout(r, 200));
  fakeTm({ "render-status a draft --wait": { sleep: 30_000, out: "" }, "draft a --json": { out: draftRaw() } });
  const running = renderStatus({ ...RUNNING, path: vPath(3), pid: 5656, started: T_V2 });
  writeRender("draft", running);
  await waitFor(() => ran("render-status a draft --wait"));
  writeRender("draft", { ...running, state: "done", frame: 900, ended: T_DRAFT, at: T_DRAFT });
  await new Promise((r) => setTimeout(r, 500));
  expect(queued().filter((m: any) => m.meta.step === "draft")).toEqual([]);
  await post("/api/quit", {});
});

test("a new launch on Borrador whose render died while the app was closed gets draft-failed alone, not the style again", async () => {
  onDraft({ renders: [] });
  const running = renderStatus({ ...RUNNING, path: vPath(1), pid: 5555, started: T_V1 });
  const now = new Date().toISOString();
  const failed = { ...running, state: "failed", ended: now, error: "El render se cortó." };
  writeRender("draft", running);
  // tm's reading finds the process gone and saves `failed`
  fakeTm({
    "render-status a draft --json": { sleep: 200, write: [join(projectDir("a"), "render-draft.json"), JSON.stringify(failed)], out: failed },
    "style a --json": { out: { style: "x" } },
  });
  await post("/api/montajes/a/open", {});
  await waitFor(() => queued().length > 0);
  await new Promise((r) => setTimeout(r, 500));
  expect(queued()).toEqual([
    { content: `El render del borrador ha fallado: «El render se cortó.». Arregla lo que lo para y vuelve a renderizarlo: ${RENDER_DRAFT}`, meta: { kind: "draft-failed", step: "draft" } },
  ]);
  expect(tmCalls().filter((c) => c.startsWith("style"))).toEqual([]);
});

// ---- «Volver a abrir» and «Listo» ----

const T_LATER = "2026-12-08T10:10:00.000Z";
const reopenedMaterial = () =>
  flowProject("material", { reopened: { step: "material", at: T_LATER, was: { pantry: ["U1"] } }, pantry_ok: false, review: ["guion", "board"] });

test("reopen: tm reopens the step, Claude hears it in one sentence and the page gets the summary", async () => {
  onFlow("style", { approved: { guion: T_GUION, board: T_BOARD } });
  fakeTm({
    "reopen a material --json": { out: { step: "material", review: ["guion", "board"] }, write: [PROJECT_A(), JSON.stringify(reopenedMaterial())] },
    "status a --json": { out: { slug: "a", step: "material", reopened: "material" } },
  });
  const { bridge, take } = await heardBy(1);
  const res = await post("/api/montajes/a/reopen", { step: "material" });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ summary: { slug: "a", step: "material", reopened: "material" } });
  expect(await take()).toEqual([
    {
      content: "Albert ha vuelto a abrir Material; el guion y el storyboard quedan a revisar cuando termine.",
      meta: { kind: "reopen", step: "material" },
    },
  ]);
  expect(tmCalls()).toEqual(["reopen a material --json", "status a --json"]);
  bridge.close();
});

test("reopen is refused with a Spanish sentence: Final, a render running, a step tm says is not reached", async () => {
  onFlow("final", { approved: { guion: T_GUION, board: T_BOARD, style: T_LATER, draft: T_LATER } });
  for (const step of ["final", "nuevo"]) {
    const res = await post("/api/montajes/a/reopen", { step });
    expect([res.status, await res.json()], step).toEqual([409, { error: "Ese paso no se puede volver a abrir." }]);
  }
  expect((await post("/api/montajes/a/reopen", { step: "otro" })).status).toBe(400);
  const file = join(projectDir("a"), "render-final.json");
  writeFileSync(file, JSON.stringify({ state: "running", pid: 1 }));
  let res = await post("/api/montajes/a/reopen", { step: "draft" });
  expect([res.status, await res.json()]).toEqual([409, { error: "Se está renderizando: espera a que termine para volver a abrir un paso." }]);
  expect(tmCalls()).toEqual([]);
  writeFileSync(file, JSON.stringify({ state: "done" }));
  fakeTm({ "reopen a music --json": { code: 2, err: "Todavía no has llegado a ese paso." } });
  res = await post("/api/montajes/a/reopen", { step: "music" });
  expect([res.status, await res.json()]).toEqual([409, { error: "Todavía no has llegado a ese paso." }]);
  expect(sessions.calls).toEqual([]); // nothing went to Claude
});

test("Material reopened takes pantry changes again, script or not", async () => {
  writeProject("a", reopenedMaterial());
  fakeTm({ "pantry a --add U1 --json": { out: { count: 1, sure: 0, verdict: "short", ok: false, days: [] } } });
  expect((await post("/api/montajes/a/pantry", { add: ["U1"] })).status).toBe(200);
});

test("«Listo» approves the reopened step through tm, frees what no longer goes in and tells Claude what changed", async () => {
  writeProject("a", reopenedMaterial());
  const listo = {
    step: "material",
    review: ["guion", "board"],
    changes: {
      added: [{ uuid: "U2", kind: "photo", what: "la tarta" }],
      removed: [{ uuid: "U3", kind: "video", what: "la ola", shots: [23] }],
      out: [{ n: 23, what: "la ola" }],
      single: [],
      stayed: [],
      musts: [],
    },
  };
  fakeTm({
    "approve a material --json": { out: { step: "guion", listo }, write: [PROJECT_A(), JSON.stringify(flowProject("guion", { review: ["guion", "board"] }))] },
    "free a --json": { out: { bytes: 0 } },
    "status a --json": { out: { slug: "a", step: "guion" } },
  });
  const { bridge, take } = await heardBy(1);
  const res = await post("/api/montajes/a/reopen/done", {});
  expect(res.status).toBe(200);
  const [said] = await take();
  expect(said.meta).toEqual({ kind: "listo", step: "material" });
  expect(said.content).toContain("+1 foto: «la tarta»");
  expect(said.content).toContain("sale del montaje el plano 23: «la ola»");
  expect(said.content).toContain("Repasa en orden el guion y el storyboard");
  expect(said.content).not.toContain("Fuera");
  expect(tmCalls().filter((c) => !c.startsWith("board "))).toEqual(["approve a material --json", "free a --json", "status a --json"]);
  bridge.close();
});

test("with a step reopened, its own approval is its «Listo»; with none open, «Listo» is a 409", async () => {
  writeProject("a", reopenedMaterial());
  fakeTm({
    "approve a material --json": { out: { step: "guion", listo: { step: "material", review: [], changes: {} } } },
    "free a --json": { out: { bytes: 0 } },
    "pantry a --json": { out: { count: 1, sure: 0, verdict: "short", ok: true, days: [] } },
  });
  expect((await post("/api/montajes/a/pantry/ok", {})).status).toBe(200);
  expect(tmCalls().filter((c) => !c.startsWith("board "))).toEqual(["approve a material --json", "free a --json", "pantry a --json"]);
  onFlow("guion", { edit: { items: [] } });
  const none = await post("/api/montajes/a/reopen/done", {});
  expect([none.status, await none.json()]).toEqual([409, { error: "No hay ningún paso abierto de nuevo." }]);
});

test("with Imprescindibles reopened, removing the last one doesn't send Claude on to Qué escuchar: that waits for «Listo»", async () => {
  writeProject("a", flowProject("must", { reopened: { step: "must", at: T_LATER, was: { musts: ["La cena"] } }, musts_ok: false }));
  fakeTm({
    "must a --remove 0 --expect=La cena": { out: "quitado «La cena»: quedan 0" },
    "must a --add=El faro": { out: "añadido" },
    "must a --json": { out: { searched: true, ok: false, items: [] } },
  });
  const { bridge, take } = await heardBy(1);
  expect((await post("/api/montajes/a/musts/remove", { n: 0, text: "La cena" })).status).toBe(200);
  expect((await post("/api/montajes/a/musts/add", { text: "El faro" })).status).toBe(200);
  const [said] = (await take()) as { content: string; meta: { kind: string } }[];
  expect(said.meta.kind).toBe("musts-add"); // the first thing Claude hears: nothing about Qué escuchar
  bridge.close();
});

test("with Música reopened, choosing a song tells Claude to wait for «Listo», not to go on with the script", async () => {
  writeProject("a", flowProject("music", { reopened: { step: "music", at: T_LATER, was: { song: "m1" } }, review: ["guion", "board"] }));
  fakeTm({ "music list a --json": { out: musicRaw() }, "music choose a -- m2": { out: "elegida Luna" } });
  const { bridge, take } = await heardBy(1);
  expect((await post("/api/montajes/a/music/choose", { id: "m2" })).status).toBe(200);
  expect(await take()).toEqual([
    {
      content: 'Albert elige «Luna "azul"». Música está abierta de nuevo: no rehagas nada hasta que pulse «Listo».',
      meta: { kind: "music-choose", step: "music" },
    },
  ]);
  bridge.close();
});

test("«Listo» that lands on Qué escuchar with nothing proposed tells Claude to go on with it", async () => {
  writeProject("a", flowProject("must", { reopened: { step: "must", at: T_LATER, was: { musts: ["la cumbre"] } }, musts_ok: false }));
  const listo = { step: "must", review: [], changes: { added: [], removed: ["la cumbre"] } };
  fakeTm({
    "approve a must --json": { out: { step: "listen", listo }, write: [PROJECT_A(), JSON.stringify(flowProject("listen", { listen: null }))] },
    "status a --json": { out: { slug: "a", step: "listen" } },
  });
  const { bridge, take } = await heardBy(1);
  expect((await post("/api/montajes/a/reopen/done", {})).status).toBe(200);
  const [said] = (await take()) as { content: string }[];
  expect(said.content).toBe(
    "Albert ha terminado con Imprescindibles («Listo»). Cambios: quitado el imprescindible «la cumbre». Sigue con Qué escuchar: propón qué escuchar con `tm listen a --propose archivo`.",
  );
  bridge.close();
});

// ---- Closing the last window stops Montajes, as Salir does (a reload or a page that comes back doesn't) ----

/** An app of its own that stops once no page is left for `idleQuitMs`. */
async function idleApp(idleQuitMs = 120) {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  ({ server, hub } = createApp({ token: TOKEN, sessions, hub: new Hub({ pingMs: 50 }), run: fakeRun, idleQuitMs }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
  url = `http://127.0.0.1:${port}`;
}
const stopped = () => sessions.calls.includes("stopAll") && !server.listening;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("the last page closed, Montajes stops after a moment, as with Salir", async () => {
  await idleApp();
  const page = await sse("/api/events", COOKIE);
  await pause(200);
  expect(stopped()).toBe(false); // a page is open
  page.close();
  await waitFor(stopped);
});

test("a page that comes back within that moment (a reload) keeps it running", async () => {
  await idleApp(300);
  const page = await sse("/api/events", COOKIE);
  page.close();
  await pause(100);
  const again = await sse("/api/events", COOKIE);
  await pause(500);
  expect(stopped()).toBe(false);
  again.close();
  await waitFor(stopped);
});

test("one window closed with another still open: it keeps running", async () => {
  await idleApp();
  const one = await sse("/api/events", COOKIE);
  const other = await sse("/api/events", COOKIE);
  one.close();
  await pause(300);
  expect(stopped()).toBe(false);
  other.close();
  await waitFor(stopped);
});

test("before any page has come (started by «Arrancar», the page still on its way), it doesn't stop", async () => {
  await idleApp();
  await pause(400);
  expect(stopped()).toBe(false);
});

test("with Claude at work, it waits for him to finish before stopping", async () => {
  sessions.states.set("a", "ready");
  sessions.busy.add("a");
  await idleApp();
  const page = await sse("/api/events", COOKIE);
  page.close();
  await pause(400);
  expect(stopped()).toBe(false);
  sessions.busy.delete("a");
  await waitFor(stopped);
});

test("while the videos are being listened to (Whisper), it waits for that to end before stopping", async () => {
  onStep("listen");
  fakeTm({
    "listen a --json": { out: listenRaw(["U1", "U2", "U3"]) },
    "story a --listen U1 U2 U3": { lines: ["U1 escuchado: 0s hola", "U2 ya escuchado", "U3 escuchado: 1s adiós"], lineSleep: 250 },
  });
  await idleApp();
  const page = await sse("/api/events", COOKIE);
  expect((await post("/api/montajes/a/listen/go", { uuids: ["U1", "U2", "U3"] })).status).toBe(202);
  page.close();
  await pause(400);
  expect(stopped()).toBe(false);
  await waitFor(stopped);
});

test("while «Guardar en Fotos» is under way, it waits for it before stopping", async () => {
  let saved!: () => void;
  macReply = (cmd) => (cmd === "osascript" ? new Promise((r) => (saved = () => r("1\n"))) : Promise.resolve(""));
  fakeTm({ "final a --json": { out: finalRaw() }, [SAVED_AT]: { out: "guardado en Fotos\n" } });
  writeProject("a", flowProject("done", { approved: { ...ALL_STYLE, draft: T_DRAFT }, renders: [finalEntry] }));
  await idleApp();
  const page = await sse("/api/events", COOKIE);
  const saving = post("/api/montajes/a/final/photos", {});
  await waitFor(() => saved !== undefined);
  page.close();
  await pause(400);
  expect(stopped()).toBe(false);
  saved();
  expect((await saving).status).toBe(200);
  await waitFor(stopped);
});
