import { execFile } from "node:child_process";

/**
 * What runs a Mac command for the app (osascript, open): stdout, or a `RunError`. Injected, so no test ever runs the
 * real import into Fotos or the real `open`.
 */
export type Run = (cmd: string, args: string[], opts: { timeoutMs: number }) => Promise<string>;

/** A command that failed: `message` is its stderr (or why it could not run); `timedOut` when the runner killed it. */
export class RunError extends Error {
  timedOut: boolean;
  constructor(message: string, timedOut = false) {
    super(message);
    this.timedOut = timedOut;
  }
}

/** The real runner, with `execFile`. */
export const execRun: Run = (cmd, args, { timeoutMs }) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, killSignal: "SIGKILL" }, (err, stdout, stderr) => {
      if (err?.killed) return reject(new RunError(`${cmd} no ha respondido en ${timeoutMs / 1000} s`, true));
      if (err) return reject(new RunError(stderr.trim() || err.message));
      resolve(stdout);
    });
  });

const PHOTOS_TIMEOUT_S = 600;

/**
 * Adds the file in `argv` to the album «Montajes» (made when it is missing) and answers how many items came in.
 * The names are Photos' scripting dictionary (`sdef /System/Applications/Photos.app`): the application's `album`
 * elements; `make new album named`; `import <list of file> into <album> skip check duplicates <boolean>`, which
 * answers the imported `media item`s. An import that answers nothing (-2763) is 0. The file becomes an alias before
 * Photos is asked anything, so a missing one fails there (-43).
 */
export const PHOTOS_SCRIPT = [
  "on run argv",
  "set p to item 1 of argv",
  "set f to (POSIX file p) as alias",
  `with timeout of ${PHOTOS_TIMEOUT_S} seconds`,
  'tell application "Photos"',
  'if exists album "Montajes" then',
  'set theAlbum to album "Montajes"',
  "else",
  'set theAlbum to make new album named "Montajes"',
  "end if",
  "try",
  "set imported to import {f} into theAlbum skip check duplicates false",
  "on error number -2763",
  "set imported to {}",
  "end try",
  "end tell",
  "end timeout",
  "if imported is missing value then return 0",
  "return count of imported",
  "end run",
];

/** Imports the video into Fotos, album «Montajes»: how many items Fotos says it imported. */
export async function importToPhotos(path: string, run: Run = execRun): Promise<number> {
  // the path goes as the script's argument, never inside its text; the runner waits longer than the script's limit
  const out = await run("osascript", [...PHOTOS_SCRIPT.flatMap((line) => ["-e", line]), path], {
    timeoutMs: (PHOTOS_TIMEOUT_S + 60) * 1000,
  });
  const text = out.trim();
  if (!/^\d+$/.test(text)) throw new RunError(`Fotos ha contestado algo que no es un número: «${text}»`);
  return Number(text);
}

/** Shows the file selected in a Finder window. */
export async function revealInFinder(path: string, run: Run = execRun): Promise<void> {
  await run("open", ["-R", path], { timeoutMs: 30_000 });
}

/** Opens the folder in a Finder window. */
export async function openFolder(path: string, run: Run = execRun): Promise<void> {
  await run("open", [path], { timeoutMs: 30_000 });
}

/** An osascript failure in the user's words; the unknown ones carry what osascript said in `detail`. */
export function photosFailure(e: unknown): { message: string; detail?: string } {
  const text = e instanceof Error ? e.message : String(e);
  if (/-1743|not authorized/i.test(text)) {
    return { message: "Dale permiso para controlar Fotos en Ajustes del Sistema → Privacidad y seguridad → Automatización." };
  }
  if (/-1712|timed out/i.test(text) || (e instanceof RunError && e.timedOut)) {
    return { message: "Fotos no ha contestado a tiempo. Mira si te está preguntando algo y vuelve a probar." };
  }
  if (/\(-43\)/.test(text)) return { message: "No encuentro el vídeo terminado." };
  return { message: "No he podido guardarlo en Fotos.", detail: text };
}

/**
 * A runner that never runs anything, for screenshots and manual checks of the app (`TM_FAKE_MAC` in main.ts). Each
 * call is written to stderr. `fail` empty or "1": success (osascript answers 1 imported, open nothing). Otherwise
 * every call fails with that code as osascript would print it (`-1743`, `-1712`, `-43`…), or as a runner timeout
 * with `timeout`.
 */
export const fakeRun =
  (fail = ""): Run =>
  async (cmd, args) => {
    process.stderr.write(`montajes: (falso) ${cmd} ${args[args.length - 1] ?? ""}\n`);
    if (fail === "timeout") throw new RunError(`${cmd} no ha respondido`, true);
    if (fail && fail !== "1") throw new RunError(`execution error: error falso de prueba. (${fail})`);
    return cmd === "osascript" ? "1\n" : "";
  };
