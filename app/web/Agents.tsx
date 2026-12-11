import { useEffect, useId, useRef, useState } from "react";
import * as api from "./api.ts";
import { Clawd, ThinkBubbles, useClawdLife } from "./Clawd.tsx";
import { type Agent, groupOf } from "./home.ts";

/** One session's Clawd: working, he looks up with thought bubbles; idle, still; asleep, with «zZz»; the amber dot, he waits for the user. */
function Mini({ agent }: { agent: Agent }) {
  const life = useClawdLife(agent.mood === "work" ? "think" : "sleep");
  const pose = agent.mood === "work" ? life.pose : agent.mood === "sleep" ? "sleep" : "default";
  return (
    <span className={`agent ${agent.mood}${agent.waits ? " waits" : ""}`}>
      <Clawd pose={pose} className="clawd" />
      {agent.mood === "work" && <ThinkBubbles />}
      {agent.mood === "sleep" && (
        <span className="zz" aria-hidden="true">
          z
        </span>
      )}
      {agent.waits && <span className="dot" aria-hidden="true" />}
    </span>
  );
}

const label = (list: Agent[]) => {
  const waiting = list.filter((a) => a.waits).length;
  const n = list.length;
  return `Claude: ${n} ${n === 1 ? "sesión" : "sesiones"}${waiting ? `, ${waiting} ${waiting === 1 ? "te espera" : "te esperan"}` : ""}`;
};

/**
 * Inicio's group of Clawds, one per Claude session that exists (four at most, and «+N»), as an avatar group: a
 * press lists them all, each opens its montaje, and an idle one can be put to sleep.
 */
export function Agents({ list, onChanged }: { list: Agent[]; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [sleeping, setSleeping] = useState("");
  const id = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    addEventListener("pointerdown", outside);
    addEventListener("keydown", esc);
    return () => {
      removeEventListener("pointerdown", outside);
      removeEventListener("keydown", esc);
    };
  }, [open]);

  if (!list.length) return null;
  const { shown, more } = groupOf(list);
  const sleep = async (slug: string) => {
    setSleeping(slug);
    setError("");
    try {
      await api.sleep(slug);
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSleeping("");
    }
  };
  return (
    <div className="agents-wrap" ref={wrap}>
      <button
        ref={button}
        className="agents"
        type="button"
        aria-label={label(list)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
      >
        {shown.map((a) => (
          <Mini key={a.slug} agent={a} />
        ))}
        {more > 0 && <span className="more num">+{more}</span>}
      </button>
      {open && (
        <div className="pop agents-pop" id={id} role="dialog" aria-label="Sesiones de Claude">
          <ul className="body">
            {list.map((a) => (
              <li key={a.slug}>
                <a href={`#/m/${encodeURIComponent(a.slug)}`} onClick={() => setOpen(false)}>
                  <Mini agent={a} />
                  <span className="who">
                    <b>{a.name}</b>
                    <small className={a.waits ? "waits" : undefined}>{a.text}</small>
                  </span>
                </a>
                {a.canSleep && (
                  <button className="btn" type="button" disabled={sleeping === a.slug} onClick={() => sleep(a.slug)}>
                    {sleeping === a.slug ? "Durmiendo…" : "Dormir"}
                  </button>
                )}
              </li>
            ))}
          </ul>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
