import { BOX_RANGES, type BoxRange, type BoxResponse } from "@satlink/shared";
import type { CollectorStatusSource } from "../collector/status.js";
import { coalesced } from "../lib/coalesced.js";
import { clock, type Db } from "../store/types.js";
import { buildBox } from "./build.js";
import { readBox } from "./read.js";

export type BoxSource = (range: BoxRange) => Promise<BoxResponse>;

const READ_TIMEOUT_MS = 8_000;
export const BOX_CACHE_TTL_MS = 15_000;

export interface BoxDeps {
  db: Db;
  collectors: Pick<CollectorStatusSource, "list">;
  mounts: readonly string[];
  /** How long a built response is served again; a parameter only so tests can move it. */
  cacheTtlMs?: number;
}

/**
 * The box page's one read (`build.ts` shapes it), behind the shared coalescing cache: a 30 day
 * chart scan is paid once per range per TTL however many tabs ask. It sits behind the `/api` gate.
 */
export function createBox(deps: BoxDeps): BoxSource {
  const cached = coalesced<BoxResponse>({
    ttlMs: deps.cacheTtlMs ?? BOX_CACHE_TTL_MS,
    timeoutMs: READ_TIMEOUT_MS,
    maxEntries: BOX_RANGES.length,
    build: async (key) => {
      const range = key as BoxRange;
      const now = clock.now();
      const [list, read] = await Promise.all([
        deps.collectors.list(),
        readBox(deps.db, now, range, deps.mounts),
      ]);
      return buildBox({
        now,
        range,
        statuses: new Map(list.map((c) => [c.name, c])),
        mounts: deps.mounts,
        ...read,
      });
    },
  });
  return (range) => cached(range);
}
