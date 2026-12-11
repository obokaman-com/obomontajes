import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { projectDir } from "./paths.ts";

export type Ask = {
  id: string;
  step: string;
  question: string;
  options: { label: string; detail?: string; image?: string }[];
  recommended?: number;
  why?: string;
  evidence?: string[];
  at: string;
};

export type FeedItem = {
  id: string;
  kind: "status" | "ready" | "reply" | "albert";
  text: string;
  step?: string;
  path?: string;
  at: string;
};

/**
 * A montaje the user asked for whose project Claude has not created yet; `notice` once its session ended without one;
 * `in`: the collection it goes in («Otro montaje»), made with `tm new … --in`.
 */
export type Draft = { text: string; at: string; notice?: string; in?: string };

/**
 * `started`: when the user pressed «Empezar» (kind, length and musts sent); the page shows Material from then on.
 * `fillAsked`: how many were in the pantry when he asked Claude to complete it (the button waits until that changes).
 * `songAsked`: how many songs there were when he asked Claude for another (likewise).
 * `freed`: the bytes `tm free` removed once he approved the material.
 * `overlap`: his answer to «¿Es otro montaje de <colección>?» (asked once).
 * `repaso`: when Claude reviewed what was learned (so a delete asks for it only once).
 */
export type AppState = {
  session: string | null;
  pending: Ask[];
  feed: FeedItem[];
  draft?: Draft;
  started?: string;
  fillAsked?: number;
  songAsked?: number;
  freed?: number;
  overlap?: { answer: "joined" | "apart"; id: string; at: string };
  repaso?: string;
};

const FEED_MAX = 200;

const stateFile = (slug: string) => join(projectDir(slug), "app.json");

export function readState(slug: string): AppState {
  try {
    return { session: null, pending: [], feed: [], ...JSON.parse(readFileSync(stateFile(slug), "utf8")) };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { session: null, pending: [], feed: [] };
    throw e;
  }
}

export function updateState(slug: string, fn: (s: AppState) => void): AppState {
  const s = readState(slug);
  fn(s);
  s.feed = s.feed.slice(-FEED_MAX);
  const file = stateFile(slug);
  mkdirSync(projectDir(slug), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(s, null, 2));
  renameSync(tmp, file);
  return s;
}
