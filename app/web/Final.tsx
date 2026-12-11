import { useRef, useState } from "react";
import * as api from "./api.ts";
import { Film, Progress, useRead } from "./Film.tsx";
import { finalBlock, finalLine, finalStage, finalTitle, renderFailure, savedHere, savedOn } from "./steps.ts";
import type { RenderNews, Summary } from "./store.ts";

/**
 * Final: the final's render as it goes (it goes on with the app closed), why it failed, or the finished video with
 * «Guardar en Fotos, en el álbum Montajes» and «Mostrar en el Finder». «Renderizar el final» on a montaje whose final
 * never started (Marruecos, or a launch that got lost), and on a finished one whose final is gone or failed.
 */
export function Final({
  slug,
  summary,
  cover,
  news,
  draftNews,
}: {
  slug: string;
  summary: Summary;
  /** The montaje's cover: what the screen shows until there is a video. */
  cover: string | null;
  /** The final's render as the last `render` event told it. */
  news?: RenderNews;
  /** The draft's render: the final waits while it runs. */
  draftNews?: RenderNews;
}) {
  const { view, status, error: readError, take, stop } = useRead(slug, summary, news, api.getFinal);
  const [error, setError] = useState<{ text: string; detail?: string } | null>(null);
  const [busy, setBusy] = useState<"" | "render" | "photos" | "finder">("");
  const video = useRef<HTMLVideoElement>(null);

  const act = async (what: "render" | "photos" | "finder", fn: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    try {
      await fn();
    } catch (e) {
      const { message, detail } = e as Error & { detail?: string };
      setError({ text: message, ...(detail ? { detail } : {}) });
    } finally {
      setBusy("");
    }
  };
  const render = () =>
    act("render", async () => {
      stop();
      take(await api.finalRender(slug));
    });
  const photos = () =>
    act("photos", async () => {
      stop();
      take(await api.finalPhotos(slug));
    });
  const finder = () => act("finder", async () => void (await api.finalFinder(slug)));

  if (!view) {
    return (
      <div className="page finalscreen">
        <header>
          <p className="kicker">Final</p>
        </header>
        {readError ? <p className="error">{readError}</p> : <p className="muted">Cargando…</p>}
      </div>
    );
  }

  const v = { ...view, status };
  const stage = finalStage(v);
  // the server renders it on Final, and on a finished montaje without a good final (one that is there stays)
  const canRender = summary.step === "final" || (summary.step === "done" && stage !== "running" && !(v.path && v.exists && v.at));
  const saved = savedHere(v);
  const blocked = canRender ? finalBlock(draftNews) : null;
  const why = blocked && <p className="hint" role="status">{blocked}</p>;
  const failure = error && (
    <p className="error" title={error.detail}>
      {error.text}
    </p>
  );
  return (
    <div className="page finalscreen">
      <header>
        <p className="kicker">Final</p>
        <h1 className="title">{finalTitle(stage, v, slug)}</h1>
      </header>
      <div className="finalgrid">
        {stage === "ready" && v.path ? (
          // the render's time in the address: a new final in the same file is a new video for the browser
          <Film src={`${v.path}&v=${encodeURIComponent(v.at ?? "")}`} video={video} />
        ) : (
          <div className="screen16 still">{cover && <img src={cover} alt="" />}</div>
        )}
        <div className="fside">
          {stage === "running" && status && (
            <>
              <Progress st={status} />
              <p className="muted">Puedes cerrar la app: el render sigue.</p>
            </>
          )}
          {stage === "failed" && (
            <>
              <p className="error" title={status?.error ?? undefined}>
                {renderFailure(status?.error)}
              </p>
              {canRender && (
                <div className="done-actions">
                  <button className="btn primary big" type="button" disabled={!!busy || !!blocked} onClick={render}>
                    Volver a renderizar
                  </button>
                </div>
              )}
              {why}
              {failure}
            </>
          )}
          {stage === "none" && (
            <>
              {canRender ? (
                <div className="done-actions">
                  <button className="btn primary big" type="button" disabled={!!busy || !!blocked} onClick={render}>
                    Renderizar el final
                  </button>
                </div>
              ) : (
                <p className="muted">Todavía no hay ningún vídeo final.</p>
              )}
              {why}
              {failure}
            </>
          )}
          {stage === "ready" && (
            <div className="done-actions">
              <span className="muted num">{finalLine(v, slug)}</span>
              <button className="btn sea" type="button" disabled={!!busy || saved} onClick={photos}>
                {saved ? (
                  <>
                    Guardado en Fotos
                    {v.saved && <small>{savedOn(v.saved.saved)}</small>}
                  </>
                ) : busy === "photos" ? (
                  "Guardando en Fotos…"
                ) : (
                  "Guardar en Fotos, en el álbum Montajes"
                )}
              </button>
              <button className="btn" type="button" disabled={!!busy} onClick={finder}>
                Mostrar en el Finder
              </button>
              {failure}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
