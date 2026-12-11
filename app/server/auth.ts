import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

export const COOKIE = "tm_token";

/** Constant-time comparison; hashing first gives both sides the same length. */
export function tokenMatches(given: string | undefined, token: string): boolean {
  if (!given) return false;
  const h = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(h(given), h(token));
}

export function cookieToken(req: IncomingMessage): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === COOKIE) return v.join("=");
  }
  return undefined;
}

/** Host must name this server on loopback, and Origin, when present, too (blocks DNS rebinding and CSRF). */
export function sameOrigin(req: IncomingMessage): boolean {
  const port = req.socket.localPort;
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  if (!hosts.includes(req.headers.host ?? "")) return false;
  const origin = req.headers.origin;
  return origin === undefined || hosts.some((h) => origin === `http://${h}`);
}

/** The web sends the token as a cookie; the bridge (`/bridge/*`) in the `x-tm-token` header. */
export function authorized(req: IncomingMessage, pathname: string, token: string): boolean {
  const given = pathname.startsWith("/bridge/") ? req.headers["x-tm-token"] : cookieToken(req);
  return tokenMatches(typeof given === "string" ? given : undefined, token);
}
