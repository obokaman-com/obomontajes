import { Clawd, useClawdLife } from "./Clawd.tsx";

export const LOADING_TEXT = "Preparando el storyboard: saco una miniatura de cada plano…";

/** What the Storyboard panel shows while there is no board yet (the first read draws every thumbnail: ~20 s), or why there won't be one. */
export function BoardLoading({ error }: { error?: string }) {
  // Clawd at work: the looking-around loop he has while Claude starts
  const { pose } = useClawdLife("starting");
  if (error) return <p className="error">No he podido leer el storyboard: {error}</p>;
  return (
    <div className="loading-board" role="status">
      <Clawd pose={pose} className="clawd" />
      <p>{LOADING_TEXT}</p>
      <span className="loading-dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
    </div>
  );
}
