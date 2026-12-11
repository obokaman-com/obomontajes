import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test } from "vitest";
import { readState, updateState } from "../state.ts";
import type { FeedItem } from "../state.ts";

const item = (i: number): FeedItem => ({
  id: `f${i}`,
  kind: "status",
  text: `t${i}`,
  at: "2026-11-29T10:00:00Z",
});

beforeEach(() => {
  process.env.TM_HOME = mkdtempSync(join(tmpdir(), "tm-app-"));
});

test("readState of a montaje without app.json is empty", () => {
  expect(readState("demo")).toEqual({ session: null, pending: [], feed: [] });
});

test("updateState persists and trims the feed to 200", () => {
  updateState("demo", (s) => {
    for (let i = 0; i < 250; i++) s.feed.push(item(i));
    s.session = "u1";
  });
  const s = readState("demo");
  expect(s.session).toBe("u1");
  expect(s.feed).toHaveLength(200);
  expect(s.feed[0].id).toBe("f50");
});
