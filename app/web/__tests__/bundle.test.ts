import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const WEB = join(import.meta.dirname, "..");
const SERVER = join(WEB, "..", "server");

/** The server modules the web imports for real (not `import type`): they end up in the browser bundle. */
function serverModulesInWeb(): string[] {
  const found = new Set<string>();
  for (const f of readdirSync(WEB).filter((n) => /\.tsx?$/.test(n))) {
    for (const m of readFileSync(join(WEB, f), "utf8").matchAll(/^import (?!type )[^;]*from "\.\.\/server\/([\w.]+)"/gm)) found.add(m[1]);
  }
  return [...found];
}

test("what the web takes from the server never pulls in paths.ts, whose Node calls break the page at load", () => {
  const mods = serverModulesInWeb();
  expect(mods).toEqual(expect.arrayContaining(["board.ts", "reopen.ts"]));
  for (const m of mods) {
    const src = readFileSync(join(SERVER, m), "utf8");
    expect(src, m).not.toMatch(/^import (?!type )[^;]*from "\.\/paths\.ts"/m);
  }
});

test("the name is read when a message is written, not when the module loads (the browser has no Node to read it)", () => {
  for (const m of serverModulesInWeb()) {
    const lines = readFileSync(join(SERVER, m), "utf8").split("\n");
    // a top-level declaration and the lines that continue it, up to the next blank line or block
    const top: string[] = [];
    let inValue = false; // inside a top-level declaration whose value is computed at load (not a function)
    for (const l of lines) {
      if (/^(export )?(const|let) /.test(l)) inValue = !/=>|function/.test(l);
      else if (!/^ {2}\S/.test(l)) inValue = false;
      if (inValue) top.push(l);
    }
    expect(top.filter((l) => l.includes("who()")), m).toEqual([]);
  }
});
