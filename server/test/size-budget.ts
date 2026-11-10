// Generates the size-budget dataset (docs/size-budget.md) into the throwaway database
// and prints table and index sizes. Not part of either test tier (it sits outside
// test/lib and test/integration); run it by hand:
//
//   DATABASE_URL_TEST=postgres://postgres@localhost:5432/satlink_test \
//     bun --preload ./test/db-guard.ts test/size-budget.ts
//
// The db-guard preload refuses anything but a database whose name ends in _test.
import postgres from "postgres";
import { createDatabase } from "../src/db";
import { runMigrations } from "../src/lib/migrate";
import { clock as storeClock } from "../src/store/types";
import { applyRetention } from "../src/store/retention";
import { rollupHour } from "../src/store/rollup";
import { latestSample } from "../src/store/samples";

const SERVICES = 18;
const METRICS = [
  "requests",
  "latency_p50_ms",
  "latency_p95_ms",
  "errors_5xx",
  "up",
  "restarts",
  "probe_latency_ms",
  "cpu_pct",
];
const RAW_DAYS = 30;
const YEAR_DAYS = 365;

const url = process.env.DATABASE_URL_TEST!;
await runMigrations(url);
const sql = postgres(url, { max: 1, onnotice: () => {} });
const { db, shutdown } = createDatabase(url, { pingTimeoutMs: 2000 });
const ms = (t0: number) => `${Math.round(performance.now() - t0)} ms`;

await sql`truncate samples, hourly_rollups, collector_runs`;
const [clock] = await sql<{ end: Date }[]>`select date_trunc('hour', now()) as end`;
const end = clock!.end;
const rawStart = new Date(end.getTime() - RAW_DAYS * 86_400_000);
const yearStart = new Date(end.getTime() - YEAR_DAYS * 86_400_000);

let t = performance.now();
await sql`
  insert into samples (subject, metric, ts, value)
  select 'service-' || lpad(s::text, 2, '0'), m.metric, ${rawStart}::timestamptz + g * interval '1 minute',
         random() * 1000
  from generate_series(1, ${SERVICES}) s,
       unnest(${METRICS}::text[]) as m(metric),
       generate_series(0, ${RAW_DAYS * 1440 - 1}) g`;
console.log(`raw: ${RAW_DAYS} d x ${SERVICES} x ${METRICS.length} per-minute inserted in ${ms(t)}`);

// Real rollups for the raw window, through the code under test.
t = performance.now();
let rolled = 0;
const hours = RAW_DAYS * 24;
const times: number[] = [];
for (let h = 0; h < hours; h++) {
  const t1 = performance.now();
  rolled += await rollupHour(db, new Date(rawStart.getTime() + h * 3_600_000));
  times.push(performance.now() - t1);
}
times.sort((a, b) => a - b);
console.log(
  `rollupHour x${hours}: ${rolled} rows in ${ms(t)}; per-hour median ${Math.round(times[hours >> 1]!)} ms, max ${Math.round(times.at(-1)!)} ms`,
);

// The rest of the year's rollups are synthetic rows with the same shape.
t = performance.now();
await sql`
  insert into hourly_rollups (subject, metric, hour_start, n, min_value, max_value, sum_value)
  select 'service-' || lpad(s::text, 2, '0'), m.metric, ${yearStart}::timestamptz + g * interval '1 hour',
         60, random() * 100, 900 + random() * 100, 60 * (100 + random() * 800)
  from generate_series(1, ${SERVICES}) s,
       unnest(${METRICS}::text[]) as m(metric),
       generate_series(0, ${(YEAR_DAYS - RAW_DAYS) * 24 - 1}) g`;
console.log(`synthetic older rollups inserted in ${ms(t)}`);

await sql`vacuum analyze samples, hourly_rollups`;
t = performance.now();
await latestSample(db, "service-07", "latency_p95_ms");
console.log(`latestSample at full size: ${ms(t)}`);

// Everything is inside the window, so retention must delete nothing here.
t = performance.now();
const brief = (r: Awaited<ReturnType<typeof applyRetention>>) =>
  JSON.stringify({ ...r, skippedHours: r.skippedHours.length });
const kept = await applyRetention(db);
console.log(`applyRetention at steady state: ${brief(kept)} in ${ms(t)}`);
// One day later, by moving the store clock (only tests and tools may).
storeClock.now = () => new Date(Date.now() + 24 * 3_600_000);
t = performance.now();
const aged = await applyRetention(db);
console.log(`applyRetention one day later: ${brief(aged)} in ${ms(t)}`);

const rows = await sql<{ rel: string; n: string; total: string; heap: string; idx: string }[]>`
  select c.relname as rel, c.reltuples::bigint as n,
         pg_size_pretty(pg_total_relation_size(c.oid)) as total,
         pg_size_pretty(pg_relation_size(c.oid)) as heap,
         pg_size_pretty(pg_indexes_size(c.oid)) as idx
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r' order by c.relname`;
console.table(rows);
const bytes = await sql<{ rel: string; bytes: string }[]>`
  select relname as rel, pg_total_relation_size(oid)::text as bytes from pg_class
  where relname in ('samples', 'hourly_rollups') and relkind = 'r' order by relname`;
console.log("pg_total_relation_size bytes:", JSON.stringify(bytes));
const idx = await sql`
  select indexrelname as index, pg_size_pretty(pg_relation_size(indexrelid)) as size
  from pg_stat_user_indexes order by indexrelname`;
console.table(idx);

await sql.end();
await shutdown();
