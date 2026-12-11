// MCP stdio server launched by Claude Code. Nothing but MCP traffic may go to stdout.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createBridge } from "./bridge.ts";

const url = process.env.TM_APP_URL;
const token = process.env.TM_APP_TOKEN;
const slug = process.env.TM_APP_SLUG;
if (!url || !token || !slug) {
  console.error("montajes bridge: faltan TM_APP_URL, TM_APP_TOKEN o TM_APP_SLUG en el entorno.");
  process.exit(1);
}

const bridge = createBridge({ url, token, slug });
await bridge.connect(new StdioServerTransport());

// Claude Code is gone (stdin closed): stop the SSE retry loop instead of living on as an orphan.
let closing = false;
const shutdown = () => {
  if (closing) return;
  closing = true;
  void bridge.close().finally(() => process.exit(0));
};
process.stdin.on("end", shutdown);
process.stdin.on("close", shutdown);
