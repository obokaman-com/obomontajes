import { describe, expect, test } from "vitest";
import { EMPHASIZED, FLIGHT_MS, SLIDE_MS, STANDARD, backTo, cubicBezier, flightFrames, flightMs, focusOf, lastFlight, motion, neighbour, place, scrollTarget, scrolled, settle, slides } from "../flight.ts";

const box = (left: number, top: number, width = 200, height = 180) => ({ left, top, width, height });

describe("add and remove: the shot flies to its place (FLIP with the Web Animations API)", () => {
  test("Material 3's easing and durations: emphasized for the flight, standard for the neighbours", () => {
    expect([EMPHASIZED, STANDARD, FLIGHT_MS, SLIDE_MS]).toEqual(["cubic-bezier(0.2, 0, 0, 1)", "cubic-bezier(0.2, 0, 0, 1)", 500, 300]);
    const ease = cubicBezier(0.2, 0, 0, 1);
    expect([ease(0), ease(1)]).toEqual([0, 1]);
    expect(ease(0.5)).toBeGreaterThan(0.85); // most of the way early, a long soft landing
    expect(ease(0.25)).toBeGreaterThan(0.4);
    expect(ease(0.25)).toBeLessThan(ease(0.5));
  });

  test("the flight takes longer the further the page scrolls, up to 900 ms", () => {
    expect([flightMs(0), flightMs(400), flightMs(-400), flightMs(5000)]).toEqual([500, 600, 600, 900]);
  });

  test("place: a box drawn over another one by translate and one scale, from its top left (the pictures line up)", () => {
    expect(place(box(10, 20, 100, 60), box(110, 220, 200, 180))).toBe("translate(-100px, -200px) scale(0.5)");
    expect(place(box(0, 0), box(0, 0))).toBe("translate(0px, 0px) scale(1)");
  });

  test("the neighbours that moved slide from where they were; the ones that didn't, and the flown one, don't", () => {
    const first = new Map([
      ["card:a@0", box(0, 0)],
      ["card:b@0", box(210, 0)],
      ["card:c@0", box(420, 0)],
      ["out:z", box(0, 400)],
    ]);
    const last = new Map([
      ["card:a@0", box(0, 0)],
      ["card:z@0", box(210, 0)],
      ["card:b@0", box(420, 0)],
      ["card:c@0", box(0, 190)],
    ]);
    expect(slides(first, last, "card:z@0")).toEqual([
      { key: "card:b@0", dx: -210, dy: 0 },
      { key: "card:c@0", dx: 420, dy: -190 },
    ]);
  });

  test("a page scrolled while tm works: First moves with it, so nothing that stayed in its place slides", () => {
    const first = new Map([
      ["card:a@0", box(0, 300)],
      ["card:b@0", box(210, 300)],
    ]);
    const last = new Map([
      ["card:a@0", box(0, 100)], // scrolled 200 px down: everything is 200 px higher on screen
      ["card:b@0", box(420, 100)], // and b moved one place
    ]);
    const now = scrolled(first, 200);
    expect(slides(now, last, "card:z@0")).toEqual([{ key: "card:b@0", dx: -210, dy: 0 }]);
    expect(now.get("card:a@0")).toEqual(box(0, 100));
    expect(scrolled(first, 0)).toBe(first);
  });

  test("the landed card, or the tile's picture, gets the keyboard focus", () => {
    const pic = { tabIndex: 0 };
    const card = { tabIndex: 0, querySelector: () => pic };
    const tile = { tabIndex: -1, querySelector: (sel: string) => (sel === "button" ? pic : null) };
    expect(focusOf(card)).toBe(card);
    expect(focusOf(tile)).toBe(pic);
    expect(focusOf({ tabIndex: -1, querySelector: () => null })).toBeNull();
  });

  test("a board from Claude mid-flight: the flight stops at once, its end runs once, and nothing is left in the air", () => {
    const cancelled: string[] = [];
    let ends = 0;
    lastFlight.animations = ["ghost", "card:b@0"].map((k) => ({ cancel: () => cancelled.push(k) }) as unknown as Animation);
    lastFlight.done = () => ends++;
    settle();
    expect([cancelled, ends, lastFlight.animations, lastFlight.done]).toEqual([["ghost", "card:b@0"], 1, [], undefined]);
    settle(); // nothing in the air: nothing to do
    expect(ends).toBe(1);
  });

  test("the page scrolls so the destination is in view: centred when it is out of view, not at all when it is in", () => {
    const view = { top: 100, height: 800, scroll: 1000, max: 5000 };
    expect(scrollTarget(box(0, 300), view)).toBe(1000); // already in view
    expect(scrollTarget(box(0, 1500), view)).toBe(1000 + 1500 - 100 - (800 - 180) / 2);
    expect(scrollTarget(box(0, -900), view)).toBe(0); // above the top: clamped
    expect(scrollTarget(box(0, 9000), { ...view, max: 2000 })).toBe(2000);
  });

  test("with reduced motion: no flight and no slides; the page jumps there, and the ring still marks it", () => {
    expect(motion(true)).toEqual({ fly: false, slide: false, scroll: "jump", ring: true });
    expect(motion(false)).toEqual({ fly: true, slide: true, scroll: "smooth", ring: true });
  });

  test("group: the neighbour's copy flies into the kept card and fades there; ungroup: the new card comes out of the pair", () => {
    const from = box(220, 0);
    const end = box(0, 0);
    expect(flightFrames("merge", from, end)).toEqual([
      { transform: "none", opacity: 1 },
      { offset: 0.6, opacity: 1 },
      { transform: "translate(-220px, 0px) scale(1)", opacity: 0 },
    ]);
    expect(flightFrames("new", from, end)).toEqual([{ transform: "translate(220px, 0px) scale(1)" }, { transform: "none" }]);
    expect(flightFrames("copy", from, end)).toEqual([{ transform: "none" }, { transform: "translate(-220px, 0px) scale(1)" }]);
  });
});

// «Volver»: after a shot flies to its place, the page goes back to where the user was, to add the next one or take out
// another without scrolling. Where they were is held by a neighbour of what flew (it stays; what flew is gone from
// there).
describe("«Volver»: back to where the shot left from", () => {
  const keys = ["card:a@0", "card:b@0", "card:c@0", "out:x", "out:y", "out:z"];
  test("the neighbour is the next one of the same kind, else the one before, else none", () => {
    expect(neighbour(keys, "out:y")).toBe("out:z");
    expect(neighbour(keys, "out:z")).toBe("out:y"); // the last one: the one before
    expect(neighbour(keys, "card:c@0")).toBe("card:b@0"); // a card's neighbour is a card, never a «Fuera» tile
    expect(neighbour(["out:x", "card:a@0"], "out:x")).toBe(null); // the only one: nothing holds the place
    expect(neighbour(keys, "out:w")).toBe(null);
  });
  test("the page scrolls so the neighbour is back where it was on screen, within the page", () => {
    expect(backTo(300, 900, 2000, 5000)).toBe(2600); // it is 600 px lower than it was: the page goes 600 px down
    expect(backTo(300, -200, 2000, 5000)).toBe(1500);
    expect(backTo(300, 300, 2000, 5000)).toBe(2000);
    expect(backTo(0, 9000, 2000, 5000)).toBe(5000);
    expect(backTo(900, 0, 200, 5000)).toBe(0);
  });
});
