/** The person who uses the app, as tm/settings.py: their settings folder and their name. Nothing runs at load: the
 * web bundles board.ts and reopen.ts, which import this, and the browser has no Node to call. */
import { readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";

/** Los ajustes de quien usa la app, como tm/settings.py `config_dir` (XDG): su nombre y las reglas que aprende de ella. */
export function configDir(): string {
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "obomontajes");
}

/** Cómo se llama quien usa la app, como tm/settings.py `who`: su nombre de los ajustes, o el de su usuario del Mac. */
export function who(): string {
  try {
    const name = JSON.parse(readFileSync(join(configDir(), "ajustes.json"), "utf8"))?.name;
    if (typeof name === "string" && name.trim()) return name.trim();
  } catch {
    // sin ajustes todavía (tm setup los crea)
  }
  const user = userInfo().username;
  return user.charAt(0).toUpperCase() + user.slice(1);
}
