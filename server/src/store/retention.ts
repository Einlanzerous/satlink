import { sql } from "drizzle-orm";
import { DAY_MS, RAW_RETENTION_DAYS, clock, floorToHour, weightPairsSql, type Db } from "./types";

export const RUNS_KEPT_PER_COLLECTOR = 500;

/**
 * Delete raw samples whose hour ended before now minus 30 days (floored to a UTC
 * hour, so an hour is kept or dropped whole), but only where the rows are exactly
 * the ones the rollup counted. Rollups are never deleted. Also trims each
 * collector's run history to its latest RUNS_KEPT_PER_COLLECTOR.
 *
 * Why "exactly": raw rows are append-only until this deletes them, so inside the
 * window a rollup whose `n` equals the raw count was computed from that same set of
 * rows (a count can only match if no row was added). A late sample therefore keeps
 * its hour raw until `rollupHour` is re-run. A weighted series also has to agree on
 * its weight pairs (`weight_n`), and a weight series (`requests`) is kept while a
 * dependent series (`latency_p50_ms`) in the same hour still has raw rows that are
 * not being deleted. After this runs for an hour nothing can add rows to it, because
 * insertSamples refuses samples older than 29 days; that, not the count, is what
 * stops a re-sent hour from being counted as the old one.
 *
 * `skippedHours` lists the UTC hours older than the cutoff that still hold raw rows
 * after this pass (no rollup yet, or a count or weight_n mismatch). Each is stuck
 * until `rollupHour` is run for it, so the scheduler re-rolls exactly these; left
 * alone they stay raw and grow the table.
 *
 * The cutoff reads the store clock, the same one insertSamples' write horizon reads;
 * a caller-supplied "now" could prune a live hour or disagree with the horizon.
 */
export async function applyRetention(
  db: Db,
): Promise<{ deletedSamples: number; trimmedRuns: number; skippedHours: Date[] }> {
  const cutoff = floorToHour(
    new Date(clock.now().getTime() - RAW_RETENTION_DAYS * DAY_MS),
  ).toISOString();
  const pairs = weightPairsSql();

  // Driven from the old raw rows (few, at steady state) rather than from every
  // rollup ever written, so the cost does not grow with the years of history.
  const deleted = await db.execute(sql`
      WITH ready AS (
        SELECT d.subject, d.metric, d.h
        FROM (
          SELECT s.subject, s.metric, date_trunc('hour', s.ts, 'UTC') AS h,
                 count(DISTINCT s.ts) AS c, count(w.ts) AS pairs
          FROM samples s
          LEFT JOIN (VALUES ${pairs}) AS m(metric, weight_metric) ON m.metric = s.metric
          LEFT JOIN samples w
            ON w.subject = s.subject AND w.metric = m.weight_metric AND w.ts = s.ts
          WHERE s.ts < ${cutoff}::timestamptz
          GROUP BY 1, 2, 3
        ) d
        JOIN hourly_rollups r
          ON r.subject = d.subject AND r.metric = d.metric AND r.hour_start = d.h
         AND r.n = d.c AND coalesce(r.weight_n, 0) = d.pairs
      ), deletable AS (
        SELECT ready.* FROM ready
        WHERE NOT EXISTS (
          SELECT 1 FROM (VALUES ${pairs}) AS m(metric, weight_metric)
          JOIN samples p ON p.metric = m.metric AND p.subject = ready.subject
            AND p.ts >= ready.h AND p.ts < ready.h + interval '1 hour'
          WHERE m.weight_metric = ready.metric
            AND NOT EXISTS (
              SELECT 1 FROM ready r2
              WHERE r2.subject = ready.subject AND r2.metric = m.metric AND r2.h = ready.h)
        )
      ), gone AS (
        DELETE FROM samples s USING deletable
        WHERE s.subject = deletable.subject AND s.metric = deletable.metric
          AND s.ts >= deletable.h AND s.ts < deletable.h + interval '1 hour'
        RETURNING 1
      )
      SELECT count(*)::int AS n FROM gone
    `);

  const trimmed = await db.execute(sql`
      WITH gone AS (
        DELETE FROM collector_runs
        WHERE id IN (
          SELECT id FROM (
            SELECT id, row_number() OVER (
              PARTITION BY collector ORDER BY started_at DESC, id DESC) AS rn
            FROM collector_runs
          ) ranked WHERE rn > ${RUNS_KEPT_PER_COLLECTOR}
        )
        RETURNING 1
      )
      SELECT count(*)::int AS n FROM gone
    `);

  const skipped = await db.execute(sql`
    SELECT DISTINCT date_trunc('hour', ts, 'UTC') AS h
    FROM samples WHERE ts < ${cutoff}::timestamptz ORDER BY h
  `);

  return {
    deletedSamples: Number(deleted[0]?.n ?? 0),
    trimmedRuns: Number(trimmed[0]?.n ?? 0),
    skippedHours: skipped.map((r) => new Date(r.h as string | Date)),
  };
}
