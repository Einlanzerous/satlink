import type { OverviewEnv, OverviewResponse } from "@satlink/shared";
import type { CollectorStatusSource } from "../collector/status.js";
import { parseTargetOverride } from "../collector/collectors/probe-docker/targets.js";
import defaultTargets from "../collector/collectors/probe-docker/targets.json";
import type { Env } from "../env.js";
import { TIMED_OUT, withTimeout } from "../lib/with-timeout.js";
import type { Db } from "../store/types.js";
import { clock } from "../store/types.js";
import { buildOverview } from "./build.js";
import { readSnapshot } from "./read.js";

export type OverviewSource = (env: OverviewEnv) => Promise<OverviewResponse>;

const READ_TIMEOUT_MS = 8_000;

/**
 * The probe's own target list, so the rows are exactly the services the probe is asked about. A
 * malformed override is the probe's `unavailable`; here it is an empty list, and the banner says
 * `unavailable` through the probe's run status.
 */
export function probeTargetNames(env: Pick<Env, "PROBE_TARGETS">): string[] {
  try {
    return (env.PROBE_TARGETS ? parseTargetOverride(env.PROBE_TARGETS) : defaultTargets).map(
      (t) => t.name,
    );
  } catch {
    return [];
  }
}

export interface OverviewDeps {
  db: Db;
  collectors: Pick<CollectorStatusSource, "list">;
  targets: readonly string[];
  /** The disk collectors' mounts (`HOST_DISK_MOUNTS`). */
  mounts: readonly string[];
}

/** Reads the store and the collectors' run status and shapes them (`build.ts`). */
export function createOverview(deps: OverviewDeps): OverviewSource {
  return async (env) => {
    const now = clock.now();
    const work = Promise.all([deps.collectors.list(), readSnapshot(deps.db, now, deps.mounts)]);
    const result = await withTimeout(work, READ_TIMEOUT_MS);
    if (result === TIMED_OUT) throw new Error("overview read timed out");
    const [list, read] = result;
    return buildOverview(
      {
        now,
        statuses: new Map(list.map((c) => [c.name, c])),
        targets: deps.targets,
        mounts: deps.mounts,
        ...read,
      },
      env,
    );
  };
}
