// The storyboard's preview, docked: as the page scrolls past it, the Player itself shrinks into a bar at the top of the
// pane (a small picture, play, the time, the timeline and full screen), following the scroll as the approved mockup
// does, and grows back when the page goes up to it. Its place in the page keeps its height, so nothing below it moves.

/** The bar's height (a picture of 60 px, 16:9 or 9:16, with 8 px around it) and its margin from the pane's edges. */
export const DOCK_H = 76;
export const DOCK_GAP = 12;
/** The scroll it takes to go from the preview to the bar (the mockup's 240 px). */
export const TRAVEL = 240;

type Box = { left: number; top: number; width: number; height: number };

/** Where the bar goes (viewport coordinates): along the top of the pane, inside its margins. */
export const dockBox = (pane: { left: number; top: number; width: number }): Box => ({
  left: pane.left + DOCK_GAP,
  top: pane.top + DOCK_GAP,
  width: pane.width - 2 * DOCK_GAP,
  height: DOCK_H,
});

/** How far on its way to the bar (0 to 1): from when its top (`top`) passes the bar's, over TRAVEL px of scroll. */
export const dockProgress = (top: number, paneTop: number): number => Math.min(1, Math.max(0, (paneTop + DOCK_GAP - top) / TRAVEL));

/** Ease in and out (cubic), as the mockup: the shrinking starts and ends softly. */
export const ease = (p: number): number => (p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2);

/** Its box at `e` (eased) of the way: from the preview's size, held at the bar's top while it shrinks, to the bar. */
export function flyBox(slot: Box, bar: Box, e: number): Box {
  const lerp = (a: number, b: number) => a + (b - a) * e;
  return { left: lerp(slot.left, bar.left), top: bar.top, width: lerp(slot.width, bar.width), height: lerp(slot.height, bar.height) };
}

/** The pane's view for `scrollTarget`, less what the bar covers. */
/** The picture inside the flying box `b` at `e`: the bar's margins (8 px a side once docked) and the video's shape
 * (`ratio`, width / height: 16:9, or 9:16 in a vertical montage). Null in its place: it fills its box (100 %), whatever
 * size that is — full screen included. */
export function pictureBox(b: Box, e: number, ratio = 16 / 9): { left: number; height: number; width: number } | null {
  if (e <= 0) return null;
  const height = b.height - 16 * e;
  return { left: 8 * e, height, width: height * ratio };
}

export const underDock = <V extends { top: number; height: number }>(view: V): V => ({
  ...view,
  top: view.top + DOCK_H + 2 * DOCK_GAP,
  height: view.height - DOCK_H - 2 * DOCK_GAP,
});
