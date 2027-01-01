import {
  SERVICE_CHART_SETTLE_MS,
  SERVICE_RANGE_SPECS,
  type ChartPoint,
  type ChartWindow,
  type ServiceRange,
} from "@satlink/shared";
import { METRIC } from "../store/types.js";
import type { ChartRow } from "./types.js";

const MINUTE_MS = 60_000;

export interface ChartGrid extends ChartWindow {
  /** Whole buckets since the epoch of the first bucket. */
  first: number;
  buckets: number;
}

/**
 * The window of a preset: `buckets` of `bucketSeconds` counted back from now on the epoch grid, the
 * last one the bucket still filling (as the box's `readBuckets`).
 */
export function chartGrid(range: ServiceRange, now: Date): ChartGrid {
  const { bucketSeconds, buckets } = SERVICE_RANGE_SPECS[range];
  const first = Math.floor(now.getTime() / 1000 / bucketSeconds) - buckets + 1;
  return {
    range,
    bucketSeconds,
    first,
    buckets,
    from: new Date(first * bucketSeconds * 1000).toISOString(),
    to: new Date((first + buckets) * bucketSeconds * 1000).toISOString(),
  };
}

/**
 * The newest minute start the chart reads: a minute is settled when `minuteStart + settle <= now`.
 * Samples are stamped with their minute's start, so this is also the upper bound of the SQL read.
 */
export const settleLine = (now: Date): Date => new Date(now.getTime() - SERVICE_CHART_SETTLE_MS);

/** How many of a bucket's minutes are settled at `now`: a function of the clock alone. */
export function settledMinutes(startMs: number, bucketSeconds: number, now: Date): number {
  const last = Math.floor((settleLine(now).getTime() - startMs) / MINUTE_MS);
  return Math.max(0, Math.min(bucketSeconds / 60, last + 1));
}

/**
 * The points of one target's chart from its routers' rows (`chartRows`, already attributed).
 *
 * A bucket with no settled minute is `pending`; with settled minutes and no `requests` row it is a
 * gap; requests summing to 0 are a measured zero. The rate is the summed requests of all routers
 * over the bucket's observed minutes (the largest count of `requests` samples of any one router),
 * so a router that appears late adds its requests but not minutes it did not observe.
 */
export function assembleChart(rows: readonly ChartRow[], grid: ChartGrid, now: Date): ChartPoint[] {
  const byBucket = new Map<number, ChartRow[]>();
  for (const r of rows) {
    const list = byBucket.get(r.bucket);
    if (list) list.push(r);
    else byBucket.set(r.bucket, [r]);
  }
  return Array.from({ length: grid.buckets }, (_, i): ChartPoint => {
    const idx = grid.first + i;
    const startMs = idx * grid.bucketSeconds * 1000;
    const at = new Date(startMs).toISOString();
    const of = settledMinutes(startMs, grid.bucketSeconds, now);
    if (of === 0) {
      const pending = { kind: "unavailable", reason: "pending" } as const;
      return { at, p95: pending, requestRate: pending, errors5xx: pending };
    }
    const here = byBucket.get(idx) ?? [];
    const metricRows = (metric: string) => here.filter((r) => r.metric === metric);
    const p95 = metricRows(METRIC.latencyP95Ms);
    const req = metricRows(METRIC.requests);
    const errs = metricRows(METRIC.errors5xx);
    const gap = { kind: "unavailable", reason: "no_samples" } as const;
    return {
      at,
      p95:
        p95.length === 0
          ? gap
          : {
              kind: "value",
              ms: Math.max(...p95.map((r) => r.max)),
              minutes: Math.max(...p95.map((r) => r.n)),
            },
      requestRate:
        req.length === 0
          ? gap
          : {
              kind: "value",
              perMinute: req.reduce((a, r) => a + r.sum, 0) / Math.max(...req.map((r) => r.n)),
              minutes: Math.max(...req.map((r) => r.n)),
              of,
            },
      errors5xx:
        errs.length === 0 ? gap : { kind: "value", count: errs.reduce((a, r) => a + r.sum, 0) },
    };
  });
}
