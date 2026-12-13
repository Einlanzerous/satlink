import { sql } from "drizzle-orm";
import { METRICS as LEDGER_METRIC } from "../collector/collectors/ledger/matrix.js";
import { iso, list } from "../overview/read.js";
import type { LedgerRow } from "../overview/types.js";
import type { Db } from "../store/types.js";

/** The newest ledger run: every sample of a run carries one timestamp. */
export interface DeliveryRun {
  ts: Date;
  rows: LedgerRow[];
}

export async function readDeliveryRun(db: Db, from: Date): Promise<DeliveryRun | null> {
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
      LEDGER_METRIC.lastReportedDeployTs,
    ])})
  `);
  return { ts, rows: [...rows] };
}

export interface StateRun {
  at: Date;
  exact: boolean;
}

/**
 * For each `service:env` subject, where the unbroken run of its current state begins. A run is
 * broken by a different state or by a hole longer than `maxGapMs`; it is `exact` only when a
 * different state was sampled within that gap before it. Reads each named series' own primary-key
 * range, so call it for the few pairs that need a date, not for every pair.
 */
export async function readStateRuns(
  db: Db,
  pairs: ReadonlyArray<{ subject: string; code: number }>,
  from: Date,
  to: Date,
  maxGapMs: number,
): Promise<Map<string, StateRun>> {
  if (pairs.length === 0) return new Map();
  const wanted = sql.join(
    pairs.map((p) => sql`(${p.subject}::text, ${p.code}::float8)`),
    sql`, `,
  );
  const rows = await db.execute<{ subject: string; at_ms: number; exact: boolean }>(sql`
    WITH cur(subject, code) AS (VALUES ${wanted}),
    history AS (
      SELECT s.subject, s.ts, s.value = cur.code AS same,
             lag(s.value) OVER w <> cur.code AS changed,
             extract(epoch FROM s.ts - lag(s.ts) OVER w) AS gap_s
      FROM samples s JOIN cur ON cur.subject = s.subject
      WHERE s.metric = ${LEDGER_METRIC.state}
        AND s.ts >= ${iso(from)}::timestamptz AND s.ts <= ${iso(to)}::timestamptz
      WINDOW w AS (PARTITION BY s.subject ORDER BY s.ts)
    )
    SELECT DISTINCT ON (subject) subject,
           (extract(epoch FROM ts) * 1000)::float8 AS at_ms,
           COALESCE(changed AND gap_s <= ${maxGapMs / 1000}, false) AS exact
    FROM history
    WHERE same AND (changed IS DISTINCT FROM false OR gap_s > ${maxGapMs / 1000})
    ORDER BY subject, ts DESC
  `);
  return new Map(rows.map((r) => [r.subject, { at: new Date(r.at_ms), exact: r.exact }]));
}
