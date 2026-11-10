import { sql } from "drizzle-orm";
import { collectorRuns } from "../schema";
import type { Db } from "./types";

export type RunResult =
  | { status: "ok"; samplesWritten: number }
  // `unavailable` (source unreadable) and `error` (collector broke) both say why;
  // `unavailable` also never carries samples, enforced by a CHECK as well.
  | { status: "unavailable"; reason: string; samplesWritten?: 0 }
  | { status: "error"; reason: string; samplesWritten?: number };

export type RunRecord = RunResult & { collector: string; startedAt: Date; finishedAt: Date };

export interface StoredRun {
  collector: string;
  startedAt: Date;
  finishedAt: Date;
  status: "ok" | "unavailable" | "error";
  reason: string | null;
  samplesWritten: number;
}

/** One row per run, written after it finishes. */
export async function recordRun(db: Db, run: RunRecord): Promise<void> {
  await db.insert(collectorRuns).values({
    collector: run.collector,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    status: run.status,
    reason: run.status === "ok" ? null : run.reason,
    samplesWritten: run.samplesWritten ?? 0,
  });
}

/** Each collector's most recent run: what the Overview needs to show a stale collector. */
export async function latestRuns(db: Db): Promise<StoredRun[]> {
  return db
    .selectDistinctOn([collectorRuns.collector], {
      collector: collectorRuns.collector,
      startedAt: collectorRuns.startedAt,
      finishedAt: collectorRuns.finishedAt,
      status: collectorRuns.status,
      reason: collectorRuns.reason,
      samplesWritten: collectorRuns.samplesWritten,
    })
    .from(collectorRuns)
    .orderBy(collectorRuns.collector, sql`${collectorRuns.startedAt} DESC`);
}
