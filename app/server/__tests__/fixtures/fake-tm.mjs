// Stands in for `uv run tm …` in the server tests (installed as `uv` on PATH by fakeTm in http.test.ts).
// FAKE_TM is a folder with responses.json: {"<tm args joined by spaces>": reply | [reply, …]}. A list answers in turn
// and keeps repeating its last reply. A reply is {out?, err?, code?, sleep?, touch?}: `out` (JSON, or a string as is) goes
// to stdout, `err` to stderr, `code` is the exit status, `sleep` waits that many ms first. Every call is appended to
// FAKE_TM/calls, one line of args each. `touch` rewrites that file the way tm saves project.json; `write: [path, text]`
// saves that text there the same way.
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.env.FAKE_TM;
const args = process.argv.slice(4).join(" "); // node, this file, "run", "tm", …
appendFileSync(join(dir, "calls"), args + "\n");
appendFileSync(join(dir, "pids"), `${process.pid} ${args}\n`); // who ran what: a test can check it is gone
// A .json file given as the last argument (tm must …) is copied to FAKE_TM/files, one line each: the app removes it after.
const last = process.argv[process.argv.length - 1];
if (last.endsWith(".json") && existsSync(last)) appendFileSync(join(dir, "files"), readFileSync(last, "utf8") + "\n");
// A .montaje given anywhere (tm import) is copied to FAKE_TM/received: what the app sent, byte for byte.
for (const a of process.argv.slice(4)) if (a.endsWith(".montaje") && existsSync(a)) writeFileSync(join(dir, "received"), readFileSync(a));
const file = join(dir, "responses.json");
const map = JSON.parse(readFileSync(file, "utf8"));
// A key with «*» stands for any text there (a temporary path the app made); the exact key goes first.
const glob = (k) => new RegExp(`^${k.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
const key = args in map ? args : Object.keys(map).find((k) => k.includes("*") && glob(k).test(args));
let reply = map[key];
// A list with `whenFile: [path, text]` entries answers by state, not by order: the first entry whose file contains
// the text, else the first entry without `whenFile`. (Who asks, and when, then doesn't change the answer.)
if (Array.isArray(reply) && reply.some((r) => r.whenFile)) {
  const has = ([path, text]) => {
    try {
      return readFileSync(path, "utf8").includes(text);
    } catch {
      return false;
    }
  };
  reply = reply.find((r) => r.whenFile && has(r.whenFile)) ?? reply.find((r) => !r.whenFile);
} else if (Array.isArray(reply)) {
  if (reply.length > 1) {
    map[key] = reply.slice(1);
    writeFileSync(file, JSON.stringify(map));
  }
  reply = reply[0];
}
if (!reply) {
  process.stderr.write(`fake tm: no reply for «${args}»`);
  process.exit(1);
}
const answer = () => {
  // `lines` (a list of strings) go to stdout one per line, `lineSleep` ms apart, before `out`: a command that reports
  // as it goes (story --listen)
  const rest = [...(reply.lines ?? [])];
  const next = () => {
    if (!rest.length) return finish();
    process.stdout.write(rest.shift() + "\n");
    setTimeout(next, reply.lineSleep ?? 0);
  };
  next();
};
const finish = () => {
  if (reply.touch) {
    // what tm's save does to project.json: os.replace, a new inode
    writeFileSync(`${reply.touch}.tmp`, readFileSync(reply.touch));
    renameSync(`${reply.touch}.tmp`, reply.touch);
  }
  if (reply.write) {
    // `write: [path, text]`: what tm saved (project.json as the command leaves it), the same way
    const [path, text] = reply.write;
    writeFileSync(`${path}.tmp`, text);
    renameSync(`${path}.tmp`, path);
  }
  if (reply.out !== undefined) process.stdout.write(typeof reply.out === "string" ? reply.out : JSON.stringify(reply.out));
  if (reply.err) process.stderr.write(reply.err);
  process.exit(reply.code ?? 0);
};
if (reply.sleep) setTimeout(answer, reply.sleep);
else answer();
