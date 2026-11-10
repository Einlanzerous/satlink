// The practices store: plain functions over `practice_scans` and `practice_cells`, all taking the
// db handle like `store/`. A scan is one unit: its row and every cell go in one transaction.
import type { PracticeState, PRACTICE_SCAN_STATUSES } from "@satlink/shared";
import { and, desc, eq, sql } from "drizzle-orm";

import { practiceCells, practiceScans } from "../schema.js";
import { FUTURE_TOLERANCE_MS, clock, type Db } from "../store/types.js";
import { summariseScan, type DailySnapshot } from "./kpi.js";
import type { ScannedCell } from "./scan-repos.js";

/** The scan runs daily; a scan older than twice this is stale (docs/api.md). */
export const SCAN_INTERVAL_MS = 86_400_000;

/** A scan this recent is not repeated (restart loops, a manual run beside the schedule). */
export const MIN_SCAN_GAP_MS = SCAN_INTERVAL_MS / 2;

/**
 * Recent enough to skip. A negative age (a scan dated ahead of the clock) is NOT recent: a future
 * date must never block scanning for the length of the skew.
 */
export function scannedRecently(last: Date | null, now: Date): boolean {
  if (!last) return false;
  const age = now.getTime() - last.getTime();
  return age >= 0 && age < MIN_SCAN_GAP_MS;
}

/**
 * The latest-scan order, spelled with NULLS LAST because that is how practice_scans_finished_idx
 * stores a DESC column: Postgres only skips the sort when the order matches the index exactly
 * (the columns are NOT NULL, but the planner does not use that to match).
 */
const newestFirst = [
  sql`${practiceScans.finishedAt} DESC NULLS LAST`,
  sql`${practiceScans.id} DESC NULLS LAST`,
];

/** Serialises writers of one scan; a transaction-level advisory lock, so a crash releases it. */
const SCAN_WRITE_LOCK = 3_501_035;

/** Mirrored by the practice_cells_evidence_bounded CHECK. */
export const MAX_EVIDENCE_CHARS = 300;

/** Scans whose cells are kept at full grain. Older scans keep only their row (see `pruneScans`). */
export const FINE_SCANS_KEPT = 30;

export interface StoredScan {
  id: number;
  startedAt: Date;
  finishedAt: Date;
  status: (typeof PRACTICE_SCAN_STATUSES)[number];
  reposTotal: number;
  reposUnreadable: number;
}

/**
 * Stores one scan atomically. Refuses (throws, writes nothing) a scan with no readable cell:
 * that is the task's `unavailable`, and 21 `unreadable` rows would read as data.
 *
 * Also refuses a scan finished more than FUTURE_TOLERANCE_MS ahead of the store clock (a skewed
 * clock would make it the "latest" scan for the length of the skew). A finish before the start (the
 * clock stepped back mid-scan) is clamped to the start rather than losing the scan to its CHECK.
 * Evidence loses NUL (Postgres rejects it in text, which would kill the whole scan) and is cut to
 * the bound, so one odd check result cannot fail the write.
 *
 * With `skipIfScannedWithin`, returns null instead of writing when another scan is recent or
 * another writer holds the lock: the age is re-checked inside the transaction, so two concurrent
 * runs write one scan.
 */
export async function writeScan(
  db: Db,
  scan: { startedAt: Date; finishedAt: Date; cells: readonly ScannedCell[] },
  options: { skipIfRecent?: boolean } = {},
): Promise<StoredScan | null> {
  const summary = summariseScan(scan.cells);
  if (summary.applicableCells === 0) throw new Error("a scan with no readable cell is not stored");
  const finishedAt = new Date(Math.max(scan.finishedAt.getTime(), scan.startedAt.getTime()));
  if (finishedAt.getTime() > clock.now().getTime() + FUTURE_TOLERANCE_MS) {
    throw new Error("a scan dated ahead of the store clock is not stored");
  }
  const status = summary.unreadableCells > 0 ? "partial" : "ok";
  return db.transaction(async (tx) => {
    if (options.skipIfRecent) {
      const [lock] = await tx.execute<{ ok: boolean }>(
        sql`select pg_try_advisory_xact_lock(${SCAN_WRITE_LOCK}) as ok`,
      );
      if (!lock?.ok) return null;
      const [last] = await tx
        .select({ finishedAt: practiceScans.finishedAt })
        .from(practiceScans)
        .orderBy(...newestFirst)
        .limit(1);
      if (scannedRecently(last?.finishedAt ?? null, clock.now())) return null;
    }
    const [row] = await tx
      .insert(practiceScans)
      .values({
        startedAt: scan.startedAt,
        finishedAt,
        status,
        reposTotal: summary.reposTotal,
        reposUnreadable: summary.reposUnreadable,
        presentCells: summary.presentCells,
        applicableCells: summary.applicableCells,
      })
      .returning();
    await tx.insert(practiceCells).values(
      scan.cells.map((c) => ({
        scanId: row!.id,
        repo: c.repo,
        practice: c.practice,
        state: c.state,
        evidence: c.evidence.replaceAll("\u0000", "").slice(0, MAX_EVIDENCE_CHARS),
        observedAt: c.observedAt,
      })),
    );
    return row!;
  });
}

export interface LatestScan extends StoredScan {
  cells: {
    repo: string;
    practice: string;
    state: PracticeState;
    evidence: string;
    observedAt: Date;
  }[];
}

/**
 * The newest scan, `ok` or `partial`, with its cells; null before the first. Both statuses are
 * committed scans, so neither can be half-written; a partial one shows its unreadable cells as
 * such.
 */
export async function readLatestScan(db: Db): Promise<LatestScan | null> {
  const [scan] = await db
    .select({
      id: practiceScans.id,
      startedAt: practiceScans.startedAt,
      finishedAt: practiceScans.finishedAt,
      status: practiceScans.status,
      reposTotal: practiceScans.reposTotal,
      reposUnreadable: practiceScans.reposUnreadable,
    })
    .from(practiceScans)
    .orderBy(...newestFirst)
    .limit(1);
  if (!scan) return null;
  const cells = await db
    .select({
      repo: practiceCells.repo,
      practice: practiceCells.practice,
      state: practiceCells.state,
      evidence: practiceCells.evidence,
      observedAt: practiceCells.observedAt,
    })
    .from(practiceCells)
    .where(eq(practiceCells.scanId, scan.id));
  return { ...scan, cells };
}

const utcDay = sql<string>`to_char(${practiceScans.finishedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`;

/**
 * One complete (`ok`) scan per UTC day, the day's last, oldest first, for the trend. At most the
 * newest 60 days: the trend looks back 33.
 */
export async function readDailySnapshots(db: Db): Promise<DailySnapshot[]> {
  const rows = await db
    .selectDistinctOn([utcDay], {
      day: utcDay,
      presentCells: practiceScans.presentCells,
      applicableCells: practiceScans.applicableCells,
    })
    .from(practiceScans)
    .where(eq(practiceScans.status, "ok"))
    .orderBy(desc(utcDay), desc(practiceScans.finishedAt))
    .limit(60);
  return rows.reverse();
}

export interface PruneResult {
  scansDeleted: number;
  cellsDeleted: number;
}

/**
 * Retention, one transaction:
 *  - cells stay only for the newest FINE_SCANS_KEPT scans;
 *  - a scan row (its coverage counts, the trend's input) stays forever when it is the day's best,
 *    a complete one preferred over a partial one, then the later; every other scan older than
 *    the fine window goes.
 * A day's snapshot is therefore never lost, and a year costs 365 small rows plus a constant
 * window of cells (docs/size-budget.md).
 */
export async function pruneScans(db: Db): Promise<PruneResult> {
  return db.transaction(async (tx) => {
    const newest = sql`(SELECT id FROM practice_scans ORDER BY finished_at DESC, id DESC LIMIT ${FINE_SCANS_KEPT})`;
    const dayBest = sql`(SELECT DISTINCT ON (to_char(finished_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')) id
        FROM practice_scans
        ORDER BY to_char(finished_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') DESC, (status = 'ok') DESC, finished_at DESC, id DESC)`;
    // Cells first, so the count is every cell dropped and not only those the scan delete missed.
    const cells = await tx
      .delete(practiceCells)
      .where(sql`scan_id NOT IN ${newest}`)
      .returning({ id: practiceCells.scanId });
    const scans = await tx
      .delete(practiceScans)
      .where(and(sql`id NOT IN ${newest}`, sql`id NOT IN ${dayBest}`))
      .returning({ id: practiceScans.id });
    return { scansDeleted: scans.length, cellsDeleted: cells.length };
  });
}

/** When the newest scan finished, without reading its cells; null before the first. */
export async function latestScanFinishedAt(db: Db): Promise<Date | null> {
  const [row] = await db
    .select({ finishedAt: practiceScans.finishedAt })
    .from(practiceScans)
    .orderBy(...newestFirst)
    .limit(1);
  return row?.finishedAt ?? null;
}
