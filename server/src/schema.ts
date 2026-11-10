import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

/**
 * Every observation a collector makes. Append-only: nothing updates a row, rows leave
 * only through retention once their hour is rolled up.
 *
 * `subject` names one series' owner (a service, a router, a host, "host:/mnt/data"),
 * so (subject, metric) identifies a series; `labels` only describes a sample (a
 * container id, a version) and is never part of the key. The primary key doubles as
 * the "latest and range by subject+metric" index and makes a collector retry (or a
 * log backfill resumed from an old offset) a no-op instead of a double count.
 */
export const samples = pgTable(
  "samples",
  {
    subject: text("subject").notNull(),
    metric: text("metric").notNull(),
    ts: timestamp("ts", { withTimezone: true, mode: "date" }).notNull(),
    value: doublePrecision("value").notNull(),
    labels: jsonb("labels").$type<Record<string, unknown>>(),
  },
  (t) => [
    primaryKey({ columns: [t.subject, t.metric, t.ts] }),
    // Rollup and retention select by time alone, across every series. Rows arrive in
    // roughly ts order, which is what BRIN needs, and it costs kilobytes where a btree
    // on ts would cost a third of the table.
    index("samples_ts_brin_idx").using("brin", t.ts),
    // Postgres orders NaN above Infinity, so one range check rejects NaN, +Inf and -Inf.
    // A missing reading is the absence of a row, never a value.
    check(
      "samples_value_finite",
      sql`${t.value} > '-Infinity'::double precision AND ${t.value} < 'Infinity'::double precision`,
    ),
  ],
);

/** One row per collector run; trimmed to the most recent rows per collector. */
export const collectorRuns = pgTable(
  "collector_runs",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    collector: text("collector").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true, mode: "date" }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true, mode: "date" }).notNull(),
    status: text("status").$type<"ok" | "unavailable" | "error">().notNull(),
    reason: text("reason"),
    samplesWritten: integer("samples_written").notNull(),
  },
  (t) => [
    index("collector_runs_collector_started_idx").on(t.collector, t.startedAt.desc()),
    check("collector_runs_status", sql`${t.status} IN ('ok', 'unavailable', 'error')`),
    // Not-ok says why, and an unreadable source leaves no sample behind.
    check("collector_runs_reason", sql`${t.status} = 'ok' OR ${t.reason} IS NOT NULL`),
    check(
      "collector_runs_unavailable_empty",
      sql`${t.status} <> 'unavailable' OR ${t.samplesWritten} = 0`,
    ),
  ],
);

/**
 * One row per series per UTC hour, kept forever. n/min/max/sum describe the raw
 * values of any metric (mean = sum / n). A percentile cannot be rolled up from
 * percentiles, so there is no hourly p50 or p95 column: the hourly p95 of a
 * `latency_p95_ms` series is its `max_value` (the worst minute's p95), and a
 * `latency_p50_ms` series' typical median is `weighted_sum / weight_sum`, the
 * per-minute p50s weighted by that minute's request count (null when the series has
 * no request-count weights). See docs/design.md.
 */
export const hourlyRollups = pgTable(
  "hourly_rollups",
  {
    subject: text("subject").notNull(),
    metric: text("metric").notNull(),
    hourStart: timestamp("hour_start", { withTimezone: true, mode: "date" }).notNull(),
    n: integer("n").notNull(),
    minValue: doublePrecision("min_value").notNull(),
    maxValue: doublePrecision("max_value").notNull(),
    sumValue: doublePrecision("sum_value").notNull(),
    weightedSum: doublePrecision("weighted_sum"),
    weightSum: doublePrecision("weight_sum"),
  },
  (t) => [uniqueIndex("hourly_rollups_series_hour_key").on(t.subject, t.metric, t.hourStart)],
);
