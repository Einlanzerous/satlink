import { createHash, timingSafeEqual } from "node:crypto";
import type { MiddlewareHandler } from "hono";

const digest = (s: string) => createHash("sha256").update(s).digest();

/**
 * Bearer-token gate for the whole /api surface. It FAILS CLOSED: with no token
 * configured every request is refused, so forgetting to set `API_TOKEN` yields a
 * locked API, never an open one.
 *
 * Deliberately minimal: one shared token. How a real deployment is reached (who
 * calls it, per-actor tokens, whether the edge authenticates instead) is the open
 * decision SATL-16; replace this, do not extend it, when that lands.
 *
 * The compare hashes both sides first so timingSafeEqual sees equal-length buffers
 * and the length of the real token is not observable.
 */
export function bearerAuth(token: string | undefined): MiddlewareHandler {
  const expected = token === undefined ? null : digest(token);
  return async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const match = /^Bearer (\S+)$/i.exec(header);
    const ok = expected !== null && match !== null && timingSafeEqual(expected, digest(match[1]!));
    if (!ok) {
      return c.json({ error: "unauthorized" }, 401, { "WWW-Authenticate": "Bearer" });
    }
    await next();
  };
}
