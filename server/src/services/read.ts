import { PROBE_METRIC, type ServiceRange } from "@satlink/shared";
import { sql } from "drizzle-orm";
import { METRICS as LEDGER_METRIC } from "../collector/collectors/ledger/matrix.js";
import {
  iso,
  list,
  readLatest,
  readLedger,
  readTraffic,
  READ_WINDOW_MS,
} from "../overview/read.js";
import { routersFeeding, type RouterAliases } from "../overview/router-aliases.js";
import { DAY_MS, HOUR_MS, METRIC, type Db } from "../store/types.js";
import { chartGrid, settleLine } from "./chart.js";
import type { ChartRow, ProbeHistory, ServiceSnapshot, TrafficHour } from "./types.js";

// Store reads of one service. Every value that reaches SQL is a bound parameter, and the subjects
// are the probe's own target names (the route only accepts a name from that list), never request
// text. Postgres-js hands a raw query's timestamps back as text, so times are epoch milliseconds.

const WINDOW_7D_MS = 7 * DAY_MS;
const WINDOW_30D_MS = 30 * DAY_MS;

async function readProbeHistory(
  db: Db,
  now: Date,
  targets: readonly string[],
): Promise<Map<string, ProbeHistory>> {
  const from24 = new Date(now.getTime() - READ_WINDOW_MS);
  const from7 = new Date(now.getTime() - WINDOW_7D_MS);
  const from30 = new Date(now.getTime() - WINDOW_30D_MS);
  // Raw samples, not hourly rollups: a probe state is a code, and a rollup keeps only min, max and
  // sum, which cannot say how many of an hour's minutes were healthy. Raw is kept 30 days
  // (retention.ts), exactly the longest window; writes are refused past 29 days, so a series older
  // than that was only ever kept, never extended. One service is at most two series, found by the
  // primary key (subject, metric, ts), so a 30-day scan is about 86k rows. Samples dated after
  // `now` (a skewed collector clock, tolerated up to an hour by the store) are in no window.
  const counts = await db.execute<{
    subject: string;
    value: number;
    n24: number;
    n7: number;
    n30: number;
  }>(sql`
    SELECT subject, value,
           (count(*) FILTER (WHERE ts >= ${iso(from24)}::timestamptz))::int AS n24,
           (count(*) FILTER (WHERE ts >= ${iso(from7)}::timestamptz))::int AS n7,
           count(*)::int AS n30
    FROM samples
    WHERE metric = ${PROBE_METRIC.state} AND subject IN (${list(targets)})
      AND ts >= ${iso(from30)}::timestamptz AND ts <= ${iso(now)}::timestamptz
    GROUP BY subject, value
  `);
  const span = await db.execute<{ subject: string; oldest_ms: number; newest_ms: number }>(sql`
    SELECT subject, (extract(epoch FROM min(ts)) * 1000)::float8 AS oldest_ms,
           (extract(epoch FROM max(ts)) * 1000)::float8 AS newest_ms
    FROM samples
    WHERE metric = ${PROBE_METRIC.state} AND subject IN (${list(targets)})
      AND ts <= ${iso(now)}::timestamptz
    GROUP BY subject
  `);
  const out = new Map<string, ProbeHistory>();
  for (const r of span) {
    const h24 = new Map<number, number>();
    const d7 = new Map<number, number>();
    const d30 = new Map<number, number>();
    for (const c of counts) {
      if (c.subject !== r.subject) continue;
      if (c.n24 > 0) h24.set(c.value, c.n24);
      if (c.n7 > 0) d7.set(c.value, c.n7);
      d30.set(c.value, c.n30);
    }
    out.set(r.subject, {
      h24,
      d7,
      d30,
      oldest: new Date(r.oldest_ms),
      newest: new Date(r.newest_ms),
    });
  }
  return out;
}

/** Per router, metric and UTC hour over the 24 h: the series' points are built from it. */
export async function readTrafficHours(
  db: Db,
  now: Date,
  targets: readonly string[],
): Promise<TrafficHour[]> {
  const from = new Date(Math.floor(now.getTime() / HOUR_MS) * HOUR_MS - 23 * HOUR_MS);
  const rows = await db.execute<{
    target: string;
    metric: string;
    hour: number;
    n: number;
    max: number;
    sum: number;
    last_ms: number;
  }>(sql`
    SELECT split_part(subject, '@', 1) AS target, metric,
           floor(extract(epoch FROM ts) / 3600)::float8 AS hour,
           count(*)::int AS n, max(value) AS max, sum(value) AS sum,
           (extract(epoch FROM max(ts)) * 1000)::float8 AS last_ms
    FROM samples
    WHERE ts >= ${iso(from)}::timestamptz
      AND metric IN (${list([METRIC.requests, METRIC.latencyP95Ms, METRIC.errors5xx, METRIC.wsUpgrades])})
      AND split_part(subject, '@', 1) IN (${list(targets)})
    GROUP BY subject, metric, 3, 1
  `);
  return rows.map((r) => ({
    target: r.target,
    metric: r.metric,
    hourIdx: Number(r.hour),
    n: r.n,
    max: r.max,
    sum: r.sum,
    last: new Date(r.last_ms),
  }));
}

/**
 * The service's routers by chart bucket over the range's window, settled minutes only: a sample
 * newer than the settle line is in no bucket. One time-range scan filtered by router name, grouped
 * by subject, metric and bucket; a bucket with no row has no point until the assembler makes it a
 * gap or pending, so no zero is made in SQL.
 */
export async function readChartRows(
  db: Db,
  now: Date,
  range: ServiceRange,
  targets: readonly string[],
): Promise<ChartRow[]> {
  const grid = chartGrid(range, now);
  const rows = await db.execute<{
    target: string;
    metric: string;
    bucket: number;
    n: number;
    max: number;
    sum: number;
    last_ms: number;
  }>(sql`
    SELECT split_part(subject, '@', 1) AS target, metric,
           floor(extract(epoch FROM ts) / ${grid.bucketSeconds})::float8 AS bucket,
           count(*)::int AS n, max(value) AS max, sum(value) AS sum,
           (extract(epoch FROM max(ts)) * 1000)::float8 AS last_ms
    FROM samples
    WHERE ts >= ${grid.from}::timestamptz AND ts <= ${iso(settleLine(now))}::timestamptz
      AND metric IN (${list([METRIC.requests, METRIC.latencyP95Ms, METRIC.errors5xx])})
      AND split_part(subject, '@', 1) IN (${list(targets)})
    GROUP BY subject, metric, 3, 1
  `);
  return rows.map((r) => ({
    target: r.target,
    metric: r.metric,
    bucket: Number(r.bucket),
    n: r.n,
    max: r.max,
    sum: r.sum,
    last: new Date(r.last_ms),
  }));
}

/**
 * The service's reported deploy times (a claim the ledger stores once per run), from the earlier
 * of the chart window's start and 24 h ago: the window's markers and the 24 h figures read one set.
 */
export async function readReportedDeploys(
  db: Db,
  now: Date,
  name: string,
  range: ServiceRange,
): Promise<ServiceSnapshot["reportedDeploys"]> {
  const from = Math.min(Date.parse(chartGrid(range, now).from), now.getTime() - READ_WINDOW_MS);
  const rows = await db.execute<{ value: number; seen_ms: number }>(sql`
    SELECT value, (extract(epoch FROM max(ts)) * 1000)::float8 AS seen_ms
    FROM samples
    WHERE subject = ${name} AND metric = ${LEDGER_METRIC.lastReportedDeployTs}
      AND ts >= ${iso(new Date(from))}::timestamptz
    GROUP BY value ORDER BY value
  `);
  return rows.map((r) => ({ reportedAtS: r.value, seen: new Date(r.seen_ms) }));
}

/** Everything one drill-down needs from the store, read concurrently; shaping is `build.ts`. */
export async function readServiceSnapshot(
  db: Db,
  now: Date,
  name: string,
  targets: ServiceSnapshot["targets"],
  aliases: RouterAliases,
  range: ServiceRange,
): Promise<
  Omit<ServiceSnapshot, "now" | "statuses" | "name" | "targets" | "routerAliases" | "range">
> {
  const names = [targets.prod, targets.dev].filter((t): t is string => t !== undefined);
  const routers = routersFeeding(names, aliases);
  const from = new Date(now.getTime() - READ_WINDOW_MS);
  const [latest, probeHistory, traffic, trafficHours, chartRows, ledger, reportedDeploys] =
    await Promise.all([
      // The service's own name too: the people series are stored under `argosy` / `lyceum`, which a
      // service seen only through a `-dev` target would otherwise not read.
      readLatest(db, from, [...new Set([...names, name])]),
      readProbeHistory(db, now, names),
      readTraffic(db, from, routers),
      readTrafficHours(db, now, routers),
      readChartRows(db, now, range, routers),
      readLedger(db, from),
      readReportedDeploys(db, now, name, range),
    ]);
  return { latest, probeHistory, traffic, trafficHours, chartRows, ledger, reportedDeploys };
}
