import type { Env } from "../../../env";
import { clock } from "../../../store/types";
import type { Collector, CollectResult } from "../../types";
import { DeliveryMatrix, matrixToSamples } from "./matrix";

const INTERVAL_MS = 5 * 60_000;
/** The whole collect (one call). Well under the interval. */
const TIMEOUT_MS = 30_000;
/** Per request; shorter than the collect deadline so we report our own reason, not the runtime's. */
const REQUEST_TIMEOUT_MS = 15_000;
/** A matrix of ~20 services is well under 1 MiB; this only stops a runaway or hostile body. */
const MAX_BODY_BYTES = 4 * 1024 * 1024;

export interface LedgerDeps {
  env: Pick<Env, "SWITCHYARD_URL" | "SWITCHYARD_TOKEN">;
  /** Injectable so tests never touch the network. */
  fetch?: typeof fetch;
}

/**
 * Reads Switchyard's delivery matrix with a per-actor bearer token. GET only, one call per run,
 * no retry (the next tick is the retry: a 401 must not become a storm). Reasons carry a status
 * code or a fixed phrase, never a body or the token. Switchyard registers services; this only
 * reads.
 */
export function createLedgerCollector(deps: LedgerDeps): Collector {
  const doFetch = deps.fetch ?? fetch;
  return {
    name: "ledger",
    intervalMs: INTERVAL_MS,
    timeoutMs: TIMEOUT_MS,
    async collect({ signal }): Promise<CollectResult> {
      const { SWITCHYARD_URL: url, SWITCHYARD_TOKEN: token } = deps.env;
      if (!url) return { unavailable: "SWITCHYARD_URL is not set" };
      if (!token) return { unavailable: "SWITCHYARD_TOKEN is not set (minted in SATL-15)" };

      let res: Response;
      try {
        res = await doFetch(`${url.replace(/\/+$/, "")}/v1/delivery/matrix`, {
          method: "GET",
          headers: { authorization: `Bearer ${token}`, accept: "application/json" },
          // Never followed: a redirect would carry the token to another origin, and one means a
          // login page (Cloudflare Access) or a moved endpoint, which the reason below says.
          redirect: "manual",
          signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
        });
      } catch (err) {
        const name = err instanceof Error ? err.name : "";
        return {
          unavailable:
            name === "TimeoutError" || name === "AbortError"
              ? `Switchyard did not answer within ${REQUEST_TIMEOUT_MS}ms`
              : "Switchyard request failed",
        };
      }
      if (res.status >= 300 && res.status < 400) {
        return {
          unavailable:
            "Switchyard redirected; the endpoint answers with a login redirect or has moved",
        };
      }
      if (res.status === 401 || res.status === 403) {
        return { unavailable: `Switchyard refused the token (HTTP ${res.status})` };
      }
      if (!res.ok) return { unavailable: `Switchyard answered HTTP ${res.status}` };

      let text: string | null;
      try {
        text = await readCapped(res, MAX_BODY_BYTES);
      } catch {
        return { unavailable: "Switchyard response could not be read in time" };
      }
      if (text === null) return { unavailable: "Switchyard answered with an oversized body" };
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        return { unavailable: "Switchyard answered with a body that is not JSON" };
      }
      const parsed = DeliveryMatrix.safeParse(body);
      if (!parsed.success) {
        return { unavailable: "Switchyard's matrix did not have the expected shape" };
      }
      return matrixToSamples(parsed.data, clock.now());
    },
  };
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
