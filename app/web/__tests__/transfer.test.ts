import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import * as api from "../api.ts";
import { CollectionView, Home, ImportNews } from "../Home.tsx";
import {
  type CollectionCard,
  type Imported,
  type MontajeLine,
  NAME_CLOSED,
  type NameEvent,
  type NameState,
  exportSaid,
  importMissing,
  importSaid,
  isMontajeFile,
  nameCheck,
  nameStep,
  shotTime,
} from "../home.ts";
import { EditableName } from "../Name.tsx";

/** The field after these events, and every name it asked to save. */
function run(was: string, events: NameEvent[], from: NameState = NAME_CLOSED) {
  let s = from;
  const saved: string[] = [];
  for (const ev of events) {
    const got = nameStep(s, ev, was);
    s = got.state;
    if (got.save) saved.push(got.save);
  }
  return { s, saved };
}

describe("the montaje's name, edited where it is read", () => {
  const was = "viaje a Marruecos con amigos";

  test("a click opens it with the name; Enter saves it trimmed, and it closes once saved", () => {
    const { s, saved } = run(was, [{ type: "open" }, { type: "type", text: "  Marruecos   con amigos " }, { type: "key", key: "Enter" }]);
    expect(saved).toEqual(["Marruecos con amigos"]);
    expect(s).toMatchObject({ editing: true, busy: true });
    // leaving the field while it saves doesn't save it twice
    expect(run(was, [{ type: "blur" }], s).saved).toEqual([]);
    expect(run(was, [{ type: "saved" }], s).s).toEqual(NAME_CLOSED);
  });

  test("leaving the field saves too; an unchanged name closes without sending anything", () => {
    expect(run(was, [{ type: "open" }, { type: "type", text: "Marruecos" }, { type: "blur" }]).saved).toEqual(["Marruecos"]);
    const same = run(was, [{ type: "open" }, { type: "key", key: "Enter" }]);
    expect(same).toEqual({ s: NAME_CLOSED, saved: [] });
  });

  test("Escape cancels, and the blur that follows saves nothing; composing text doesn't count as Enter", () => {
    const { s, saved } = run(was, [{ type: "open" }, { type: "type", text: "Otro" }, { type: "key", key: "Escape" }, { type: "blur" }]);
    expect(s).toEqual(NAME_CLOSED);
    expect(saved).toEqual([]);
    expect(run(was, [{ type: "open" }, { type: "type", text: "Otro" }, { type: "key", key: "Enter", composing: true }]).saved).toEqual([]);
  });

  test("a refusal stays under the field, open with what the user typed, until they change it or cancels", () => {
    const refused = run(was, [{ type: "open" }, { type: "type", text: "Laia" }, { type: "key", key: "Enter" }, { type: "refused", error: "Ya tienes un montaje con ese nombre" }]);
    expect(refused.s).toEqual({ editing: true, text: "Laia", error: "Ya tienes un montaje con ese nombre", busy: false });
    expect(run(was, [{ type: "type", text: "Laia y Pau" }], refused.s).s.error).toBe("");
    expect(run(was, [{ type: "key", key: "Escape" }], refused.s).s).toEqual(NAME_CLOSED);
  });

  test("empty or longer than 40 characters is refused here, before the server", () => {
    expect(run(was, [{ type: "open" }, { type: "type", text: "   " }, { type: "key", key: "Enter" }])).toMatchObject({
      s: { editing: true, error: "El nombre no puede quedar vacío." },
      saved: [],
    });
    expect(nameCheck("x".repeat(41), was)).toEqual({ error: "El nombre puede tener como mucho 40 caracteres." });
    expect(nameCheck("x".repeat(40), was)).toEqual({ title: "x".repeat(40), same: false });
  });

  test("shown as the name itself, a button that says what a click does", () => {
    const html = renderToStaticMarkup(createElement(EditableName, { name: "Cumple de Laia", onSave: async () => {} }));
    expect(html).toContain('aria-label="Cumple de Laia: cambiar el nombre"');
    expect(html).toContain(">Cumple de Laia</button>");
  });

  test("«Renombrar» on Inicio opens it as a field at once, with the name in it", () => {
    const html = renderToStaticMarkup(createElement(EditableName, { name: "Cumple de Laia", onSave: async () => {}, startOpen: true }));
    expect(html).toMatch(/^<span class="name-field"><input class="field"[^>]* value="Cumple de Laia"/);
  });
});

const line = (slug: string, name: string): MontajeLine => ({
  slug, name, kind: "Tráiler de 60 s", cover: null, state: { text: "Terminado", tone: "ok" }, stopped: false, broken: false, bytes: 1e8, repaso: false, draft: false,
});
const card = (montajes: MontajeLine[]): CollectionCard => ({
  id: "marruecos", title: montajes.length === 1 ? montajes[0].name : "Marruecos", cover: null, bytes: 9e9, legacy: false, single: montajes.length === 1, own: false, montajes,
});

describe("the controls on Inicio", () => {
  test("a card with one montaje: its name opens it, and every action is in one «…»", () => {
    const html = renderToStaticMarkup(createElement(CollectionView, { card: card([line("marruecos", "Marruecos con amigos")]), onChanged: () => {}, onGone: () => {} }));
    expect(html.match(/aria-haspopup="menu"/g)).toHaveLength(1);
    expect(html).toContain('aria-label="Opciones de «Marruecos con amigos»"');
    expect(html).toContain('href="#/m/marruecos"');
    // no button of its own on the card: renaming, exporting and deleting are in the menu
    expect(html).not.toContain("cambiar el nombre");
    expect(html).not.toMatch(/>(Exportar|Borrar|Otro montaje)</);
    expect(html).toContain("Tráiler de 60 s · 9 GB");
  });

  test("a collection with several montajes: the card's «…» and one for each montaje", () => {
    const html = renderToStaticMarkup(
      createElement(CollectionView, { card: card([line("marruecos", "Marruecos con amigos"), line("marruecos-corto", "Marruecos en 1 minuto")]), onChanged: () => {}, onGone: () => {} }),
    );
    expect(html.match(/aria-haspopup="menu"/g)).toHaveLength(3);
    expect(html).toContain("2 montajes · 9 GB");
  });

  test("by the heading, «Importar…» (.montaje files) and «Nuevo montaje…»; the grid is only montajes", () => {
    const view = { list: [], collections: [], sessions: [], renders: {}, ticks: { collections: 0, sessions: 0 }, montajes: {} } as any;
    const html = renderToStaticMarkup(createElement(Home, { view, dispatch: () => {}, onQuit: () => {} }));
    expect(html).toMatch(
      /<div class="home-head"><h1>Tus montajes<\/h1><div class="home-acts"><button[^>]*>Importar…<\/button><input type="file" accept=".montaje"[^>]*\/><button class="btn primary"[^>]*>Nuevo montaje…<\/button>/,
    );
    expect(html).not.toContain("<textarea");
    // none yet: what a montaje is, and the same button
    expect(html).toContain("Aún no hay ningún montaje");
    expect(html.match(/>Nuevo montaje…</g)).toHaveLength(2);
    expect(isMontajeFile("Marruecos con amigos.montaje")).toBe(true);
    expect(isMontajeFile("MARRUECOS.MONTAJE")).toBe(true);
    expect(isMontajeFile("vacaciones.mp4")).toBe(false);
  });

  test("«Exportar» says where the file went", () => {
    expect(exportSaid("Marruecos con amigos.montaje")).toBe("Guardado en Descargas: «Marruecos con amigos.montaje».");
  });
});

describe("calls to the server", () => {
  afterEach(() => vi.unstubAllGlobals());
  const stub = (body: unknown, status = 200) => {
    const fetch = vi.fn(async () => new Response(JSON.stringify(body), { status }));
    vi.stubGlobal("fetch", fetch);
    return fetch;
  };

  test("a rename, an export and an import go to their routes; the import sends the file's bytes as they are", async () => {
    let f = stub({ title: "Marruecos" });
    expect(await api.renameMontaje("viaje", "Marruecos")).toEqual({ title: "Marruecos" });
    expect(f.mock.calls[0]).toMatchObject(["/api/montajes/viaje/title", { method: "POST", body: JSON.stringify({ title: "Marruecos" }) }]);
    f = stub({ path: "/x/M.montaje", name: "M.montaje" });
    await api.exportMontaje("viaje");
    expect(f.mock.calls[0]).toMatchObject(["/api/montajes/viaje/export", { method: "POST" }]);
    f = stub({ slug: "viaje" });
    const file = new Blob([new Uint8Array([80, 75, 3, 4])]);
    await api.importMontaje(file, "Marruecos con amigos.montaje");
    expect(f.mock.calls[0]).toMatchObject(["/api/import?name=Marruecos%20con%20amigos.montaje", { method: "POST", body: file }]);
  });

  test("a refusal comes back with the server's sentence", async () => {
    stub({ error: "Ya tienes un montaje con ese nombre" }, 409);
    await expect(api.renameMontaje("viaje", "Laia")).rejects.toThrow("Ya tienes un montaje con ese nombre");
    stub({ error: "El archivo .montaje está dañado: no se puede abrir." }, 409);
    await expect(api.importMontaje(new Blob([]), "x.montaje")).rejects.toThrow("El archivo .montaje está dañado: no se puede abrir.");
  });
});

const imported = (over: Partial<Imported> = {}): Imported => ({
  slug: "marruecos",
  title: "Marruecos con amigos",
  step: "board",
  total: 96,
  found: 96,
  missing_items: [],
  missing_songs: [],
  ...over,
});

describe("what the import says", () => {
  test("one sentence: how many were found and how many songs are left to download", () => {
    expect(importSaid(imported({ missing_songs: [{ id: "a", title: "Viva la Vida", chosen: true }] }))).toBe(
      "Importado «Marruecos con amigos»: 96 de 96 fotos y vídeos encontrados; falta 1 canción por descargar.",
    );
    expect(importSaid(imported())).toBe("Importado «Marruecos con amigos»: 96 de 96 fotos y vídeos encontrados.");
    const two = [{ id: "a", title: "A", chosen: false }, { id: "b", title: "B", chosen: true }];
    expect(importSaid(imported({ found: 94, missing_songs: two }))).toBe(
      "Importado «Marruecos con amigos»: 94 de 96 fotos y vídeos encontrados; faltan 2 canciones por descargar.",
    );
  });

  test("what is missing, by filename and the date it was taken; then the songs", () => {
    const r = imported({
      found: 95,
      missing_items: [{ uuid: "U", filename: "IMG_8459.JPG", created: "2026-09-18T14:39:29.055033+02:00" }],
      missing_songs: [{ id: "a", title: "Viva la Vida", chosen: true }],
    });
    expect(importMissing(r)).toEqual(["IMG_8459.JPG · 18/09/2026 14:39:29", "Canción «Viva la Vida» (la elegida): sin descargar"]);
    expect(shotTime("2026-06-14T09:44:47+02:00")).toBe("14/06/2026 09:44:47");
    const html = renderToStaticMarkup(createElement(ImportNews, { state: { done: r }, onClose: () => {} }));
    expect(html).toContain("Importado «Marruecos con amigos»: 95 de 96 fotos y vídeos encontrados; falta 1 canción por descargar.");
    expect(html).toContain("<li>IMG_8459.JPG · 18/09/2026 14:39:29</li>");
    expect(html).toContain('href="#/m/marruecos"');
  });

  test("while it runs it says so; a refusal is said as it came", () => {
    expect(renderToStaticMarkup(createElement(ImportNews, { state: { busy: "Marruecos con amigos" }, onClose: () => {} }))).toContain("Importando «Marruecos con amigos»…");
    const refused = renderToStaticMarkup(createElement(ImportNews, { state: { error: "Ese archivo no es un montaje: tiene que acabar en .montaje." }, onClose: () => {} }));
    expect(refused).toContain('role="alert"');
    expect(refused).toContain("Ese archivo no es un montaje: tiene que acabar en .montaje.");
  });
});
