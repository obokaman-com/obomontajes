import { expect, test } from "vitest";
import { type Listo, listoLines, listoSaid, reopenSaid } from "../reopen.ts";

test("reopening says, in one plain sentence, what is left to review", () => {
  expect(reopenSaid("material", ["guion", "board"])).toBe(
    "Albert ha vuelto a abrir Material; el guion y el storyboard quedan a revisar cuando termine.",
  );
  expect(reopenSaid("style", ["draft"])).toBe("Albert ha vuelto a abrir Estilo; el borrador queda a revisar cuando termine.");
  expect(reopenSaid("draft", [])).toBe("Albert ha vuelto a abrir Borrador; nada queda a revisar. Lo que pida mientras, como siempre.");
  expect(reopenSaid("music", ["guion", "board", "style", "draft"])).toBe(
    "Albert ha vuelto a abrir Música; el guion, el storyboard, el estilo y el borrador quedan a revisar cuando termine.",
  );
});

const material = (changes: Listo["changes"], review = ["guion", "board"]): Listo => ({ step: "material", review, changes });

test("«Listo» on Material: what came in, every shot that left or changed, the ones that stay and the musts", () => {
  const l = material({
    added: [{ uuid: "a", kind: "photo", what: "la tarta de cumpleaños" }],
    removed: [
      { uuid: "b", kind: "video", what: "la ola", shots: [2, 23] },
      { uuid: "c", kind: "photo", what: "la cumbre", shots: [4] },
      { uuid: "e", kind: "photo", what: "el faro", shots: [9] },
      { uuid: "d", kind: "photo", what: "un pasillo", shots: [] },
    ],
    out: [
      { n: 2, what: "la ola" },
      { n: 23, what: "la ola" },
    ],
    single: [{ n: 9, gone: "el faro", left: "la playa" }],
    stayed: [{ n: 4, what: "la cumbre", why: "El plano 4 no puede faltar (★): no se puede quitar." }],
    musts: ["la cumbre"],
  });
  expect(listoLines(l)).toEqual([
    "+1 foto: «la tarta de cumpleaños»",
    "sale del montaje el plano 2: «la ola»",
    "el plano 4 se queda aunque usa material quitado de la selección («la cumbre»): El plano 4 no puede faltar (★): no se puede quitar.",
    "el plano 9 se queda con una foto, «la playa»: sale «el faro»",
    "sale del montaje el plano 23: «la ola»",
    "−1 foto: «un pasillo»",
    "el imprescindible «la cumbre» ya no está en la selección",
  ]);
  const said = listoSaid(l);
  expect(said.startsWith("Albert ha terminado con Material («Listo»). Cambios: +1 foto: «la tarta de cumpleaños»; ")).toBe(true);
  expect(said).toContain("Propón qué poner en el sitio de esos planos (los números son los de antes de quitarlos).");
  expect(said).toContain("Pregúntale qué hacer con los imprescindibles que ya no están en la selección.");
  expect(said).not.toContain("Fuera");
  expect(said.endsWith("Repasa en orden el guion y el storyboard y preséntaselo otra vez, cada uno con su `ready`, como la primera vez.")).toBe(true);
});

test("many removals: every shot is named; only the plain additions and removals are cut to eight and «y N más»", () => {
  const added = Array.from({ length: 11 }, (_, i) => ({ uuid: `u${i}`, kind: "photo", what: `foto ${i}` }));
  const out = Array.from({ length: 12 }, (_, i) => ({ n: i + 1, what: `plano ${i + 1}` }));
  const removed = [
    ...out.map((o) => ({ uuid: `s${o.n}`, kind: "photo", what: o.what, shots: [o.n] })),
    ...Array.from({ length: 10 }, (_, i) => ({ uuid: `x${i}`, kind: "photo", what: `suelta ${i}`, shots: [] })),
  ];
  const lines = listoLines(material({ added, removed, out }));
  expect(lines.filter((x) => x.startsWith("sale del montaje"))).toHaveLength(12);
  expect(lines.filter((x) => x.startsWith("+1"))).toHaveLength(8);
  expect(lines.filter((x) => x.startsWith("−1"))).toHaveLength(8);
  expect(lines.filter((x) => x.startsWith("y "))).toEqual(["y 3 más", "y 2 más"]);
});

test("the steps to review: Claude presents the guion, the storyboard and a new draft; the style is the user's", () => {
  expect(listoSaid({ step: "music", review: ["guion", "board", "style", "draft"], changes: {} })).toBe(
    "Albert ha terminado con Música («Listo»). No ha cambiado nada. Repasa en orden el guion y el storyboard y preséntaselo otra vez, cada uno con su `ready`, como la primera vez. El estilo lo vuelve a aprobar Albert en su pantalla; el borrador viene después, como siempre.",
  );
  expect(listoSaid({ step: "style", review: ["draft"], changes: { style: { from: "Ritmo", to: "Cálido" } } })).toBe(
    "Albert ha terminado con Estilo («Listo»). Cambios: estilo nuevo: «Cálido» (antes «Ritmo»). Haz un borrador nuevo como siempre (renderízalo, revísalo y avísale con `ready` en el paso `draft`).",
  );
});

test("«Listo» on Imprescindibles with a new one: Claude looks for it", () => {
  expect(listoSaid({ step: "must", review: [], changes: { added: ["la tarta"], removed: [] } })).toBe(
    "Albert ha terminado con Imprescindibles («Listo»). Cambios: imprescindible nuevo: «la tarta». Busca en el material los imprescindibles nuevos que no hayas encontrado y guarda la lista entera con `tm must … --searched`, como siempre.",
  );
});

test("«Listo» on the other steps: musts, sounds, the song, the style and the draft", () => {
  expect(listoLines({ step: "must", review: [], changes: { added: ["la tarta"], removed: ["la cumbre"] } })).toEqual([
    "imprescindible nuevo: «la tarta»",
    "quitado el imprescindible «la cumbre»",
  ]);
  expect(listoLines({ step: "listen", review: [], changes: { sounds: [{ what: "Laura canta", on: true }] } })).toEqual(["ahora se oye «Laura canta»"]);
  expect(listoLines({ step: "music", review: [], changes: { song: { from: "Sol", to: "Luna" } } })).toEqual(["canción nueva: «Luna» (antes «Sol»)"]);
  expect(listoLines({ step: "music", review: [], changes: { window: { from: [0, 30], to: [10, 40] } } })).toEqual([
    "otro tramo de la canción: 0:10–0:40 (antes 0:00–0:30)",
  ]);
  expect(listoLines({ step: "board", review: [], changes: { edited: true, shots: { from: 55, to: 54 } } })).toEqual(["ahora hay 54 planos (antes 55)"]);
  expect(listoLines({ step: "style", review: [], changes: { style: { from: "Ritmo", to: "Cálido" } } })).toEqual(["estilo nuevo: «Cálido» (antes «Ritmo»)"]);
  expect(listoSaid({ step: "style", review: [], changes: {} })).toBe("Albert ha terminado con Estilo («Listo»). No ha cambiado nada.");
  expect(listoSaid({ step: "draft", review: [], changes: {} })).toBe(
    "Albert ha terminado con Borrador («Listo»). No ha cambiado nada. La app renderiza el final; no lo lances tú.",
  );
});
