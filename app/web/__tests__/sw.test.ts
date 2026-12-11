import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";

// public/sw.js as the browser runs it: its events, with fake caches and network. The real thing (the server stopped
// under an open page) is checked in Chrome.
const CODE = readFileSync(join(import.meta.dirname, "..", "public", "sw.js"), "utf8");

class FakeRequest {
  url: string;
  init: RequestInit;
  constructor(url: string, init: RequestInit = {}) {
    this.url = url;
    this.init = init;
  }
}

function worker(network: () => Promise<Response>, cached: Record<string, string[]> = {}) {
  const on: Record<string, (e: any) => void> = {};
  const self = {
    addEventListener: (type: string, f: (e: any) => void) => (on[type] = f),
    skipWaiting: vi.fn(async () => {}),
    clients: { claim: vi.fn(async () => {}) },
    registration: { navigationPreload: { enable: vi.fn(async () => {}) } },
  };
  const added: FakeRequest[] = [];
  const offline = new Response("la página sin servidor");
  const caches = {
    open: vi.fn(async (name: string) => ({ add: async (r: FakeRequest) => void (added.push(r), (cached[name] ??= []).push(r.url)) })),
    keys: async () => Object.keys(cached),
    delete: vi.fn(async (name: string) => delete cached[name]),
    match: vi.fn(async (url: string, o: { cacheName: string }) => (cached[o.cacheName]?.includes(url) ? offline : undefined)),
  };
  new Function("self", "caches", "fetch", "Request", "Response", CODE)(self, caches, vi.fn(network), FakeRequest, Response);
  const run = async (type: string, e: Record<string, unknown> = {}) => {
    let answer: Promise<Response> | undefined;
    const waits: Promise<unknown>[] = [];
    on[type]({ ...e, waitUntil: (p: Promise<unknown>) => void waits.push(p), respondWith: (p: Promise<Response>) => (answer = p) });
    const result = await answer;
    await Promise.all(waits);
    return answer && result;
  };
  return { self, caches, added, offline, run, cached };
}

const navigate = (mode = "navigate") => ({ request: { mode, url: "http://127.0.0.1:4870/" }, preloadResponse: Promise.resolve(undefined) });

describe("the installed app's service worker", () => {
  test("installs with the offline page fresh from the server (not the HTTP cache), and takes over at once", async () => {
    const w = worker(async () => new Response("x"));
    await w.run("install");
    expect(w.added.map((r) => [r.url, r.init.cache])).toEqual([["/offline.html", "reload"]]);
    expect(w.self.skipWaiting).toHaveBeenCalled();
  });

  test("on activating, drops the caches of older versions, turns navigation preload on and claims the open pages", async () => {
    const w = worker(async () => new Response("x"), { "montajes-offline-v0": ["/offline.html"] });
    await w.run("install");
    await w.run("activate");
    expect(Object.keys(w.cached)).toEqual(["montajes-offline-v1"]);
    expect(w.self.registration.navigationPreload.enable).toHaveBeenCalled();
    expect(w.self.clients.claim).toHaveBeenCalled();
  });

  test("with the server up, a page comes from it, whatever it answers (a 403 too)", async () => {
    const page = new Response("la app", { status: 200 });
    const w = worker(async () => page);
    await w.run("install");
    expect(await w.run("fetch", navigate())).toBe(page);
    const refused = new Response("", { status: 403 });
    const w2 = worker(async () => refused);
    await w2.run("install");
    expect(await w2.run("fetch", navigate())).toBe(refused);
  });

  test("each page that comes from the server refreshes the offline page: a rebuilt one is kept without a new worker", async () => {
    const w = worker(async () => new Response("la app"));
    await w.run("install");
    w.added.length = 0;
    await w.run("fetch", navigate());
    expect(w.added.map((r) => [r.url, r.init.cache])).toEqual([["/offline.html", "reload"]]);
  });

  test("with the server down, a page is the offline one", async () => {
    const w = worker(async () => {
      throw new TypeError("Failed to fetch");
    });
    await w.run("install");
    expect(await w.run("fetch", navigate())).toBe(w.offline);
  });

  test("anything but a page (the API, media, /health) is left to the browser", async () => {
    const w = worker(async () => {
      throw new TypeError("Failed to fetch");
    });
    await w.run("install");
    expect(await w.run("fetch", navigate("cors"))).toBeUndefined();
    expect(await w.run("fetch", navigate("no-cors"))).toBeUndefined();
  });
});
