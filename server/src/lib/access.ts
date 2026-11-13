import type { Context, MiddlewareHandler } from "hono";
import { decode, verifyWithJwks } from "hono/jwt";
import { readCapped } from "../collector/collectors/probe-docker/read-capped.js";
import { coalesced } from "./coalesced.js";
import { TIMED_OUT, withTimeout } from "./with-timeout.js";

// Origin check of the Cloudflare Access assertion (SATL-16 rulings 2, 4 and 5; docs/design.md
// "Access and credentials"). The edge already verifies the assertion; this closes the neighbour
// path the edge cannot see (another container on construct_net calling satlink:4018 directly).

/** The first request after this age tries a refresh; a success replaces the keys. */
export const REFRESH_AFTER_MS = 60 * 60 * 1000;
/** Cached keys stop verifying this long after the LAST SUCCESSFUL fetch (never an attempt). */
export const HARD_EXPIRE_MS = 24 * 60 * 60 * 1000;
/** At most one fetch attempt per this window: failed refreshes, unknown kids and a cold cache alike. */
export const REFETCH_MIN_INTERVAL_MS = 60 * 1000;
/** Deadline of the JWKS call (invariant 7 extended from database probes to this call). */
export const JWKS_DEADLINE_MS = 3_000;
/** Cloudflare's certs body is a few KiB; anything past this is not a key set. */
export const JWKS_MAX_BYTES = 256 * 1024;
/** Leeway for `nbf` and `iat` (a host clock a little behind Cloudflare's); `exp` gets none. */
export const TIME_LEEWAY_S = 60;
/** The assertion header; a Cloudflare JWT is about 1 KiB. */
export const ASSERTION_HEADER = "Cf-Access-Jwt-Assertion";
const MAX_ASSERTION_CHARS = 8 * 1024;
const BARE_JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

export type JwksFailure = "timeout" | "network" | "bad_response" | "no_key";
export type Refusal =
  | "missing"
  | "malformed"
  | "alg"
  | "no_kid"
  | "no_keys"
  | "unknown_kid"
  | "invalid"
  | "no_exp"
  | "expired"
  | "not_yet_valid"
  | "issued_ahead"
  | "bad_claim"
  | "email";

type Key = Record<string, unknown> & { kid: string };

export type AccessOptions = {
  /** Bare hostname of the Access team domain; the issuer is `https://<it>`. */
  teamDomain: string;
  /** The application's AUD tag. */
  aud: string;
  /** Already normalised by `parseAllowedEmails`. */
  allowedEmails: ReadonlySet<string>;
  fetch?: typeof fetch;
  /** Milliseconds since the epoch. Injectable so tests drive the cache and the time claims. */
  now?: () => number;
  deadlineMs?: number;
  log?: (line: string) => void;
};

export type AccessGate = {
  middleware: MiddlewareHandler;
  /** Log and reset the refusal counters; called once a minute by the process. */
  flushRefusals: () => void;
};

/** ASCII-only lower-casing: `toLowerCase` maps U+212A (Kelvin) to `k`, which must not match. */
const lower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

/** Trimmed, lower-cased entries; blanks (a trailing or doubled comma) are dropped, never matched. */
export function parseAllowedEmails(raw: string): Set<string> {
  return new Set(
    raw
      .split(",")
      .map((e) => lower(e.trim()))
      .filter((e) => e !== ""),
  );
}

export function createAccessGate(opts: AccessOptions): AccessGate {
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  const deadlineMs = opts.deadlineMs ?? JWKS_DEADLINE_MS;
  const log = opts.log ?? ((m: string) => console.warn(m));
  const issuer = `https://${opts.teamDomain}`;
  const certsUrl = `${issuer}/cdn-cgi/access/certs`;

  let keys: Key[] | null = null;
  let fetchedAt = 0;
  let lastAttempt: number | null = null;
  let fetching = false;

  const fetchKeys = async (): Promise<void> => {
    fetching = true;
    lastAttempt = now();
    const controller = new AbortController();
    const fail = (cls: JwksFailure) => log(`[access] jwks fetch failed: ${cls}`);
    try {
      const work = (async (): Promise<Key[] | "bad_response" | "no_key"> => {
        const res = await doFetch(certsUrl, {
          redirect: "error",
          signal: controller.signal,
          headers: { accept: "application/json" },
        });
        if (!res.ok) return "bad_response";
        const body = await readCapped(res, JWKS_MAX_BYTES);
        if (body === null) return "bad_response";
        let parsed: unknown;
        try {
          parsed = JSON.parse(body);
        } catch {
          return "bad_response";
        }
        const list = (parsed as { keys?: unknown } | null)?.keys;
        if (!Array.isArray(list)) return "bad_response";
        const usable = list.filter(
          (k): k is Key =>
            typeof k === "object" &&
            k !== null &&
            typeof (k as Key).kid === "string" &&
            (k as Key).kid !== "" &&
            (k as Key).kty === "RSA",
        );
        return usable.length === 0 ? "no_key" : usable;
      })();
      const result = await withTimeout(work, deadlineMs);
      if (result === TIMED_OUT) {
        controller.abort();
        return fail("timeout");
      }
      if (typeof result === "string") return fail(result);
      keys = result;
      fetchedAt = now();
    } catch {
      controller.abort();
      fail("network");
    } finally {
      fetching = false;
    }
  };
  // One in-flight fetch shared by every caller (lib/coalesced.ts). The build never throws and
  // owns its own deadline; the coalescer's is a backstop that is never the one that fires.
  const refresh = coalesced<void>({
    ttlMs: 0,
    timeoutMs: deadlineMs + 1_000,
    maxEntries: 1,
    build: fetchKeys,
  });

  /** The keys that may verify a token with this kid, or null (refuse). */
  const keysFor = async (kid: string): Promise<Key[] | null> => {
    const evaluate = () => {
      const age = now() - fetchedAt;
      const usable = keys !== null && age >= 0 && age < HARD_EXPIRE_MS;
      return {
        usable,
        has: usable && keys!.some((k) => k.kid === kid),
        stale: !usable || age >= REFRESH_AFTER_MS,
      };
    };
    const before = evaluate();
    if (before.has && !before.stale) return keys;
    const t = now();
    const mayAttempt =
      lastAttempt === null || t < lastAttempt || t - lastAttempt >= REFETCH_MIN_INTERVAL_MS;
    if (fetching || mayAttempt) {
      try {
        await refresh("jwks");
      } catch {
        // A coalescer timeout: the fetch's own failure is already logged.
      }
    }
    const after = evaluate();
    return after.has ? keys : null;
  };

  const refusals = new Map<Refusal, number>();
  const refuse = (c: Context, why: Refusal) => {
    refusals.set(why, (refusals.get(why) ?? 0) + 1);
    // A fixed body: no reason reaches the caller.
    return c.json({ error: "forbidden" }, 403);
  };

  const judge = async (token: string | undefined): Promise<Refusal | null> => {
    if (token === undefined || token === "") return "missing";
    if (token.length > MAX_ASSERTION_CHARS || !BARE_JWT.test(token)) return "malformed";
    // `decode` (hono/jwt exports no decodeHeader): the kid is checked against the cache here because
    // verifyWithJwks throws the same error for an unknown kid as for a malformed token.
    let header: { alg?: unknown; kid?: unknown };
    try {
      header = decode(token).header;
    } catch {
      return "malformed";
    }
    // Only RS256; checked before the kid so junk cannot buy a key refresh.
    if (header.alg !== "RS256") return "alg";
    if (typeof header.kid !== "string" || header.kid === "") return "no_kid";
    const verifyKeys = await keysFor(header.kid);
    if (verifyKeys === null) return "unknown_kid";
    let payload: Record<string, unknown>;
    try {
      payload = (await verifyWithJwks(token, {
        keys: verifyKeys,
        allowedAlgorithms: ["RS256"],
        // Hono's exp/nbf/iat checks are off: they have no leeway and skip an absent exp. The
        // checks below run against the injectable clock.
        verification: { iss: issuer, aud: opts.aud, exp: false, nbf: false, iat: false },
      })) as Record<string, unknown>;
    } catch {
      return "invalid";
    }
    const nowS = Math.floor(now() / 1000);
    const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
    if (payload.exp === undefined) return "no_exp";
    if (!num(payload.exp)) return "bad_claim";
    if (payload.exp <= nowS) return "expired";
    if (payload.nbf !== undefined) {
      if (!num(payload.nbf)) return "bad_claim";
      if (payload.nbf > nowS + TIME_LEEWAY_S) return "not_yet_valid";
    }
    if (payload.iat !== undefined) {
      if (!num(payload.iat)) return "bad_claim";
      if (payload.iat > nowS + TIME_LEEWAY_S) return "issued_ahead";
    }
    // A service-token assertion has no email (it carries common_name): refused, ruling 5.
    const email = payload.email;
    if (typeof email !== "string" || email === "") return "email";
    return opts.allowedEmails.has(lower(email)) ? null : "email";
  };

  const middleware: MiddlewareHandler = async (c, next) => {
    // The one open route, and only exactly: no trailing slash, no subpath, no HEAD.
    if (c.req.method === "GET" && c.req.path === "/healthz") return next();
    let why: Refusal | null;
    try {
      why = await judge(c.req.header(ASSERTION_HEADER));
    } catch {
      why = "invalid"; // the gate fails closed on anything unforeseen
    }
    if (why !== null) return refuse(c, why);
    return next();
  };

  const flushRefusals = () => {
    if (refusals.size === 0) return;
    const total = [...refusals.values()].reduce((a, b) => a + b, 0);
    const parts = [...refusals].map(([k, n]) => `${k} ${n}`).join(", ");
    refusals.clear();
    log(`[access] refused ${total} requests in the last minute (${parts})`);
  };

  return { middleware, flushRefusals };
}
