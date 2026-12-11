// Ningún test lee los ajustes reales (~/.config/obomontajes): los suyos dicen que quien usa la app se llama Albert,
// el nombre que esperan los mensajes de los tests (y el que oye tm, que hereda la variable).
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const config = mkdtempSync(join(tmpdir(), "obomontajes-config-"));
mkdirSync(join(config, "obomontajes"));
writeFileSync(join(config, "obomontajes", "ajustes.json"), JSON.stringify({ name: "Albert" }));
process.env.XDG_CONFIG_HOME = config;
