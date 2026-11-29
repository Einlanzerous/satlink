import type { PracticesResponse } from "@satlink/shared";

import type { CollectorStatusSource } from "../collector/status.js";
import { SCAN_TASK } from "../collector/collectors/practices/index.js";
import { TIMED_OUT, withTimeout } from "../lib/with-timeout.js";
import type { Db } from "../store/types.js";
import { clock } from "../store/types.js";
import { buildPractices, type TaskRun } from "./build.js";
import type { RepoEntry } from "./repo-scope.js";
import reposFile from "./repos.json" with { type: "json" };
import { readDailySnapshots, readLatestScan } from "./store.js";

export type PracticesSource = () => Promise<PracticesResponse>;

const READ_TIMEOUT_MS = 8_000;

/** Same reasoning as the Overview's: a dashboard burst costs one build; the scan itself is daily. */
export const PRACTICES_CACHE_TTL_MS = 10_000;

export interface PracticesDeps {
  db: Db;
  collectors: Pick<CollectorStatusSource, "list">;
  repos?: readonly (Pick<RepoEntry, "name" | "kind"> & Partial<Pick<RepoEntry, "derivation">>)[];
  cacheTtlMs?: number;
}

/**
 * Reads the stored scan and the scan task's run status and shapes them (`build.ts`). Concurrent
 * requests share one in-flight build and a finished one is served for the TTL; the cache sits
 * behind the `/api` gate and a failed or timed-out build is never cached.
 */
export function createPractices(deps: PracticesDeps): PracticesSource {
  const ttl = deps.cacheTtlMs ?? PRACTICES_CACHE_TTL_MS;
  const repos = deps.repos ?? (reposFile.repos as RepoEntry[]);
  let built: { at: number; response: PracticesResponse } | null = null;
  let inflight: Promise<PracticesResponse> | null = null;

  async function build(): Promise<PracticesResponse> {
    const now = clock.now();
    const [list, scan, snapshots] = await Promise.all([
      deps.collectors.list(),
      readLatestScan(deps.db),
      readDailySnapshots(deps.db),
    ]);
    const status = list.find((c) => c.name === SCAN_TASK);
    const task: TaskRun = status ? (status.lastRun?.status ?? "never") : "unregistered";
    return buildPractices({ now, scan, snapshots, task, repos });
  }

  return async () => {
    // A clock that moved backwards counts as expired rather than serving a "future" build.
    const age = built ? clock.now().getTime() - built.at : Infinity;
    if (built && age >= 0 && age < ttl) return built.response;

    if (!inflight) {
      const started = clock.now().getTime();
      inflight = build()
        .then((response) => {
          built = { at: started, response };
          return response;
        })
        .finally(() => {
          inflight = null;
        });
    }
    const result = await withTimeout(inflight, READ_TIMEOUT_MS);
    if (result === TIMED_OUT) throw new Error("practices read timed out");
    return result;
  };
}
