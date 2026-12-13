import { CONTAINER_MEMORY_METRIC, HOST_METRIC, BOX_RANGE_SPECS } from "@satlink/shared";
import type { BoxRange } from "@satlink/shared";
import { sql } from "drizzle-orm";
import { iso, list, readDisk, readLatest, READ_WINDOW_MS } from "../overview/read.js";
import { latestKey } from "../overview/shape.js";
import { DAY_MS, floorToHour, HOUR_MS, type Db } from "../store/types.js";
import { chartSeries, seriesKeyOf, type SeriesKey } from "./series.js";
import type { BoxStoreSnapshot, SeriesBucket } from "./types.js";
import { GPU_TEMP_LABELS } from "./sensors.js";

// Store reads of The box. Every value that reaches SQL is a bound parameter, and every subject
// and metric comes from this build or from what a collector stored, never from request text.

export const GROWTH_WINDOW_MS = 30 * DAY_MS;
export const TREND_WINDOW_MS = 7 * DAY_MS;

const TEMP_METRICS = [HOST_METRIC.tempC, ...Object.keys(GPU_TEMP_LABELS)];

const BOX_METRICS = [
  ...TEMP_METRICS,
  HOST_METRIC.cpuBusyPercent,
  HOST_METRIC.load1m,
  HOST_METRIC.load5m,
  HOST_METRIC.load15m,
  HOST_METRIC.uptimeS,
  HOST_METRIC.gpuBusyPercent,
  HOST_METRIC.gpuPowerW,
  HOST_METRIC.gpuFanRpm,
  HOST_METRIC.gpuMemUsedBytes,
  HOST_METRIC.gpuMemTotalBytes,
  HOST_METRIC.memUsedBytes,
  HOST_METRIC.memTotalBytes,
  HOST_METRIC.diskUsedBytes,
  HOST_METRIC.diskTotalBytes,
  HOST_METRIC.diskDeviceId,
  HOST_METRIC.backupResult,
  HOST_METRIC.backupLastSuccessEpochS,
  CONTAINER_MEMORY_METRIC.usageBytes,
  CONTAINER_MEMORY_METRIC.limitBytes,
];

async function readTempMax(db: Db, now: Date): Promise<Map<string, number>> {
  const rows = await db.execute<{ subject: string; metric: string; max: number }>(sql`
    SELECT subject, metric, max(value) AS max FROM samples
    WHERE ts >= ${iso(new Date(now.getTime() - READ_WINDOW_MS))}::timestamptz
      AND ts <= ${iso(now)}::timestamptz AND metric IN (${list(TEMP_METRICS)})
    GROUP BY subject, metric
  `);
  return new Map(rows.map((r) => [latestKey(r.subject, r.metric), r.max]));
}

interface BucketRow extends Record<string, unknown> {
  subject: string;
  metric: string;
  bucket: number;
  mean: number;
  max: number;
}

/** Buckets shorter than an hour: only raw samples are fine enough. */
function rawBuckets(
  db: Db,
  keys: readonly SeriesKey[],
  bucketSeconds: number,
  from: Date,
  now: Date,
) {
  return db.execute<BucketRow>(sql`
    SELECT subject, metric,
           floor(extract(epoch FROM ts) / ${bucketSeconds}::int)::float8 AS bucket,
           avg(value) AS mean, max(value) AS max
    FROM samples
    WHERE subject IN (${list(keys.map((k) => k.subject))})
      AND metric IN (${list(keys.map((k) => k.metric))})
      AND ts >= ${iso(from)}::timestamptz AND ts <= ${iso(now)}::timestamptz
    GROUP BY subject, metric, 3
  `);
}

/**
 * Buckets of whole hours: the hourly rollups, then raw samples for the hours each series has no
 * rollup of yet (the job runs behind the slowest collector, and the running hour is never taken
 * from a rollup). Relies on the job rolling hours in order: nothing before a series' newest rollup
 * is waiting. A series' raw rows are one to a heap page, so 30 days of them is a page per minute
 * per series (SATL-178).
 */
function rolledBuckets(
  db: Db,
  keys: readonly SeriesKey[],
  bucketSeconds: number,
  from: Date,
  now: Date,
) {
  const start = sql`${iso(from)}::timestamptz`;
  const runningHour = sql`${iso(floorToHour(now))}::timestamptz`;
  const wanted = sql.join(
    keys.map((k) => sql`(${k.subject}::text, ${k.metric}::text)`),
    sql`, `,
  );
  // LATERAL with OFFSET 0 keeps each series a primary key range read whatever the planner guesses
  // about a bound it only learns from the row.
  return db.execute<BucketRow>(sql`
    WITH series AS (
      SELECT k.subject, k.metric, coalesce(
        (SELECT r.hour_start + interval '1 hour' FROM hourly_rollups r
          WHERE r.subject = k.subject AND r.metric = k.metric
            AND r.hour_start >= ${start} AND r.hour_start < ${runningHour}
          ORDER BY r.hour_start DESC LIMIT 1),
        ${start}) AS raw_from
      FROM (VALUES ${wanted}) AS k(subject, metric)
    ), parts AS (
      SELECT s.subject, s.metric, r.hour_start AS at, r.n, r.sum_value AS sum, r.max_value AS max
      FROM series s CROSS JOIN LATERAL (
        SELECT hour_start, n, sum_value, max_value FROM hourly_rollups
        WHERE subject = s.subject AND metric = s.metric
          AND hour_start >= ${start} AND hour_start < s.raw_from
        OFFSET 0
      ) r
      UNION ALL
      SELECT s.subject, s.metric, t.ts, 1, t.value, t.value
      FROM series s CROSS JOIN LATERAL (
        SELECT ts, value FROM samples
        WHERE subject = s.subject AND metric = s.metric
          AND ts >= s.raw_from AND ts <= ${iso(now)}::timestamptz
        OFFSET 0
      ) t
    )
    SELECT subject, metric,
           floor(extract(epoch FROM at) / ${bucketSeconds}::int)::float8 AS bucket,
           sum(sum) / sum(n) AS mean, max(max) AS max
    FROM parts
    GROUP BY subject, metric, 3
  `);
}

/** The charts' buckets. Each series is found by the primary key (subject, metric, time). */
async function readBuckets(
  db: Db,
  now: Date,
  range: BoxRange,
  keys: readonly SeriesKey[],
): Promise<Map<string, SeriesBucket[]>> {
  const { bucketSeconds, buckets } = BOX_RANGE_SPECS[range];
  const first = Math.floor(now.getTime() / 1000 / bucketSeconds) - buckets + 1;
  const from = new Date(first * bucketSeconds * 1000);
  const read = bucketSeconds * 1000 < HOUR_MS ? rawBuckets : rolledBuckets;
  const rows = await read(db, keys, bucketSeconds, from, now);
  const out = new Map<string, SeriesBucket[]>();
  for (const r of rows) {
    const key = latestKey(r.subject, r.metric);
    const series = out.get(key) ?? [];
    series.push({ bucket: Number(r.bucket), mean: r.mean, max: r.max });
    out.set(key, series);
  }
  return out;
}

/** Each series' first stored moment: raw rows are pruned after 30 days, rollups never are. */
async function readFirstSeen(db: Db, keys: readonly SeriesKey[]): Promise<Map<string, Date>> {
  const found = await Promise.all(
    keys.map(async (k) => {
      const [row] = await db.execute<{ first_ms: number | null }>(sql`
        SELECT (extract(epoch FROM least(
          (SELECT ts FROM samples WHERE subject = ${k.subject} AND metric = ${k.metric}
            ORDER BY ts LIMIT 1),
          (SELECT hour_start FROM hourly_rollups
            WHERE subject = ${k.subject} AND metric = ${k.metric} ORDER BY hour_start LIMIT 1)
        )) * 1000)::float8 AS first_ms
      `);
      return [seriesKeyOf(k), row?.first_ms ?? null] as const;
    }),
  );
  return new Map(found.flatMap(([key, ms]) => (ms === null ? [] : [[key, new Date(ms)]])));
}

async function readGrowthBase(
  db: Db,
  now: Date,
  mounts: readonly string[],
): Promise<BoxStoreSnapshot["growthBase"]> {
  const rows = await db.execute<{ subject: string; at_ms: number; value: number }>(sql`
    SELECT DISTINCT ON (subject) subject, (extract(epoch FROM hour_start) * 1000)::float8 AS at_ms,
           sum_value / n AS value
    FROM hourly_rollups
    WHERE subject IN (${list(mounts.map((m) => `host:${m}`))})
      AND metric = ${HOST_METRIC.diskUsedBytes}
      AND hour_start >= ${iso(new Date(now.getTime() - GROWTH_WINDOW_MS))}::timestamptz
    ORDER BY subject, hour_start
  `);
  return new Map(rows.map((r) => [r.subject, { at: new Date(r.at_ms), value: r.value }]));
}

/**
 * A week of hourly rollups for the named containers: about 170 rows each, not 10,000 raw ones.
 * Naming them lets the primary key find them: by metric alone it reads every rollup ever kept.
 */
async function readContainerHours(
  db: Db,
  now: Date,
  names: readonly string[],
): Promise<BoxStoreSnapshot["containerHours"]> {
  if (names.length === 0) return [];
  const from = new Date(Math.floor(now.getTime() / HOUR_MS) * HOUR_MS - TREND_WINDOW_MS);
  const rows = await db.execute<{ subject: string; hour: number; n: number; sum: number }>(sql`
    SELECT subject, floor(extract(epoch FROM hour_start) / 3600)::float8 AS hour, n,
           sum_value AS sum
    FROM hourly_rollups
    WHERE subject IN (${list(names)}) AND metric = ${CONTAINER_MEMORY_METRIC.usageBytes}
      AND hour_start >= ${iso(from)}::timestamptz
  `);
  return rows.map((r) => ({ subject: r.subject, hourIdx: Number(r.hour), n: r.n, sum: r.sum }));
}

/** Everything one box page needs from the store; pure shaping is `build.ts`. */
export async function readBox(
  db: Db,
  now: Date,
  range: BoxRange,
  mounts: readonly string[],
): Promise<Omit<BoxStoreSnapshot, "now" | "range" | "statuses" | "mounts">> {
  // The latest samples decide which series the charts read.
  const latest = await readLatest(
    db,
    new Date(now.getTime() - READ_WINDOW_MS),
    undefined,
    BOX_METRICS,
  );
  const keys = chartSeries(latest);
  const containers = [...latest.values()]
    .filter((r) => r.metric === CONTAINER_MEMORY_METRIC.usageBytes)
    .map((r) => r.subject);
  const [disks, tempMax, series, firstSeen, growthBase, containerHours] = await Promise.all([
    Promise.all(mounts.map(async (m) => [m, await readDisk(db, m, now)] as const)),
    readTempMax(db, now),
    readBuckets(db, now, range, keys),
    readFirstSeen(db, keys),
    readGrowthBase(db, now, mounts),
    readContainerHours(db, now, containers),
  ]);
  return {
    latest,
    diskDaily: new Map(disks),
    tempMax,
    series,
    firstSeen,
    growthBase,
    containerHours,
  };
}
