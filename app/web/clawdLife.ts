import type { Pose } from "./clawdPoses.ts";

export type Mood = "news" | "idle" | "sleep" | "starting" | "think";
export type Step = { pose: Pose; ms: number; hop?: boolean };

/** While Claude starts, Clawd looks left and right, searching. Loops. */
export const SEARCH: Step[] = [
  { pose: "left", ms: 700 },
  { pose: "default", ms: 300 },
  { pose: "right", ms: 700 },
  { pose: "default", ms: 300 },
];

/** While Claude thinks, Clawd looks up, blinking now and then. Loops. */
export const THINK: Step[] = [
  { pose: "think", ms: 2600 },
  { pose: "blink", ms: 130 },
  { pose: "think", ms: 1900 },
  { pose: "blink", ms: 130 },
];

/** The one-shot greeting when Claude becomes ready: arms up, rest, one arm up, rest. */
export const GREET: Step[] = [
  { pose: "up", ms: 170, hop: true },
  { pose: "default", ms: 170 },
  { pose: "one-up", ms: 170, hop: true },
  { pose: "default", ms: 170 },
];

/** What Clawd plays for a mood: a looping search, a greeting (only on starting → awake) or nothing special. */
export function clawdPlan(mood: Mood, prev: Mood | undefined, reduced: boolean): { loop?: Step[]; greet?: Step[] } {
  if (reduced || mood === "sleep") return {};
  if (mood === "starting") return { loop: SEARCH };
  if (mood === "think") return { loop: THINK };
  return prev === "starting" ? { greet: GREET } : {};
}
