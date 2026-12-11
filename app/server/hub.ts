import type { ServerResponse } from "node:http";

/** `error`: why it is dead, in our words; `tail`: the last lines Claude's screen showed, when there were any. */
export type SessionInfo = { state: "off" | "starting" | "ready" | "dead"; busy: boolean; error?: string; tail?: string };

/** The visible terminal: plain rows (trailing blanks dropped) and the same viewport as escape sequences. */
export type ScreenSnapshot = { rows: string[]; ansi: string; cols: number; rows_count: number };

export type SessionControl = {
  /** stopAll has begun: the app is shutting down and launches nothing more. */
  readonly stopping: boolean;
  open(slug: string): void;
  interrupt(slug: string): void;
  /** Resolves once its process has exited (or there was none). */
  stop(slug: string): Promise<void>;
  stopAll(): Promise<void>;
  info(slug: string): SessionInfo;
  /** The visible screen of the montaje's live process, or null when there is none. */
  screen(slug: string): ScreenSnapshot | null;
};

export type Perm = { request_id: string; tool_name: string; description: string; input_preview: string };

/** Event for the web (`/api/events`): `{type, slug, ...}`. */
/**
 * `ask-done` `{ask_id}`: an ask was answered, or withdrawn (a newer one for the same step replaced it), so open
 * pages drop its card.
 */
/** `board` `{board}`: the storyboard changed (an app change, or Claude's through project.json), as the routes return it. */
/** `pantry` `{pantry}`: the pantry changed through the app (the view, as GET pantry returns it). */
/** `draft` `{draft}`: a draft's state changed (its session ended without a project: `draft.notice`). */
/** `started` `{started}`: the user pressed «Empezar» (when, ISO); pages move from Nuevo montaje to Material. */
/** `removed`: a failed new montaje was discarded; pages drop it. */
/** `quit`: the app is shutting down (Salir, or a signal); every open page says so instead of reopening anything. */
/** `freed` `{bytes}`: `tm free` removed the videos that won't go in, once the user approved the material. */
/** `collections`: a montaje or a collection was made, moved or deleted; Inicio reads its list again. */
export type WebEvent =
  | ({ type: "state" | "feed" | "ask" | "ask-done" | "perm" | "perm-done" | "summary" | "board" | "pantry" | "listen" | "draft" | "started" | "removed" | "render" | "freed"; slug: string } & Record<string, unknown>)
  | { type: "collections" }
  | { type: "quit"; close?: boolean };

const openStream = (res: ServerResponse) => {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  res.write(": ok\n\n"); // flushes the headers so the client knows it is connected
};

const channelFrame = (content: string, meta: Record<string, string>) =>
  `event: channel\ndata: ${JSON.stringify({ content, meta })}\n\n`;
/** Whether a queued channel frame's meta has all these values. */
const hasMeta = (frame: string, meta: Record<string, string>) => {
  try {
    const sent = JSON.parse(frame.split("\ndata: ")[1]).meta ?? {};
    return Object.entries(meta).every(([k, v]) => sent[k] === v);
  } catch {
    return false;
  }
};

/**
 * Fan-out between the web and the channel bridges: one bridge SSE per montaje (channel messages queue until it
 * connects, and while the montaje is held), any number of web SSE streams, and the permission requests still open.
 */
export class Hub {
  private bridges = new Map<string, ServerResponse>();
  private queues = new Map<string, string[]>();
  /** Montajes whose channel messages wait in the queue: their Claude is starting and would drop them. */
  private held = new Set<string>();
  private web = new Set<ServerResponse>();
  private connectFns: ((slug: string) => void)[] = [];
  private endedFns: ((slug: string) => void)[] = [];
  private pagesFns: ((open: number) => void)[] = [];
  private openPerms = new Map<string, Map<string, Perm>>();
  private pingMs: number;
  private pinger?: NodeJS.Timeout;

  /** `pingMs`: interval of the `: ping` comment that keeps idle streams alive (undici drops a body idle for 300 s). */
  constructor(opts: { pingMs?: number } = {}) {
    this.pingMs = opts.pingMs ?? 30_000;
  }

  /** Sends a channel message to the montaje's session, or queues it until its bridge connects and it isn't held. */
  toSession(slug: string, content: string, meta: Record<string, string>): void {
    this.queues.set(slug, [...(this.queues.get(slug) ?? []), channelFrame(content, meta)]);
    this.flush(slug);
  }

  /** Drops the queued channel messages of the montaje whose meta has these values (a message a new one replaces). */
  dropQueued(slug: string, meta: Record<string, string>): void {
    this.queues.set(slug, (this.queues.get(slug) ?? []).filter((frame) => !hasMeta(frame, meta)));
  }

  /** Whether a channel message of the montaje whose meta has these values is still waiting in the queue. */
  hasQueued(slug: string, meta: Record<string, string>): boolean {
    return (this.queues.get(slug) ?? []).some((frame) => hasMeta(frame, meta));
  }

  /** Channel messages for the montaje wait from now on (a new Claude is starting), even with its bridge connected. */
  hold(slug: string): void {
    this.held.add(slug);
  }

  /** Sends `content` ahead of everything queued, then the queue, and lets channel messages through again. */
  release(slug: string, content: string, meta: Record<string, string>): void {
    this.queues.set(slug, [channelFrame(content, meta), ...(this.queues.get(slug) ?? [])]);
    this.held.delete(slug);
    this.flush(slug);
  }

  bridgeConnected(slug: string): boolean {
    return this.bridges.has(slug);
  }

  /** A channel message for the montaje would go out now: its bridge is connected and it isn't held. */
  deliverable(slug: string): boolean {
    return this.bridges.has(slug) && !this.held.has(slug);
  }

  onBridgeConnect(fn: (slug: string) => void): void {
    this.connectFns.push(fn);
  }

  /** Called when a montaje's session stops or dies: its permissions go, and `onSessionEnded` handlers run. */
  sessionEnded(slug: string): void {
    this.clearPerms(slug);
    for (const fn of this.endedFns) fn(slug);
  }

  onSessionEnded(fn: (slug: string) => void): void {
    this.endedFns.push(fn);
  }

  broadcast(event: WebEvent): void {
    const frame = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of this.web) res.write(frame);
  }

  attachBridge(slug: string, res: ServerResponse): void {
    const old = this.bridges.get(slug);
    if (old) {
      old.end();
      this.clearPerms(slug); // they belonged to the session that bridge served
    }
    this.bridges.set(slug, res);
    res.on("close", () => {
      if (this.bridges.get(slug) === res) this.bridges.delete(slug);
      this.stopPingIfIdle();
    });
    openStream(res);
    this.startPing();
    for (const fn of this.connectFns) fn(slug);
    this.flush(slug);
  }

  attachWeb(res: ServerResponse): void {
    this.web.add(res);
    res.on("close", () => {
      if (!this.web.delete(res)) return; // closeAll already let it go
      this.stopPingIfIdle();
      for (const fn of this.pagesFns) fn(this.web.size);
    });
    openStream(res);
    this.startPing();
    for (const fn of this.pagesFns) fn(this.web.size);
  }

  /** Called with how many pages are open each time one comes or goes. */
  onPages(fn: (open: number) => void): void {
    this.pagesFns.push(fn);
  }

  addPerm(slug: string, perm: Perm): void {
    if (!this.openPerms.has(slug)) this.openPerms.set(slug, new Map());
    this.openPerms.get(slug)!.set(perm.request_id, perm);
    this.broadcast({ type: "perm", slug, perm });
  }

  perms(slug: string): Perm[] {
    return [...(this.openPerms.get(slug)?.values() ?? [])];
  }

  /**
   * Sends the answer to the connected bridge, never held (a running Claude asked for it); false (nothing sent)
   * when there is no bridge or the request isn't pending.
   */
  answerPerm(slug: string, request_id: string, behavior: "allow" | "deny"): boolean {
    const res = this.bridges.get(slug);
    if (!res || !this.openPerms.get(slug)?.has(request_id)) return false;
    res.write(`event: permission\ndata: ${JSON.stringify({ request_id, behavior })}\n\n`);
    this.openPerms.get(slug)!.delete(request_id);
    this.broadcast({ type: "perm-done", slug, request_id });
    return true;
  }

  /** Ends every open stream (bridges and web) and its connection, so the server can close. */
  closeAll(): void {
    for (const res of [...this.bridges.values(), ...this.web]) res.end(() => res.socket?.destroy());
    this.bridges.clear();
    this.web.clear();
    this.stopPingIfIdle();
  }

  private clearPerms(slug: string): void {
    for (const request_id of this.openPerms.get(slug)?.keys() ?? []) {
      this.broadcast({ type: "perm-done", slug, request_id });
    }
    this.openPerms.delete(slug);
  }

  private startPing(): void {
    this.pinger ??= setInterval(() => {
      for (const res of [...this.bridges.values(), ...this.web]) res.write(": ping\n\n");
    }, this.pingMs);
  }

  private stopPingIfIdle(): void {
    if (this.bridges.size || this.web.size) return;
    clearInterval(this.pinger);
    this.pinger = undefined;
  }

  private flush(slug: string): void {
    const res = this.bridges.get(slug);
    if (!res || this.held.has(slug)) return;
    const queued = this.queues.get(slug) ?? [];
    this.queues.delete(slug);
    for (const frame of queued) res.write(frame);
  }
}
