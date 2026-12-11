import { describe, expect, test } from "vitest";
import type { Perm } from "../../server/hub.ts";
import type { Ask, FeedItem } from "../../server/state.ts";
import { dotOn, newestNews, pageCards, panelCards, started, stepScreen, unseen } from "../panel.ts";

const item = (id: string, kind: FeedItem["kind"], at: string, extra: Partial<FeedItem> = {}): FeedItem => ({ id, kind, text: id, at, ...extra });
const ask = (id: string, at: string): Ask => ({ id, step: "music", question: "¿Cuál?", options: [{ label: "A" }], at });
const perm: Perm = { request_id: "r1", tool_name: "Bash", description: "ejecutar tm", input_preview: "" };

describe("the amber dot on Claude's avatar", () => {
  const feed = [
    item("s1", "status", "2026-12-07T10:00:00Z"),
    item("r1", "reply", "2026-12-07T10:01:00Z"),
    item("a1", "albert", "2026-12-07T10:02:00Z"),
  ];

  test("a reply, a ready or an ask newer than the last time the panel was open lights it", () => {
    expect(unseen(feed, [], "2026-12-07T10:00:30Z")).toBe(true);
    expect(unseen([item("x", "ready", "2026-12-07T10:05:00Z")], [], "2026-12-07T10:01:00Z")).toBe(true);
    expect(unseen([], [ask("q", "2026-12-07T10:05:00Z")], "2026-12-07T10:01:00Z")).toBe(true);
  });

  test("nothing newer than the last opening, a status or the user's own words leave it off", () => {
    expect(unseen(feed, [], "2026-12-07T10:01:00Z")).toBe(false);
    expect(unseen([item("s", "status", "2026-12-07T11:00:00Z"), item("m", "albert", "2026-12-07T11:00:00Z")], [], "2026-12-07T10:00:00Z")).toBe(false);
  });

  test("a question or permission request waiting in the panel keeps it lit, seen or not, until the panel is open", () => {
    const seen = "2026-12-07T12:00:00Z";
    const old = ask("q", "2026-12-07T10:05:00Z");
    expect(dotOn({ open: false, perms: [], asks: [old], feed: [], pending: [old], seenAt: seen })).toBe(true);
    expect(dotOn({ open: false, perms: [perm], asks: [], feed: [], pending: [], seenAt: seen })).toBe(true);
    expect(dotOn({ open: true, perms: [perm], asks: [old], feed: [], pending: [old], seenAt: null })).toBe(false);
    // on a step without a screen the page shows them: only news lights it
    expect(dotOn({ open: false, perms: [], asks: [], feed: [], pending: [old], seenAt: seen })).toBe(false);
    expect(dotOn({ open: false, perms: [], asks: [], feed: [item("r", "reply", "2026-12-07T13:00:00Z")], pending: [], seenAt: seen })).toBe(true);
  });

  test("an error the panel shows lights it while the panel is closed", () => {
    const none = { perms: [], asks: [], feed: [], pending: [], seenAt: null };
    expect(dotOn({ ...none, open: false, error: true })).toBe(true);
    expect(dotOn({ ...none, open: true, error: true })).toBe(false);
    expect(dotOn({ ...none, open: false, error: false })).toBe(false);
  });

  test("the «hecho» that closes a step is a status line, not news", () => {
    expect(unseen([item("h", "ready", "2026-12-07T11:00:00Z", { text: "hecho", step: "board" })], [], "2026-12-07T10:00:00Z")).toBe(false);
  });

  test("a panel never opened in this browser: anything Claude said is unseen; nothing said, no dot", () => {
    expect(unseen(feed, [], null)).toBe(true);
    expect(unseen([item("s", "status", "2026-12-07T10:00:00Z")], [], null)).toBe(false);
  });

  test("the newest news is what opening the panel marks as seen", () => {
    expect(newestNews(feed, [ask("q", "2026-12-07T09:00:00Z")])).toBe("2026-12-07T10:01:00Z");
    expect(newestNews(feed, [ask("q", "2026-12-07T12:00:00Z")])).toBe("2026-12-07T12:00:00Z");
    expect(newestNews([item("s", "status", "2026-12-07T10:00:00Z")], [])).toBeNull();
  });
});

describe("what a step shows", () => {
  const at = (step: string | null, shots = 0, started = false) => ({ step, shots, started });

  test("Storyboard opens its own screen once there is a script; other steps show their cards", () => {
    expect(stepScreen(at("board", 12, true))).toBe("storyboard");
    expect(stepScreen(at("board", 0, true))).toBe("cards");
  });

  test("Borrador and Final open their own screens; a finished montaje opens Final", () => {
    expect(stepScreen(at("draft", 12, true))).toBe("draft");
    expect(stepScreen(at("final", 12, true))).toBe("final");
    expect(stepScreen(at("done", 12, true))).toBe("final");
    expect(stepScreen(at("done", 12, true), "draft")).toBe("draft"); // asked in the address
    expect(stepScreen(at("draft", 12, true), "style")).toBe("style");
  });

  test("Guion and Estilo open their own screens", () => {
    expect(stepScreen(at("guion", 0, true))).toBe("guion"); // Claude still writing it: the screen says so
    expect(stepScreen(at("guion", 12, true))).toBe("guion");
    expect(stepScreen(at("style", 12, true))).toBe("style");
    expect(stepScreen(at("final", 12, true), "guion")).toBe("guion"); // a montaje from before, asked in the address
    expect(stepScreen(at("final", 12, true), "style")).toBe("style");
  });

  test("Imprescindibles, Qué escuchar and Música open their own screens", () => {
    expect(stepScreen(at("must", 0, true))).toBe("must");
    expect(stepScreen(at("listen", 0, true))).toBe("listen");
    expect(stepScreen(at("music", 0, true))).toBe("music");
    expect(stepScreen(at("board", 12, true), "music")).toBe("music"); // a montaje from before, asked in the address
  });

  test("Nuevo montaje while Claude looks and until the user presses «Empezar», then Material", () => {
    expect(stepScreen(at(null))).toBe("nuevo"); // a draft: no project yet
    expect(stepScreen(at("nuevo"))).toBe("nuevo");
    expect(stepScreen(at("material"))).toBe("nuevo"); // the material is in, the user hasn't started
    expect(stepScreen(at("material", 0, true))).toBe("material");
  });

  test("started: «Empezar» was pressed, or the montaje is past the material (one from before this screen)", () => {
    expect(started("material", "2026-12-07T10:00:00Z")).toBe(true);
    expect(started("material", undefined)).toBe(false);
    expect(started("nuevo", undefined)).toBe(false);
    expect(started(null, undefined)).toBe(false);
    expect(started("music", undefined)).toBe(true);
    expect(started("board", undefined)).toBe(true);
  });

  test("a screen asked for in the address wins", () => {
    expect(stepScreen(at("draft", 12, true), "storyboard")).toBe("storyboard");
    expect(stepScreen(at("board", 12, true), "material")).toBe("material");
    expect(stepScreen(at("material", 0, true), "nuevo")).toBe("nuevo");
  });

  const m = { perms: [perm], pending: [ask("q", "2026-12-07T10:00:00Z")], feed: [item("r", "ready", "2026-12-07T10:00:00Z")] };

  test("a step without a screen shows its permission requests, questions and the last ready to approve", () => {
    expect(pageCards(m, "cards")).toEqual({ perms: m.perms, asks: m.pending, ready: m.feed[0], nothing: false });
    expect(panelCards(m, "cards")).toEqual({ perms: [], asks: [] });
  });

  test("on a screen of its own the questions and permission requests go to Claude's panel", () => {
    expect(pageCards(m, "storyboard")).toEqual({ perms: [], asks: [], nothing: false });
    expect(panelCards(m, "storyboard")).toEqual({ perms: m.perms, asks: m.pending });
  });

  test("nothing pending: «Nada que decidir aquí ahora»", () => {
    expect(pageCards({ perms: [], pending: [], feed: [item("a", "albert", "2026-12-07T10:00:00Z")] }, "cards").nothing).toBe(true);
  });

  test("a ready the user already answered is not offered again", () => {
    expect(pageCards({ ...m, perms: [], pending: [], answered: "r" }, "cards")).toEqual({ perms: [], asks: [], nothing: true });
  });
});
