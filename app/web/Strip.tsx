// The montage's timeline: the song's sections and the shots by their own seconds, with the playhead. A press goes to
// that instant; a drag takes the video with it. The storyboard's transport, and the Preview's control bar.
import { type CSSProperties, useCallback, useRef, useState } from "react";
import { type Board, labelFits, songStrip, spanLabel } from "./board.ts";
import { useScrub } from "./Film.tsx";

/** A stretch of the strip placed by its own seconds, as the playhead is (flex with gaps drifted up to 5 px from it). */
const at = (a: number, b: number, span: number): CSSProperties => ({ left: `${(a / span) * 100}%`, width: `calc(${((b - a) / span) * 100}% - 2px)` }); // the 2 px gap comes off its own end

export function Strip({
  board,
  t,
  playing,
  onSeek,
}: {
  board: Board;
  t: number;
  playing?: number;
  onSeek: (t: number) => void;
}) {
  const strip = songStrip(board);
  const span = strip.span || 1;
  // a press goes to that instant; a drag takes the preview with it
  const scrub = useScrub(span, onSeek, { now: () => t });
  // a section's name only where it fits (a phone has room for few)
  const [width, setWidth] = useState(0);
  const ro = useRef<ResizeObserver | null>(null);
  const measure = useCallback((el: HTMLDivElement | null) => {
    ro.current?.disconnect();
    if (!el || typeof ResizeObserver === "undefined") return;
    ro.current = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.current.observe(el);
  }, []);
  return (
    <div
      ref={measure}
      className={`strip seek${scrub.scrubbing ? " scrubbing" : ""}`}
      aria-hidden="true"
      {...scrub.handlers}
    >
      <div className="song">
        {strip.sections.map((x, i) => (
          <i key={i} className={x.kind} style={at(x.a, x.b, span)} />
        ))}
      </div>
      <div className="shots">
        {strip.shots.map((x) => (
          <i key={x.n} className={x.n === playing ? "on" : undefined} style={at(x.a, x.b, span)} />
        ))}
      </div>
      <div className="lbls">
        {strip.sections
          .filter((x) => x.kind !== "gone" && labelFits(x.a, x.b, span, width))
          .map((x, i) => (
            <span key={i} style={{ left: `${(x.a / span) * 100}%` }}>
              {spanLabel(x.kind as "high" | "calm")}
            </span>
          ))}
      </div>
      <i className="head" style={{ left: `${Math.min(1, t / span) * 100}%` }} />
    </div>
  );
}
