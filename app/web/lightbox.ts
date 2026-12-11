// The big view's words and its walk through a list: pure, so they are tested without a page.
import { type Board, type Unused, secs } from "./board.ts";
import { type PantryItem, longDay } from "./pantry.ts";

/** One thumbnail as the big view shows it. */
export type Look = {
  /** The uuid, or anything unique in its list: the thumbnail carries it as `data-look`, to give it its focus back. */
  key: string;
  /** The largest preview (`previews[0]` through `/media`); never the original HEIC. */
  src: string | null;
  kind: "photo" | "video";
  duration?: number | null;
  /** A downloaded video's file (`/media`): it plays. */
  video?: string | null;
  /** What it is, for the dialog's name and its caption. */
  label: string;
};

/** The key before (-1) or after (1) this one in the list; null at its ends (as Fotos: no wrapping round). */
export function neighbour(list: { key: string }[], key: string, dir: -1 | 1): string | null {
  const i = list.findIndex((x) => x.key === key);
  if (i < 0) return null;
  return list[i + dir]?.key ?? null;
}

/** «Foto del jueves 24 de septiembre de 2026, en Marrakech»: the day and the place when they are known. */
export function lookLabel(it: { kind?: string | null; created?: string | null; place?: string | null }): string {
  const what = it.kind === "video" ? "Vídeo" : "Foto";
  const day = it.created && /^\d{4}-\d{2}-\d{2}/.test(it.created) ? ` del ${longDay(it.created.slice(0, 10))}` : "";
  return `${what}${day}${it.place ? `, en ${it.place}` : ""}`;
}

/** A pantry item (Nuevo, Material) as the big view shows it. */
export const pantryLook = (it: PantryItem): Look => ({
  key: it.uuid,
  src: it.thumb,
  kind: it.kind,
  duration: it.duration,
  video: it.original ?? null,
  label: lookLabel(it),
});

/** What «Añadir» gives an item: Corto's seconds with this song (tm's half bar, so its own grid; else from the bpm),
 * or null before the montage is in steps. */
export function cortoSeconds(b: Board): number | null {
  if (b.unit == null) return null;
  const bar = b.xxs ? b.xxs.seconds * 2 : b.song ? (b.song.bpb * 60) / b.song.bpm : null;
  return bar == null ? null : bar * b.unit;
}

/** The stretch of a clip «Añadir» uses: from its window's start, for `corto` seconds but never past the window's end
 * (shorter than Corto, tm slows it to fill it: `timeline._fit_clip`), or the whole window without them. */
function used(x: Unused, corto: number | null): [number, number] | null {
  if (x.kind !== "video" || !x.window) return null;
  const [a, b] = x.window;
  return corto == null ? [a, b] : [a, Math.round(Math.min(b, a + corto) * 100) / 100];
}

/** «Fuera del montaje» as the big view shows it: what it is (the director's line) and its day and hour; a clip plays
 * the stretch «Añadir» would use, from its start for Corto's `corto` seconds (a media fragment, `#t=start,end`: it
 * starts there and stops at its end). */
export const fueraLooks = (items: Unused[], corto: number | null): Look[] =>
  items.map((x) => {
    const w = used(x, corto);
    const what = x.what ? x.what.charAt(0).toUpperCase() + x.what.slice(1) : x.kind === "video" ? "Vídeo" : "Foto";
    const when = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(x.created) ? `${longDay(x.created.slice(0, 10))}, ${x.created.slice(11, 16)}` : "";
    return {
      key: x.uuid,
      src: x.thumb,
      kind: x.kind,
      duration: x.duration,
      video: x.kind === "video" && x.original ? `${x.original}${w ? `#t=${w[0]},${w[1]}` : ""}` : null,
      label: [what, when].filter(Boolean).join(" · "),
    };
  });

/** What «Añadir» uses of a clip, said under it next to the button (the caption above has no room for it): «Añadir usa
 * 1,9 s desde 0:06 (Corto)»; before steps, the stretch, «Añadir usa 0:06–0:09». */
export function fueraWindow(x: Unused, corto: number | null): string | null {
  const w = used(x, corto);
  if (!w) return null;
  // the seconds it gets on screen: Corto's, however much of the clip fills them
  return corto == null ? `Añadir usa ${clip(w[0])}–${clip(w[1])}` : `Añadir usa ${secs(Math.round(corto * 100) / 100)} s desde ${clip(w[0])} (Corto)`;
}

/** A video's length, «1:15». */
export function clip(seconds: number): string {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
