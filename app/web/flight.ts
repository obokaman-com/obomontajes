// A shot added from «Fuera» or taken out to it flies to its new place, and the cards that shift slide there: FLIP
// (measure First and Last, Invert, Play; Paul Lewis, «FLIP your animations») with the Web Animations API. Easing and
// durations are Material 3's motion tokens (material-web `md-sys-motion`: easing-emphasized and easing-standard are both
// cubic-bezier(0.2, 0, 0, 1); duration-long2 500 ms, duration-medium2 300 ms). With reduced motion nothing flies or
// slides: the page jumps to the shot and only the ring marks it.

export const EMPHASIZED = "cubic-bezier(0.2, 0, 0, 1)";
export const STANDARD = "cubic-bezier(0.2, 0, 0, 1)";
/** Material 3 duration-long2: the flight. */
export const FLIGHT_MS = 500;
/** Material 3 duration-medium2: the neighbours. */
export const SLIDE_MS = 300;
/** How long the new shot's ring stays. */
export const RING_MS = 3000;
const SCROLL_EXTRA_MAX = 400;

export type Box = { left: number; top: number; width: number; height: number };

/** A CSS cubic-bezier as a function of time (0…1), solved for x by Newton's method with a bisection fallback. */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const at = (a: number, b: number, s: number) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
  const slope = (a: number, b: number, s: number) => 3 * a * (1 - s) ** 2 + 6 * (b - a) * s * (1 - s) + 3 * (1 - b) * s * s;
  return (t: number) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    let s = t;
    for (let i = 0; i < 8; i++) {
      const d = slope(x1, x2, s);
      if (Math.abs(d) < 1e-6) break;
      s -= (at(x1, x2, s) - t) / d;
    }
    if (s < 0 || s > 1 || Math.abs(at(x1, x2, s) - t) > 1e-5) {
      let lo = 0;
      let hi = 1;
      for (let i = 0; i < 30; i++) {
        s = (lo + hi) / 2;
        if (at(x1, x2, s) < t) lo = s;
        else hi = s;
      }
    }
    return at(y1, y2, s);
  };
}

const emphasized = cubicBezier(0.2, 0, 0, 1);

/** The flight's length: 500 ms, plus a little for a long scroll (at most 400 ms more). */
export const flightMs = (scroll: number): number => FLIGHT_MS + Math.min(SCROLL_EXTRA_MAX, Math.round(Math.abs(scroll) / 4));

/** The transform that draws an element laid out at `at` over `box`: from its top left, one scale by width, so a card's
 * picture lands on a tile's picture (both 16:9). */
export const place = (box: Box, at: Box): string =>
  `translate(${box.left - at.left}px, ${box.top - at.top}px) scale(${box.width / (at.width || 1)})`;

/** The elements that moved between `first` and `last` (by their `data-flip` key), but `skip`: where each was. */
export function slides(first: Map<string, Box>, last: Map<string, Box>, skip: string): { key: string; dx: number; dy: number }[] {
  const out: { key: string; dx: number; dy: number }[] = [];
  for (const [key, b] of last) {
    const a = first.get(key);
    if (!a || key === skip) continue;
    const dx = a.left - b.left;
    const dy = a.top - b.top;
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) out.push({ key, dx, dy });
  }
  return out;
}

/** First as it is on screen now, after the page scrolled `dy` px since it was measured (tm takes a second: the user may
 * scroll meanwhile). Everything in the scroller moved up by `dy`; without this, every card would slide by it. */
export function scrolled(first: Map<string, Box>, dy: number): Map<string, Box> {
  if (!dy) return first;
  return new Map([...first].map(([k, b]) => [k, { ...b, top: b.top - dy }]));
}

type Focusable = { tabIndex: number };

/** What takes the keyboard focus once a shot lands: the card itself (it is focusable), or a tile's picture button. */
export function focusOf<T extends Focusable>(el: T & { querySelector(sel: string): Focusable | null }): Focusable | null {
  return el.tabIndex >= 0 ? el : el.querySelector("button");
}

/** Where the scroller goes so `box` (viewport coordinates) is in view: nowhere if it already is, else centred. */
export function scrollTarget(box: Box, view: { top: number; height: number; scroll: number; max: number }): number {
  const margin = 24;
  if (box.top >= view.top + margin && box.top + box.height <= view.top + view.height - margin) return view.scroll;
  const to = view.scroll + box.top - view.top - (view.height - box.height) / 2;
  return Math.round(Math.min(view.max, Math.max(0, to)));
}

/** How a card flies: `new`, a card that wasn't there comes from `from` (an add from «Fuera», or the second photo out of
 * a pair); `copy`, a copy of a card that is gone goes from where it was to `end` (a shot out to «Fuera»); `merge`, a
 * copy of a card that is gone goes into a card that stays (two photos into a pair), fading as it gets there. */
export type FlightKind = "new" | "copy" | "merge";

/** The flown element's keyframes (drawn at `end` for `new`, at `from` for the others). */
export function flightFrames(kind: FlightKind, from: Box, end: Box): Keyframe[] {
  if (kind === "new") return [{ transform: place(from, end) }, { transform: "none" }];
  if (kind === "copy") return [{ transform: "none" }, { transform: place(end, from) }];
  return [{ transform: "none", opacity: 1 }, { offset: 0.6, opacity: 1 }, { transform: place(end, from), opacity: 0 }];
}

/** What moves: everything, or (reduced motion) nothing but a jump of the page, and the ring either way. */
export const motion = (reduced: boolean) => ({ fly: !reduced, slide: !reduced, scroll: reduced ? ("jump" as const) : ("smooth" as const), ring: true });

export const reducedMotion = (): boolean =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

// ---- In the page ----

const boxOf = (el: Element): Box => {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
};

/** Every `[data-flip]` under `root`, by its key. */
export function measure(root: ParentNode): Map<string, Box> {
  const out = new Map<string, Box>();
  for (const el of root.querySelectorAll<HTMLElement>("[data-flip]")) out.set(el.dataset.flip!, boxOf(el));
  return out;
}

const byKey = (root: ParentNode, key: string) => root.querySelector<HTMLElement>(`[data-flip="${CSS.escape(key)}"]`);

/** The element that scrolls `el` (the montage's pane), or the page. */
export function scroller(el: HTMLElement): HTMLElement {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const y = getComputedStyle(p).overflowY;
    if ((y === "auto" || y === "scroll") && p.scrollHeight > p.clientHeight) return p;
  }
  return (document.scrollingElement as HTMLElement) ?? document.documentElement;
}

function ring(el: HTMLElement) {
  el.classList.remove("fresh");
  void el.offsetWidth; // the same shot again: the ring starts over
  el.classList.add("fresh");
  setTimeout(() => el.classList.remove("fresh"), RING_MS);
}

/** What the page keeps between the click and the server's answer: where everything was, and (taking a shot out) a copy
 * of its card, which is gone by then; the scroller and how far it was scrolled, to read First where it is at landing. */
export type Takeoff = { to: string; first: Map<string, Box>; from: Box; ghost: HTMLElement | null; pane: HTMLElement; scroll: number; kind: FlightKind };

/** Before the change: measures the page and, for a card that will be gone, copies it. `from` is the key of what flies
 * (a Fuera tile `out:<uuid>`, or a card `card:<key>`); `to`, the key it will have after. `kind`: a card taken out
 * (`copy`) unless said otherwise, a tile added (`new`). */
export function takeoff(root: ParentNode, from: string, to: string, kind?: FlightKind): Takeoff | null {
  const el = byKey(root, from);
  if (!el) return null;
  const pane = scroller(el);
  const how = kind ?? (from.startsWith("card:") ? "copy" : "new");
  const ghost = how !== "new" ? (el.cloneNode(true) as HTMLElement) : null;
  return { to, first: measure(root), from: boxOf(el), ghost, pane, scroll: pane.scrollTop, kind: how };
}

/** The last flight's animations (a test or a frame sequence can pause and step them with `currentTime`), and its end
 * while it is still in the air. */
export const lastFlight: { animations: Animation[]; done?: () => void } = { animations: [] };

/** A board with another layout while a shot is in the air (Claude changed the montage): the flight stops where it is,
 * its copy goes, and the real card shows in the new board's place. Nothing in the air: nothing to do. */
export function settle(): void {
  const { animations, done } = lastFlight;
  if (!done) return;
  lastFlight.animations = [];
  lastFlight.done = undefined;
  for (const a of animations) a.cancel();
  done();
}

/**
 * After the new board is on screen: the neighbours slide from where they were, a copy of the card flies from where it
 * was to its new place while the page scrolls there (one clock: the scroll follows the flight's own progress), and the
 * real one shows, with its ring, when the copy lands. Reduced motion: the page jumps there and the ring shows.
 */
export function land(root: ParentNode, t: Takeoff, reduced = reducedMotion()): void {
  const el = byKey(root, t.to);
  if (!el) return;
  const how = motion(reduced);
  const last = measure(root);
  const pane = scroller(el);
  const paneBox = pane === document.scrollingElement ? { top: 0, height: innerHeight } : boxOf(pane);
  const start = pane.scrollTop;
  const target = scrollTarget(boxOf(el), { top: paneBox.top, height: paneBox.height, scroll: start, max: pane.scrollHeight - pane.clientHeight });
  const marked = (el.querySelector<HTMLElement>(".tile-face") ?? el) as HTMLElement;
  // the keyboard goes with it: to the added card, or to the tile a removed shot became (the page has already scrolled)
  const focus = () => (focusOf(el) as HTMLElement | null)?.focus({ preventScroll: true });
  // First was measured at the click; if the page scrolled since, it is read where it is now
  const dy = t.pane.scrollTop - t.scroll;
  const first = scrolled(t.first, dy);
  const from: Box = { ...t.from, top: t.from.top - dy };
  if (!how.fly) {
    pane.scrollTop = target;
    ring(marked);
    focus();
    return;
  }
  const animations: Animation[] = [];
  for (const s of slides(first, last, t.to)) {
    const n = byKey(root, s.key);
    if (n) animations.push(n.animate([{ transform: `translate(${s.dx}px, ${s.dy}px)` }, { transform: "none" }], { duration: SLIDE_MS, easing: STANDARD }));
  }
  const landed = boxOf(el);
  const end: Box = { ...landed, top: landed.top - (target - start) }; // where it will be once the page has scrolled
  const adding = t.kind === "new";
  // adding: the new card, drawn over the tile at first; taking out or into a pair: the old card's copy, where it was
  const ghost = (t.ghost ?? (el.cloneNode(true) as HTMLElement)) as HTMLElement;
  const at = adding ? end : from;
  ghost.classList.add("flight-ghost");
  ghost.classList.remove("fresh", "now", "dragging");
  ghost.removeAttribute("data-flip");
  ghost.setAttribute("aria-hidden", "true");
  Object.assign(ghost.style, { position: "fixed", left: `${at.left}px`, top: `${at.top}px`, width: `${at.width}px`, margin: "0", zIndex: "30", transformOrigin: "0 0", pointerEvents: "none" });
  document.body.append(ghost);
  if (t.kind !== "merge") el.style.visibility = "hidden"; // the card a copy flies into stays where it is
  const duration = flightMs(target - start);
  const flight = ghost.animate(flightFrames(t.kind, from, end), { duration, easing: EMPHASIZED, fill: "both" });
  animations.push(flight);
  lastFlight.animations = animations;
  let raf = 0;
  const follow = () => {
    const p = Math.min(1, Number(flight.currentTime ?? 0) / duration);
    pane.scrollTop = start + (target - start) * emphasized(p);
    if (p < 1 && flight.playState !== "finished") raf = requestAnimationFrame(follow);
  };
  if (target !== start) raf = requestAnimationFrame(follow);
  let over = false;
  const done = () => {
    if (over) return; // once: `settle` and the cancelled animation's `finished` both end it
    over = true;
    if (lastFlight.done === done) lastFlight.done = undefined;
    cancelAnimationFrame(raf);
    pane.scrollTop = target;
    ghost.remove();
    el.style.visibility = "";
    ring(marked);
    focus();
  };
  lastFlight.done = done;
  flight.finished.then(done, done);
}

// ---- «Volver» ----

/** What holds the place a shot flew from: the next `[data-flip]` of its kind (a card, or a tile of «Fuera»), else the
 * one before; none when it was the only one. `keys` in the page's order. */
export function neighbour(keys: string[], from: string): string | null {
  const kind = from.slice(0, from.indexOf(":") + 1);
  const same = keys.filter((k) => k.startsWith(kind));
  const i = same.indexOf(from);
  if (i < 0) return null;
  return same[i + 1] ?? same[i - 1] ?? null;
}

/** Where the scroller goes so a neighbour now at `now` px from the top of the screen is back at `then`. */
export const backTo = (then: number, now: number, scroll: number, max: number): number =>
  Math.min(max, Math.max(0, scroll + now - then));

/** Where the user was when a shot left: its neighbour and how far down the screen it was; and, with no neighbour, how
 * far the page was scrolled. */
export type Back = { key: string | null; top: number; pane: HTMLElement; scroll: number };

/** At the click, before anything moves: where to come back to. */
export function mark(root: ParentNode, from: string): Back | null {
  const el = byKey(root, from);
  if (!el) return null;
  const key = neighbour([...measure(root).keys()], from);
  const near = key ? byKey(root, key) : null;
  const pane = scroller(el);
  return { key, top: near ? boxOf(near).top : 0, pane, scroll: pane.scrollTop };
}

/** «Volver»: the page goes back so the neighbour is where it was, and the keyboard with it. */
export function goBack(root: ParentNode, b: Back, reduced = reducedMotion()): void {
  const el = b.key ? byKey(root, b.key) : null;
  const max = b.pane.scrollHeight - b.pane.clientHeight;
  const top = el ? backTo(b.top, boxOf(el).top, b.pane.scrollTop, max) : Math.min(max, b.scroll);
  b.pane.scrollTo({ top, behavior: reduced ? "auto" : "smooth" });
  if (el) (focusOf(el) as HTMLElement | null)?.focus({ preventScroll: true });
}
