import { OVERVIEW_ENVS, type OverviewEnv, type OverviewResponse } from "@satlink/shared";
import type { CollectorStatusSource } from "../collector/status.js";
import { parseTargetOverride } from "../collector/collectors/probe-docker/targets.js";
import defaultTargets from "../collector/collectors/probe-docker/targets.json";
import type { Env } from "../env.js";
import { coalesced } from "../lib/coalesced.js";
import type { Db } from "../store/types.js";
import { clock } from "../store/types.js";
import {
  INTENTIONAL_ROUTERS,
  ROUTER_ALIASES,
  type IntentionalRouters,
  type RouterAliases,
} from "./router-aliases.js";
import { buildOverview } from "./build.js";
import { readSnapshot } from "./read.js";
import type { PracticesSource } from "../practices/index.js";
import type { EvalsSource } from "../evals/index.js";
import type { AlertsSource } from "../alerts/read.js";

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
  /** Router name to target; the checked-in table unless a test supplies its own. */
  routerAliases?: RouterAliases;
  /** Router name to declared backend for deliberate non-targets; the checked-in map unless a test supplies its own. */
  routerIntentional?: IntentionalRouters;
  /** The practices board's source: the tile is its answer, shared with `GET /api/practices`. */
  practices: PracticesSource;
  /** The evals source: the panel is its answer, shared with `GET /api/evals`. */
  evals: EvalsSource;
  /** The alerts source: the open-alerts tile is its `evaluator` reading, shared with `GET /api/alerts`. */
  alerts: AlertsSource;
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
 * Reads the store and the collectors' run status and shapes them (`build.ts`), through the shared
 * coalescing cache (`lib/coalesced.ts`). The cache is keyed by `env` alone and sits behind the
 * `/api` gate (the route is only reached once authenticated), so it never serves across an auth
 * state; the route validates `env`, so there are three keys at most.
 */
export function createOverview(deps: OverviewDeps): OverviewSource {
  async function build(env: OverviewEnv): Promise<OverviewResponse> {
    const now = clock.now();
    const [list, read, practices, evals, alerts] = await Promise.all([
      deps.collectors.list(),
      readSnapshot(deps.db, now, deps.mounts),
      // The practices read failing costs the tile, not the whole Overview.
      deps.practices().catch(() => null),
      deps.evals().catch(() => null),
      deps.alerts().catch(() => null),
    ]);
    return buildOverview(
      {
        now,
        statuses: new Map(list.map((c) => [c.name, c])),
        targets: deps.targets,
        mounts: deps.mounts,
        routerAliases: deps.routerAliases ?? ROUTER_ALIASES,
        intentionalRouters: deps.routerIntentional ?? INTENTIONAL_ROUTERS,
        practices,
        evals,
        alerts,
        ...read,
      },
      env,
    );
  }

  const cached = coalesced<OverviewResponse>({
    ttlMs: deps.cacheTtlMs ?? OVERVIEW_CACHE_TTL_MS,
    timeoutMs: READ_TIMEOUT_MS,
    maxEntries: OVERVIEW_ENVS.length,
    build: (key) => build(key as OverviewEnv),
  });
  return (env) => cached(env);
}
