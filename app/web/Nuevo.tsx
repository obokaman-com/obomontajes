import { type Dispatch, type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import * as api from "./api.ts";
import { Clawd, useClawdLife } from "./Clawd.tsx";
import { Lightbox } from "./Lightbox.tsx";
import { clip, pantryLook } from "./lightbox.ts";
import { Overlap } from "./Overlap.tsx";
import { type PantryDay, type PantryItem, dayCount, dayTitle, foundDates, moreCount, parseSeconds, placesText, sample, secondsText } from "./pantry.ts";
import type { Action, Draft, FeedItem, Format, Summary } from "./store.ts";
import { go as toScreen } from "./nav.ts";

const FOUND = 14;
/** «+N más», each day's first batch: Material's own (its LIMIT). */
const DAY_FIRST = 10;

type Kind = "trailer" | "summary" | "other";
const TYPES: { kind: Kind; name: string; about: string; seconds?: number }[] = [
  { kind: "trailer", name: "Tráiler", about: "60 s con ritmo, para abrir boca", seconds: 60 },
  { kind: "summary", name: "Resumen", about: "3 min, el viaje contado de principio a fin", seconds: 180 },
  { kind: "other", name: "Otra duración", about: "Dime cuántos segundos" },
];

/** The video's shape: chosen with «Empezar», with the kind, and fixed from then on. */
const FORMATS: { format: Format; name: string; about: string }[] = [
  { format: "horizontal", name: "Horizontal", about: "16:9, para la tele o el ordenador" },
  { format: "vertical", name: "Vertical", about: "9:16, para historias de Instagram" },
];
/** Instagram takes up to 60 s per video in a story. */
const STORY_MAX = 60;

/** Once started, what the user asked not to miss: how many, and how many Claude has found. */
const mustsText = (n: number, found: number) =>
  n === 0 ? "Nada en concreto." : `${n === 1 ? "Una cosa" : `${n} cosas`}; ${found === n ? (n === 1 ? "la he encontrado" : "las he encontrado todas") : `he encontrado ${found}`}.`;

/** The server keeps the first 12 (one per line); more are not dropped without a word. */
const MUSTS_MAX = 12;

/** What the montaje already says it is, as one of the three choices; nothing said yet is a trailer. */
function chosen(summary: Summary): { kind: Kind; seconds: string } {
  const s = Math.round(summary.target_seconds);
  if (!summary.kind || !(s > 0) || (summary.kind === "trailer" && s === 60)) return { kind: "trailer", seconds: "" };
  if (summary.kind === "summary" && s === 180) return { kind: "summary", seconds: "" };
  return { kind: "other", seconds: String(s) };
}

/**
 * Nuevo montaje: Claude looking for the photos, then what he found, the dates, the kind and the must-haves. Once
 * the user has pressed «Empezar» it only shows what they chose: a second start would set Claude on the material again.
 */
export function Nuevo({
  slug,
  name,
  summary,
  draft,
  started,
  feed,
  dispatch,
}: {
  slug: string;
  /** What the user wrote to start it, or its slug made readable. */
  name: string;
  summary: Summary | null;
  draft?: Draft;
  started: boolean;
  feed: FeedItem[];
  dispatch: Dispatch<Action>;
}) {
  const found = summary ? summary.photos + summary.videos : 0;
  // the project can exist a moment before tm has brought the photos in
  const searching = !summary || (found === 0 && !started && !feed.some((f) => f.kind === "ready" && f.step === "nuevo"));
  return (
    <div className="page nuevo">
      <header>
        <p className="kicker">Nuevo montaje</p>
        <h1 className="title">{name}</h1>
      </header>
      {searching || !summary ? (
        <Searching slug={slug} notice={draft?.notice} dispatch={dispatch} />
      ) : (
        <>
          {/* the material is in: if most of it is a collection's already, ask before the user starts */}
          <Overlap slug={slug} />
          <Choose key={String(started)} slug={slug} summary={summary} locked={started} dispatch={dispatch} />
        </>
      )}
    </div>
  );
}

function Searching({ slug, notice, dispatch }: { slug: string; notice?: string; dispatch: Dispatch<Action> }) {
  const { pose } = useClawdLife(notice ? "sleep" : "starting");
  return (
    <div className="card searching">
      <Clawd pose={pose} className="clawd" />
      {notice ? (
        <div className="failed">
          <p className="error" role="status">
            {notice}
          </p>
          <Discard
            slug={slug}
            onGone={() => {
              dispatch({ type: "removed", slug });
              toScreen("#/");
            }}
          />
        </div>
      ) : (
        <p role="status">Estoy buscando en Fotos; en cuanto lo tenga te enseño lo que he encontrado.</p>
      )}
    </div>
  );
}

/** «Descartar» a new montaje Claude never brought the material in for: a second tap confirms it, in place. */
export function Discard({ slug, onGone }: { slug: string; onGone: () => void }) {
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const tap = async () => {
    if (!sure) return setSure(true);
    setBusy(true);
    setError("");
    try {
      await api.remove(slug);
      onGone();
    } catch (e) {
      setError((e as Error).message);
      setSure(false);
      setBusy(false);
    }
  };
  return (
    <span className="discard">
      <button className={`btn ghost${sure ? " sure" : ""}`} type="button" disabled={busy} onClick={tap} onBlur={() => !busy && setSure(false)}>
        {busy ? "Descartando…" : sure ? "¿Seguro? Descartar" : "Descartar"}
      </button>
      {error && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}

/** A found thumbnail: a button that shows it large (`data-look` gives it its focus back when the big view closes). */
function Thumb({ item, onOpen }: { item: PantryItem; onOpen: () => void }) {
  const label = pantryLook(item).label;
  return (
    <button className="look" type="button" data-look={item.uuid} aria-label={`Ver en grande: ${label}`} title={label} onClick={onOpen}>
      {item.thumb ? <img src={item.thumb} alt="" loading="lazy" /> : <span className="nothumb" />}
      {item.kind === "video" && (
        <span className="vid num" aria-hidden="true">
          <svg viewBox="0 0 8 8" width="7" height="7">
            <path d="M1 0.5 7.5 4 1 7.5Z" fill="currentColor" />
          </svg>
          {item.duration ? clip(item.duration) : ""}
        </span>
      )}
    </button>
  );
}

/** «+N más»: everything found, by day; the thumbnails load as they come into view. */
function AllFound({ slug, found, onLess }: { slug: string; found: number; onLess: () => void }) {
  const [days, setDays] = useState<PantryDay[] | null>(null);
  const [error, setError] = useState("");
  const [look, setLook] = useState<string | null>(null);
  const head = useRef<HTMLHeadingElement>(null);
  // as Material: a first batch of each day (previews[0] is the largest derivative: a whole trip at once is hundreds
  // of them), and the day's «+N» brings the rest of that day
  const openDay = async (day: string, shown: number) => {
    try {
      const d = (await api.getPantry(slug, { day })).days[0];
      if (!d) return;
      setDays((all) => all && all.map((x) => (x.day === day ? d : x)));
      const next = d.items[shown]; // focus goes on to the first of those that came in, where the «+N» was
      if (next) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-look="${CSS.escape(next.uuid)}"]`)?.focus());
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => {
    let live = true;
    api.getPantry(slug, { limit: DAY_FIRST }).then(
      (v) => live && setDays(v.days),
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [slug, found]);
  useEffect(() => head.current?.focus(), []);
  const items = (days ?? []).flatMap((d) => d.items);
  return (
    <div className="found-all">
      <div className="found-head">
        <h3 ref={head} tabIndex={-1}>
          Todo lo que he encontrado
        </h3>
        <button className="textlink" type="button" onClick={onLess}>
          Ver menos
        </button>
      </div>
      {error ? (
        <p className="error">{error}</p>
      ) : !days ? (
        <p className="muted">Cargando…</p>
      ) : (
        days.map((d) => (
          <section key={d.day} className="found-day" aria-label={dayTitle(d.day)}>
            <h4>
              {dayTitle(d.day)} <span className="num muted">{d.total}</span>
            </h4>
            <div className="found">
              {d.items.map((t) => (
                <Thumb key={t.uuid} item={t} onOpen={() => setLook(t.uuid)} />
              ))}
              {moreCount(d.total, d.items.length) > 0 && (
                <button
                  className="found-more num"
                  type="button"
                  onClick={() => openDay(d.day, d.items.length)}
                  aria-label={`+${moreCount(d.total, d.items.length)} más del ${dayTitle(d.day).toLowerCase()}`}
                >
                  <b>+{moreCount(d.total, d.items.length)}</b>
                  <span>más</span>
                </button>
              )}
            </div>
          </section>
        ))
      )}
      <Lightbox items={items.map(pantryLook)} open={look} onShow={setLook} />
    </div>
  );
}

/**
 * «Otra duración», with its seconds written inside: a tap turns it into the field, in place; Enter or leaving it with
 * a valid number chooses it like the other two; Esc, or leaving it empty, leaves the choice as it was. Left with
 * something that is not a number of seconds it stays open, in amber, and `onBad` holds «Empezar» back.
 */
function OtherLength({ on, seconds, onPick, onBad }: { on: boolean; seconds: string; onPick: (s: number) => void; onBad: (bad: boolean) => void }) {
  const [text, setText] = useState<string | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  // Enter or Esc closed it: the blur of the field leaving the page must not choose again, and focus goes back to it
  const closed = useRef(false);
  const done = (keep: boolean, byKey = false) => {
    if (closed.current || text === null) return;
    const n = parseSeconds(text);
    if (keep && n === null && text.trim() !== "") return onBad(true);
    closed.current = byKey;
    if (keep && n !== null) onPick(n);
    onBad(false);
    setText(null);
  };
  useEffect(() => {
    if (text !== null || !closed.current) return;
    closed.current = false;
    btn.current?.focus();
  }, [text]);
  const keys = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      done(true, true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      done(false, true);
    }
  };
  if (text === null) {
    return (
      <button ref={btn} type="button" role="radio" aria-checked={on} className={`type${on ? " on" : ""}`} onClick={() => setText(on ? seconds : "")}>
        <b>Otra duración</b>
        <span>{on ? secondsText(seconds) : "Dime cuántos segundos"}</span>
      </button>
    );
  }
  const bad = text.trim() !== "" && parseSeconds(text) === null;
  return (
    <div className={`type editing${on ? " on" : ""}`}>
      <b>Otra duración</b>
      <label className="secs">
        <input
          className="num"
          inputMode="decimal"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={keys}
          onBlur={() => done(true)}
          aria-label="Otra duración, en segundos"
          aria-invalid={bad || undefined}
          placeholder="45"
          size={4}
          autoFocus
        />
        <span aria-hidden="true">s</span>
      </label>
    </div>
  );
}

function Choose({ slug, summary, locked, dispatch }: { slug: string; summary: Summary; locked: boolean; dispatch: Dispatch<Action> }) {
  const m = summary.material;
  const found = summary.photos + summary.videos;
  const [thumbs, setThumbs] = useState<PantryItem[] | null>(null);
  const [dates, setDates] = useState<{ from: string; to: string } | null>(null);
  const [looking, setLooking] = useState(false);
  const [said, setSaid] = useState("");
  const [type, setType] = useState(() => chosen(summary));
  const [format, setFormat] = useState<Format>(summary.format ?? "horizontal");
  const [musts, setMusts] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [look, setLook] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  // «Otra duración» left open with something that is not a number of seconds: no starting until it is
  const [otherBad, setOtherBad] = useState(false);
  const [otherKey, setOtherKey] = useState(0);
  const moreRef = useRef<HTMLButtonElement>(null);
  const more = moreCount(found, thumbs?.length ?? 0);
  const less = () => {
    setAll(false);
    requestAnimationFrame(() => moreRef.current?.focus()); // back where the user opened it
  };

  // a few of what was found, from every day; read again when the dates change what is there
  const days = m ? dayCount(m) : 1;
  useEffect(() => {
    let live = true;
    api.getPantry(slug, { limit: Math.max(1, Math.ceil(FOUND / Math.max(1, days))) }).then(
      (v) => live && setThumbs(sample(v, FOUND)),
      () => live && setThumbs([]),
    );
    return () => {
      live = false;
    };
  }, [slug, days, found, m?.date_from, m?.date_to]);

  const search = async (e: FormEvent) => {
    e.preventDefault();
    if (!dates) return;
    setLooking(true);
    setError("");
    try {
      const r = await api.setSource(slug, dates.from, dates.to);
      dispatch({ type: "summary", slug, summary: r.summary });
      setSaid(r.said);
      setDates(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLooking(false);
    }
  };

  const seconds = type.kind === "other" ? parseSeconds(type.seconds) : TYPES.find((t) => t.kind === type.kind)!.seconds!;
  const valid = seconds !== null;
  const mustCount = musts.split("\n").filter((l) => l.trim()).length;
  const go = async () => {
    setBusy(true);
    setError("");
    try {
      await api.start(slug, { kind: type.kind, seconds: seconds!, musts: musts.split("\n"), format });
      dispatch({ type: "started", slug, started: new Date().toISOString() });
      toScreen(`#/m/${encodeURIComponent(slug)}`); // the montaje's own step: Material from now on
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="card found-card">
        <p>
          He encontrado <b className="num">{found}</b> fotos y vídeos{m && <b> {foundDates(m)}</b>}
          {m?.places.length ? `, la mayoría en ${placesText(m.places)}` : ""}.
        </p>
        {all ? (
          <AllFound slug={slug} found={found} onLess={less} />
        ) : (
          <>
            <div className="found">
              {(thumbs ?? []).map((t) => (
                <Thumb key={t.uuid} item={t} onOpen={() => setLook(t.uuid)} />
              ))}
              {thumbs && more > 0 && (
                <button ref={moreRef} className="found-more num" type="button" onClick={() => setAll(true)} aria-label={`Ver las ${found} fotos y vídeos, por días`}>
                  <b>+{more}</b>
                  <span>más</span>
                </button>
              )}
            </div>
            <Lightbox items={(thumbs ?? []).map(pantryLook)} open={look} onShow={setLook} />
          </>
        )}
        {said && <p className="muted said">{said}</p>}
        {locked ? null : m?.days?.length ? (
          <p className="muted">Son días sueltos: para cambiarlos, pídeselo a Claude.</p>
        ) : dates ? (
          <form className="dates" onSubmit={search}>
            <label>
              <span>Desde</span>
              <input className="field" type="date" value={dates.from} max={dates.to} onChange={(e) => setDates({ ...dates, from: e.target.value })} required />
            </label>
            <label>
              <span>Hasta</span>
              <input className="field" type="date" value={dates.to} min={dates.from} onChange={(e) => setDates({ ...dates, to: e.target.value })} required />
            </label>
            <button className="btn primary" type="submit" disabled={looking || !dates.from || !dates.to || dates.from > dates.to}>
              {looking ? "Buscando…" : "Buscar otra vez"}
            </button>
            <button className="btn ghost" type="button" onClick={() => setDates(null)} disabled={looking}>
              Cancelar
            </button>
          </form>
        ) : (
          <p className="muted">
            ¿No son esas fechas?{" "}
            <button className="textlink" type="button" onClick={() => setDates({ from: m?.date_from ?? "", to: m?.date_to ?? "" })}>
              Cambiarlas
            </button>
          </p>
        )}
      </div>

      <section aria-labelledby="h-what">
        <h2 className="sec" id="h-what">
          ¿Qué quieres?
        </h2>
        <div className="types" role="radiogroup" aria-labelledby="h-what">
          {TYPES.map((t) =>
            t.kind === "other" && !locked ? (
              <OtherLength
                key={`other-${otherKey}`}
                on={type.kind === "other"}
                seconds={type.kind === "other" ? type.seconds : ""}
                onPick={(s) => setType({ kind: "other", seconds: String(s) })}
                onBad={setOtherBad}
              />
            ) : (
            <button
              key={t.kind}
              type="button"
              role="radio"
              aria-checked={type.kind === t.kind}
              aria-disabled={locked || undefined}
              className={`type${type.kind === t.kind ? " on" : ""}`}
              onClick={() => {
                if (locked) return;
                setType((x) => ({ ...x, kind: t.kind }));
                // a half-written «Otra duración» goes: its field closes, with its amber and its hint
                setOtherBad(false);
                setOtherKey((k) => k + 1);
              }}
            >
              <b>{t.name}</b>
              <span>{locked && t.kind === "other" && type.kind === "other" ? secondsText(type.seconds) : t.about}</span>
            </button>
            ),
          )}
        </div>
        {otherBad && (
          <p className="hint warn" role="status">
            Escríbeme los segundos con números, por ejemplo 45.
          </p>
        )}
      </section>

      <section aria-labelledby="h-format">
        <h2 className="sec" id="h-format">
          ¿En qué forma?
        </h2>
        <div className="types formats" role="radiogroup" aria-labelledby="h-format">
          {FORMATS.map((f) => (
            <button
              key={f.format}
              type="button"
              role="radio"
              aria-checked={format === f.format}
              aria-disabled={locked || undefined}
              className={`type${format === f.format ? " on" : ""}`}
              onClick={() => !locked && setFormat(f.format)}
            >
              <i className={`shape ${f.format}`} aria-hidden="true" />
              <b>{f.name}</b>
              <span>{f.about}</span>
            </button>
          ))}
        </div>
        {!locked && (
          <p className="muted hint">
            {format === "vertical" && seconds !== null && seconds > STORY_MAX
              ? `Una historia admite hasta ${STORY_MAX} s por vídeo: este no cabrá en una sola.`
              : "Se elige ahora y no cambia después."}
          </p>
        )}
      </section>

      <section aria-labelledby="h-musts">
        <h2 className="sec" id="h-musts">
          ¿Qué no puede faltar?
        </h2>
        {locked ? (
          <p className="muted">{mustsText(m?.musts ?? 0, m?.musts_found ?? 0)}</p>
        ) : (
          <>
            <textarea
              className="field musts"
              rows={5}
              value={musts}
              onChange={(e) => setMusts(e.target.value)}
              aria-labelledby="h-musts"
              placeholder={"Por ejemplo: el salto desde la roca\nla cena en la terraza"}
            />
            <p className="muted hint">Uno por línea, como te salga. Lo busco en el material y te enseño dónde está.</p>
            {mustCount > MUSTS_MAX && (
              <p className="hint warn" role="status">
                Me has puesto {mustCount}; me quedo con los {MUSTS_MAX} primeros.
              </p>
            )}
          </>
        )}
      </section>

      {error && <p className="error">{error}</p>}
      {!locked && (
        <div className="foot-actions">
          <button className="btn primary big" type="button" onClick={go} disabled={busy || !valid || looking || otherBad}>
            Empezar
          </button>
        </div>
      )}
    </>
  );
}
