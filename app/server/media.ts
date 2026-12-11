import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { homedir } from "node:os";
import { extname, isAbsolute, join, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { tmHome } from "./paths.ts";

const TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".heic": "image/heic",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".m4v": "video/x-m4v",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".aac": "audio/aac",
  ".webm": "audio/webm", // the songs tm downloads
  ".html": "text/html; charset=utf-8", // tm storyboard: self-contained, images inline
};

/** A page from TM_HOME runs sandboxed: an opaque origin, so it can't use the app's cookie or API. */
const HTML_HEADERS = { "content-security-policy": "sandbox", "x-content-type-options": "nosniff" };

// Photos derivatives are compared as a literal path: resolving it would touch the library on every request.
// (Read per request, like TM_HOME, so tests can point HOME elsewhere.)
const derivatives = () => {
  const library = join(homedir(), "Pictures", "Photos Library.photoslibrary");
  return [
    join(library, "resources", "derivatives"),
    join(library, "scopes", "syndication", "resources", "derivatives"), // previews of photos shared with you
    join(library, "scopes", "cloudsharing", "resources", "derivatives"), // previews of photos in shared albums
    join(library, "scopes", "collectionshare", "resources", "derivatives"), // the same, since macOS 26 (CollectionShare)
  ];
};

async function roots(): Promise<string[]> {
  const out = derivatives();
  try {
    out.push(await realpath(tmHome()));
  } catch {
    // no TM_HOME yet: nothing of ours to serve
  }
  return out;
}

/** `bytes=a-b`, `bytes=a-` or `bytes=-n` → [start, end]; null when unsatisfiable; undefined to send it all. */
function parseRange(header: string | undefined, size: number): [number, number] | null | undefined {
  const m = header?.match(/^bytes=(\d*)-(\d*)$/);
  if (!m || (m[1] === "" && m[2] === "")) return undefined;
  let start: number;
  let end: number;
  if (m[1] === "") {
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  return start > end || start >= size ? null : [start, end];
}

/** GET /media?p=<absolute path>: read-only, under the allowed roots, media extensions only, with Range. */
export async function serveMedia(req: IncomingMessage, res: ServerResponse, p: string | null): Promise<void> {
  if (!p || !isAbsolute(p)) return void res.writeHead(403).end();
  let real: string;
  try {
    real = await realpath(p); // follows symlinks and `..`, so neither can leave the roots
  } catch {
    return void res.writeHead(404).end();
  }
  const type = TYPES[extname(real).toLowerCase()];
  const inside = (await roots()).some((r) => real.startsWith(r + sep));
  if (!type || !inside) return void res.writeHead(403).end();
  const st = await stat(real);
  if (!st.isFile()) return void res.writeHead(403).end();

  const range = parseRange(req.headers.range, st.size);
  if (range === null) return void res.writeHead(416, { "content-range": `bytes */${st.size}` }).end();
  const [start, end] = range ?? [0, st.size - 1];
  const headers: Record<string, string | number> = {
    "content-type": type,
    "accept-ranges": "bytes",
    "content-length": end - start + 1,
  };
  if (range) headers["content-range"] = `bytes ${start}-${end}/${st.size}`;
  if (type.startsWith("text/html")) Object.assign(headers, HTML_HEADERS);
  res.writeHead(range ? 206 : 200, headers);
  if (st.size === 0) return void res.end();
  await pipeline(createReadStream(real, { start, end }), res).catch(() => {
    // the client went away (a video seek aborts the previous request)
  });
}
