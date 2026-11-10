import type { Env } from "../../../env";
import { clock } from "../../../store/types";
import type { Collector, CollectResult } from "../../types";
import { DeliveryMatrix, matrixToSamples } from "./matrix";

const INTERVAL_MS = 5 * 60_000;
/** The whole collect (matrix is one call). Well under the interval. */
const TIMEOUT_MS = 30_000;
/** Per request; shorter than the collect deadline so we report our own reason, not the runtime's. */
const REQUEST_TIMEOUT_MS = 15_000;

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
          // A redirect would carry the token to another origin.
          redirect: "error",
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
      if (res.status === 401 || res.status === 403) {
        return { unavailable: `Switchyard refused the token (HTTP ${res.status})` };
      }
      if (!res.ok) return { unavailable: `Switchyard answered HTTP ${res.status}` };

      let body: unknown;
      try {
        body = await res.json();
      } catch {
        return { unavailable: "Switchyard answered with a body that is not JSON" };
      }
      const parsed = DeliveryMatrix.safeParse(body);
      if (!parsed.success) {
        return { unavailable: "Switchyard's matrix did not have the expected shape" };
      }
      return { samples: matrixToSamples(parsed.data, clock.now()) };
    },
  };
}
