import {
  type Dispatch,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import * as api from "./api.ts";
import { bytesText } from "./home.ts";
import { Lightbox } from "./Lightbox.tsx";
import { BeforeSteps, ReopenButton } from "./Reopen.tsx";
import { clip, pantryLook } from "./lightbox.ts";
import { Overlap } from "./Overlap.tsx";
import {
  type PantryDay,
  type PantryItem,
  type PantryView,
  dayTitle,
  gaugeAt,
  merge,
  orderFor,
  restore,
  seenAll,
  shorter,
  star,
  taskRows,
  verdictText,
} from "./pantry.ts";
import { type Filter, between, daySlice, filterCounts, follow, gridCols, keepShown, paintable, restoreMany, setMany, startDrag } from "./pick.ts";
import { type Action, type FeedItem, type PantryNews, type Summary, isStepClosed, kindLabel } from "./store.ts";

/**
 * Thumbnails per day on a read: a trip of 2.000 photos must not ask for them all at once. Enough for the widest row (the
 * page is at most 1120 px: 11 columns of 72 px) and a phone's two rows of four; each day shows what fills its rows.
 */
const LIMIT = 24;

/** The mockup's switch: the two kinds, with their usual length. */
const KINDS = [
  { kind: "trailer", seconds: 60 },
  { kind: "summary", seconds: 180 },
] as const;

/** Material: Claude's tasks, and once he has proposed it, the pantry the user corrects with a tap. */
export function Material({
  slug,
  summary,
  feed,
  busy,
  news,
  fillAsked,
  freed,
  dispatch,
}: {
  slug: string;
  summary: Summary;
  feed: FeedItem[];
  /** Claude is working: the unfinished tasks spin. */
  busy: boolean;
  /** The light `pantry` event (any tab's taps, or ok). */
  news?: PantryNews;
  /** How many were in when the user asked Claude to complete it (saved: a reload keeps the button waiting). */
  fillAsked?: number;
  /** What `tm free` removed once the user approved the material (bytes). */
  freed?: number;
  dispatch: Dispatch<Action>;
}) {
  const m = summary.material;
  // Claude's own words on what he saw: the text of his latest proposal
  const said = feed.findLast((f) => f.kind === "ready" && f.step === "material" && !isStepClosed(f));
  const proposed = !!said || !!m?.pantry || !!m?.ok;
  return (
    <div className="page material">
      <header>
        <p className="kicker">Material</p>
        <h1 className="title">{proposed ? "Lo que he visto y lo que usaría" : "Mirándolo todo"}</h1>
      </header>
      <Overlap slug={slug} />
      {m && <Tasks material={m} busy={busy} />}
      {proposed ? (
        <Pantry slug={slug} summary={summary} seen={said?.text} news={news} fillAsked={fillAsked} freed={freed} dispatch={dispatch} />
      ) : (
        <div className="foot-actions">
          <button className="btn primary big" type="button" disabled>
            Usar esta selección
          </button>
          <span className="hint">Puedes seguir cuando termine; te aviso.</span>
        </div>
      )}
    </div>
  );
}

function Tasks({ material, busy }: { material: NonNullable<Summary["material"]>; busy: boolean }) {
  const all = seenAll(material);
  if (all) {
    return (
      <ul className="tasks" aria-label="Tareas de Claude">
        <li className="task ok all">
          <span className="ic" aria-hidden="true" />
          <span>{all}</span>
        </li>
      </ul>
    );
  }
  return (
    <ul className="tasks" aria-label="Tareas de Claude">
      {taskRows(material).map((t) => {
        const ok = t.done >= t.total;
        return (
          <li key={t.label} className={`task${ok ? " ok" : ""}${!ok && busy ? " spin" : ""}`}>
            <span className="ic" aria-hidden="true" />
            <span>{t.label}</span>
            <span className="bar" aria-hidden="true">
              <i style={{ width: `${t.total ? Math.min(100, (t.done / t.total) * 100) : 100}%` }} />
            </span>
            <span className="muted num of">
              {t.done} de {t.total}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function Pantry({
  slug,
  summary,
  seen,
  news,
  fillAsked,
  freed,
  dispatch,
}: {
  slug: string;
  summary: Summary;
  /** What Claude said he saw, with his proposal. */
  seen?: string;
  news?: PantryNews;
  fillAsked?: number;
  freed?: number;
  dispatch: Dispatch<Action>;
}) {
  const [view, setView] = useState<PantryView | null>(null);
  const now = useRef<PantryView | null>(null);
  const show = useCallback((v: PantryView) => {
    now.current = v;
    setView(v);
  }, []);
  const whole = useRef(new Set<string>());
  // changes (and «Usar esta selección») go to the server one after another, the last one wins; only the last answer is drawn
  const inflight = useRef(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  // a read started before a change answers with the pantry before it: each read and each change moves this on
  const gen = useRef(0);
  // read again once the queue drains (a refusal, or the filter changed while changes were going out)
  const stale = useRef(false);
  const [refused, setRefused] = useState("");
  const [error, setError] = useState("");
  const [working, setWorking] = useState<"" | "kind" | "shorter" | "ok">("");
  // «Completa con lo mejor del resto» asked with this many in: it waits until Claude changes the count
  const [filling, setFilling] = useState<number | null>(fillAsked ?? null);
  // the thumbnail seen large: same list as the page, its checkbox and its star there too
  const [look, setLook] = useState<string | null>(null);
  // Todas · Seleccionadas · Sin seleccionar: tm filters the whole day (`--only`); a tile changed under it stays until the next read
  const [filter, setFilter] = useState<Filter>("all");
  const only = useRef<Filter>("all");
  // the tiles changed since the filter was chosen: a new read keeps them on screen (`keepShown`)
  const stay = useRef(new Set<string>());
  const keep = (uuids: string[]) => {
    if (only.current !== "all") for (const u of uuids) stay.current.add(u);
  };
  // how many columns each day's grid has now, and how many rows its first tiles fill (glass.css: one, two on a phone)
  const [fits, setFits] = useState<Record<string, { cols: number; rows: number }>>({});
  const onFit = useCallback((day: string, f: { cols: number; rows: number }) => {
    setFits((all) => (all[day]?.cols === f.cols && all[day]?.rows === f.rows ? all : { ...all, [day]: f }));
  }, []);

  /** What this page asks tm for: `LIMIT` a day, and the filter. */
  const asked = (): { limit: number; only?: "in" | "out" } => ({ limit: LIMIT, ...(only.current === "all" ? {} : { only: only.current }) });

  /** The pantry from tm: `LIMIT` a day, and the days the user opened whole. A read overtaken by a change is dropped. */
  const load = useCallback(async () => {
    const g = ++gen.current;
    const o = asked();
    const base = await api.getPantry(slug, o);
    const full = await Promise.all([...whole.current].map((day) => api.getPantry(slug, { day, only: o.only })));
    const days = base.days.map((d) => full.find((f) => f.days[0]?.day === d.day)?.days[0] ?? d);
    if (g === gen.current && inflight.current === 0) show(now.current ? keepShown(now.current, { ...base, days }, stay.current) : { ...base, days });
  }, [slug, show]); // `asked` reads refs only

  // read again when someone else changed it (Claude's proposal or fill, another tab, the kind or length); never over a change
  const m = summary.material;
  const target = summary.target_seconds;
  const kind = summary.kind;
  useEffect(() => {
    const v = now.current;
    if (inflight.current > 0) return;
    const same = v && v.target_s === target && v.kind === kind && (!m || (v.count === m.pantry && v.sure === m.sure && v.ok === m.ok));
    const sameNews = !news || (v && v.count === news.count && v.sure === news.sure && v.ok === news.ok);
    if (same && sameNews) return;
    load().catch((e: Error) => setError(e.message));
  }, [load, target, kind, m?.pantry, m?.sure, m?.ok, news?.n]);

  /** Runs after every change already queued; when the queue drains with a read owed, reads the pantry again. */
  const drained = () => {
    if (inflight.current === 0 && stale.current) {
      stale.current = false;
      load().catch((e: Error) => setError(e.message));
    }
  };
  const enqueue = (fn: () => Promise<void>) => {
    inflight.current++;
    gen.current++;
    queue.current = queue.current.then(async () => {
      try {
        await fn();
      } finally {
        inflight.current--;
        drained();
      }
    });
  };

  const changeFilter = (f: Filter) => {
    only.current = f;
    setFilter(f);
    whole.current.clear();
    stay.current.clear();
    if (inflight.current > 0) stale.current = true;
    else load().catch((e: Error) => setError(e.message));
  };

  /** The star: «sí o sí» also puts it in. */
  const tapStar = (uuid: string) => {
    const before = now.current;
    if (!before) return;
    const order = orderFor(before, uuid, "star");
    show(follow(before, star(before, uuid), only.current));
    keep([uuid]);
    setRefused("");
    enqueue(async () => {
      try {
        const server = await api.changePantry(slug, order, [uuid], asked());
        if (inflight.current === 1 && now.current) show(merge(now.current, server));
      } catch (e) {
        if (now.current) show(follow(now.current, restore(now.current, uuid, before), only.current));
        setRefused((e as Error).message);
        stale.current = true;
      }
    });
  };

  /** Tiles already changed on screen go to tm as one order (out also takes their stars off, as on screen). */
  const send = (changed: string[], inside: boolean, before: PantryView) => {
    keep(changed);
    setRefused("");
    enqueue(async () => {
      try {
        const server = await api.changePantry(slug, inside ? "add" : "remove", changed, asked());
        if (inflight.current === 1 && now.current) show(merge(now.current, server));
      } catch (e) {
        if (now.current) show(follow(now.current, restoreMany(now.current, changed, before), only.current));
        setRefused((e as Error).message);
        stale.current = true;
      }
    });
  };

  // the last checkbox clicked: Shift+click (or Shift+Space) takes every tile shown from it to the new one
  const anchor = useRef<string | null>(null);
  const shownOrder = useRef<string[]>([]);
  /** A checkbox: this tile in or out, and with `extend` every tile shown between the last one and it, the same way. */
  const pick = (uuid: string, extend: boolean) => {
    const v = now.current;
    const it = v && itemOf(v, uuid);
    if (!v || !it) return;
    const inside = it.pantry !== true;
    const changed = paintable(v, extend ? between(shownOrder.current, anchor.current, uuid) : [uuid], inside);
    anchor.current = uuid;
    if (!changed.length) return;
    show(follow(v, setMany(v, changed, inside), only.current));
    send(changed, inside, v);
  };

  // a press on a checkbox that moves paints every tile it passes with the first one's new state, until release (Google
  // Photos). It is followed on the window (`startDrag`): the first checkbox may leave the DOM mid-drag, the release may
  // land on a picture, and it still ends once and sends what it painted
  type Drag = { session: ReturnType<typeof startDrag> | null; before: PantryView | null; scroller: HTMLElement | null; raf: number; started: boolean };
  const drag = useRef<Drag | null>(null);
  // after a drag, the click the browser sends on release is not a click on the checkbox
  const swallow = useRef(false);
  const [painted, setPainted] = useState<ReadonlySet<string>>(new Set());

  const under = (x: number, y: number) => (document.elementFromPoint(x, y)?.closest("[data-pick]") as HTMLElement | null)?.dataset.pick ?? null;
  // near the top or bottom edge of what scrolls, it scrolls on its own and keeps painting under the pointer
  const EDGE = 48;
  const autoScroll = () => {
    const d = drag.current;
    if (!d?.scroller || !d.session) return;
    const r = d.scroller.getBoundingClientRect();
    const y = d.session.last.y;
    const by = y > r.bottom - EDGE ? 12 : y < r.top + EDGE ? -12 : 0;
    d.raf = 0;
    if (!by) return;
    d.scroller.scrollBy(0, by);
    d.session.repaint();
    d.raf = requestAnimationFrame(autoScroll);
  };
  const finish = (d: Drag, changed: string[], inside: boolean, abandon: boolean) => {
    if (d.raf) cancelAnimationFrame(d.raf);
    d.raf = 0;
    setPainted(new Set());
    if (!d.started) return;
    inflight.current--;
    if (abandon) {
      if (now.current && d.before) show(follow(now.current, restoreMany(now.current, changed, d.before), only.current));
      drained();
      return;
    }
    swallow.current = true;
    if (changed.length && d.before) send(changed, inside, d.before);
    else drained();
  };
  const begin = (uuid: string, e: ReactPointerEvent<HTMLButtonElement>) => {
    swallow.current = false;
    if (drag.current || e.shiftKey || (e.pointerType === "mouse" && e.button !== 0)) return;
    const d: Drag = { session: null, before: null, scroller: e.currentTarget.closest<HTMLElement>(".panes"), raf: 0, started: false };
    drag.current = d;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    d.session = startDrag(
      {
        on: window,
        inside: (u) => {
          const it = now.current && itemOf(now.current, u);
          return it ? it.pantry === true : undefined;
        },
        under: (p) => {
          const u = under(p.x, p.y);
          return u && shownOrder.current.includes(u) ? u : null;
        },
        paint: (uuids, inside) => {
          const v = now.current;
          const changed = v ? paintable(v, uuids, inside) : [];
          if (v && changed.length) {
            show(follow(v, setMany(v, changed, inside), only.current));
            setPainted((p) => new Set([...p, ...changed]));
          }
          return changed;
        },
        started: () => {
          d.started = true;
          d.before = now.current;
          // nothing read from tm is drawn until it is sent
          inflight.current++;
          gen.current++;
          anchor.current = uuid;
        },
        moved: () => {
          if (!d.raf) autoScroll();
        },
        gone: () => {
          if (drag.current === d) drag.current = null;
        },
        ended: (changed, inside, abandon) => finish(d, changed, inside, abandon),
      },
      { pointerId: e.pointerId, touch: e.pointerType !== "mouse", x: e.clientX, y: e.clientY },
      uuid,
    );
  };

  const checkbox = {
    onClick: (uuid: string, e: ReactMouseEvent) => {
      if (swallow.current) {
        swallow.current = false;
        return;
      }
      pick(uuid, e.shiftKey);
    },
    // Space toggles it (Shift+Space: the range from the last one); Enter is the tile's, not the checkbox's
    onKeyDown: (uuid: string, e: ReactKeyboardEvent) => {
      if (e.key === " ") {
        e.preventDefault();
        if (!e.repeat) pick(uuid, e.shiftKey);
      } else if (e.key === "Enter") e.preventDefault();
    },
    onKeyUp: (e: ReactKeyboardEvent) => {
      if (e.key === " ") e.preventDefault();
    },
    begin,
  };

  /** «+N»: the whole day (under the filter); focus goes to the tile now in the slot «+N» was in (`at`). */
  const openDay = async (day: string, at: number) => {
    try {
      const v = await api.getPantry(slug, { day, only: asked().only });
      whole.current.add(day);
      const d = v.days[0];
      // a tile changed under the filter stays, as on any read
      if (d && now.current) show(keepShown(now.current, { ...now.current, days: now.current.days.map((x) => (x.day === day ? d : x)) }, stay.current));
      requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-day="${day}"] .t:nth-child(${at + 1}) .tap`)?.focus());
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const change = async (what: "kind" | "shorter", body: { seconds?: number; kind?: "trailer" | "summary" }) => {
    setWorking(what);
    setError("");
    try {
      const r = await api.setLength(slug, body);
      dispatch({ type: "summary", slug, summary: r.summary });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWorking("");
    }
  };

  const useIt = () => {
    setWorking("ok");
    setError("");
    enqueue(async () => {
      try {
        const v = await api.pantryOk(slug, asked());
        if (inflight.current === 1) show(merge(now.current ?? v, v));
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setWorking("");
      }
    });
  };

  const fill = async () => {
    if (!view) return;
    setError("");
    try {
      await api.pantryFill(slug);
      setFilling(view.count);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  if (!view) return error ? <p className="error">{error}</p> : <p className="muted">Cargando la selección…</p>;
  const verdict = verdictText(view);
  const less = shorter(view.target_s);
  const askedFill = filling !== null && filling === view.count;
  // approved, or an older montaje already past Material: the selection is Claude's to change now, on the user's word
  const locked = view.ok || !["nuevo", "material"].includes(summary.step);
  // each day's first tiles fill its rows exactly, «+N» in the last slot (`daySlice`); a day left with nothing hides
  const days = view.days
    .map((d) => ({ day: d, ...daySlice(d, filter, fits[d.day] ?? { cols: 0, rows: 1 }, whole.current.has(d.day)) }))
    .filter((x) => x.items.length > 0 || x.more > 0);
  const tiles = days.flatMap((d) => d.items);
  shownOrder.current = tiles.map((i) => i.uuid);
  const looks = tiles.map(pantryLook);
  const grid = (
    <>
      <FilterBar value={filter} counts={filterCounts(view)} onChange={changeFilter} />
      <div className={`days${painted.size ? " painting" : ""}`}>
        {days.map(({ day, items, more }) => (
          <Day
            key={day.day}
            day={day}
            items={items}
            more={more}
            mine={!locked}
            painted={painted}
            checkbox={locked ? undefined : checkbox}
            onStar={locked ? undefined : tapStar}
            onFit={onFit}
            onLook={setLook}
            onMore={() => openDay(day.day, items.length)}
          />
        ))}
        {!days.length && <p className="muted">{filter === "in" ? "Aún no hay nada en la selección." : "No queda nada fuera de la selección."}</p>}
      </div>
    </>
  );
  if (locked) {
    return (
      <>
        <div className="card selbox">
          <div className="selhead">
            <span className="big num">{view.count}</span>
            <span className="muted num">de {view.total} en la selección</span>
            <span className="kind muted">{kindLabel(view.kind, view.target_s)}</span>
          </div>
          <div className="approvedrow">
            <p className="selmsg sea" role="status">
              <i aria-hidden="true" />
              <span>
                Selección aprobada: <span className="num">{view.count}</span> fotos y vídeos.
              </span>
            </p>
            <ReopenButton step="material" />
          </div>
          {!!freed && freed > 0 && <p className="freed">He liberado {bytesText(freed)} de vídeos que no van a entrar.</p>}
          {error && <p className="error">{error}</p>}
        </div>
        <BeforeSteps>
          <p className="selfoot muted">Si quieres cambiarla, díselo a Claude.</p>
        </BeforeSteps>
        {seen && <p className="seen">«{seen}»</p>}
        {grid}
        <Lightbox items={looks} open={look} onShow={setLook} />
      </>
    );
  }
  return (
    <>
      <div className="card selbox">
        <div className="selhead">
          <span className="big num">{view.count}</span>
          <span className="muted num">de {view.total} en mi selección</span>
          <div className="seg" role="radiogroup" aria-label="Para qué">
            {KINDS.map((k) => {
              const on = view.kind === k.kind;
              return (
                <button
                  key={k.kind}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  className={on ? "on" : undefined}
                  disabled={!!working}
                  onClick={() => !on && change("kind", { kind: k.kind, seconds: k.seconds })}
                >
                  {on ? kindLabel(view.kind, view.target_s) : kindLabel(k.kind, k.seconds)}
                </button>
              );
            })}
          </div>
        </div>
        <div className="gauge" role="img" aria-label={verdict.text}>
          <i className="z1" />
          <i className="z2" />
          <i className="z3" />
          <b style={{ left: `${gaugeAt(view.count, view.fit)}%` }} />
        </div>
        <div className="glabels" aria-hidden="true">
          <span className="z1">Corto</span>
          <span className="z2">Justo</span>
          <span className="z3">De sobra</span>
        </div>
        <p className={`selmsg ${verdict.tone}`} role="status">
          <i aria-hidden="true" />
          <span>{verdict.text}</span>
        </p>
        {view.verdict === "short" && (
          <div className="duo">
            <button className="btn primary" type="button" disabled={!!working || askedFill} onClick={fill}>
              {askedFill ? "Se lo he pedido a Claude" : "Completa con lo mejor del resto"}
            </button>
            <button className="btn" type="button" disabled={!!working} onClick={() => change("shorter", { seconds: less.seconds })}>
              {less.label}
            </button>
          </div>
        )}
        {refused && <p className="error">{refused}</p>}
        {error && <p className="error">{error}</p>}
      </div>
      <p className="selfoot muted">
        Toca una miniatura para verla en grande. La casilla la pone o la quita: con ⇧ marcas todas hasta la anterior, y arrastrando
        desde una casilla, todas por las que pases. La estrella la marca como «sí o sí».
      </p>
      {seen && <p className="seen">«{seen}»</p>}
      {grid}
      <Lightbox
        items={looks}
        open={look}
        onShow={setLook}
        actions={(uuid) => <LookActions item={itemOf(view, uuid)} onPick={() => pick(uuid, false)} onStar={() => tapStar(uuid)} />}
      />
      <div className="foot-actions">
        <button className="btn primary big" type="button" disabled={!!working} onClick={useIt}>
          Usar esta selección
        </button>
      </div>
    </>
  );
}

const itemOf = (view: PantryView, uuid: string) => view.days.flatMap((d) => d.items).find((i) => i.uuid === uuid);

const FILTERS: { f: Filter; label: string }[] = [
  { f: "all", label: "Todas" },
  { f: "in", label: "Seleccionadas" },
  { f: "out", label: "Sin seleccionar" },
];

/** Todas · Seleccionadas · Sin seleccionar, each with its count: native radios (arrows move and choose), drawn as `.seg`. */
function FilterBar({ value, counts, onChange }: { value: Filter; counts: Record<Filter, number>; onChange: (f: Filter) => void }) {
  const name = useId();
  return (
    <div className="seg filter" role="radiogroup" aria-label="Qué miniaturas ver">
      {FILTERS.map(({ f, label }) => (
        <label key={f} className={value === f ? "on" : undefined}>
          <input className="sr" type="radio" name={name} checked={value === f} onChange={() => onChange(f)} />
          {label} <span className="num n">{counts[f]}</span>
        </label>
      ))}
    </div>
  );
}

/** The check of the checkbox (the same on the tiles and in the big view). */
const Tick = () => (
  <span className="ck" aria-hidden="true">
    <svg viewBox="0 0 12 12" width="12" height="12">
      <path d="M2.6 6.3 5 8.6 9.5 3.7" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  </span>
);

/** «Sí o sí»: filled in amber when on, only its outline when off. */
const Star = ({ on }: { on: boolean }) => (
  <svg className="st" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
    <path
      d="M8 1.7 9.9 5.6l4.3.6-3.1 3 .8 4.2L8 11.4l-3.9 2 .8-4.2-3.1-3 4.3-.6Z"
      fill={on ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinejoin="round"
    />
  </svg>
);

/** In the big view, the tile's checkbox and star, with their words, so the user can decide while they look. */
function LookActions({ item, onPick, onStar }: { item?: PantryItem; onPick: () => void; onStar: () => void }) {
  if (!item) return null;
  const inside = item.pantry === true;
  return (
    <>
      <button className={`lb-toggle${inside ? " on" : ""}`} type="button" role="checkbox" aria-checked={inside} onClick={onPick}>
        <Tick />
        Incluida
      </button>
      <button className={`lb-toggle lb-star${item.sure ? " on" : ""}`} type="button" aria-pressed={item.sure} onClick={onStar}>
        <Star on={item.sure} />
        Sí o sí
      </button>
    </>
  );
}

type Checkbox = {
  onClick: (uuid: string, e: ReactMouseEvent) => void;
  onKeyDown: (uuid: string, e: ReactKeyboardEvent) => void;
  onKeyUp: (e: ReactKeyboardEvent) => void;
  begin: (uuid: string, e: ReactPointerEvent<HTMLButtonElement>) => void;
};

/**
 * A day's thumbnails. A click on one shows it large. With `checkbox` (the selection still the user's), each has a checkbox
 * at the top left, the only thing that takes it in or out, and the star at the top right; without it (approved) they only
 * show what is in and what is «sí o sí». The grid's columns are measured (`onFit`) so the first tiles fill its rows.
 */
function Day({
  day,
  items,
  more,
  mine,
  painted,
  checkbox,
  onStar,
  onFit,
  onLook,
  onMore,
}: {
  day: PantryDay;
  /** The tiles shown (the first ones, or all of it once opened). */
  items: PantryItem[];
  /** «+N»: the rest of the day under the filter (0: no tile). */
  more: number;
  mine: boolean;
  painted: ReadonlySet<string>;
  checkbox?: Checkbox;
  onStar?: (uuid: string) => void;
  onFit: (day: string, f: { cols: number; rows: number }) => void;
  onLook: (uuid: string) => void;
  onMore: () => void;
}) {
  const title = dayTitle(day.day);
  const grid = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = grid.current;
    if (!el) return;
    const measure = () => {
      const cs = getComputedStyle(el);
      onFit(day.day, { cols: gridCols(cs.gridTemplateColumns), rows: Number(cs.getPropertyValue("--rows").trim()) || 1 });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [day.day, onFit]);
  return (
    <section className="day" aria-label={title} data-day={day.day}>
      <div className="dhead">
        <h3>{title}</h3>
        <span className="num">
          {day.count} de {day.total} en {mine ? "mi" : "la"} selección
        </span>
      </div>
      <div ref={grid} className={`thumbs${checkbox ? "" : " locked"}`}>
        {items.map((it, k) => {
          const inside = it.pantry === true;
          const what = `${it.kind === "video" ? "Vídeo" : "Foto"} ${k + 1} del ${title.toLowerCase()}`;
          const state = inside ? (it.sure ? "en la selección, sí o sí" : "en la selección") : "fuera de la selección";
          return (
            <div
              key={it.uuid}
              className={`t${inside ? "" : " out"}${it.sure ? " pin" : ""}${painted.has(it.uuid) ? " painted" : ""}`}
              data-pick={it.uuid}
            >
              <button
                className="tap"
                type="button"
                data-look={it.uuid}
                aria-label={checkbox ? `${what}. Ver en grande` : `${what}, ${state}. Ver en grande`}
                onClick={() => onLook(it.uuid)}
              >
                {it.thumb ? <img src={it.thumb} alt="" loading="lazy" draggable={false} /> : <span className="nothumb" />}
                {it.kind === "video" && (
                  <span className="vid num" aria-hidden="true">
                    <svg viewBox="0 0 8 8" width="7" height="7">
                      <path d="M1 0.5 7.5 4 1 7.5Z" fill="currentColor" />
                    </svg>
                    {it.duration ? clip(it.duration) : ""}
                  </span>
                )}
              </button>
              {checkbox && (
                <button
                  className="pick"
                  type="button"
                  role="checkbox"
                  aria-checked={inside}
                  aria-label={what}
                  onClick={(e) => checkbox.onClick(it.uuid, e)}
                  onKeyDown={(e) => checkbox.onKeyDown(it.uuid, e)}
                  onKeyUp={checkbox.onKeyUp}
                  onPointerDown={(e) => checkbox.begin(it.uuid, e)}
                >
                  <Tick />
                </button>
              )}
              {onStar ? (
                <button className="pinb" type="button" aria-pressed={it.sure} aria-label={`${what}, sí o sí`} onClick={() => onStar(it.uuid)}>
                  <Star on={it.sure} />
                </button>
              ) : (
                it.sure && (
                  <span className="pinb" aria-hidden="true">
                    <Star on />
                  </span>
                )
              )}
            </div>
          );
        })}
        {more > 0 && (
          <button className="more num" type="button" onClick={onMore} aria-label={`Ver ${more} más del ${title.toLowerCase()}`}>
            +{more}
          </button>
        )}
      </div>
    </section>
  );
}
