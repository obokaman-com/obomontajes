import { randomUUID } from "node:crypto";
import { accessSync, chmodSync, constants, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { type IPty, spawn } from "node-pty";
import type { Hub, ScreenSnapshot, SessionControl, SessionInfo } from "./hub.ts";
import { appDir, configDir, REPO, tmHome, who } from "./paths.ts";
import { Screen, letters } from "./screen.ts";
import { readState, updateState } from "./state.ts";

/**
 * Claude Code's sandbox (code.claude.com/docs/en/sandboxing): every command runs without asking the user, inside
 * macOS's Seatbelt. It reads, but writes only in its own scratch folder (never the Photos library, the montajes or this
 * repo) and reaches no network, so nothing leaves the computer. tm runs outside it (Photos, the music search), allowed
 * by its own rule; no command may step out of the sandbox otherwise.
 */
const SANDBOX = {
  sandbox: {
    enabled: true,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: false,
    excludedCommands: ["uv run tm:*"],
    network: { allowedDomains: [] },
    filesystem: { allowWrite: [`/private/tmp/claude-${process.getuid?.() ?? 501}`], denyWrite: [REPO] },
  },
  // The user can't answer the terminal, so a message from another of their Claude sessions would wait there until it
  // expired (a session that bypasses permissions is held by default): accept them, for the app's sessions only
  crossSessionInbound: "accept",
};

/**
 * The sandbox stops commands only: Claude's file tools follow permission rules (code.claude.com/docs/en/sandboxing).
 * An `Edit` deny covers Write and NotebookEdit too, can't be allowed back from any level, and binds its subagents
 * (code.claude.com/docs/en/permissions): the engine's code is changed in a development session, never from a montaje.
 * Everything at the repo's top is denied, read when the session starts, but `skill/`: the rules and the skill's
 * improvements the user accepts are written there (paso 8, Repaso). One rule for the whole repo can't do it: a deny
 * can't be allowed back, and neither `!skill/**` after `Edit(./**)` nor `Edit(./*)` left `skill/` writable (tried
 * with Claude Code 2.1.340). A file or folder new at the top is covered from the next session on.
 */
function engineDeny(): string[] {
  return readdirSync(REPO, { withFileTypes: true })
    .filter((e) => e.name !== "skill")
    .map((e) => `Edit(/${join(REPO, e.name)}${e.isDirectory() ? "/**" : ""})`);
}

// Matched against `letters()` of the rendered screen: the real warning splits its words with cursor codes.
const WARNING = "iamusingthisforlocaldevelopment";
const TRUST = "itrustthisfolder";
const BUSY = "esctointerrupt";
const NOT_FOUND = "noconversationfound";
const ACCEPT_DELAY_MS = 800;
const KILL_GRACE_MS = 3000;
const COLS = 160;
const ROWS = 50;
/** Busy is read this long after output arrives, at most once per period, so a burst of redraws is read settled. */
const BUSY_SETTLE_MS = 200;
/**
 * Non-empty rows, counted from the bottom, that hold the "esc to interrupt" status line while Claude works.
 * Below it the spike saw a blank row, the input box (3 rows) and up to 3 footer rows (mode, model, notices).
 */
const BUSY_ROWS = 10;
/** Set when the server itself runs inside Claude Code; the child must not take itself for a nested session. */
const NESTED_ENV = ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"];
const OFF: SessionInfo = { state: "off", busy: false };
const MISSING = "No encuentro el programa claude.";

/** True when `bin` (a path, or a name looked up in PATH) is an executable file. */
function findProgram(bin: string, path = ""): boolean {
  const runnable = (f: string) => {
    try {
      accessSync(f, constants.X_OK);
      return statSync(f).isFile();
    } catch {
      return false;
    }
  };
  if (bin.includes("/")) return runnable(bin);
  return path.split(delimiter).some((dir) => dir && runnable(join(dir, bin)));
}

const trustError = () =>
  `Claude Code pide que confíes en la carpeta del proyecto. Abre un terminal, ejecuta «cd ${REPO} && claude», elige «Yes, I trust this folder» y sal con /exit. Luego pulsa «Volver a intentarlo».`;

/** One launched `claude`. Its callbacks and timers act on it only, never on a later process for the same slug. */
type Proc = {
  slug: string;
  pty: IPty;
  resumed: boolean;
  screen: Screen;
  accepted: boolean;
  connected: boolean;
  /** The `open` event has gone out (or the process is over). */
  opened: boolean;
  /** Fires the `open` event when the screen has been quiet for `openDelayMs`; pushed back by every redraw. */
  quietTimer?: NodeJS.Timeout;
  gone: boolean;
  timers: Set<NodeJS.Timeout>;
  readyTimer?: NodeJS.Timeout;
  busyTimer?: NodeJS.Timeout;
  exited: Promise<void>;
};

/**
 * One interactive Claude Code session per montaje, in a pty (`--bg` does not load development channels).
 * It accepts the development-channels warning and nothing else; it is `ready` once the `open` event has gone out
 * through its bridge (see bridgeConnected).
 */
export class Sessions implements SessionControl {
  private hub: Hub;
  private token: string;
  private appUrl: () => string;
  private claudeBin: string;
  private bridgeEntry: string;
  private readyTimeoutMs: number;
  private openDelayMs: number;
  private openMaxMs: number;
  private stopAllMaxMs: number;
  private infos = new Map<string, SessionInfo>();
  /** The live (starting or ready) process of each montaje. */
  private procs = new Map<string, Proc>();
  /** Every process not yet exited, live or being killed. */
  private running = new Set<Proc>();

  constructor(opts: {
    hub: Hub;
    token: string;
    appUrl: () => string;
    claudeBin?: string;
    bridgeEntry?: string;
    readyTimeoutMs?: number;
    /** Quiet time on the screen before the `open` event is sent (Claude Code drops channel events while starting). */
    openDelayMs?: number;
    /** The `open` event goes at the latest this long after the bridge connected. */
    openMaxMs?: number;
    /** The longest stopAll waits for the processes to exit. */
    stopAllMaxMs?: number;
  }) {
    this.hub = opts.hub;
    this.token = opts.token;
    this.appUrl = opts.appUrl;
    this.claudeBin = opts.claudeBin ?? "claude";
    this.bridgeEntry = opts.bridgeEntry ?? join(REPO, "app", "bridge", "main.ts");
    this.readyTimeoutMs = opts.readyTimeoutMs ?? 45_000;
    this.openDelayMs = opts.openDelayMs ?? 1500;
    this.openMaxMs = opts.openMaxMs ?? 10_000;
    this.stopAllMaxMs = opts.stopAllMaxMs ?? 5000;
    this.hub.onBridgeConnect((slug) => this.bridgeConnected(slug));
  }

  info(slug: string): SessionInfo {
    return { ...(this.infos.get(slug) ?? OFF) };
  }

  screen(slug: string): ScreenSnapshot | null {
    const p = this.procs.get(slug);
    if (!p) return null;
    const rows = p.screen.rows();
    while (rows.length && !rows[rows.length - 1]) rows.pop();
    return { rows, ansi: p.screen.ansi(), cols: p.screen.cols, rows_count: p.screen.rowCount };
  }

  private _stopping = false;

  /** stopAll has begun; for good: the app is shutting down. */
  get stopping(): boolean {
    return this._stopping;
  }

  /** Launches the montaje's Claude unless it is running, or the app is shutting down (stopAll would miss it). */
  open(slug: string): void {
    if (!this._stopping && !this.procs.has(slug)) this.launch(slug);
  }

  /**
   * Only while ready and busy. Starting, Escape would cancel the warning or answer the folder-trust prompt;
   * idle, a second Escape opens the rewind selector, which nobody can dismiss from the app.
   */
  interrupt(slug: string): void {
    const p = this.procs.get(slug);
    if (p?.connected && this.info(slug).busy) p.pty.write("\x1b");
  }

  /** Ends the montaje's Claude; resolves once its process has exited, or after `stopAllMaxMs` at most. */
  async stop(slug: string): Promise<void> {
    const p = this.procs.get(slug);
    if (!p) return;
    this.end(p, OFF);
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([p.exited, new Promise((r) => (timer = setTimeout(r, this.stopAllMaxMs)))]);
    clearTimeout(timer);
  }

  /**
   * Stops every session and resolves once all their processes have exited, or after `stopAllMaxMs` at most.
   * Nothing launches afterwards: this is the app shutting down.
   */
  async stopAll(): Promise<void> {
    this._stopping = true;
    for (const p of [...this.procs.values()]) this.end(p, OFF);
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.all([...this.running].map((p) => p.exited)),
      new Promise((r) => (timer = setTimeout(r, this.stopAllMaxMs))),
    ]);
    clearTimeout(timer);
  }

  private launch(slug: string): void {
    // whatever the user sends from now on waits for this Claude's `open` (sendOpen), so nothing reaches it too early
    this.hub.hold(slug);
    let id = readState(slug).session;
    const resumed = id !== null;
    if (id === null) {
      const fresh = randomUUID();
      updateState(slug, (s) => void (s.session = fresh));
      id = fresh;
    }
    // --mcp-config and --allowedTools take every value up to the next flag: never a bare argument after them
    const args = resumed ? ["--resume", id] : ["--session-id", id, "--name", `Montajes: ${slug}`];
    // only the app's own tools: the user's other MCP servers would start in the app's name (and ask macOS in it)
    args.push("--settings", JSON.stringify({ ...SANDBOX, permissions: { deny: engineDeny() } }));
    args.push("--strict-mcp-config", "--mcp-config", this.writeMcpConfig(slug), "--allowedTools", "mcp__montajes", "Bash(uv run tm:*)");
    // reading, never writing: the skill and its references, and the sheets tm leaves in the montajes' folder
    args.push("Read(~/.claude/skills/obomontajes/**)", `Read(/${join(REPO, "skill")}/**)`, `Read(/${tmHome()}/**)`);
    args.push("Read(//private/tmp/claude-*/**)", "Edit(//private/tmp/claude-*/**)", "Write(//private/tmp/claude-*/**)"); // its own scratch files (guiones, montaje)
    // the person's settings and the rules learned from them (`tm rules`, paso 8 and Repaso), outside the repo
    args.push(`Read(/${configDir()}/**)`, `Edit(/${join(configDir(), "reglas.md")})`);
    // passing what the user asks of the engine to the development session, and loading its skill: without them, each
    // was a permission request in the app (Albert, 2026-12-09)
    args.push("SendMessage", "Skill");
    args.push("--dangerously-load-development-channels", "server:montajes");

    const env = { ...process.env } as Record<string, string>;
    for (const k of NESTED_ENV) delete env[k];
    let pty: IPty;
    try {
      // node-pty doesn't throw for a missing program: the child just fails, with nothing on screen to say why
      if (!findProgram(this.claudeBin, env.PATH)) throw new Error(MISSING);
      pty = spawn(this.claudeBin, args, { name: "xterm-256color", cols: COLS, rows: ROWS, cwd: REPO, env });
    } catch (e) {
      this.hub.sessionEnded(slug);
      if (!resumed) updateState(slug, (s) => void (s.session = null)); // never ran: nothing to resume
      const msg = e instanceof Error ? e.message : String(e);
      this.setInfo(slug, { state: "dead", busy: false, error: msg === MISSING ? msg : `No he podido arrancar claude: ${msg}` });
      return;
    }

    let exited!: () => void;
    const p: Proc = {
      slug,
      pty,
      resumed,
      screen: new Screen(COLS, ROWS),
      accepted: false,
      connected: false,
      opened: false,
      gone: false,
      timers: new Set(),
      exited: new Promise<void>((r) => (exited = r)),
    };
    this.procs.set(slug, p);
    this.running.add(p);
    this.setInfo(slug, { state: "starting", busy: false });
    p.readyTimer = this.after(p, this.readyTimeoutMs, () => {
      void p.screen.settled().then(() => {
        if (!p.connected) this.end(p, this.dead(p));
      });
    });

    pty.onData((data) => {
      if (p.gone) return; // node-pty may still deliver a chunk after the exit
      void p.screen.write(data).then(() => this.screenChanged(p));
    });
    pty.onExit(({ exitCode }) => {
      this.running.delete(p);
      this.clearTimers(p);
      void p.screen.settled().then(() => {
        this.end(p, this.dead(p, exitCode));
        p.gone = true;
        p.screen.dispose();
        exited();
      });
    });
  }

  private screenChanged(p: Proc): void {
    if (this.procs.get(p.slug) !== p) return;
    // before the bridge connects only: afterwards those words are conversation, and Enter would send a prompt
    if (!p.accepted && !p.connected && letters(p.screen.text()).includes(WARNING)) {
      p.accepted = true;
      this.after(p, ACCEPT_DELAY_MS, () => p.pty.write("\r"));
    }
    // trusting a folder is the user's decision: say so right away instead of waiting out the timeout
    if (!p.connected && letters(p.screen.text()).includes(TRUST)) {
      this.end(p, { state: "dead", busy: false, error: trustError() });
      return;
    }
    if (p.connected && !p.opened) this.armOpen(p);
    p.busyTimer ??= this.after(p, BUSY_SETTLE_MS, () => {
      p.busyTimer = undefined;
      const busy = letters(p.screen.lastLines(BUSY_ROWS).join("\n")).includes(BUSY);
      const info = this.info(p.slug);
      if (busy !== info.busy) this.setInfo(p.slug, { ...info, busy });
    });
  }

  /** (Re)starts the quiet wait before the `open` event. */
  private armOpen(p: Proc): void {
    if (p.quietTimer) {
      clearTimeout(p.quietTimer);
      p.timers.delete(p.quietTimer);
    }
    p.quietTimer = this.after(p, this.openDelayMs, () => this.sendOpen(p));
  }

  /** `open` first, then what the user sent meanwhile (the hub held it); only now is Claude ready to hear them. */
  private sendOpen(p: Proc): void {
    if (p.opened || this.procs.get(p.slug) !== p) return;
    p.opened = true;
    this.hub.release(p.slug, `${who()} ha abierto el montaje «${p.slug}» en la app. Sigue donde lo dejaste.`, {
      kind: "open",
    });
    this.setInfo(p.slug, { ...this.info(p.slug), state: "ready" });
  }

  /**
   * The bridge's first connection (reconnects change nothing). It connects while Claude Code is still starting,
   * and a channel event that early is dropped: `open` goes once per process, after the screen has been quiet for
   * `openDelayMs`, or `openMaxMs` after the connection at the latest, and the session is `ready` from then on.
   */
  private bridgeConnected(slug: string): void {
    const p = this.procs.get(slug);
    if (!p || p.connected) return;
    p.connected = true;
    if (p.readyTimer) {
      clearTimeout(p.readyTimer);
      p.timers.delete(p.readyTimer);
    }
    this.armOpen(p);
    this.after(p, this.openMaxMs, () => this.sendOpen(p));
  }

  /** Ends a live process once: the hub hears first, then the state changes, then the pty is killed. */
  private end(p: Proc, info: SessionInfo): void {
    if (this.procs.get(p.slug) !== p) return;
    this.procs.delete(p.slug);
    this.hub.sessionEnded(p.slug);
    // dead before its bridge connected, with no conversation behind it, so the next open starts a fresh one:
    // a --session-id launch may never have created it, and a --resume one said it was not found
    if (info.state === "dead" && !p.connected && (!p.resumed || letters(p.screen.text()).includes(NOT_FOUND))) {
      updateState(p.slug, (s) => void (s.session = null));
    }
    this.setInfo(p.slug, info);
    this.clearTimers(p);
    if (!this.running.has(p)) return;
    this.signal(p, "SIGTERM");
    this.after(p, KILL_GRACE_MS, () => this.signal(p, "SIGKILL"));
  }

  /** Our sentence for what happened (exit code given when the process exited), and the screen tail apart. */
  private dead(p: Proc, exitCode?: number): SessionInfo {
    const error =
      exitCode === undefined
        ? `Claude no ha respondido en ${Math.round(this.readyTimeoutMs / 1000)} s.`
        : `Claude se ha cerrado${p.connected ? "" : " al arrancar"} (código ${exitCode}).`;
    const tail = p.screen.lastLines(6).join("\n");
    return { state: "dead", busy: false, error, ...(tail ? { tail } : {}) };
  }

  private setInfo(slug: string, info: SessionInfo): void {
    this.infos.set(slug, info);
    this.hub.broadcast({ type: "state", slug, session: { ...info } });
  }

  private after(p: Proc, ms: number, fn: () => void): NodeJS.Timeout {
    const t = setTimeout(() => {
      p.timers.delete(t);
      fn();
    }, ms);
    p.timers.add(t);
    return t;
  }

  private clearTimers(p: Proc): void {
    for (const t of p.timers) clearTimeout(t);
    p.timers.clear();
    p.busyTimer = undefined;
  }

  private signal(p: Proc, sig: "SIGTERM" | "SIGKILL"): void {
    try {
      p.pty.kill(sig);
    } catch {
      // already gone
    }
  }

  private writeMcpConfig(slug: string): string {
    const dir = join(appDir(), "sessions");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, `${slug}.mcp.json`);
    const env = { TM_APP_URL: this.appUrl(), TM_APP_TOKEN: this.token, TM_APP_SLUG: slug };
    const config = { mcpServers: { montajes: { command: process.execPath, args: [this.bridgeEntry], env } } };
    writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
    chmodSync(file, 0o600); // a file left from before keeps its mode otherwise
    return file;
  }
}
