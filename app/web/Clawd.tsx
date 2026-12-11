import { type RefObject, useEffect, useRef, useState } from "react";
import { CLAWD_VIEWBOX, POSES, type Pose } from "./clawdPoses.ts";
import { type Mood, type Step, clawdPlan } from "./clawdLife.ts";
import type { ClawdSays } from "./store.ts";

/** Clawd drawn with his own pixels; the pose strings are static data from clawdPoses.ts. */
export function Clawd({ pose, className }: { pose: Pose; className?: string }) {
  return <svg className={className} viewBox={CLAWD_VIEWBOX} aria-hidden="true" dangerouslySetInnerHTML={{ __html: POSES[pose] }} />;
}

const WAVE: Pose[] = ["up", "default", "one-up", "default", "up", "default"];
const FRAME = 170;
const rand = (min: number, span: number) => min + Math.random() * span;

/** Clawd's own life: blinks and looks around; with news he hops and waves. Every timer dies with the component or the mood. */
export function useClawdLife(mood: Mood): { pose: Pose; hop: boolean } {
  const rest = (m: Mood): Pose => (m === "sleep" ? "sleep" : m === "think" ? "think" : "default");
  const [frame, setFrame] = useState<{ pose: Pose; hop: boolean }>({ pose: rest(mood), hop: false });
  const prev = useRef<Mood | undefined>(undefined);
  useEffect(() => {
    const was = prev.current;
    prev.current = mood;
    if (mood === "sleep") {
      setFrame({ pose: "sleep", hop: false });
      return;
    }
    setFrame({ pose: rest(mood), hop: false });
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;
    const plan = clawdPlan(mood, was, reduced);
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const later = (ms: number, fn: () => void) => {
      const t = setTimeout(() => {
        timers.delete(t);
        fn();
      }, ms);
      timers.add(t);
    };
    const show = (pose: Pose, hop = false) => setFrame({ pose, hop });
    const blink = () => {
      show("blink");
      later(130, () => show("default"));
    };
    const play = (steps: Step[], done: () => void) => {
      let at = 0;
      for (const s of steps) {
        later(at, () => show(s.pose, s.hop));
        at += s.ms;
      }
      later(at, done);
    };
    const life = () => {
      if (mood === "news") {
        WAVE.forEach((p, i) => later(i * FRAME, () => show(p, p === "up")));
        later(WAVE.length * FRAME + 300, blink);
        later(rand(2200, 600), life);
        return;
      }
      const r = Math.random();
      if (r < 0.6) blink();
      else if (r < 0.75) {
        blink();
        later(260, blink);
      } else {
        show(r < 0.88 ? "left" : "right");
        later(900, () => show("default"));
      }
      later(rand(2600, 3400), life);
    };
    if (plan.loop) {
      const loop = plan.loop;
      const again = () => play(loop, again);
      again();
    } else if (plan.greet) play(plan.greet, () => later(rand(400, 800), life));
    else later(rand(400, 800), life);
    return () => timers.forEach(clearTimeout);
  }, [mood]);
  return frame;
}

/** A comic's thought bubbles over Clawd while Claude thinks: three, small to big, rising one after the other. */
export function ThinkBubbles() {
  return (
    <span className="think" aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}

const LABEL = { news: "Claude tiene algo que decirte", off: "Claude no está en marcha", seen: "Claude", starting: "Claude está arrancando" };

/**
 * Clawd at the top right: opens Claude's panel. The ring calls for a status the user hasn't seen; the amber dot, for a
 * reply, a ready or a question they haven't seen since they last opened the panel.
 */
export function ClawdButton({
  says,
  dot,
  thinking = false,
  open,
  onToggle,
  panelId,
  buttonRef,
}: {
  says: ClawdSays;
  dot: boolean;
  /** Claude is at work: Clawd looks up, with thought bubbles. */
  thinking?: boolean;
  open: boolean;
  onToggle: () => void;
  panelId: string;
  buttonRef: RefObject<HTMLButtonElement | null>;
}) {
  const off = says.state === "off";
  const news = says.state === "news";
  const starting = says.state === "starting";
  const { pose, hop } = useClawdLife(off ? "sleep" : starting ? "starting" : thinking ? "think" : news ? "news" : "idle");
  const label = dot && says.state === "seen" ? LABEL.news : LABEL[says.state];
  return (
    <div className={`clawd-wrap${off ? " off" : ""}${starting ? " starting" : ""}`}>
      <button
        className={`mark${news ? " news" : ""}${hop ? " hop" : ""}`}
        type="button"
        ref={buttonRef}
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? panelId : undefined}
        onClick={onToggle}
      >
        <Clawd pose={pose} className="clawd" />
        {thinking && !off && !starting && <ThinkBubbles />}
        {off && (
          <span className="zz" aria-hidden="true">
            z
          </span>
        )}
        {dot && <span className="dot" aria-hidden="true" />}
      </button>
    </div>
  );
}
