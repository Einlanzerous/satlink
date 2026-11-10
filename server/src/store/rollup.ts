import { and, asc, eq, gte, lt, max, sql } from "drizzle-orm";
import { hourlyRollups } from "../schema";
import { HOUR_MS, METRIC, weightPairsSql, type Db } from "./types";

export interface RollupRow {
  hourStart: Date;
  n: number;
  min: number;
  max: number;
  /** Plain mean of the minute values. */
  mean: number;
  /** Request-weighted mean (latency p50 only); null when there were no weights. */
  weightedMean: number | null;
}

/**
 * Roll one UTC hour of raw samples up to one row per series, upserting on
 * (subject, metric, hour_start). Returns how many rows were written or updated.
 *
 * The invariant: a rollup is only ever written from a complete set of raw rows for
 * its hour. Raw rows are append-only until retention deletes a series-hour whole, so
 * the raw count of a series-hour never shrinks while any raw remains, and a rollup's
 * `n` never legitimately decreases. An existing row is therefore overwritten only
 * when the recomputed `n` (and `weight_n`) is at least the stored one: re-running a
 * healthy hour is idempotent and heals a late sample or backfill, while a re-run
 * over a remainder (raw already pruned, which would replace 60 minutes of history
 * with one) is a no-op. Nothing can add raw rows to a pruned hour in the first
 * place, because insertSamples refuses samples past the write horizon.
 *
 * A series with no row yet is rolled for any hour, however old, which lets a
 * scheduler outage longer than the retention window recover (retention keeps
 * unrolled raw, so the rows are still there).
 *
 * An hour with no samples writes nothing (no row is not a row of zeros). Call it for
 * an hour that has ended; a running hour is incomplete until re-run.
 */
export async function rollupHour(db: Db, hourStart: Date): Promise<number> {
  if (!Number.isFinite(hourStart.getTime()) || hourStart.getTime() % HOUR_MS !== 0) {
    throw new Error(`hourStart must be on a UTC hour boundary, got ${String(hourStart)}`);
  }
  const from = hourStart.toISOString();
  const weights = weightPairsSql();

  // One statement, so the hour is read at a single snapshot. `w` pairs each weighted
  // metric's sample with the weight sample of the same series and minute; a minute
  // with a p50 but no request count is left out of the weighted sum (but not of n).
  const rows = await db.execute(sql`
    WITH agg AS (
      SELECT subject, metric, count(*)::int AS n,
             min(value) AS min_value, max(value) AS max_value, sum(value) AS sum_value
      FROM samples
      WHERE ts >= ${from}::timestamptz AND ts < ${from}::timestamptz + interval '1 hour'
      GROUP BY subject, metric
    ), w AS (
      SELECT p.subject, p.metric, count(*)::int AS weight_n,
             sum(p.value * r.value) AS weighted_sum, sum(r.value) AS weight_sum
      FROM (VALUES ${weights}) AS m(metric, weight_metric)
      JOIN samples p ON p.metric = m.metric
        AND p.ts >= ${from}::timestamptz AND p.ts < ${from}::timestamptz + interval '1 hour'
      JOIN samples r ON r.subject = p.subject AND r.metric = m.weight_metric AND r.ts = p.ts
      GROUP BY p.subject, p.metric
    )
    INSERT INTO hourly_rollups
      (subject, metric, hour_start, n, min_value, max_value, sum_value,
       weighted_sum, weight_sum, weight_n)
    SELECT agg.subject, agg.metric, ${from}::timestamptz, agg.n,
           agg.min_value, agg.max_value, agg.sum_value,
           w.weighted_sum, w.weight_sum, w.weight_n
    FROM agg LEFT JOIN w ON w.subject = agg.subject AND w.metric = agg.metric
    ON CONFLICT (subject, metric, hour_start) DO UPDATE SET
      n = EXCLUDED.n, min_value = EXCLUDED.min_value, max_value = EXCLUDED.max_value,
      sum_value = EXCLUDED.sum_value, weighted_sum = EXCLUDED.weighted_sum,
      weight_sum = EXCLUDED.weight_sum, weight_n = EXCLUDED.weight_n
    WHERE EXCLUDED.n >= hourly_rollups.n
      AND coalesce(EXCLUDED.weight_n, 0) >= coalesce(hourly_rollups.weight_n, 0)
    RETURNING 1
  `);
  return rows.length;
}

/** Hourly rollups with from <= hour_start < to, oldest first. Kept indefinitely. */
export async function rollupRange(
  db: Db,
  subject: string,
  metric: string,
  from: Date,
  to: Date,
): Promise<RollupRow[]> {
  const rows = await db
    .select()
    .from(hourlyRollups)
    .where(
      and(
        eq(hourlyRollups.subject, subject),
        eq(hourlyRollups.metric, metric),
        gte(hourlyRollups.hourStart, from),
        lt(hourlyRollups.hourStart, to),
      ),
    )
    .orderBy(asc(hourlyRollups.hourStart));
  return rows.map((r) => ({
    hourStart: r.hourStart,
    n: r.n,
    min: r.minValue,
    max: r.maxValue,
    mean: r.sumValue / r.n,
    weightedMean:
      r.weightedSum !== null && r.weightSum !== null && r.weightSum > 0
        ? r.weightedSum / r.weightSum
        : null,
  }));
}

/**
 * Per hour, the highest per-minute p95 latency. This is NOT the hour's p95 (that
 * cannot be derived from minute percentiles); it is an upper bound on how bad one
 * minute got, and the name says so. Use this rather than reading `max` off a
 * latency_p95_ms rollup yourself.
 */
export async function worstMinuteP95(
  db: Db,
  subject: string,
  from: Date,
  to: Date,
): Promise<Array<{ hourStart: Date; worstMinuteP95Ms: number }>> {
  const rows = await rollupRange(db, subject, METRIC.latencyP95Ms, from, to);
  return rows.map((r) => ({ hourStart: r.hourStart, worstMinuteP95Ms: r.max }));
}

/**
 * Per hour, the request-weighted mean of the per-minute p50 latencies: a typical
 * median, not the hour's median. Null for an hour with no request counts.
 */
export async function requestWeightedP50(
  db: Db,
  subject: string,
  from: Date,
  to: Date,
): Promise<Array<{ hourStart: Date; requestWeightedP50Ms: number | null }>> {
  const rows = await rollupRange(db, subject, METRIC.latencyP50Ms, from, to);
  return rows.map((r) => ({ hourStart: r.hourStart, requestWeightedP50Ms: r.weightedMean }));
}

/** The newest hour that has any rollup row, or null: where the scheduler resumes. */
export async function latestRolledHour(db: Db): Promise<Date | null> {
  const [row] = await db.select({ h: max(hourlyRollups.hourStart) }).from(hourlyRollups);
  return row?.h ?? null;
}
