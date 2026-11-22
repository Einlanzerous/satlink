// The one HTTP read both active-users collectors make (SATL-32). Shared so Argosy and Lyceum
// cannot drift on the rules that keep a token safe and a gap honest; each collector still owns
// its own timer, so one app being down never touches the other (CLAUDE.md invariant 12).

/** Per request; shorter than the collect deadline so we report our own reason, not the runtime's. */
export const REQUEST_TIMEOUT_MS = 10_000;
/** The whole collect (one call). Well under the interval. */
export const COLLECT_TIMEOUT_MS = 20_000;
/** A count document is a few dozen bytes; this only stops a runaway or hostile body. */
const MAX_BODY_BYTES = 1024 * 1024;

export interface SourceConfig {
  /** Human name used in reasons, e.g. "Argosy". */
  app: string;
  /** Env var names, so a reason says what to set without echoing a value. */
  urlVar: string;
  tokenVar: string;
  url: string | undefined;
  token: string | undefined;
  /** Appended to the base URL. */
  path: string;
  /**
   * A status that means "this source has nothing to report" rather than "something broke": the
   * reason names the cause. Still unavailable and still no sample; only the words differ.
   */
  statusReasons?: Record<number, string>;
  doFetch: typeof fetch;
  signal: AbortSignal;
}

export type SourceResult = { body: unknown } | { unavailable: string };

/**
 * GET one JSON document with a bearer token. One call per run and no retry (the next tick is the
 * retry: a 401 must not become a storm). Every reason is a fixed phrase or a status code, never a
 * body, a URL or the token, because reasons reach the run history. A redirect is never followed:
 * it would carry the token to another origin, and one means a login page or a moved endpoint.
 * Everything that is not a parsed 2xx body is `unavailable`: the caller must never turn it into 0.
 */
export async function readJson(cfg: SourceConfig): Promise<SourceResult> {
  const { app } = cfg;
  if (!cfg.url) return { unavailable: `${cfg.urlVar} is not set` };
  if (!cfg.token)
    return { unavailable: `${cfg.tokenVar} is not set (read-only credential, SATL-31)` };

  let res: Response;
  try {
    res = await cfg.doFetch(`${cfg.url.replace(/\/+$/, "")}${cfg.path}`, {
      method: "GET",
      headers: { authorization: `Bearer ${cfg.token}`, accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.any([cfg.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    });
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    return {
      unavailable:
        name === "TimeoutError" || name === "AbortError"
          ? `${app} did not answer within ${REQUEST_TIMEOUT_MS}ms`
          : `${app} request failed`,
    };
  }
  if (res.status >= 300 && res.status < 400) {
    return {
      unavailable: `${app} redirected; the endpoint answers with a login redirect or has moved`,
    };
  }
  if (res.status === 401 || res.status === 403) {
    return { unavailable: `${app} refused the token (HTTP ${res.status})` };
  }
  const named = cfg.statusReasons?.[res.status];
  if (named) return { unavailable: named };
  if (!res.ok) return { unavailable: `${app} answered HTTP ${res.status}` };

  let text: string | null;
  try {
    text = await readCapped(res, MAX_BODY_BYTES);
  } catch {
    return { unavailable: `${app} response could not be read in time` };
  }
  if (text === null) return { unavailable: `${app} answered with an oversized body` };
  try {
    return { body: JSON.parse(text) as unknown };
  } catch {
    return { unavailable: `${app} answered with a body that is not JSON` };
  }
}

/** The body as text, or null once it passes `max` bytes (stops reading there). */
async function readCapped(res: Response, max: number): Promise<string | null> {
  if (Number(res.headers.get("content-length") ?? 0) > max) return null;
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
