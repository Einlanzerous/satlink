import { and, asc, desc, eq, gte, lt, max } from "drizzle-orm";
import { samples } from "../schema";
import {
  DAY_MS,
  FUTURE_TOLERANCE_MS,
  MAX_ABS_VALUE,
  WEIGHTED_BY,
  WRITE_HORIZON_DAYS,
  clock,
  floorToHour,
  type Db,
} from "./types";

export interface SampleInput {
  subject: string;
  metric: string;
  ts: Date;
  value: number;
  labels?: Record<string, unknown>;
}

export interface StoredSample {
  ts: Date;
  value: number;
  labels: Record<string, unknown> | null;
}

// 5 columns per row against postgres's 65534-parameter ceiling.
const CHUNK = 5000;

export interface InsertResult {
  inserted: number;
  /**
   * Samples refused because their hour is past the write horizon (29 days). The
   * caller must surface this (a run `reason`), never swallow it: it is real data
   * that was not stored.
   */
  rejectedStale: number;
  /** Samples refused for being more than an hour in the future (a skewed clock). */
  rejectedFuture: number;
  /**
   * UTC hour starts of the rows actually inserted, ascending. These are the hours
   * whose rollup is now out of date: the scheduler re-rolls each one.
   */
  touchedHours: Date[];
}

/**
 * Append samples. A repeat of an existing (subject, metric, ts) is ignored and the
 * FIRST value stays, even if a retry carries a different one: history is not
 * rewritten by a re-send.
 *
 * The whole batch is refused (thrown, nothing written) if any value is not a finite
 * number within +-1e15, or a `requests` value is negative. NaN and Infinity are what
 * a failed parse or a 0/0 produces, and a dashboard would draw them as a reading; the
 * bound keeps an hour's sum() from overflowing, which would make the hour un-rollable.
 * A collector that has nothing to report calls `recordRun` with `unavailable` and
 * inserts nothing: there is deliberately no default and no coalescing to 0.
 *
 * Samples older than the write horizon (`rejectedStale`) or more than an hour ahead
 * (`rejectedFuture`: they would park as the "latest" reading) are counted and not
 * stored. A stale hour may already be rolled up and pruned, and merging into it would
 * rewrite or lose history (docs/design.md). Both limits read the store clock, not a
 * caller-supplied time, so they agree with retention.
 */
export async function insertSamples(db: Db, batch: readonly SampleInput[]): Promise<InsertResult> {
  const weights = new Set(Object.values(WEIGHTED_BY));
  for (const s of batch) {
    if (typeof s.value !== "number" || !Number.isFinite(s.value)) {
      throw new Error(`refusing non-finite value for ${s.subject}/${s.metric}: ${String(s.value)}`);
    }
    if (Math.abs(s.value) > MAX_ABS_VALUE) {
      throw new Error(`refusing out-of-range value for ${s.subject}/${s.metric}: ${s.value}`);
    }
    if (weights.has(s.metric) && s.value < 0) {
      throw new Error(`refusing negative weight for ${s.subject}/${s.metric}: ${s.value}`);
    }
    if (Number.isNaN(s.ts.getTime())) {
      throw new Error(`refusing invalid timestamp for ${s.subject}/${s.metric}`);
    }
  }
  const now = clock.now();
  const horizon = floorToHour(new Date(now.getTime() - WRITE_HORIZON_DAYS * DAY_MS));
  const latest = new Date(now.getTime() + FUTURE_TOLERANCE_MS);
  const fresh = batch.filter((s) => s.ts >= horizon && s.ts <= latest);
  const rejectedStale = batch.filter((s) => s.ts < horizon).length;
  const rejectedFuture = batch.filter((s) => s.ts > latest).length;
  if (fresh.length === 0) {
    return { inserted: 0, rejectedStale, rejectedFuture, touchedHours: [] };
  }

  const hours = new Set<number>();
  const inserted = await db.transaction(async (tx) => {
    let count = 0;
    for (let i = 0; i < fresh.length; i += CHUNK) {
      const rows = fresh.slice(i, i + CHUNK).map((s) => ({ ...s, labels: s.labels ?? null }));
      const done = await tx
        .insert(samples)
        .values(rows)
        .onConflictDoNothing()
        .returning({ ts: samples.ts });
      for (const d of done) hours.add(floorToHour(d.ts).getTime());
      count += done.length;
    }
    return count;
  });
  const touchedHours = [...hours].sort((x, y) => x - y).map((ms) => new Date(ms));
  return { inserted, rejectedStale, rejectedFuture, touchedHours };
}

/** The newest sample of a series, or null when there is none (never a zero). */
export async function latestSample(
  db: Db,
  subject: string,
  metric: string,
): Promise<StoredSample | null> {
  const [row] = await db
    .select({ ts: samples.ts, value: samples.value, labels: samples.labels })
    .from(samples)
    .where(and(eq(samples.subject, subject), eq(samples.metric, metric)))
    .orderBy(desc(samples.ts))
    .limit(1);
  return row ?? null;
}

/** Raw samples with from <= ts < to, oldest first. Only the last 30 days exist raw. */
export async function seriesRange(
  db: Db,
  subject: string,
  metric: string,
  from: Date,
  to: Date,
): Promise<StoredSample[]> {
  return db
    .select({ ts: samples.ts, value: samples.value, labels: samples.labels })
    .from(samples)
    .where(
      and(
        eq(samples.subject, subject),
        eq(samples.metric, metric),
        gte(samples.ts, from),
        lt(samples.ts, to),
      ),
    )
    .orderBy(asc(samples.ts));
}

/** The newest sample timestamp across all series, or null on an empty table. */
export async function newestSampleTs(db: Db): Promise<Date | null> {
  const [row] = await db.select({ ts: max(samples.ts) }).from(samples);
  return row?.ts ?? null;
}
