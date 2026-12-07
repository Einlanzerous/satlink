// The one way Satlink reads Switchyard. A collector that needs a Switchyard answer calls
// `client.get` and gets a body or a reason; it does not own a fetch, a status mapping or a body
// cap. Free of the database and the runtime so it is unit-tested with an injected `fetch`.
//
// GET only, and no method parameter on purpose: Satlink reads Switchyard, it never writes to it
// (invariant 11 has no non-GET route either). The URL rules (https, or http only to loopback or
// the one SWITCHYARD_ALLOW_HTTP_HOST) stay in env.ts; this adds no env var and widens nothing.

import { z } from "zod";
import type { Env } from "../env";

/**
 * Why a read produced no body. Closed: a new cause is a new member, so a switch over it ends in a
 * `never` check and fails to compile until it is handled.
 */
export type SwitchyardFailureKind =
  | "url_unset"
  | "token_unset"
  | "refused"
  | "redirect"
  | "http_status"
  | "timeout"
  | "network"
  | "oversize"
  | "not_json"
  | "shape";

export type SwitchyardResult<T> =
  | { ok: true; status: number; body: T }
  | { ok: false; kind: SwitchyardFailureKind; reason: string };

export interface SwitchyardGetOptions {
  /** Appended as a query string; undefined values are dropped. */
  query?: Record<string, string | undefined>;
  /**
   * Non-2xx statuses whose body is read as a normal answer. Only `/healthz` needs it: it answers
   * 200 or 503 with the same shape.
   */
  acceptStatuses?: readonly number[];
  /** The collect's own signal; aborting it is reported as `timeout`. */
  signal?: AbortSignal;
  /** What the body is, for the `shape` reason ("matrix" gives "Switchyard's matrix did not ..."). */
  noun?: string;
}

export interface SwitchyardClient {
  get<T>(
    path: string,
    schema: z.ZodType<T>,
    options?: SwitchyardGetOptions,
  ): Promise<SwitchyardResult<T>>;
}

export interface SwitchyardClientConfig {
  env: Pick<Env, "SWITCHYARD_URL" | "SWITCHYARD_TOKEN">;
  /** Injectable so tests never touch the network. */
  fetch?: typeof fetch;
  /** Per request; keep it shorter than the collect deadline so the reason is ours, not the runtime's. */
  requestTimeoutMs?: number;
  /** Stops a runaway or hostile body. */
  maxBodyBytes?: number;
}

export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
export const DEFAULT_MAX_BODY_BYTES = 4 * 1024 * 1024;

/**
 * Builds a client over `SWITCHYARD_URL` and a per-actor bearer token. One request per `get`, no
 * retry (the next tick is the retry: a 401 must not become a storm). A reason is a fixed phrase
 * that may carry a status code or the timeout in ms and never a response body or the token.
 */
export function createSwitchyardClient(config: SwitchyardClientConfig): SwitchyardClient {
  const doFetch = config.fetch ?? fetch;
  const requestTimeoutMs = config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const maxBodyBytes = config.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;

  return {
    async get<T>(
      path: string,
      schema: z.ZodType<T>,
      options: SwitchyardGetOptions = {},
    ): Promise<SwitchyardResult<T>> {
      const { SWITCHYARD_URL: url, SWITCHYARD_TOKEN: token } = config.env;
      if (!url) return fail("url_unset", "SWITCHYARD_URL is not set");
      if (!token) return fail("token_unset", "SWITCHYARD_TOKEN is not set (minted in SATL-15)");

      const search = new URLSearchParams();
      for (const [k, v] of Object.entries(options.query ?? {})) {
        if (v !== undefined) search.set(k, v);
      }
      const qs = search.size > 0 ? `?${search.toString()}` : "";
      const deadline = AbortSignal.timeout(requestTimeoutMs);

      let res: Response;
      try {
        res = await doFetch(`${url.replace(/\/+$/, "")}${path}${qs}`, {
          method: "GET",
          headers: { authorization: `Bearer ${token}`, accept: "application/json" },
          // Never followed: a redirect would carry the token to another origin, and one means a
          // login page (Cloudflare Access) or a moved endpoint, which the reason below says.
          redirect: "manual",
          signal: options.signal ? AbortSignal.any([options.signal, deadline]) : deadline,
        });
      } catch (err) {
        return isAbort(err)
          ? timedOut(requestTimeoutMs)
          : fail("network", "Switchyard request failed");
      }

      const accepted = options.acceptStatuses?.includes(res.status) ?? false;
      if (res.status >= 300 && res.status < 400) {
        await discard(res);
        return fail(
          "redirect",
          "Switchyard redirected; the endpoint answers with a login redirect or has moved",
        );
      }
      if (!accepted) {
        if (res.status === 401 || res.status === 403) {
          await discard(res);
          return fail("refused", `Switchyard refused the token (HTTP ${res.status})`);
        }
        if (!res.ok) {
          await discard(res);
          return fail("http_status", `Switchyard answered HTTP ${res.status}`);
        }
      }

      let text: string | null;
      try {
        text = await readCapped(res, maxBodyBytes);
      } catch (err) {
        return isAbort(err)
          ? timedOut(requestTimeoutMs)
          : fail("network", "Switchyard response could not be read in time");
      }
      if (text === null) return fail("oversize", "Switchyard answered with an oversized body");
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        return fail("not_json", "Switchyard answered with a body that is not JSON");
      }
      const parsed = schema.safeParse(json);
      if (!parsed.success) {
        return fail(
          "shape",
          `Switchyard's ${options.noun ?? "response"} did not have the expected shape`,
        );
      }
      return { ok: true, status: res.status, body: parsed.data };
    },
  };
}

/**
 * `GET /v1/users/me`, reading only `instance_wide`. Switchyard answers a scoped actor with a 200 of
 * filtered or all-zero totals, so a collector reading estate-wide numbers proves the token's reach
 * first and refuses rather than shows a partial view as the estate's.
 */
export function readWhoAmI(
  client: SwitchyardClient,
  options?: Pick<SwitchyardGetOptions, "signal">,
): Promise<SwitchyardResult<WhoAmI>> {
  return client.get("/v1/users/me", WhoAmISchema, { ...options, noun: "identity" });
}

export interface WhoAmI {
  instance_wide: boolean;
}
const WhoAmISchema = z.object({ instance_wide: z.boolean() });

function fail(
  kind: SwitchyardFailureKind,
  reason: string,
): { ok: false; kind: SwitchyardFailureKind; reason: string } {
  return { ok: false, kind, reason };
}

function timedOut(ms: number) {
  return fail("timeout", `Switchyard did not answer within ${ms}ms`);
}

function isAbort(err: unknown): boolean {
  const name = err instanceof Error ? err.name : "";
  return name === "TimeoutError" || name === "AbortError";
}

/** Frees the connection of a body we will not read. Never throws: the status is already the answer. */
async function discard(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    // The reason already says what happened.
  }
}

/** The body as text, or null once it passes `max` bytes (stops reading there). */
async function readCapped(res: Response, max: number): Promise<string | null> {
  if (Number(res.headers.get("content-length") ?? 0) > max) {
    await discard(res);
    return null;
  }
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

/**
 * The failure kind a fixed reason phrase belongs to, or null for a phrase this client does not
 * produce. The collector run history stores only the phrase, so a reader that must act on the
 * cause (the Overview gate) classifies it here instead of keeping a second copy of the table.
 */
export function switchyardReasonKind(reason: string): SwitchyardFailureKind | null {
  const table: Array<[RegExp, SwitchyardFailureKind]> = [
    [/^SWITCHYARD_URL is not set$/, "url_unset"],
    [/^SWITCHYARD_TOKEN is not set/, "token_unset"],
    [/^Switchyard refused the token \(HTTP \d{3}\)$/, "refused"],
    [/^Switchyard redirected; /, "redirect"],
    [/^Switchyard answered HTTP \d{3}$/, "http_status"],
    [/^Switchyard did not answer within \d+ms$/, "timeout"],
    [/^Switchyard request failed$/, "network"],
    [/^Switchyard response could not be read in time$/, "network"],
    [/^Switchyard answered with an oversized body$/, "oversize"],
    [/^Switchyard answered with a body that is not JSON$/, "not_json"],
    [/^Switchyard's .+ did not have the expected shape$/, "shape"],
  ];
  return table.find(([re]) => re.test(reason))?.[1] ?? null;
}
