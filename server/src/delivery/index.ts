import type { DeliveryResponse } from "@satlink/shared";
import type { CollectorStatusSource } from "../collector/status.js";
import { coalesced } from "../lib/coalesced.js";
import { READ_WINDOW_MS } from "../overview/read.js";
import { clock, DAY_MS, RAW_RETENTION_DAYS, type Db } from "../store/types.js";
import { attentionPairs, buildDelivery, ledgerGate } from "./build.js";
import { readDeliveryRun, readStateRuns } from "./read.js";

export type DeliverySource = () => Promise<DeliveryResponse>;

const READ_TIMEOUT_MS = 8_000;
export const DELIVERY_CACHE_TTL_MS = 10_000;
/** This many missed collector runs break a state's history: nothing was seen in between. */
const MAX_GAP_INTERVALS = 3;

export interface DeliveryDeps {
  db: Db;
  collectors: Pick<CollectorStatusSource, "list">;
  /** How long a built response is served again; a parameter only so tests can move it. */
  cacheTtlMs?: number;
}

/**
 * The ledger's newest run, shaped (`build.ts`) behind the shared coalescing cache, which gives the
 * read a deadline and never keeps a failure. It sits behind the `/api` gate.
 */
export function createDelivery(deps: DeliveryDeps): DeliverySource {
  const cached = coalesced<DeliveryResponse>({
    ttlMs: deps.cacheTtlMs ?? DELIVERY_CACHE_TTL_MS,
    timeoutMs: READ_TIMEOUT_MS,
    maxEntries: 1,
    build: async () => {
      const now = clock.now();
      const [list, run] = await Promise.all([
        deps.collectors.list(),
        readDeliveryRun(deps.db, new Date(now.getTime() - READ_WINDOW_MS)),
      ]);
      const gate = ledgerGate(new Map(list.map((c) => [c.name, c])), run);
      const runs =
        gate.open && run
          ? await readStateRuns(
              deps.db,
              attentionPairs(run),
              new Date(now.getTime() - RAW_RETENTION_DAYS * DAY_MS),
              run.ts,
              MAX_GAP_INTERVALS * gate.intervalMs,
            )
          : new Map();
      return buildDelivery(gate, run, runs, now);
    },
  });
  return () => cached("delivery");
}
