import type { EvalsResponse } from "@satlink/shared";
import type { CollectorStatusSource } from "../collector/status.js";
import { coalesced } from "../lib/coalesced.js";
import type { Db } from "../store/types.js";
import { clock } from "../store/types.js";
import { buildEvals } from "./build.js";
import { readPrRounds } from "./read.js";

export type EvalsSource = () => Promise<EvalsResponse>;

const READ_TIMEOUT_MS = 8_000;
export const EVALS_CACHE_TTL_MS = 10_000;

export interface EvalsDeps {
  db: Db;
  collectors: Pick<CollectorStatusSource, "list">;
  /** How long a built response is served again; a parameter only so tests can move it. */
  cacheTtlMs?: number;
}

/**
 * The collector's run status and its newest run, shaped (`build.ts`) behind the shared coalescing
 * cache, which gives the read a deadline and never keeps a failure. It sits behind the `/api` gate.
 */
export function createEvals(deps: EvalsDeps): EvalsSource {
  const cached = coalesced<EvalsResponse>({
    ttlMs: deps.cacheTtlMs ?? EVALS_CACHE_TTL_MS,
    timeoutMs: READ_TIMEOUT_MS,
    maxEntries: 1,
    build: async () => {
      const now = clock.now();
      const [list, run] = await Promise.all([deps.collectors.list(), readPrRounds(deps.db)]);
      return buildEvals(new Map(list.map((c) => [c.name, c])), run, now);
    },
  });
  return () => cached("evals");
}
