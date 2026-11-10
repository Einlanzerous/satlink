import { and, asc, desc, eq, gte, lt } from "drizzle-orm";
import { samples } from "../schema";
import type { Db } from "./types";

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

/**
 * Append samples; returns how many rows were new. A repeat of an existing
 * (subject, metric, ts) is ignored, so a retried collector run cannot double count.
 *
 * The whole batch is refused if any value is not a finite number. NaN and Infinity
 * are what a failed parse or a 0/0 produces, and a dashboard would draw them as a
 * reading. A collector that has nothing to report calls `recordRun` with
 * `unavailable` and inserts nothing: there is deliberately no default and no
 * coalescing to 0 anywhere in the store.
 */
export async function insertSamples(db: Db, batch: readonly SampleInput[]): Promise<number> {
  for (const s of batch) {
    if (typeof s.value !== "number" || !Number.isFinite(s.value)) {
      throw new Error(`refusing non-finite value for ${s.subject}/${s.metric}: ${String(s.value)}`);
    }
    if (Number.isNaN(s.ts.getTime())) {
      throw new Error(`refusing invalid timestamp for ${s.subject}/${s.metric}`);
    }
  }
  if (batch.length === 0) return 0;

  return db.transaction(async (tx) => {
    let inserted = 0;
    for (let i = 0; i < batch.length; i += CHUNK) {
      const rows = batch.slice(i, i + CHUNK).map((s) => ({ ...s, labels: s.labels ?? null }));
      const done = await tx
        .insert(samples)
        .values(rows)
        .onConflictDoNothing()
        .returning({ ts: samples.ts });
      inserted += done.length;
    }
    return inserted;
  });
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
