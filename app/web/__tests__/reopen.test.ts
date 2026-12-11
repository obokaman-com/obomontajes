import { describe, expect, test } from "vitest";
import { type ReopenPlan, boardMode, reopenBanner, reopenOffered, reopenSheet } from "../steps.ts";
import { rail } from "../store.ts";

// tm's plan for the montaje of the mockup: at the Storyboard, with the script approved, musts and a song
const atBoard: ReopenPlan = {
  material: [
    { step: "must", keep: true, facts: { musts: 3 } },
    { step: "music", keep: true, facts: { title: "Viva la Vida" } },
    { step: "guion", keep: false, facts: { parts: 5 } },
    { step: "board", keep: false, facts: { shots: 55 } },
  ],
  must: [
    { step: "guion", keep: false, facts: { parts: 5 } },
    { step: "board", keep: false, facts: { shots: 55 } },
  ],
  music: [
    { step: "guion", keep: false, facts: { parts: 5 } },
    { step: "board", keep: false, facts: { shots: 55 } },
  ],
  guion: [{ step: "board", keep: false, facts: { shots: 55 } }],
};

describe("«Volver a abrir» is offered", () => {
  test("on the steps tm says the user passed, never while a render runs", () => {
    const s = { reopen: atBoard };
    expect(reopenOffered(s, "material", false)).toBe(true);
    expect(reopenOffered(s, "guion", false)).toBe(true);
    expect(reopenOffered(s, "listen", false)).toBe(false); // not in tm's plan (say, nothing reached)
    expect(reopenOffered(s, "board", false)).toBe(false); // the step it is on: not approved yet
    expect(reopenOffered(s, "material", true)).toBe(false); // a render is running
  });
  test("never on Nuevo montaje or Final, never with a step already open, never on a montaje from before", () => {
    expect(reopenOffered({ reopen: { ...atBoard, final: [] } as ReopenPlan }, "final", false)).toBe(false);
    expect(reopenOffered({ reopen: { ...atBoard, nuevo: [] } as ReopenPlan }, "nuevo", false)).toBe(false);
    expect(reopenOffered({ reopen: {}, reopened: "material" }, "material", false)).toBe(false);
    expect(reopenOffered({}, "material", false)).toBe(false);
    expect(reopenOffered(null, "material", false)).toBe(false);
  });
});

describe("the sheet", () => {
  test("Material, as in the mockup: what is kept and what is left to review, from the project", () => {
    const sheet = reopenSheet({ reopen: atBoard }, "material");
    expect(sheet.title).toBe("¿Volver a abrir Material?");
    expect(sheet.line).toBe(
      "Podrás añadir y quitar fotos y vídeos. Nada de lo que ya está hecho se borra: lo que va detrás queda a revisar, y Claude lo repasa cuando termines.",
    );
    expect(sheet.confirm).toBe("Volver a abrir Material");
    expect(sheet.rows).toEqual([
      { step: "must", label: "Imprescindibles", tag: "keep", text: "Los 3 se quedan. Si quitas uno de la selección, Claude te lo pregunta." },
      { step: "music", label: "Música", tag: "keep", text: "«Viva la Vida»: la misma canción y el mismo tramo." },
      { step: "guion", label: "Guion", tag: "review", text: "Claude lo revisa con la selección nueva y te enseña lo que cambie." },
      {
        step: "board",
        label: "Storyboard",
        tag: "review",
        text: "Los 55 planos se quedan. Los que usen algo que quites de la selección salen del montaje, y Claude te propone qué poner en su sitio.",
      },
    ]);
  });
  test("Música and Estilo: the rows follow the step reopened", () => {
    const music = reopenSheet({ reopen: atBoard }, "music");
    expect(music.rows.map((r) => [r.label, r.tag, r.text])).toEqual([
      ["Guion", "review", "Claude lo revisa con la canción que elijas y te enseña lo que cambie."],
      ["Storyboard", "review", "Los 55 planos se quedan. Se ajustan a la canción que elijas y Claude te los enseña otra vez."],
    ]);
    const atDraft: ReopenPlan = { style: [{ step: "draft", keep: false, facts: { version: 2 } }] };
    const style = reopenSheet({ reopen: atDraft }, "style");
    expect(style.line).toBe(
      "Podrás elegir otro estilo. Nada de lo que ya está hecho se borra: lo que va detrás queda a revisar, y Claude lo repasa cuando termines.",
    );
    expect(style.rows).toEqual([{ step: "draft", label: "Borrador", tag: "review", text: "La v2 se queda; Claude hace otra versión con el estilo nuevo." }]);
  });
  test("with nothing after it, just the line", () => {
    const sheet = reopenSheet({ reopen: { draft: [] } }, "draft");
    expect(sheet.rows).toEqual([]);
    expect(sheet.line).toBe("Podrás comentar el borrador y pedir cambios. Nada de lo que ya está hecho se borra.");
  });
  test("one must, one shot, a song with no title, and what is heard", () => {
    const plan: ReopenPlan = {
      material: [
        { step: "must", keep: true, facts: { musts: 1 } },
        { step: "listen", keep: true, facts: { videos: 3, sounds: 2 } },
        { step: "music", keep: true, facts: { title: null } },
        { step: "board", keep: false, facts: { shots: 1 } },
      ],
    };
    expect(reopenSheet({ reopen: plan }, "material").rows.map((r) => r.text)).toEqual([
      "El imprescindible se queda. Si lo quitas de la selección, Claude te lo pregunta.",
      "Se queda como lo dejaste: 2 vídeos se oyen.",
      "La misma canción y el mismo tramo.",
      "El plano se queda. Si quitas de la selección lo que usa, sale del montaje, y Claude te propone qué poner en su sitio.",
    ]);
  });
});

describe("while a step is open", () => {
  test("the banner says what is open and what waits", () => {
    expect(reopenBanner({ reopened: "material", review: ["guion", "board"] })).toEqual({
      lead: "Material, abierto de nuevo.",
      rest: "Cambia lo que quieras; el guion y el storyboard esperan a que termines.",
    });
    expect(reopenBanner({ reopened: "style", review: ["draft"] })?.rest).toBe("Cambia lo que quieras; el borrador espera a que termines.");
    expect(reopenBanner({ reopened: "draft", review: [] })?.rest).toBe("Cambia lo que quieras y pulsa «Listo» cuando termines.");
    expect(reopenBanner({ reopened: null, review: ["guion"] })).toBeNull();
  });
  test("the rail: the reopened step is the current one, the ones passed keep their tick, the ones to review are marked", () => {
    const r = rail("material", { reached: "guion", review: ["guion", "board"] });
    expect(r.map((x) => [x.label, x.done, x.now, !!x.review])).toEqual([
      ["Nuevo montaje", true, false, false],
      ["Material", false, true, false],
      ["Imprescindibles", true, false, false],
      ["Qué escuchar", true, false, false],
      ["Música", true, false, false],
      ["Guion", false, false, true],
      ["Storyboard", false, false, true],
      ["Estilo", false, false, false],
      ["Borrador", false, false, false],
      ["Final", false, false, false],
    ]);
  });
  test("after «Listo»: Guion is the current step and still marked until the user approves it", () => {
    const r = rail("guion", { reached: "guion", review: ["guion", "board"] });
    expect(r.find((x) => x.label === "Guion")).toEqual({ label: "Guion", done: false, now: true, review: true });
    expect(r.find((x) => x.label === "Storyboard")).toEqual({ label: "Storyboard", done: false, now: false, review: true });
    expect(r.find((x) => x.label === "Música")).toEqual({ label: "Música", done: true, now: false });
  });
});

test("a reopened storyboard is the user's to change at once, without waiting for Claude's review", () => {
  const summary = { step: "board", flow: 2, approved: { guion: "2026-12-08T10:00:00Z" }, reopened: "board" };
  expect(boardMode({ summary, feed: [], claudeLive: true })).toBe("open");
  expect(boardMode({ summary: { ...summary, reopened: null }, feed: [], claudeLive: true })).toBe("reviewing");
});
