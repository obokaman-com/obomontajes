import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { go, oneEntry } from "../nav.ts";

// Chrome lets a window close itself only while its history has one entry (measured with an --app window and a tab):
// in the installed window, moving between screens replaces the entry, so Salir can close it. In a tab, Back works.
const fakeLocation = () => {
  const calls: string[] = [];
  return {
    calls,
    replace: (u: string) => void calls.push(`replace ${u}`),
    set hash(h: string) {
      calls.push(`hash ${h}`);
    },
  };
};

describe("moving between screens", () => {
  test("in the installed window, it leaves no history entry; in a tab, it does (Back works)", () => {
    const inApp = fakeLocation();
    go("#/m/roma", inApp, true);
    expect(inApp.calls).toEqual(["replace #/m/roma"]);
    const tab = fakeLocation();
    go("#/m/roma", tab, false);
    expect(tab.calls).toEqual(["hash #/m/roma"]);
  });

  const click = (href: string | null, extra: Record<string, unknown> = {}) => {
    const e = {
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      defaultPrevented: false,
      target: { closest: (sel: string) => (sel === "a[href]" && href !== null ? { getAttribute: () => href } : null) },
      preventDefault() {
        this.defaultPrevented = true;
      },
      ...extra,
    };
    return e;
  };
  const page = () => {
    let handler: ((e: any) => void) | undefined;
    return { addEventListener: (_t: string, f: (e: any) => void) => (handler = f), fire: (e: any) => handler!(e) };
  };

  test("a link to another screen, in the installed window, replaces the entry instead of adding one", () => {
    const doc = page();
    const loc = fakeLocation();
    oneEntry(doc, loc, () => true);
    const e = click("#/m/roma/storyboard");
    doc.fire(e);
    expect(e.defaultPrevented).toBe(true);
    expect(loc.calls).toEqual(["replace #/m/roma/storyboard"]);
  });

  test("left alone: a tab, a link elsewhere, a click with ⌘ (a new tab) or one already handled", () => {
    const loc = fakeLocation();
    for (const [inApp, e] of [
      [false, click("#/m/roma")],
      [true, click("/media/x.mp4")],
      [true, click("#/m/roma", { metaKey: true })],
      [true, click("#/m/roma", { defaultPrevented: true })],
      [true, click(null)],
    ] as const) {
      const doc = page();
      oneEntry(doc, loc, () => inApp);
      const before = e.defaultPrevented;
      doc.fire(e);
      expect(e.defaultPrevented).toBe(before);
    }
    expect(loc.calls).toEqual([]);
  });

  test("no screen of the web moves with `location.hash =` (it adds an entry): they go through go()", () => {
    const dir = join(import.meta.dirname, "..");
    const offenders = readdirSync(dir)
      .filter((f) => /\.tsx?$/.test(f) && f !== "nav.ts")
      .filter((f) => /location\.hash\s*=[^=]/.test(readFileSync(join(dir, f), "utf8")));
    expect(offenders).toEqual([]);
  });
});
