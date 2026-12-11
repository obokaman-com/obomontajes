import { useCallback, useEffect, useState } from "react";
import * as api from "./api.ts";

/** How often a «Sí, júntalos» that has to wait asks again whether Claude has finished. */
const WAIT_POLL_MS = 3000;

/**
 * «¿Es otro montaje de <colección>?»: when most of a new montaje's material is already in a collection. Asked once
 * (the server remembers the answer and then has nothing to ask); nothing is joined unless the user says so. While
 * Claude is still bringing the material «Sí, júntalos» waits, with why, and comes back when he's done.
 */
export function Overlap({ slug }: { slug: string }) {
  const [best, setBest] = useState<api.Overlap | null>(null);
  const [wait, setWait] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState("");
  const [error, setError] = useState("");
  /** The question as the server has it now; the reason to wait, if any. */
  const read = useCallback(
    () =>
      api.getOverlap(slug).then(
        ({ collections, wait }) => {
          setBest(collections[0] ?? null);
          setWait(wait ?? "");
          return wait ?? "";
        },
        () => "", // no question if it can't be read
      ),
    [slug],
  );
  useEffect(() => void read(), [read]);
  useEffect(() => {
    if (!wait) return;
    const t = setInterval(() => void read(), WAIT_POLL_MS);
    return () => clearInterval(t);
  }, [wait, read]);
  if (done) {
    return (
      <p className="seen" role="status">
        {done}
      </p>
    );
  }
  if (!best) return null;
  const answer = async (join: boolean) => {
    setBusy(true);
    setError("");
    try {
      await api.answerOverlap(slug, join ? best.id : null, best.id);
      setDone(join ? `Juntos: ahora es un montaje más de ${best.title}.` : "");
      if (!join) setBest(null);
    } catch (e) {
      // Claude may have started again: then the button says why it waits, and comes back by itself
      if (!(join && (await read()))) setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="note overlap" role="group" aria-label="Material repetido">
      <i aria-hidden="true" />
      <div>
        <p>
          Casi todo este material ya está en {best.title}. ¿Es otro montaje de {best.title}?
        </p>
        {wait && (
          <p className="muted" id={`overlap-wait-${slug}`}>
            {wait}
          </p>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="acts">
        <button
          className="btn primary sm"
          type="button"
          disabled={busy || !!wait}
          title={wait || undefined}
          aria-describedby={wait ? `overlap-wait-${slug}` : undefined}
          onClick={() => answer(true)}
        >
          Sí, júntalos
        </button>
        <button className="btn sm" type="button" disabled={busy} onClick={() => answer(false)}>
          No, va aparte
        </button>
      </div>
    </div>
  );
}
