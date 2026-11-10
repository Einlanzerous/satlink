import { sql } from "drizzle-orm";
import type { Database } from "../db";

/** What store functions take: the drizzle handle from `createDatabase`. */
export type Db = Database["db"];

/**
 * Metric names the rollup knows about. Collectors must emit these exact names for
 * latency: the Traefik collector (SATL-21) writes per-router, per-minute samples.
 */
export const METRIC = {
  requests: "requests",
  latencyP50Ms: "latency_p50_ms",
  latencyP95Ms: "latency_p95_ms",
  /** 5xx responses in the minute; written for every minute with a request (docs/collectors/traefik.md). */
  errors5xx: "errors_5xx",
  /** WebSocket upgrades per minute; written only for a minute that had one (docs/collectors/traefik.md). */
  wsUpgrades: "ws_upgrades",
} as const;

/**
 * Metrics whose hourly mean must be weighted, and the metric supplying the weight.
 * An unweighted mean of per-minute medians lets a 3am minute with two requests count
 * as much as a noon minute with two thousand.
 */
export const WEIGHTED_BY: Readonly<Record<string, string>> = {
  [METRIC.latencyP50Ms]: METRIC.requests,
};

export const HOUR_MS = 3_600_000;

/**
 * `(metric, weight_metric)` rows for a SQL VALUES list. WEIGHTED_BY is never empty
 * (an empty VALUES is a syntax error); this fails loudly if someone empties it.
 */
export function weightPairsSql() {
  const entries = Object.entries(WEIGHTED_BY);
  if (entries.length === 0) throw new Error("WEIGHTED_BY must not be empty");
  return sql.join(
    entries.map(([m, w]) => sql`(${m}::text, ${w}::text)`),
    sql`, `,
  );
}

/**
 * The store's one wall clock. Insert's write horizon and retention's cutoff are only
 * consistent when they read the same clock, so neither takes a caller-supplied "now"
 * (a backdated or future one defeats the invariant). Only tests replace it, and must
 * restore it.
 */
export const clock = { now: (): Date => new Date() };

/** Samples dated further ahead than this are refused (a skewed collector clock). */
export const FUTURE_TOLERANCE_MS = HOUR_MS;

export const DAY_MS = 86_400_000;

/** Raw samples are pruned once their hour is older than this and rolled up. */
export const RAW_RETENTION_DAYS = 30;

/**
 * Samples older than this are refused at insert. One day short of retention on
 * purpose: no write can ever target an hour that retention may be deleting, so a
 * pruned hour can never grow new raw rows (which would be rolled up wrongly or
 * deleted uncounted). The one-day gap is also the clock-skew tolerance between the
 * process that inserts and the one that prunes.
 */
export const WRITE_HORIZON_DAYS = 29;

export const floorToHour = (d: Date): Date => new Date(d.getTime() - (d.getTime() % HOUR_MS));

/** Bound on |value|, mirrored by the samples_value_range CHECK. */
export const MAX_ABS_VALUE = 1e15;
