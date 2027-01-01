import {
  OVERVIEW_ENVS,
  SERVICE_RANGES,
  type OverviewEnv,
  type ServiceRange,
  type ServiceResponse,
} from "@satlink/shared";
import type { CollectorStatusSource } from "../collector/status.js";
import { coalesced } from "../lib/coalesced.js";
import { ROUTER_ALIASES, type RouterAliases } from "../overview/router-aliases.js";
import { splitTarget } from "../overview/shape.js";
import { clock, type Db } from "../store/types.js";
import { buildService } from "./build.js";
import { readServiceSnapshot } from "./read.js";

export interface ServiceSource {
  /** Whether `name` is a registered service. The route asks first, so an unknown name never reaches the cache or the store. */
  known(name: string): boolean;
  /** `name` must be known. */
  get(name: string, env: OverviewEnv, range: ServiceRange): Promise<ServiceResponse>;
  /** The cache's current and largest size, for the test that proves it is bounded by the registered list. */
  cache: { size: () => number; limit: number };
}

export const READ_TIMEOUT_MS = 8_000;

/**
 * Longer than the Overview's 10 s: the drill-down is opened on purpose and reads a week of probe
 * history, so a few seconds' staleness costs nothing and a burst of tabs costs one build.
 * `generatedAt` stays the build time, so a cached response says how old it is.
 */
export const SERVICE_CACHE_TTL_MS = 15_000;

export interface ServiceDeps {
  db: Db;
  collectors: Pick<CollectorStatusSource, "list">;
  /** The probe's target list: the registered services are exactly the names in it, `-dev` stripped. */
  targets: readonly string[];
  /** Router name to target; the checked-in table unless a test supplies its own. */
  routerAliases?: RouterAliases;
  /** How long a built response is served again; a parameter only so tests can move it. */
  cacheTtlMs?: number;
}

/**
 * The drill-down of one service (`build.ts` shapes it). The cache is keyed by (env, range, name) and holds
 * at most one entry per registered service, env and preset, so its size is bounded by the target list and
 * not by what clients ask for: the route turns an unknown name away before it gets here.
 */
export function createServices(deps: ServiceDeps): ServiceSource {
  const aliases = deps.routerAliases ?? ROUTER_ALIASES;
  const faces = new Map<string, { prod?: string; dev?: string }>();
  for (const target of deps.targets) {
    const { service, env } = splitTarget(target);
    faces.set(service, { ...faces.get(service), [env]: target });
  }

  const limit = faces.size * OVERVIEW_ENVS.length * SERVICE_RANGES.length;
  const cached = coalesced<ServiceResponse>({
    ttlMs: deps.cacheTtlMs ?? SERVICE_CACHE_TTL_MS,
    timeoutMs: READ_TIMEOUT_MS,
    maxEntries: limit,
    build: async (key) => {
      // Env and range names never contain a colon, so the first two split the key.
      const [env, range, ...rest] = key.split(":") as [OverviewEnv, ServiceRange, ...string[]];
      const name = rest.join(":");
      const targets = faces.get(name)!;
      const now = clock.now();
      const [list, read] = await Promise.all([
        deps.collectors.list(),
        readServiceSnapshot(deps.db, now, name, targets, aliases, range),
      ]);
      return buildService(
        {
          now,
          statuses: new Map(list.map((c) => [c.name, c])),
          name,
          targets,
          routerAliases: aliases,
          range,
          ...read,
        },
        env,
      );
    },
  });

  return {
    known: (name) => faces.has(name),
    get: (name, env, range) => cached(`${env}:${range}:${name}`),
    cache: { size: cached.size, limit },
  };
}
