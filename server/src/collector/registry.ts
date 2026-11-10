import type { Env } from "../env";
import type { Db } from "../store/types";
import { createPostgresCollector } from "./collectors/postgres/index";
import type { Collector } from "./types";
import { createProbeDockerCollectors } from "./collectors/probe-docker/index";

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
  ];
}
