import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { Rich } from "../rich.tsx";

const html = (text: string) => renderToStaticMarkup(createElement(Rich, { text }));

describe("Claude's words in the panel, read as markdown", () => {
  test("bold, italics, code, lists and tables come out formatted", () => {
    const out = html("**Hecho**: el plano *4* va con `--side right`.\n\n- uno\n- dos\n\n| a | b |\n|---|---|\n| 1 | 2 |");
    expect(out).toContain("<strong>Hecho</strong>");
    expect(out).toContain("<em>4</em>");
    expect(out).toContain("<code>--side right</code>");
    expect(out).toMatch(/<ul>\s*<li>uno<\/li>/);
    expect(out).toContain("<table>");
  });

  test("HTML in the text is shown as text, never run", () => {
    const out = html('<img src=x onerror="alert(1)"> y <script>alert(2)</script>');
    expect(out).not.toContain("<img");
    expect(out).not.toContain("<script");
  });

  test("links open apart, without handing over the page", () => {
    expect(html("[Remotion](https://www.remotion.dev)")).toContain('<a href="https://www.remotion.dev" target="_blank" rel="noopener noreferrer">');
    expect(html("[x](javascript:alert(1))")).not.toContain("javascript:");
  });

  test("a single line break stays a break, as Claude wrote it", () => {
    expect(html("una\ndos")).toContain("<br/>");
  });
});
