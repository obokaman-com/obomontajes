import { describe, expect, test } from "vitest";
import { agents, bytesText, cardMenu, cards, collectionCards, deleteText, groupOf, metaText, removalOf, rowMenu } from "../home.ts";
import type { Row } from "../store.ts";

const row = (slug: string, over: Record<string, unknown> = {}): Row =>
  ({ slug, kind: "trailer", target_seconds: 60, step: "guion", photos: 0, videos: 0, music: null, shots: 0, duration: null,
    renders: [], cover: null, covers: [], pending: 0, started: "2026-12-08T08:00:00", ...over }) as unknown as Row;

const meta = (id: string, slugs: string[], over: Record<string, unknown> = {}) =>
  ({ id, title: id.toUpperCase(), legacy: false, folder: `/h/${id}`, cover: `/${id}.jpg`, bytes: 1e9, slugs, ...over }) as never;

describe("Inicio: one grid, each card says where it is", () => {
  test("what waits for the user or Claude comes first, the rest keeps its order", () => {
    const list = [
      row("a"),
      row("b", { pending: 2 }),
      { slug: "c", draft: true, text: "Disneyland en junio", at: "x", step: "nuevo", pending: 0 } as Row,
      row("d", { step: "done" }),
    ];
    expect(cards(list).map((c) => c.slug)).toEqual(["b", "c", "a", "d"]);
  });

  test("the state in words: never a bare step name that reads as finished", () => {
    const say = (over: Record<string, unknown>) => cards([row("x", over)])[0].state;
    expect(say({ step: "final" })).toEqual({ text: "Paso 10 de 10: Final", tone: "" });
    expect(say({ step: "board" })).toEqual({ text: "Paso 7 de 10: Storyboard", tone: "" });
    expect(say({ step: "done" })).toEqual({ text: "Terminado", tone: "ok" });
    expect(say({ step: "material", started: undefined })).toEqual({ text: "Sin empezar", tone: "" });
    expect(say({ pending: 1 })).toEqual({ text: "Claude te ha dejado una pregunta", tone: "wait" });
    expect(say({ pending: 3 })).toEqual({ text: "Claude te ha dejado 3 preguntas", tone: "wait" });
    expect(say({ notice: "Claude se paró antes de traer el material" })).toEqual({ text: "Claude se paró antes de traer el material", tone: "wait" });
    const draft = cards([{ slug: "n", draft: true, text: "Disneyland", at: "x", step: "nuevo", pending: 0 } as Row])[0];
    expect(draft).toMatchObject({ name: "Disneyland", state: { text: "Claude está buscando el material…", tone: "busy" } });
  });

  test("montajes of the same trip get different pictures when they have them", () => {
    const list = [
      row("a", { cover: "/1.jpg", covers: ["/1.jpg", "/2.jpg"] }),
      row("b", { cover: "/1.jpg", covers: ["/1.jpg", "/2.jpg", "/3.jpg"] }),
      row("c", { cover: "/1.jpg", covers: ["/1.jpg"] }),
      row("d", { cover: "/4.jpg" }),
    ];
    expect(cards(list).map((c) => c.cover)).toEqual(["/1.jpg", "/2.jpg", "/1.jpg", "/4.jpg"]);
  });
});

describe("Inicio: a render going on", () => {
  const run = (quality: "draft" | "final", state = "running") =>
    ({ [quality]: { state, phase: "rendering", frame: 1, frames: 10, error: null, n: 1 } }) as never;

  test("the card says which render, busy; the draft before the final", () => {
    const say = (renders: Record<string, never>, over = {}) => cards([row("x", over)], renders)[0].state;
    expect(say({ x: run("draft") })).toEqual({ text: "Renderizando el borrador", tone: "busy" });
    expect(say({ x: run("final") })).toEqual({ text: "Renderizando el final", tone: "busy" });
    expect(say({ x: run("final", "done") })).toEqual({ text: "Paso 6 de 10: Guion", tone: "" });
  });

  test("what waits for the user wins, and a busy card goes first", () => {
    expect(cards([row("x", { pending: 1 })], { x: run("draft") })[0].state.tone).toBe("wait");
    expect(cards([row("a"), row("b")], { b: run("draft") }).map((c) => c.slug)).toEqual(["b", "a"]);
  });
});

describe("Inicio by collection", () => {

  test("a collection card holds its montajes; one with a single montaje is named after it, like today's card", () => {
    const rows = [row("a1", { title: "Marruecos tráiler", bytes: 3e8 }), row("a2", { step: "done", bytes: 2e8 }), row("b1", { step: "done" })];
    const [a, b] = collectionCards([meta("a", ["a1", "a2"]), meta("b", ["b1"], { legacy: true, bytes: 7.5e9 })], rows);
    expect(a).toMatchObject({ id: "a", title: "A", single: false, bytes: 1e9, own: false });
    expect(a.montajes.map((m) => [m.slug, m.name, m.bytes])).toEqual([["a1", "Marruecos tráiler", 3e8], ["a2", "A2", 2e8]]);
    expect(b).toMatchObject({ id: "b", title: "B1", single: true, legacy: true, bytes: 7.5e9 });
  });

  test("a collection with something waiting comes first; inside it too", () => {
    const rows = [row("a1"), row("b1", { step: "done" }), row("b2", { pending: 1 })];
    const list = collectionCards([meta("a", ["a1"]), meta("b", ["b1", "b2"])], rows);
    expect(list.map((c) => c.id)).toEqual(["b", "a"]);
    expect(list[0].montajes.map((m) => m.slug)).toEqual(["b2", "b1"]);
  });

  test("a montaje in no collection yet (a new one, or one the list hasn't caught) gets a card of its own", () => {
    const draft = { slug: "n", draft: true, text: "Disneyland", at: "x", step: "nuevo", pending: 0 } as Row;
    const list = collectionCards([meta("a", ["a1", "gone"])], [draft, row("a1"), row("nuevo")]);
    expect(list.map((c) => [c.id, c.own, c.montajes.map((m) => m.slug)])).toEqual([
      ["n", true, ["n"]],
      ["a", false, ["a1"]],
      ["nuevo", true, ["nuevo"]],
    ]);
    // a collection whose montajes have all gone is not shown
    expect(collectionCards([meta("a", ["gone"])], [])).toEqual([]);
  });

  test("a new montaje of a collection says Claude is preparing it, not looking for the material", () => {
    const other = { slug: "o", draft: true, text: "Solo los niños", at: "x", step: "nuevo", pending: 0, in: "a" } as Row;
    expect(collectionCards([meta("a", ["o", "a1"])], [other, row("a1")])[0].montajes[0].state).toEqual({ text: "Claude está preparando el montaje…", tone: "busy" });
  });

  test("a finished montaje without its repaso asks for it before deleting", () => {
    const [c] = collectionCards([meta("a", ["a1", "a2", "a3"])], [row("a1", { step: "done" }), row("a2", { step: "done", repaso: "x" }), row("a3")]);
    expect(c.montajes.map((m) => m.repaso)).toEqual([true, false, false]);
  });

  test("the only real montaje's delete is the collection's: its full size, and the new montaje in progress goes too", () => {
    const other = (slug: string) => ({ slug, draft: true, text: "Solo los niños", at: "x", step: "nuevo", pending: 0, in: "a" }) as Row;
    const [c] = collectionCards([meta("a", ["o", "a1"])], [other("o"), row("a1", { step: "done", bytes: 4.4e7 })]);
    const real = c.montajes.find((m) => m.slug === "a1")!;
    expect(removalOf(c, real)).toEqual({ name: "A", bytes: 1e9, collection: true, repaso: true, also: "También se va el montaje nuevo que Claude está preparando." });
    expect(removalOf(c)).toMatchObject({ name: "A", bytes: 1e9, collection: true, also: "También se va el montaje nuevo que Claude está preparando." });
    // two pending, or a sibling that is real: a montaje's own delete is only its own
    const [two] = collectionCards([meta("a", ["o", "p", "a1"])], [other("o"), other("p"), row("a1")]);
    expect(removalOf(two, two.montajes.find((m) => m.slug === "a1"))?.also).toBe("También se van los 2 montajes nuevos que Claude está preparando.");
    const [sib] = collectionCards([meta("a", ["o", "a1", "a2"])], [other("o"), row("a1", { bytes: 3e8 }), row("a2")]);
    expect(removalOf(sib, sib.montajes.find((m) => m.slug === "a1"))).toEqual({ name: "A1", bytes: 3e8, collection: false, repaso: false, also: null });
  });

  test("sizes as the Finder writes them, and what a delete takes", () => {
    expect([9_200_000_000, 7_551_000_000, 10_000_000_000, 240_400_000, 12_000, 0].map(bytesText)).toEqual(["9,2 GB", "7,6 GB", "10 GB", "240 MB", "12 KB", "0 KB"]);
    expect(deleteText("Marruecos", 9_750_000_000)).toBe("Se borra todo lo de Marruecos: 9,8 GB. Lo que guardaste en Fotos se queda.");
  });
});

describe("Inicio: Claude's sessions", () => {
  const s = (slug: string, over: Record<string, unknown> = {}) =>
    ({ slug, state: "ready", busy: false, pending: 0, ready: null, status: null, project: true, ...over }) as never;

  test("each in words: working with its last status, waiting for the user, idle, asleep; waiting first", () => {
    const list = agents(
      [
        s("sleep", { state: "off" }),
        s("idle"),
        s("work", { busy: true, status: "Describiendo los vídeos" }),
        s("ask", { pending: 1 }),
        s("dead", { state: "dead", pending: 2 }),
      ],
      [row("work", { title: "Marruecos" })],
    );
    expect(list.map((a) => [a.slug, a.mood, a.waits, a.text, a.canSleep])).toEqual([
      ["ask", "idle", true, "Te espera", true], // idle while it waits: it can sleep, its question stays
      ["dead", "sleep", true, "Te espera", false],
      ["work", "work", false, "Trabajando: Describiendo los vídeos", false],
      ["idle", "idle", false, "En reposo", true],
      ["sleep", "sleep", false, "Dormida: se despierta al abrir el montaje", false],
    ]);
    expect(list[2].name).toBe("Marruecos");
  });

  test("a ready waits for the user until what its screen saves is there, as on the montaje", () => {
    const ready = { id: "f1", step: "guion" };
    expect(agents([s("x", { ready })], [row("x")])[0].waits).toBe(true);
    expect(agents([s("x", { ready })], [row("x", { flow: 2, approved: { guion: "t" } })])[0].waits).toBe(false);
    expect(agents([s("x", { busy: true, status: null })], [])[0].text).toBe("Trabajando");
    expect(agents([s("x", { state: "starting" })], [])[0]).toMatchObject({ mood: "work", text: "Arrancando", canSleep: false });
    // a draft still looking for its material is never put to sleep
    expect(agents([s("x", { project: false })], [])[0].canSleep).toBe(false);
  });

  test("more than four: four and «+N»", () => {
    const list = ["a", "b", "c", "d", "e", "f"].map((x) => s(x));
    expect(groupOf(agents(list, [])).shown.map((a) => a.slug)).toEqual(["a", "b", "c", "d"]);
    expect(groupOf(agents(list, [])).more).toBe(2);
    expect(groupOf(agents(list.slice(0, 4), [])).more).toBe(0);
  });

});

describe("Inicio: acting on a card", () => {
  describe("one way to act on a card: its «…», delete last and on its own", () => {
    const ids = (items: { id: string }[]) => items.map((i) => i.id);
    const draft = (slug: string, over: Record<string, unknown> = {}) => ({ slug, draft: true, text: "Solo los niños", at: "x", step: "nuevo", pending: 0, in: "a", ...over }) as Row;

    test("a card with one montaje: rename, another montaje, export, the folder, then delete", () => {
      const [c] = collectionCards([meta("a", ["a1"])], [row("a1", { step: "done" })]);
      expect(cardMenu(c).map((i) => [i.id, i.label, !!i.danger])).toEqual([
        ["rename", "Renombrar", false],
        ["other", "Nuevo montaje con este material…", false],
        ["export", "Exportar para otro Mac", false],
        ["finder", "Mostrar en el Finder", false],
        ["delete", "Borrar…", true],
      ]);
      // an old project (no collection of its own) can't have another montaje
      const [old] = collectionCards([meta("b", ["b1"], { legacy: true })], [row("b1")]);
      expect(ids(cardMenu(old))).toEqual(["rename", "export", "finder", "delete"]);
    });

    test("a card with several: the collection's own actions; each montaje has its own «…»", () => {
      const [c] = collectionCards([meta("a", ["a1", "a2", "o"])], [row("a1"), row("a2"), draft("o")]);
      expect(cardMenu(c).map((i) => [i.id, i.label])).toEqual([
        ["other", "Nuevo montaje con este material…"],
        ["finder", "Mostrar en el Finder"],
        ["delete", "Borrar los 3 montajes…"],
      ]);
      expect(rowMenu(c.montajes.find((m) => m.slug === "a1")!).map((i) => [i.id, i.label, !!i.danger])).toEqual([
        ["rename", "Renombrar", false],
        ["export", "Exportar para otro Mac", false],
        ["delete", "Borrar…", true],
      ]);
      // a montaje Claude is still making has nothing to act on yet
      expect(rowMenu(c.montajes.find((m) => m.slug === "o")!)).toEqual([]);
    });

    test("a montaje that can't be read: only what still works, the folder and delete", () => {
      const broken = { slug: "a1", error: "project.json no es JSON válido" } as Row;
      const [one] = collectionCards([meta("a", ["a1"])], [broken]);
      expect(ids(cardMenu(one))).toEqual(["other", "finder", "delete"]);
      const [two] = collectionCards([meta("a", ["a1", "a2"])], [broken, row("a2")]);
      expect(ids(rowMenu(two.montajes.find((m) => m.slug === "a1")!))).toEqual(["delete"]);
    });

    test("a new montaje Claude is still looking for, or one no collection lists yet: no «…»", () => {
      const list = collectionCards([], [draft("n", { in: undefined }), row("stray")]);
      expect(list.map(cardMenu)).toEqual([[], []]);
    });
  });

  test("under each title, in one line: what it is and what it takes", () => {
    const [one, many] = collectionCards(
      [meta("a", ["a1"], { bytes: 6e9 }), meta("b", ["b1", "b2"], { bytes: 1.39e10 })],
      [row("a1", { kind: "summary", target_seconds: 180 }), row("b1", { bytes: 2.85e8, target_seconds: 30 }), row("b2")],
    );
    expect(metaText(one)).toBe("Resumen de 3 min · 6 GB");
    expect(metaText(many)).toBe("2 montajes · 13,9 GB");
    expect(metaText(many, many.montajes[0])).toBe("Tráiler de 30 s · 285 MB");
    // a new one has neither kind nor size yet
    const [n] = collectionCards([], [{ slug: "n", draft: true, text: "Disneyland", at: "x", step: "nuevo", pending: 0 } as Row]);
    expect(metaText(n, n.montajes[0])).toBe("");
  });
});

