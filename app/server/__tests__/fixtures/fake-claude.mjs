#!/usr/bin/env node
// Stands in for the `claude` CLI in sessions.test.ts. It runs inside the pty, like the real one.
// Every line of FAKE_CLAUDE_LOG is a JSON record: {pid, argv, env}, {received}, {channel}, {mark, at}.
// FAKE_CLAUDE_MODE:
//   (unset)   draws the development-channels warning (words split by cursor codes), waits for Enter,
//             draws it once more (mark "redrawn"), then starts the MCP server from --mcp-config and
//             logs the channel messages it gets
//   trust     draws the real folder-trust prompt (words split by cursor codes) and waits; nothing must answer it
//   stuck     prints an unrelated question and waits: nothing on screen to recognise, so only the timeout ends it
//   notfound  with --resume, prints "No conversation found" and exits 1 (otherwise like unset)
//   stubborn  like unset, but ignores SIGTERM
//   echo      no warning: connects at once; on the first channel message it prints the warning's option
//             and "No conversation found" as conversation text (mark "echoed")
// FAKE_CLAUDE_ANIMATE_MS (unset: 0): in the default mode, once the prompt is drawn and the bridge is connecting, keeps
//   redrawing a spinner every 40 ms for that long, then goes quiet (mark "quiet" at the last write).
//   Every {channel} record carries `at`, the time the notification reached the fake through its bridge.
// SIGUSR1 draws a busy status line once, then for several KB only redraws its spinner and timer in place
// (mark "spun" when done); SIGUSR2 erases that line.
import { appendFileSync, readFileSync } from "node:fs";

const argv = process.argv.slice(2);
const mode = process.env.FAKE_CLAUDE_MODE ?? "";
const log = (rec) => appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify(rec) + "\n");
const mark = (name) => log({ mark: name, at: Date.now() });
const out = (s) => process.stdout.write(s);
const C = (n = 1) => `\x1b[${n}C`; // cursor forward: the real warning puts these between words
const RULE = "─".repeat(60);

log({
  pid: process.pid,
  argv,
  env: { CLAUDECODE: process.env.CLAUDECODE ?? null, CLAUDE_CODE_ENTRYPOINT: process.env.CLAUDE_CODE_ENTRYPOINT ?? null },
});
process.stdin.setRawMode(true);

process.on("SIGTERM", () => {
  if (mode !== "stubborn") process.exit(0);
});

// Busy: "✻ Pondering… (3s · esc to interrupt)", a blank row and a 4-row footer; the cursor ends below the
// footer, so the status line is 6 rows up. Its timer digit is at column 14.
process.on("SIGUSR1", () => {
  out(`\r\n✻ Pondering… (3s · esc to interrupt)\r\n\r\n${RULE}\r\n> \r\n${RULE}\r\n  ⏵⏵ manual mode on\r\n`);
  const glyphs = "·✢✳✶✻✽";
  let tick = 0;
  const timer = setInterval(() => {
    let burst = "";
    for (let i = 0; i < 10; i++, tick++) burst += `\x1b[6A\r${glyphs[tick % glyphs.length]}${C(13)}${tick % 10}\x1b[6B\r`;
    out(burst);
    if (tick >= 600) { // ~12 KB of in-place updates, none repeating "esc to interrupt"
      clearInterval(timer);
      mark("spun");
    }
  }, 20);
});
process.on("SIGUSR2", () => out(`\x1b[6A\r\x1b[J> \r\n${RULE}\r\n  ⏵⏵ manual mode on\r\n`));

const prompt = () => out((process.env.FAKE_CLAUDE_ALT ? "\x1b[?1049h" : "") + "\x1b[2J\x1b[H Claude Code (fake)\r\n\x1b[38;5;208m● orange\x1b[0m\r\n> \r\n");

if (mode === "trust") {
  const words = (t) => t.split(" ").join(C());
  out("\x1b[?25l\x1b[2J\x1b[H");
  out(` ${words("This folder is part of the repository at:")}\r\n /some/repo\r\n`);
  out(` ${words("Saying yes trusts that whole repository, including anything added there later, and its settings can run commands.")}\r\n`);
  out(` \x1b[36m❯\x1b[39m ${words("No, exit")}\r\n   ${words("Yes, I trust this folder and its repository")}\r\n`);
  out(` ${words("Enter to confirm · Esc to cancel")}\r\n`);
  process.stdin.on("data", (d) => log({ received: d.toString() }));
} else if (mode === "stuck") {
  out("\x1b[?25lQuick safety check\r\n");
  out(`Do${C()}you${C()}trust${C()}the${C()}files${C()}in${C()}this${C()}folder?\r\n`);
  process.stdin.on("data", (d) => log({ received: d.toString() }));
} else if (mode === "notfound" && argv.includes("--resume")) {
  out(`No conversation found with session ID: ${argv[argv.indexOf("--resume") + 1]}\r\n`);
  setTimeout(() => process.exit(1), 50);
} else if (mode === "echo") {
  process.stdin.on("data", (d) => log({ received: d.toString() }));
  prompt();
  void connect();
} else {
  const warning = () => {
    out("\x1b[2J\x1b[H\x1b7\x1b8\x1b[<u\x1b[>5u\r\n");
    out(`WARNING:${C()}Loading${C()}development${C()}channels\r\n\r\n`);
    out(`Channels:${C()}server:montajes\r\n\r\n`);
    out(`\x1b[36m❯\x1b[39m${C()}1.${C()}I${C()}am${C()}using`); // the option arrives in two writes
    setTimeout(() => out(`${C()}this${C()}for${C()}local${C()}development\r\n${C(3)}2.${C()}Exit\r\n`), 30);
  };
  warning();

  let started = false;
  process.stdin.on("data", (d) => {
    const s = d.toString();
    log({ received: s });
    if (s === "\r" && !started) {
      started = true;
      warning(); // drawn again after Enter: still only one Enter expected
      mark("redrawn");
      setTimeout(() => {
        prompt();
        void connect();
        animate();
      }, 100);
    }
  });
}

function animate() {
  const ms = Number(process.env.FAKE_CLAUDE_ANIMATE_MS ?? 0);
  if (!ms) return;
  const end = Date.now() + ms;
  let tick = 0;
  const timer = setInterval(() => {
    out(`\x1b[2;3H${"·✢✳✶✻✽"[tick++ % 6]}`);
    if (Date.now() >= end) {
      clearInterval(timer);
      mark("quiet");
    }
  }, 40);
}

async function connect() {
  // loaded only here, so the screen appears without waiting for the SDK (the timeout test gives 500 ms)
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const config = JSON.parse(readFileSync(argv[argv.indexOf("--mcp-config") + 1], "utf8"));
  const server = config.mcpServers.montajes;
  const client = new Client({ name: "fake-claude", version: "0.0.0" });
  let echoed = false;
  client.fallbackNotificationHandler = async (n) => {
    if (n.method !== "notifications/claude/channel") return;
    log({ channel: n.params, at: Date.now() });
    if (mode === "echo" && !echoed) {
      echoed = true;
      out(`\r\nAs you asked, the option was: ❯ 1. I am using this for local development\r\n`);
      out(`and tm said: No conversation found with session ID: x\r\n> \r\n`);
      mark("echoed");
    }
  };
  await client.connect(new StdioClientTransport({ command: server.command, args: server.args, env: server.env }));
}
