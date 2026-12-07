import type { Env } from "../../../env";
import { createSwitchyardClient } from "../../../lib/switchyard-client";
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
 * Reads Switchyard's delivery matrix: one call per run through the shared client (GET only, no
 * retry, the next tick is the retry). Switchyard registers services; this only reads.
 */
export function createLedgerCollector(deps: LedgerDeps): Collector {
  const client = createSwitchyardClient({
    env: deps.env,
    fetch: deps.fetch,
    requestTimeoutMs: REQUEST_TIMEOUT_MS,
    maxBodyBytes: MAX_BODY_BYTES,
  });
  return {
    name: "ledger",
    intervalMs: INTERVAL_MS,
    timeoutMs: TIMEOUT_MS,
    async collect({ signal }): Promise<CollectResult> {
      const res = await client.get("/v1/delivery/matrix", DeliveryMatrix, {
        signal,
        noun: "matrix",
      });
      if (!res.ok) return { unavailable: res.reason };
      return matrixToSamples(res.body, clock.now());
    },
  };
}
