import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { BoardLoading, LOADING_TEXT } from "../BoardLoading.tsx";
import { kindLabel } from "../store.ts";

test("with no board yet, the panel says what is happening and shows Clawd", () => {
  const html = renderToStaticMarkup(createElement(BoardLoading, {}));
  expect(LOADING_TEXT).toBe("Preparando el storyboard: saco una miniatura de cada plano…");
  expect(html).toContain(LOADING_TEXT);
  expect(html).toContain('role="status"');
  expect(html).toContain("<svg");
});

test("a failed read says so with its sentence, and is never blank", () => {
  const html = renderToStaticMarkup(createElement(BoardLoading, { error: "tm no responde" }));
  expect(html).toContain("No he podido leer el storyboard: tm no responde");
  expect(html).not.toContain(LOADING_TEXT);
});

test("the header label is empty, never «undefined de NaN s», while the summary lacks kind or target", () => {
  expect(kindLabel(undefined, undefined)).toBe("");
  expect(kindLabel("trailer", undefined)).toBe("");
  expect(kindLabel("trailer", Number.NaN)).toBe("");
  expect(kindLabel("trailer", 60)).toBe("Tráiler de 60 s");
});

test("the header says a long length in minutes, as people say it: «Tráiler de 3 min 20 s», not «200 s»", () => {
  expect(kindLabel("trailer", 200)).toBe("Tráiler de 3 min 20 s");
  expect(kindLabel("summary", 180)).toBe("Resumen de 3 min");
  expect(kindLabel("summary", 150)).toBe("Resumen de 2 min 30 s");
  expect(kindLabel("trailer", 90)).toBe("Tráiler de 90 s"); // under two minutes, in seconds
  expect(kindLabel("trailer", 45)).toBe("Tráiler de 45 s");
});
