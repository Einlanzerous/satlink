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
  /** How long a built response is served again; a parameter only so tests can move it. */
  cacheTtlMs?: number;
}

/**
 * Long enough that a burst of dashboards (or one impatient client) costs one build, short enough
 * that the board is never visibly behind: the fastest collector runs every 60 s. `generatedAt`
 * stays the build time, so a cached response says how old it is.
 */
export const OVERVIEW_CACHE_TTL_MS = 10_000;

/**
 * Reads the store and the collectors' run status and shapes them (`build.ts`).
 *
 * Concurrent requests for one `env` share one in-flight build, and a finished build is served for
 * the TTL. The cache is keyed by `env` alone and sits behind the `/api` gate (the route is only
 * reached once authenticated), so it never serves across an auth state. A failed or timed-out build
 * is never cached; `withTimeout` cannot cancel the queries, so the slot stays taken until they
 * settle and a hung database costs one build per env, not one per request.
 */
export function createOverview(deps: OverviewDeps): OverviewSource {
  const ttl = deps.cacheTtlMs ?? OVERVIEW_CACHE_TTL_MS;
  const built = new Map<OverviewEnv, { at: number; response: OverviewResponse }>();
  const inflight = new Map<OverviewEnv, Promise<OverviewResponse>>();

  async function build(env: OverviewEnv): Promise<OverviewResponse> {
    const now = clock.now();
    const [list, read] = await Promise.all([
      deps.collectors.list(),
      readSnapshot(deps.db, now, deps.mounts),
    ]);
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
  }

  return async (env) => {
    const hit = built.get(env);
    // A clock that moved backwards counts as expired rather than serving a "future" build.
    const age = hit ? clock.now().getTime() - hit.at : Infinity;
    if (hit && age >= 0 && age < ttl) return hit.response;

    let work = inflight.get(env);
    if (!work) {
      const started = clock.now().getTime();
      work = build(env)
        .then((response) => {
          built.set(env, { at: started, response });
          return response;
        })
        .finally(() => inflight.delete(env));
      inflight.set(env, work);
    }
    const result = await withTimeout(work, READ_TIMEOUT_MS);
    if (result === TIMED_OUT) throw new Error("overview read timed out");
    return result;
  };
}
