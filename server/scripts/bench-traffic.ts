// Times the service chart's reads on a synthetic estate-sized dataset (SATL-66, docs/design.md
// "The service chart read"). It TRUNCATES tables, so its first import is the repo's full guard:
// DATABASE_URL_TEST set, different from DATABASE_URL, on a loopback host, naming a database that
// ends in `_test`. Nothing here reads a real database or a real service name.
//
//   bun scripts/bench-traffic.ts seed [--routers 40] [--series 508] [--days 30]
//   bun scripts/bench-traffic.ts time [--warm 5] [--service bench-00]
//
// `time` is meant to be run once per cold start: restart the throwaway database, evict ITS files
// from the page cache, then run it. Its first read is the cold one and the reads after it are warm.
import "../test/db-guard";
import { sql } from "drizzle-orm";
import { createDatabase } from "../src/db";
import { runMigrations } from "../src/lib/migrate";
import { createServices, READ_TIMEOUT_MS } from "../src/services/index";
import { readChartRows, readReportedDeploys, readTrafficHours } from "../src/services/read";

const url = process.env.DATABASE_URL_TEST!;
const args = process.argv.slice(3);
const flag = (name: string, fallback: number): number => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const n = Number(args[i + 1]);
  if (!Number.isInteger(n) || n < 0) throw new Error(`--${name} needs a whole number`);
  return n;
};
const flagText = (name: string, fallback: string): string => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? fallback : (args[i + 1] ?? fallback);
};

const pad = (n: number) => String(n).padStart(2, "0");
const TRAFFIC_METRICS = ["requests", "errors_5xx", "latency_p50_ms", "latency_p95_ms"] as const;

async function seed(): Promise<void> {
  const routers = flag("routers", 40);
  const total = flag("series", 508);
  const days = flag("days", 30);
  // Every router has the four dense metrics and a sparse ws_upgrades: five traffic series each.
  const trafficSeries = routers * 5;
  const filler = Math.max(0, total - trafficSeries);
  await runMigrations(url);
  const { db, shutdown } = createDatabase(url, { pingTimeoutMs: 2000 });
  try {
    await db.execute(sql`truncate samples, hourly_rollups, collector_runs restart identity`);
    await db.execute(sql`DROP TABLE IF EXISTS bench_series`);
    await db.execute(sql`CREATE TEMP TABLE bench_series (subject text, metric text, kind text)`);
    for (let r = 0; r < routers; r++) {
      for (const metric of TRAFFIC_METRICS) {
        await db.execute(
          sql`INSERT INTO bench_series VALUES (${`bench-${pad(r)}@docker`}, ${metric}, 'dense')`,
        );
      }
      await db.execute(
        sql`INSERT INTO bench_series VALUES (${`bench-${pad(r)}@docker`}, 'ws_upgrades', 'sparse')`,
      );
    }
    for (let f = 0; f < filler; f++) {
      await db.execute(sql`INSERT INTO bench_series VALUES (${`filler-${f}`}, 'gauge', 'dense')`);
    }
    const end = new Date(Math.floor(Date.now() / 60_000) * 60_000);
    // Oldest day first and each day ordered by time, so rows land in the heap in time order as the
    // collectors write them, which is what makes a series' rows one to a page.
    for (let d = days - 1; d >= 0; d--) {
      const from = new Date(end.getTime() - (d + 1) * 86_400_000 + 60_000);
      const to = new Date(end.getTime() - d * 86_400_000);
      await db.execute(sql`
        INSERT INTO samples (subject, metric, ts, value)
        SELECT s.subject, s.metric, t.ts,
               CASE s.metric
                 WHEN 'requests' THEN floor(random() * 60)
                 WHEN 'errors_5xx' THEN floor(random() * 3)
                 WHEN 'ws_upgrades' THEN 1
                 WHEN 'latency_p50_ms' THEN 20 + random() * 30
                 WHEN 'latency_p95_ms' THEN 60 + random() * 200
                 ELSE random() * 100
               END
        FROM generate_series(${from.toISOString()}::timestamptz, ${to.toISOString()}::timestamptz, interval '1 minute') AS t(ts),
             bench_series s
        -- sparse: about one minute in fifty, chosen by the row itself (a qual on s alone is evaluated once per series)
        WHERE s.kind = 'dense' OR (hashtext(s.subject || t.ts::text) & 2147483647) % 50 = 0
        ORDER BY t.ts, s.subject, s.metric
      `);
      process.stdout.write(`seeded day ${days - d}/${days}\r`);
    }
    await db.execute(sql`
      INSERT INTO hourly_rollups (subject, metric, hour_start, n, min_value, max_value, sum_value)
      SELECT subject, metric, date_trunc('hour', ts), count(*)::int, min(value), max(value), sum(value)
      FROM samples GROUP BY 1, 2, 3
    `);
    // A few reported deploys for the service the reads are timed on.
    await db.execute(sql`
      INSERT INTO samples (subject, metric, ts, value)
      SELECT 'bench-00', 'delivery_last_reported_deploy_ts', ${end.toISOString()}::timestamptz - k * interval '1 day',
             extract(epoch FROM ${end.toISOString()}::timestamptz - k * interval '1 day' - interval '2 hours')
      FROM generate_series(0, 4) AS k
    `);
    await db.execute(sql`ANALYZE samples`);
    await db.execute(sql`ANALYZE hourly_rollups`);
    const [c] = await db.execute<{ rows: string; series: string; traffic: string }>(sql`
      SELECT (SELECT count(*) FROM samples)::text AS rows,
             (SELECT count(DISTINCT (subject, metric)) FROM samples)::text AS series,
             (SELECT count(DISTINCT (subject, metric)) FROM samples
               WHERE subject LIKE 'bench-%@docker')::text AS traffic
    `);
    console.log(
      `\nseeded ${c!.rows} raw rows over ${days} d: ${c!.series} series, of which ${c!.traffic} traffic series (${routers} routers x 5 metrics), ${filler} filler`,
    );
  } finally {
    await shutdown();
  }
}

const ms = (t0: number) => Math.round((performance.now() - t0) * 10) / 10;

async function time(): Promise<void> {
  const warmRuns = flag("warm", 5);
  const service = flagText("service", "bench-00");
  const targets = [service];
  const { db, shutdown } = createDatabase(url, { pingTimeoutMs: 2000 });
  try {
    const now = new Date();
    // The three reads of one request, run together as the request runs them, then the whole build
    // (which adds the probe, Docker, traffic and ledger reads of the page). `cacheTtlMs: 0` so no
    // read is served from the service cache.
    const services = createServices({
      db,
      collectors: { list: async () => [] },
      targets: [service],
      cacheTtlMs: 0,
      routerAliases: new Map(),
    });
    const rows: Array<{ step: string; parts: string; ms: number }> = [];
    for (let i = 0; i <= warmRuns; i++) {
      const t0 = performance.now();
      const parts = await Promise.all(
        (["chart3d", "trafficHours24h", "claims"] as const).map(async (name) => {
          const t = performance.now();
          if (name === "chart3d") await readChartRows(db, now, "3d", targets);
          else if (name === "trafficHours24h") await readTrafficHours(db, now, targets);
          else await readReportedDeploys(db, now, service, "3d");
          return `${name} ${ms(t)}`;
        }),
      );
      const together = ms(t0);
      const w = performance.now();
      await services.get(service, "prod", "3d");
      rows.push({
        step: i === 0 ? "cold (first read)" : `warm ${i}`,
        parts: parts.join(", "),
        ms: together,
      });
      rows.push({
        step: i === 0 ? "  whole build, 3d" : `  whole build, 3d`,
        parts: "",
        ms: ms(w),
      });
    }
    console.log(`deadline ${READ_TIMEOUT_MS} ms; milliseconds`);
    for (const r of rows)
      console.log(`${r.step.padEnd(20)} ${String(r.ms).padStart(9)}  ${r.parts}`);
  } finally {
    await shutdown();
  }
}

const command = process.argv[2];
if (command === "seed") await seed();
else if (command === "time") await time();
else {
  console.error("usage: bun scripts/bench-traffic.ts seed|time [flags]");
  process.exit(2);
}
