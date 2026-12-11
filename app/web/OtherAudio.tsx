import { type FormEvent, useState } from "react";
import * as api from "./api.ts";
import { type AudioItem, type AudioMode, type AudioTransition, type AudioView, type MusicView, audioFrom, audioTransition } from "./steps.ts";

const MODES: [AudioMode, string][] = [
  ["replace", "Sustituye a la canción"],
  ["over", "Encima de la canción"],
];
const TRANSITIONS: [AudioTransition, string][] = [
  ["crossfade", "Fundido"],
  ["cut", "Corte"],
];

function Choice<T extends string>({ label, options, value, disabled, onPick }: {
  label: string;
  options: [T, string][];
  value: T;
  disabled?: boolean;
  onPick: (v: T) => void;
}) {
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={v} type="button" role="radio" aria-checked={v === value} className={v === value ? "on" : undefined}
          disabled={disabled} onClick={() => v !== value && onPick(v)}>
          {text}
        </button>
      ))}
    </div>
  );
}

/**
 * «Otros audios», under the song on Música: a closing theme that takes over from a shot («Sustituye a la canción») or
 * an effect over a moment («Encima de la canción»), from the project's other songs. They sit on the storyboard's shots,
 * so they are added once there is one and changed while it is open; Claude hears every change.
 */
export function OtherAudio({ slug, audio, open, onView }: {
  slug: string;
  audio: AudioView;
  /** Changes allowed: a storyboard to place them on, not approved yet. */
  open: boolean;
  onView: (v: MusicView) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const [id, setId] = useState("");
  // until the user picks one: the first shot of the last part, as the storyboard is now
  const [picked, setShot] = useState<number | null>(null);
  const shot = picked ?? audio.parts.at(-1)?.first ?? audio.shots;
  const [mode, setMode] = useState<AudioMode>("replace");
  // until the user picks one: a fade for a theme that replaces the song, a cut for an effect over it
  const [pickedTransition, setTransition] = useState<AudioTransition | null>(null);
  const transition = pickedTransition ?? audioTransition(mode);

  const run = async (fn: () => Promise<MusicView>) => {
    setBusy(true);
    setError("");
    try {
      onView(await fn());
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const add = async (e: FormEvent) => {
    e.preventDefault();
    const song = id || audio.songs[0]?.id;
    if (!song || shot < 1) return;
    const expect = audio.keys[shot - 1];
    if (await run(() => api.addAudio(slug, { id: song, at: shot, mode, transition, expect }))) setAdding(false);
  };
  const can = open && audio.fixed && audio.shots > 0;

  return (
    <section className="card audios" aria-labelledby="h-audios">
      <h2 id="h-audios">Otros audios</h2>
      {!audio.items.length && (
        <p className="muted">
          {audio.shots ? "Un final con otro tema, o un efecto encima de un momento." : "Cuando haya storyboard podrás añadir un final con otro tema, o un efecto encima de un momento."}
        </p>
      )}
      {audio.items.map((x: AudioItem) => (
        <div className="arow" key={x.n}>
          <div className="aname">
            <b>{x.title}</b>
            <span className="muted">{audioFrom(x.at)}</span>
          </div>
          <Choice label={`Cómo suena «${x.title}»`} options={MODES} value={x.mode} disabled={!can || busy}
            onPick={(m) => run(() => api.setAudio(slug, x.n, { mode: m }, x.id))} />
          <Choice label={`Cómo entra «${x.title}»`} options={TRANSITIONS} value={x.transition} disabled={!can || busy}
            onPick={(t) => run(() => api.setAudio(slug, x.n, { transition: t }, x.id))} />
          {can && (
            <button className="btn ghost" type="button" disabled={busy} onClick={() => run(() => api.removeAudio(slug, x.n, x.id))}>
              Quitar
            </button>
          )}
          {x.problem && <p className="warn">{x.problem[0].toUpperCase() + x.problem.slice(1)}.</p>}
        </div>
      ))}
      {can && audio.songs.length > 0 && (adding ? (
        <form className="aform" onSubmit={add}>
          <label>
            <span className="muted">Tema</span>
            <select className="field" value={id || audio.songs[0].id} onChange={(e) => setId(e.target.value)}>
              {audio.songs.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
            </select>
          </label>
          <label>
            <span className="muted">Desde el plano</span>
            <select className="field" value={shot} onChange={(e) => setShot(Number(e.target.value))}>
              {Array.from({ length: audio.shots }, (_, k) => k + 1).map((n) => {
                const part = audio.parts.find((p) => p.first === n);
                return <option key={n} value={n}>{part ? `${n} · empieza «${part.title}»` : n}</option>;
              })}
            </select>
          </label>
          <Choice label="Cómo suena" options={MODES} value={mode} disabled={busy} onPick={setMode} />
          <Choice label="Cómo entra" options={TRANSITIONS} value={transition} disabled={busy} onPick={setTransition} />
          <span className="end">
            <button className="btn ghost" type="button" disabled={busy} onClick={() => setAdding(false)}>Cancelar</button>
            <button className="btn primary" type="submit" disabled={busy}>Añadir</button>
          </span>
        </form>
      ) : (
        <button className="btn" type="button" disabled={busy} onClick={() => setAdding(true)}>Añadir otro audio</button>
      ))}
      {can && !audio.songs.length && <p className="muted">Pídele a Claude el tema o el efecto que quieras: aparecerá aquí.</p>}
      {error && <p className="error">{error}</p>}
    </section>
  );
}
