import { describe, expect, test } from "vitest";
import { DOCK_GAP, DOCK_H, TRAVEL, dockBox, dockProgress, ease, flyBox, pictureBox, underDock } from "../dock.ts";

describe("the storyboard's preview shrinks into a bar at the top of the pane as the page scrolls", () => {
  test("in its place the picture fills its box, whatever size the box is (full screen too): no sizes in px", () => {
    expect(pictureBox({ left: 0, top: 0, width: 800, height: 450 }, 0)).toBeNull();
    const half = pictureBox({ left: 0, top: 0, width: 400, height: 100 }, 0.5)!;
    expect(half).toEqual({ left: 4, height: 92, width: (92 * 16) / 9 }); // the bar's margins, half way; always 16:9
  });

  test("in a vertical montage the bar's picture is 9:16: the video's own shape", () => {
    expect(pictureBox({ left: 0, top: 0, width: 400, height: 100 }, 1, 9 / 16)).toEqual({ left: 8, height: 84, width: (84 * 9) / 16 });
  });

  test("it starts once its top passes the bar's place, and is a bar TRAVEL px of scroll later", () => {
    const paneTop = 100;
    expect(dockProgress(paneTop + 300, paneTop)).toBe(0); // in view
    expect(dockProgress(paneTop + DOCK_GAP, paneTop)).toBe(0); // its top at the bar's: not yet
    expect(dockProgress(paneTop + DOCK_GAP - TRAVEL / 2, paneTop)).toBe(0.5);
    expect(dockProgress(paneTop + DOCK_GAP - TRAVEL, paneTop)).toBe(1);
    expect(dockProgress(paneTop - 5000, paneTop)).toBe(1);
  });

  test("the scroll moves it with ease in and out: slow at both ends, never past them", () => {
    expect([ease(0), ease(0.5), ease(1)]).toEqual([0, 0.5, 1]);
    expect(ease(0.1)).toBeLessThan(0.1);
    expect(ease(0.9)).toBeGreaterThan(0.9);
  });

  test("on its way, its box goes from the preview's size, held at the bar's top, to the bar", () => {
    const pane = { left: 250, top: 92, width: 934 };
    const bar = dockBox(pane);
    expect(bar).toEqual({ left: 250 + DOCK_GAP, top: 92 + DOCK_GAP, width: 934 - 2 * DOCK_GAP, height: DOCK_H });
    const slot = { left: 286, top: -40, width: 530, height: 298 }; // gone up past the pane's top
    expect(flyBox(slot, bar, 0)).toEqual({ left: 286, top: bar.top, width: 530, height: 298 });
    expect(flyBox(slot, bar, 1)).toEqual(bar);
    expect(flyBox(slot, bar, 0.5)).toEqual({ left: (286 + bar.left) / 2, top: bar.top, width: (530 + bar.width) / 2, height: (298 + DOCK_H) / 2 });
  });

  test("a shot sought from the bar is brought into what the bar leaves of the pane", () => {
    expect(underDock({ top: 92, height: 650, scroll: 1200, max: 5000 })).toEqual({ top: 92 + DOCK_H + 2 * DOCK_GAP, height: 650 - DOCK_H - 2 * DOCK_GAP, scroll: 1200, max: 5000 });
  });
});
