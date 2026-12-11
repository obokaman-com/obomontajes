// What a terminal program shows, rendered by a headless terminal (cursor moves, in-place redraws and
// erases applied), so checks read the screen as a person would see it rather than the byte stream.
import xterm, { type Terminal } from "@xterm/headless"; // CommonJS: Terminal only via the default export
import serialize from "@xterm/addon-serialize"; // CommonJS too

/** Only the letters a-z, lowercased: robust to spacing, line breaks and wrapped words. */
export function letters(s: string): string {
  return s.toLowerCase().replace(/[^a-z]/g, "");
}

export class Screen {
  private term: Terminal;
  private serializer = new serialize.SerializeAddon();

  constructor(cols: number, rows: number) {
    this.term = new xterm.Terminal({ cols, rows, scrollback: 0, allowProposedApi: true });
    this.term.loadAddon(this.serializer as unknown as Parameters<Terminal["loadAddon"]>[0]); // typed against @xterm/xterm, same contract
  }

  /** Feeds program output; resolves once it has been applied to the screen. */
  write(data: string): Promise<void> {
    return new Promise((resolve) => this.term.write(data, resolve));
  }

  /** Resolves once everything written so far has been applied. */
  settled(): Promise<void> {
    return this.write("");
  }

  /** The visible rows, top to bottom, without trailing blanks. */
  rows(): string[] {
    const buf = this.term.buffer.active;
    const rows: string[] = [];
    for (let y = 0; y < this.term.rows; y++) {
      rows.push((buf.getLine(buf.viewportY + y)?.translateToString(true) ?? "").trimEnd());
    }
    return rows;
  }

  /**
   * The visible viewport as escape sequences (colours and attributes included), without scrollback or terminal
   * modes. Full-screen programs like Claude Code draw on the alternate screen, so it is included: written to a
   * fresh terminal, the output switches to it and shows what is on screen now.
   */
  ansi(): string {
    return this.serializer.serialize({ scrollback: 0, excludeModes: true });
  }

  get cols(): number {
    return this.term.cols;
  }

  get rowCount(): number {
    return this.term.rows;
  }

  /** The visible screen as text. */
  text(): string {
    return this.rows().join("\n");
  }

  /**
   * The last `n` non-empty visible rows of the active buffer (Claude Code draws on the alternate screen). Rows
   * below what has been drawn so far can be blank: "the bottom of the screen" means the last rows with something
   * on them.
   */
  lastLines(n: number): string[] {
    return this.rows()
      .filter((r) => r.trim())
      .slice(-n);
  }

  dispose(): void {
    this.term.dispose();
  }
}
