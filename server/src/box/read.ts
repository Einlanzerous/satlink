import { CONTAINER_MEMORY_METRIC, HOST_METRIC, BOX_RANGE_SPECS } from "@satlink/shared";
import type { BoxRange } from "@satlink/shared";
import { sql } from "drizzle-orm";
import { iso, list, readDisk, readLatest, READ_WINDOW_MS } from "../overview/read.js";
import { latestKey } from "../overview/shape.js";
import { DAY_MS, HOUR_MS, type Db } from "../store/types.js";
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

/**
 * The charts' buckets from raw samples: the longest range is 30 days, which is exactly what
 * retention keeps raw. Each series is found by the primary key (subject, metric, ts).
 */
async function readBuckets(
  db: Db,
  now: Date,
  range: BoxRange,
  keys: readonly SeriesKey[],
): Promise<Map<string, SeriesBucket[]>> {
  const { bucketSeconds, buckets } = BOX_RANGE_SPECS[range];
  const first = Math.floor(now.getTime() / 1000 / bucketSeconds) - buckets + 1;
  const from = new Date(first * bucketSeconds * 1000);
  const rows = await db.execute<{
    subject: string;
    metric: string;
    bucket: number;
    mean: number;
    max: number;
  }>(sql`
    SELECT subject, metric,
           floor(extract(epoch FROM ts) / ${bucketSeconds}::int)::float8 AS bucket,
           avg(value) AS mean, max(value) AS max
    FROM samples
    WHERE subject IN (${list(keys.map((k) => k.subject))})
      AND metric IN (${list(keys.map((k) => k.metric))})
      AND ts >= ${iso(from)}::timestamptz AND ts <= ${iso(now)}::timestamptz
    GROUP BY subject, metric, 3
  `);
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

/** A week of hourly rollups for every container: about 170 rows each, not 10,000 raw ones. */
async function readContainerHours(db: Db, now: Date): Promise<BoxStoreSnapshot["containerHours"]> {
  const from = new Date(Math.floor(now.getTime() / HOUR_MS) * HOUR_MS - TREND_WINDOW_MS);
  const rows = await db.execute<{ subject: string; hour: number; n: number; sum: number }>(sql`
    SELECT subject, floor(extract(epoch FROM hour_start) / 3600)::float8 AS hour, n,
           sum_value AS sum
    FROM hourly_rollups
    WHERE metric = ${CONTAINER_MEMORY_METRIC.usageBytes}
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
  const [disks, tempMax, series, firstSeen, growthBase, containerHours] = await Promise.all([
    Promise.all(mounts.map(async (m) => [m, await readDisk(db, m, now)] as const)),
    readTempMax(db, now),
    readBuckets(db, now, range, keys),
    readFirstSeen(db, keys),
    readGrowthBase(db, now, mounts),
    readContainerHours(db, now),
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
