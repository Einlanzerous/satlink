import { and, asc, eq, gte, lt, sql } from "drizzle-orm";
import { hourlyRollups } from "../schema";
import { HOUR_MS, WEIGHTED_BY, type Db } from "./types";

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
 * (subject, metric, hour_start). Idempotent: a re-run recomputes from the raw rows
 * and overwrites, so it can heal an hour after a late sample or a backfill. An hour
 * with no samples writes nothing (no row is not a row of zeros).
 *
 * Call it only for an hour that has ended; rolling a running hour is harmless but
 * incomplete until re-run.
 */
export async function rollupHour(db: Db, hourStart: Date): Promise<number> {
  if (!Number.isFinite(hourStart.getTime()) || hourStart.getTime() % HOUR_MS !== 0) {
    throw new Error(`hourStart must be on a UTC hour boundary, got ${String(hourStart)}`);
  }
  const from = hourStart.toISOString();
  const weights = sql.join(
    Object.entries(WEIGHTED_BY).map(([m, w]) => sql`(${m}::text, ${w}::text)`),
    sql`, `,
  );

  // One statement so the hour is read at a single snapshot. `w` pairs each weighted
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
      SELECT p.subject, p.metric,
             sum(p.value * r.value) AS weighted_sum, sum(r.value) AS weight_sum
      FROM (VALUES ${weights}) AS m(metric, weight_metric)
      JOIN samples p ON p.metric = m.metric
        AND p.ts >= ${from}::timestamptz AND p.ts < ${from}::timestamptz + interval '1 hour'
      JOIN samples r ON r.subject = p.subject AND r.metric = m.weight_metric AND r.ts = p.ts
      GROUP BY p.subject, p.metric
    )
    INSERT INTO hourly_rollups
      (subject, metric, hour_start, n, min_value, max_value, sum_value, weighted_sum, weight_sum)
    SELECT agg.subject, agg.metric, ${from}::timestamptz, agg.n,
           agg.min_value, agg.max_value, agg.sum_value, w.weighted_sum, w.weight_sum
    FROM agg LEFT JOIN w ON w.subject = agg.subject AND w.metric = agg.metric
    ON CONFLICT (subject, metric, hour_start) DO UPDATE SET
      n = EXCLUDED.n, min_value = EXCLUDED.min_value, max_value = EXCLUDED.max_value,
      sum_value = EXCLUDED.sum_value, weighted_sum = EXCLUDED.weighted_sum,
      weight_sum = EXCLUDED.weight_sum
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
