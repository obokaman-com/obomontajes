import { afterEach, beforeEach, expect, test } from "vitest";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { createBridge } from "../bridge.ts";

const TOKEN = "secret";
let app: http.Server;
let url: string;
let streams: http.ServerResponse[];
let streamConnects: number;
let toolCalls: any[];
let permissionRequests: any[];
let client: Client;
let server: ReturnType<typeof createBridge>;

const readBody = (req: http.IncomingMessage) =>
  new Promise<any>((resolve) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => resolve(b ? JSON.parse(b) : {}));
  });

const waitFor = async (cond: () => boolean, ms = 3000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timeout waiting for condition");
    await new Promise((r) => setTimeout(r, 10));
  }
};

const emit = (event: string, data: unknown) => {
  for (const s of streams) s.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
};

beforeEach(async () => {
  streams = [];
  streamConnects = 0;
  toolCalls = [];
  permissionRequests = [];
  app = http.createServer(async (req, res) => {
    if (req.headers["x-tm-token"] !== TOKEN) return void res.writeHead(401).end();
    if (req.method === "GET" && req.url === "/bridge/stream?slug=demo") {
      streamConnects++;
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(": hello\n\n");
      streams.push(res);
      res.on("close", () => {
        const i = streams.indexOf(res);
        if (i >= 0) streams.splice(i, 1);
      });
      return;
    }
    if (req.method === "POST" && req.url === "/bridge/tool") {
      toolCalls.push(await readBody(req));
      return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ text: "ask_id=a1" }));
    }
    if (req.method === "POST" && req.url === "/bridge/permission-request") {
      permissionRequests.push(await readBody(req));
      return void res.writeHead(204).end();
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  server = createBridge({ url, token: TOKEN, slug: "demo" });
  client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  await waitFor(() => streams.length === 1);
});

afterEach(async () => {
  await client.close();
  await server.close();
  for (const s of streams) s.destroy();
  app.closeAllConnections();
  await new Promise((r) => app.close(r));
});

test("declares the channel and permission capabilities", () => {
  const exp = client.getServerCapabilities()?.experimental ?? {};
  expect(exp).toHaveProperty("claude/channel");
  expect(exp).toHaveProperty("claude/channel/permission");
  expect(client.getInstructions()).toContain("«demo»");
});

test("a tool call is forwarded to the app and its answer returned", async () => {
  const res: any = await client.callTool({
    name: "ask",
    arguments: { step: "music", question: "¿Cuál?", options: [{ label: "A" }] },
  });
  expect(res.isError).toBeFalsy();
  expect(res.content[0].text).toContain("ask_id=a1");
  expect(toolCalls).toHaveLength(1);
  expect(toolCalls[0]).toMatchObject({ slug: "demo", name: "ask", args: { step: "music" } });
});

test("a channel event from the app becomes a notifications/claude/channel", async () => {
  const got = new Promise<any>((resolve) =>
    client.setNotificationHandler(
      z.object({ method: z.literal("notifications/claude/channel"), params: z.object({}).passthrough() }),
      (n) => resolve(n.params),
    ),
  );
  emit("channel", { content: "hola", meta: { kind: "answer" } });
  expect(await got).toMatchObject({ content: "hola", meta: { kind: "answer" } });
});

test("a permission request goes to the app and the answer comes back", async () => {
  const got = new Promise<any>((resolve) =>
    client.setNotificationHandler(
      z.object({ method: z.literal("notifications/claude/channel/permission"), params: z.object({}).passthrough() }),
      (n) => resolve(n.params),
    ),
  );
  await client.notification({
    method: "notifications/claude/channel/permission_request",
    params: { request_id: "abcde", tool_name: "Bash", description: "run ls", input_preview: "ls" },
  } as any);
  await waitFor(() => permissionRequests.length === 1);
  expect(permissionRequests[0]).toMatchObject({ slug: "demo", request_id: "abcde", tool_name: "Bash" });
  emit("permission", { request_id: "abcde", behavior: "allow" });
  expect(await got).toMatchObject({ request_id: "abcde", behavior: "allow" });
});

test("reconnects the stream if the app restarts", async () => {
  for (const s of [...streams]) s.destroy();
  await waitFor(() => streamConnects >= 2 && streams.length === 1, 3000);
});

test("ask sends recommended as an option index and evidence as a list", async () => {
  const res: any = await client.callTool({
    name: "ask",
    arguments: {
      step: "music",
      question: "¿Cuál?",
      options: [{ label: "A" }, { label: "B" }],
      recommended: 1,
      evidence: ["bpm 92", "dura 2:10"],
    },
  });
  expect(res.isError).toBeFalsy();
  expect(toolCalls[0].args).toMatchObject({ recommended: 1, evidence: ["bpm 92", "dura 2:10"] });
});

test("rejects an ask whose recommended option does not exist", async () => {
  for (const recommended of [2, -1, 0.5, "B"]) {
    const res: any = await client.callTool({
      name: "ask",
      arguments: { step: "music", question: "¿Cuál?", options: [{ label: "A" }, { label: "B" }], recommended },
    });
    expect(res.isError, String(recommended)).toBe(true);
  }
  expect(toolCalls).toHaveLength(0);
});

test("the repaso is a step: its ask and its done reach the app", async () => {
  const ask: any = await client.callTool({
    name: "ask",
    arguments: { step: "repaso", question: "¿Lo escribo?", options: [{ label: "Sí, escríbelo" }, { label: "No" }] },
  });
  const done: any = await client.callTool({ name: "done", arguments: { step: "repaso" } });
  expect(ask.isError).toBeFalsy();
  expect(done.isError).toBeFalsy();
  expect(toolCalls.map((c) => [c.name, c.args.step])).toEqual([["ask", "repaso"], ["done", "repaso"]]);
});

test("rejects a tool with an unknown step", async () => {
  const res: any = await client.callTool({
    name: "ask",
    arguments: { step: "x", question: "?", options: [{ label: "A" }] },
  });
  expect(res.isError).toBe(true);
  expect(toolCalls).toHaveLength(0);
});

test("ignores a malformed event and keeps the stream", async () => {
  const got = new Promise<any>((resolve) =>
    client.setNotificationHandler(
      z.object({ method: z.literal("notifications/claude/channel"), params: z.object({}).passthrough() }),
      (n) => resolve(n.params),
    ),
  );
  for (const s of streams) s.write("event: channel\ndata: null\n\nevent: channel\ndata: 5\n\n");
  emit("channel", { content: "valido", meta: {} });
  expect(await got).toMatchObject({ content: "valido" });
  expect(streamConnects).toBe(1);
});

test("an inherited property name is not a tool", async () => {
  const res: any = await client.callTool({ name: "toString", arguments: {} });
  expect(res.isError).toBe(true);
  expect(res.content[0].text).toContain("Herramienta desconocida");
  expect(toolCalls).toHaveLength(0);
});

test("main.ts exits when stdin closes", async () => {
  const child = spawn(process.execPath, [fileURLToPath(new URL("../main.ts", import.meta.url))], {
    env: { ...process.env, TM_APP_URL: url, TM_APP_TOKEN: TOKEN, TM_APP_SLUG: "demo" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
  const init = {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "0" } },
  };
  child.stdin.write(JSON.stringify(init) + "\n");
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  await waitFor(() => streams.length === 2, 5000);
  child.stdin.end();
  const timer = setTimeout(() => child.kill("SIGKILL"), 2000);
  const code = await exited;
  clearTimeout(timer);
  expect(code).toBe(0);
});
