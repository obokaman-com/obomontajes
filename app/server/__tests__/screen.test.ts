import { afterEach, expect, test } from "vitest";
import { Screen, letters } from "../screen.ts";

let screen: Screen;
afterEach(() => screen?.dispose());

test("renders words split by cursor codes as the terminal shows them", async () => {
  screen = new Screen(160, 50);
  await screen.write("\x1b7\x1b8\x1b[<u\x1b[>5uDo\x1b[1Cyou\x1b[1Ctrust\x1b[1Cthis?\r\n");
  expect(screen.lastLines(1)).toEqual(["Do you trust this?"]);
  expect(letters(screen.text())).toBe("doyoutrustthis");
});

test("ansi carries what is on screen when the program uses the alternate screen", async () => {
  screen = new Screen(160, 50);
  await screen.write("\x1b[?1049h\x1b[H\x1b[38;5;208mhola desde la pantalla alternativa\x1b[0m");
  expect(screen.rows()[0]).toBe("hola desde la pantalla alternativa");
  expect(screen.ansi()).toContain("hola desde la pantalla alternativa");
});

test("in-place updates and erases change the rows, not append to them", async () => {
  screen = new Screen(160, 50);
  await screen.write("one\r\n✻ Working… (3s · esc to interrupt)\r\nfooter\r\n");
  await screen.write("\x1b[2A\r·\x1b[11C9\x1b[2B\r"); // spinner and timer redrawn in place
  expect(screen.lastLines(2)).toEqual(["· Working… (9s · esc to interrupt)", "footer"]);
  await screen.write("\x1b[2A\r\x1b[J> \r\n");
  expect(screen.lastLines(5)).toEqual(["one", ">"]);
});
