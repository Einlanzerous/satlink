import {
  ACTIVE_USERS_METRIC,
  CONTAINER_MEMORY_METRIC,
  DOCKER_METRIC,
  HOST_METRIC,
  PROBE_METRIC,
} from "@satlink/shared";
import { sql } from "drizzle-orm";
import { METRICS as LEDGER_METRIC } from "../collector/collectors/ledger/matrix.js";
import { rollupRange } from "../store/rollup.js";
import { DAY_MS, HOUR_MS, METRIC, type Db } from "../store/types.js";
import type { DailyDiskPoint } from "../forecast.js";
import { LLM_METRIC, LLM_SUBJECT } from "../collector/collectors/llm-usage/metrics.js";
import type { Latest, LedgerRow, LlmUsageRun, Snapshot, TrafficRow } from "./types.js";
import { dailyDiskSeries, latestKey } from "./shape.js";

/**
 * How far back "the latest sample of a series" looks. Rows are found by time (the BRIN index on
 * `ts`), not by series, so this bounds every read; a series silent for longer reads as
 * `no_samples`, which is also what a collector gone for a day should look like.
 */
export const READ_WINDOW_MS = DAY_MS;
/** Disk forecast history: the fit wants 30 days of the segment since the last cleanup. */
const DISK_HISTORY_DAYS = 120;
/** The traffic columns summarise this much data, ending at the series' own newest sample. */
export const TRAFFIC_WINDOW_MS = HOUR_MS;

// postgres-js hands a raw query's timestamps back as text; epoch milliseconds are unambiguous.
export const iso = (d: Date) => d.toISOString();
export const list = (xs: readonly string[]) =>
  sql.join(
    xs.map((x) => sql`${x}`),
    sql`, `,
  );

const LATEST_METRICS = [
  PROBE_METRIC.state,
  DOCKER_METRIC.restartCount,
  DOCKER_METRIC.startedAtS,
  CONTAINER_MEMORY_METRIC.usageBytes,
  CONTAINER_MEMORY_METRIC.limitBytes,
  HOST_METRIC.diskUsedBytes,
  HOST_METRIC.diskTotalBytes,
  HOST_METRIC.diskDeviceId,
  HOST_METRIC.memUsedBytes,
  HOST_METRIC.memTotalBytes,
  HOST_METRIC.gpuMemUsedBytes,
  HOST_METRIC.gpuMemTotalBytes,
  HOST_METRIC.backupResult,
  HOST_METRIC.backupLastSuccessEpochS,
  ACTIVE_USERS_METRIC.watchingNow,
  ACTIVE_USERS_METRIC.activeLast15m,
];

/** `subjects` narrows the read to those series' owners (the drill-down); omitted reads every subject. */
export async function readLatest(
  db: Db,
  from: Date,
  subjects?: readonly string[],
  metrics: readonly string[] = LATEST_METRICS,
): Promise<Latest> {
  const rows = await db.execute<{
    subject: string;
    metric: string;
    ts_ms: number;
    value: number;
    labels: Record<string, unknown> | null;
  }>(sql`
    SELECT DISTINCT ON (subject, metric) subject, metric, (extract(epoch FROM ts) * 1000)::float8 AS ts_ms, value, labels
    FROM samples
    WHERE ts >= ${iso(from)}::timestamptz AND metric IN (${list(metrics)})
      ${subjects ? sql`AND subject IN (${list(subjects)})` : sql``}
    ORDER BY subject, metric, ts DESC
  `);
  return new Map(
    rows.map(({ ts_ms, ...r }) => [latestKey(r.subject, r.metric), { ...r, ts: new Date(ts_ms) }]),
  );
}

/** Per hour and probe state, how many probe samples: the bars and the trend are built from it. */
async function readProbeHistory(db: Db, from: Date) {
  // Epoch hours, not date_trunc: the session time zone must not decide where an hour starts.
  const rows = await db.execute<{ subject: string; hour: number; value: number; n: number }>(sql`
    SELECT subject, floor(extract(epoch FROM ts) / 3600)::float8 AS hour, value, count(*)::int AS n
    FROM samples
    WHERE metric = ${PROBE_METRIC.state} AND ts >= ${iso(from)}::timestamptz
    GROUP BY 1, 2, 3
  `);
  return rows.map((r) => ({ subject: r.subject, hourIdx: Number(r.hour), value: r.value, n: r.n }));
}

/**
 * Per router and metric, the requests / worst p95 over the hour of data that ends at the
 * series' own newest sample (so a stopped collector's last hour is still shown, with its age).
 */
export async function readTraffic(
  db: Db,
  from: Date,
  /** Router names (before the `@`) to keep; omitted keeps every router. */
  routers?: readonly string[],
): Promise<TrafficRow[]> {
  const rows = await db.execute<{
    subject: string;
    metric: string;
    n: number;
    max: number;
    sum: number;
    last_ms: number;
  }>(sql`
    WITH newest AS (
      SELECT subject, metric, max(ts) AS last FROM samples
      WHERE ts >= ${iso(from)}::timestamptz
        AND metric IN (${list([METRIC.requests, METRIC.latencyP95Ms])})
        ${routers ? sql`AND split_part(subject, '@', 1) IN (${list(routers)})` : sql``}
      GROUP BY subject, metric
    )
    SELECT s.subject, s.metric, count(*)::int AS n, max(s.value) AS max, sum(s.value) AS sum,
           (extract(epoch FROM n.last) * 1000)::float8 AS last_ms
    FROM samples s JOIN newest n USING (subject, metric)
    WHERE s.ts >= ${iso(from)}::timestamptz
      AND s.ts <= n.last
      AND s.ts > n.last - (${TRAFFIC_WINDOW_MS / 1000}::int * interval '1 second')
    GROUP BY s.subject, s.metric, n.last
  `);
  return rows.map(({ last_ms, ...r }) => ({ ...r, last: new Date(last_ms) }));
}

/**
 * The ledger's newest run as one consistent snapshot: every ledger sample of a run carries the
 * same timestamp, so reading exactly that timestamp cannot mix services from two runs or keep a
 * service the matrix has since dropped.
 */
export async function readLedger(db: Db, from: Date): Promise<Snapshot["ledger"]> {
  const [newest] = await db.execute<{ ts_ms: number | null }>(sql`
    SELECT (extract(epoch FROM max(ts)) * 1000)::float8 AS ts_ms FROM samples
    WHERE subject = 'ledger' AND metric = ${LEDGER_METRIC.services} AND ts >= ${iso(from)}::timestamptz
  `);
  if (newest?.ts_ms == null) return null;
  const ts = new Date(newest.ts_ms);
  const rows = await db.execute<LedgerRow>(sql`
    SELECT subject, metric, value, labels FROM samples
    WHERE ts = ${iso(ts)}::timestamptz AND metric IN (${list([
      LEDGER_METRIC.state,
      LEDGER_METRIC.releasesAhead,
      LEDGER_METRIC.aheadSinceTs,
    ])})
  `);
  return { ts, rows: [...rows] };
}

/**
 * The newest `llm-usage` run as one snapshot: every sample of a run carries the run's timestamp, so
 * reading exactly that timestamp cannot keep a model or a p95 an older run wrote.
 */
export async function readLlmUsage(db: Db, from: Date): Promise<LlmUsageRun | null> {
  const [newest] = await db.execute<{ ts_ms: number | null }>(sql`
    SELECT (extract(epoch FROM max(ts)) * 1000)::float8 AS ts_ms FROM samples
    WHERE subject = ${LLM_SUBJECT} AND metric = ${LLM_METRIC.callsToday} AND ts >= ${iso(from)}::timestamptz
  `);
  if (newest?.ts_ms == null) return null;
  const ts = new Date(newest.ts_ms);
  const rows = await db.execute<LedgerRow>(sql`
    SELECT subject, metric, value, labels FROM samples
    WHERE ts = ${iso(ts)}::timestamptz AND metric IN (${list(Object.values(LLM_METRIC))})
  `);
  return { ts, rows: [...rows] };
}

export async function readDisk(db: Db, mount: string, now: Date): Promise<DailyDiskPoint[]> {
  const rows = await rollupRange(
    db,
    `host:${mount}`,
    HOST_METRIC.diskUsedBytes,
    new Date(now.getTime() - DISK_HISTORY_DAYS * DAY_MS),
    now,
  );
  return dailyDiskSeries(rows);
}

/** Everything one overview needs from the store, read concurrently; pure shaping is `build.ts`. */
export async function readSnapshot(
  db: Db,
  now: Date,
  mounts: readonly string[],
): Promise<
  Omit<
    Snapshot,
    | "now"
    | "statuses"
    | "targets"
    | "mounts"
    | "routerAliases"
    | "intentionalRouters"
    | "practices"
    | "evals"
    | "alerts"
  >
> {
  const from = new Date(now.getTime() - READ_WINDOW_MS);
  const [latest, probeHistory, traffic, ledger, llmUsage, disks] = await Promise.all([
    readLatest(db, from),
    readProbeHistory(db, from),
    readTraffic(db, from),
    readLedger(db, from),
    readLlmUsage(db, from),
    Promise.all(mounts.map(async (m) => [m, await readDisk(db, m, now)] as const)),
  ]);
  return { latest, probeHistory, traffic, ledger, llmUsage, diskDaily: new Map(disks) };
}
