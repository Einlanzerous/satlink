import { sql } from "drizzle-orm";
import type { Db } from "./types";

export const RAW_RETENTION_DAYS = 30;
export const RUNS_KEPT_PER_COLLECTOR = 500;

const DAY_MS = 86_400_000;

/**
 * Delete raw samples older than 30 days, but only an hour of a series whose rollup
 * row exists AND counts exactly the raw rows still present (n matches). The count
 * check is what protects a late sample or backfill that landed after the hour was
 * rolled up: that hour stays raw until `rollupHour` is re-run for it, instead of
 * vanishing without ever being counted. Rollups are never deleted. The cutoff is
 * floored to a UTC hour so an hour is kept or dropped whole.
 *
 * Also trims each collector's run history to its latest RUNS_KEPT_PER_COLLECTOR.
 */
export async function applyRetention(
  db: Db,
  now: Date,
): Promise<{ deletedSamples: number; trimmedRuns: number }> {
  const cutoff = new Date(now.getTime() - RAW_RETENTION_DAYS * DAY_MS).toISOString();

  // Driven from the old raw rows (few, at steady state) rather than from every
  // rollup ever written, so the cost does not grow with the years of history.
  const deleted = await db.execute(sql`
    WITH ready AS (
      SELECT d.subject, d.metric, d.h
      FROM (
        SELECT subject, metric, date_trunc('hour', ts, 'UTC') AS h, count(*) AS c
        FROM samples
        WHERE ts < date_trunc('hour', ${cutoff}::timestamptz, 'UTC')
        GROUP BY 1, 2, 3
      ) d
      JOIN hourly_rollups r
        ON r.subject = d.subject AND r.metric = d.metric AND r.hour_start = d.h AND r.n = d.c
    ), gone AS (
      DELETE FROM samples s USING ready
      WHERE s.subject = ready.subject AND s.metric = ready.metric
        AND s.ts >= ready.h AND s.ts < ready.h + interval '1 hour'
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

  return {
    deletedSamples: Number(deleted[0]?.n ?? 0),
    trimmedRuns: Number(trimmed[0]?.n ?? 0),
  };
}
