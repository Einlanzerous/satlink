import type { Env } from "../env";
import type { Db } from "../store/types";
import { createLedgerCollector } from "./collectors/ledger";
import { createLlmUsageCollector } from "./collectors/llm-usage";
import { createPostgresCollector } from "./collectors/postgres/index";
import { createPrRoundsCollector } from "./collectors/pr-rounds";
import { createReachCollector } from "./collectors/reach";
import { createTraefikCollector } from "./collectors/traefik";
import type { Collector } from "./types";
import { createProbeDockerCollectors } from "./collectors/probe-docker/index";
import { createHostCollectors } from "./collectors/host/index.js";
import { createActiveUsersCollectors } from "./collectors/active-users/index.js";

export interface CollectorDeps {
  env: Env;
  db: Db;
}

/**
 * The one registration list. A collector ticket adds its module and one line here:
 *
 *   return [createProbeCollector(deps), ...];
 *
 * Nothing else changes: the runtime wraps it, schedules it, records its runs,
 * feeds the rollup job and lists it in the status API. A collector whose config is
 * missing is still registered and reports `unavailable` with that reason, so the
 * gap shows on the dashboard instead of the collector silently not existing.
 */
export function buildCollectors(deps: CollectorDeps): Collector[] {
  return [
    createPostgresCollector({ url: deps.env.PG_MONITOR_URL }),
    ...createProbeDockerCollectors(deps),
    createReachCollector(),
    ...createHostCollectors(deps.env),
    createLedgerCollector({ env: deps.env }),
    createLlmUsageCollector({ env: deps.env }),
    createPrRoundsCollector({ env: deps.env }),
    createTraefikCollector(deps),
    ...createActiveUsersCollectors(deps),
  ];
}
