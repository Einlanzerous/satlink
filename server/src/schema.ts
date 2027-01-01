import { PRACTICE_SCAN_STATUSES, PRACTICE_STATES } from "@satlink/shared";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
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
  uuid,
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
    // Postgres orders NaN above Infinity, so a range check rejects NaN and both
    // infinities. The bound (1e15) also keeps an hour's sum() far from overflowing to
    // Infinity, which would make that hour un-rollable. A missing reading is the
    // absence of a row, never a value.
    check("samples_value_range", sql`${t.value} BETWEEN -1e15 AND 1e15`),
    // `requests` is the weight of the weighted p50 rollup; a negative weight would
    // corrupt it.
    check("samples_requests_nonnegative", sql`${t.metric} <> 'requests' OR ${t.value} >= 0`),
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
    check("collector_runs_samples_written", sql`${t.samplesWritten} >= 0`),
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
    // How many minute p50s were paired with a weight. Retention compares it with the
    // raw pairs still present, so a weight sample that arrived after the rollup keeps
    // the hour raw instead of being pruned against a stale weighted_sum.
    weightN: integer("weight_n"),
  },
  (t) => [
    primaryKey({ columns: [t.subject, t.metric, t.hourStart] }),
    // Single-row sanity so a raw-SQL writer cannot plant a row whose mean is 0/0 or NaN
    // or whose weight pairs exceed its minutes. (NaN fails every BETWEEN.)
    check("hourly_rollups_n_positive", sql`${t.n} > 0`),
    check(
      "hourly_rollups_values",
      sql`${t.minValue} BETWEEN -1e15 AND 1e15 AND ${t.maxValue} BETWEEN -1e15 AND 1e15 AND ${t.sumValue} BETWEEN -1e30 AND 1e30`,
    ),
    check("hourly_rollups_weight_sum", sql`${t.weightSum} IS NULL OR ${t.weightSum} >= 0`),
    check("hourly_rollups_weight_n", sql`coalesce(${t.weightN}, 0) <= ${t.n}`),
  ],
);

/**
 * A collector's own bookkeeping, one row per (collector, key): where a log reader stopped,
 * for instance, so a restart resumes instead of re-reading. Not a sample and never read
 * by the dashboard; the value is whatever JSON the owning collector wrote.
 */
export const collectorState = pgTable(
  "collector_state",
  {
    collector: text("collector").notNull(),
    key: text("key").notNull(),
    value: jsonb("value").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.collector, t.key] })],
);

/**
 * Retired by SATL-40: the alert outbox of SATL-39, one row per service. Nothing reads or writes it
 * now; migration 0005 copied it into `incidents` and `incident_events`. Kept for one release so the
 * previous image still runs after a rollback (migration rule 2), then dropped by a follow-up.
 */
export const alertState = pgTable("alert_state", {
  subject: text("subject").primaryKey(),
  down: boolean("down").notNull(),
  since: timestamp("since", { withTimezone: true, mode: "date" }).notNull(),
  /** Catenary's dedup key for this post, kept so every retry reuses it. */
  clientId: uuid("client_id").notNull(),
  message: text("message").notNull(),
  postedAt: timestamp("posted_at", { withTimezone: true, mode: "date" }),
});

export const INCIDENT_STATES = [
  "detected",
  "investigating",
  "mitigated",
  "resolved",
  "retro",
] as const;
export type IncidentState = (typeof INCIDENT_STATES)[number];

export const INCIDENT_EVENT_KINDS = ["detected", "resolved", "post_ok", "post_failed"] as const;
export type IncidentEventKind = (typeof INCIDENT_EVENT_KINDS)[number];

/**
 * One row per incident (SATL-40). A partial unique index allows one unresolved incident per
 * subject, so a restart or a second evaluator can never open a duplicate. Only `detected` and
 * `resolved` are written today; the other states exist for the incident board (SATL-8).
 */
export const incidents = pgTable(
  "incidents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    subject: text("subject").notNull(),
    /**
     * The reading that opened it: `probe`, `reach`, `container`, `state` or `restarts` (`migrated` for a 0004 row),
     * or `feature:<name>` for a warning about a service that is up (SATL-200), which is not an outage.
     */
    signal: text("signal").notNull(),
    state: text("state").$type<IncidentState>().notNull(),
    /** When the failure began, by its first bad sample; the `detected` event's `ts` is later. */
    openedAt: timestamp("opened_at", { withTimezone: true, mode: "date" }).notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true, mode: "date" }),
  },
  (t) => [
    uniqueIndex("incidents_one_open_per_subject")
      .on(t.subject)
      .where(sql`${t.resolvedAt} IS NULL`),
    index("incidents_opened_at_idx").on(t.openedAt),
    check(
      "incidents_state_valid",
      sql`${t.state} IN ('detected', 'investigating', 'mitigated', 'resolved', 'retro')`,
    ),
    // A resolved incident has a resolution time and an unresolved one has none.
    check(
      "incidents_resolved_consistent",
      sql`(${t.state} = 'resolved') = (${t.resolvedAt} IS NOT NULL)`,
    ),
  ],
);

/**
 * Append-only log of what happened to an incident: it was detected or resolved, and each attempt
 * to post that to Catenary. `ts` is the store clock. `client_id` is Catenary's dedup key: set on a
 * `detected` or `resolved` event and repeated on the `post_ok` and `post_failed` events about it,
 * so "what is still owed" is a join on it. `detail` is the exact message for `detected` and
 * `resolved`, and a fixed failure phrase (never a response body) for `post_failed`.
 */
export const incidentEvents = pgTable(
  "incident_events",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    incidentId: uuid("incident_id")
      .notNull()
      .references(() => incidents.id),
    ts: timestamp("ts", { withTimezone: true, mode: "date" }).notNull(),
    kind: text("kind").$type<IncidentEventKind>().notNull(),
    clientId: uuid("client_id").notNull(),
    detail: text("detail").notNull(),
    /** Catenary's id for the message, on a `post_ok` row; null when it gave none or before SATL-214. */
    messageId: uuid("message_id"),
    /** The conversation the message went to, on a `post_ok` row; null before SATL-221. Never in a log line or an error. */
    conversationId: uuid("conversation_id"),
  },
  (t) => [
    index("incident_events_incident_idx").on(t.incidentId, t.ts),
    index("incident_events_ts_idx").on(t.ts),
    // One subject event and one success per client_id, however many times a retry ran.
    uniqueIndex("incident_events_client_kind_uniq")
      .on(t.clientId, t.kind)
      .where(sql`${t.kind} <> 'post_failed'`),
    check(
      "incident_events_kind_valid",
      sql`${t.kind} IN ('detected', 'resolved', 'post_ok', 'post_failed')`,
    ),
    check("incident_events_detail_bounded", sql`char_length(${t.detail}) <= 1000`),
  ],
);

/**
 * One row per stored practices scan, written in the same transaction as its cells, so a scan is
 * either wholly readable or absent. Only `ok` and `partial` exist: a scan with nothing readable
 * is never stored (an `unavailable` run records why). The two coverage counts are the trend's
 * input, kept here so the 30-day trend survives the retention of old cells.
 */
export const practiceScans = pgTable(
  "practice_scans",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    startedAt: timestamp("started_at", { withTimezone: true, mode: "date" }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true, mode: "date" }).notNull(),
    status: text("status").$type<(typeof PRACTICE_SCAN_STATUSES)[number]>().notNull(),
    reposTotal: integer("repos_total").notNull(),
    /** Repos with at least one unreadable cell. */
    reposUnreadable: integer("repos_unreadable").notNull(),
    /** Cells that are `present`, and cells that are `present`, `stale` or `missing`. */
    presentCells: integer("present_cells").notNull(),
    applicableCells: integer("applicable_cells").notNull(),
  },
  (t) => [
    // Both columns, in the order the latest-scan query sorts by, so it reads one index entry.
    index("practice_scans_finished_idx").on(t.finishedAt.desc(), t.id.desc()),
    check(
      "practice_scans_status",
      sql.raw(`status IN (${PRACTICE_SCAN_STATUSES.map((s) => `'${s}'`).join(", ")})`),
    ),
    check(
      "practice_scans_counts",
      sql`${t.reposTotal} > 0 AND ${t.reposUnreadable} BETWEEN 0 AND ${t.reposTotal} AND ${t.applicableCells} > 0 AND ${t.presentCells} BETWEEN 0 AND ${t.applicableCells}`,
    ),
    // A partial scan has unreadable cells by definition, and an ok one has none.
    check(
      "practice_scans_status_matches",
      sql`(${t.status} = 'partial') = (${t.reposUnreadable} > 0)`,
    ),
    check("practice_scans_finished_after_start", sql`${t.finishedAt} >= ${t.startedAt}`),
  ],
);

/**
 * One cell of a scan: a repo against a practice. Append-only; rows leave only with their scan
 * or when retention drops an old scan's cells. `unreadable` is a state of its own, never `missing`.
 */
export const practiceCells = pgTable(
  "practice_cells",
  {
    scanId: bigint("scan_id", { mode: "number" })
      .notNull()
      .references(() => practiceScans.id, { onDelete: "cascade" }),
    repo: text("repo").notNull(),
    practice: text("practice").notNull(),
    state: text("state").$type<(typeof PRACTICE_STATES)[number]>().notNull(),
    evidence: text("evidence").notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.scanId, t.repo, t.practice] }),
    check(
      "practice_cells_state",
      sql.raw(`state IN (${PRACTICE_STATES.map((s) => `'${s}'`).join(", ")})`),
    ),
    check("practice_cells_evidence_bounded", sql`char_length(${t.evidence}) <= 300`),
  ],
);
