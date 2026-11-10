// The practices scan as a scheduled task (SATL-35). Not a `Collector`: that contract returns
// samples, and a scan's output is a matrix with its own store, so this is a `Task` the scheduler
// runs like any other (own timer chain, no overlap, run history, status API).
import type { Env } from "../../../env.js";
import { createGithubReader, type GithubReader } from "../../../practices/github.js";
import { summariseScan } from "../../../practices/kpi.js";
import type { RepoEntry } from "../../../practices/repo-scope.js";
import reposFile from "../../../practices/repos.json" with { type: "json" };
import type { CheckFn } from "../../../practices/scan.js";
import { scanRepos, type ScannedCell } from "../../../practices/scan-repos.js";
import {
  SCAN_INTERVAL_MS,
  latestScanFinishedAt,
  scannedRecently,
  pruneScans,
  writeScan,
} from "../../../practices/store.js";
import { DAY_MS, clock, type Db } from "../../../store/types.js";
import { WRITE_DEADLINE_MS } from "../../run.js";
import type { Task } from "../../scheduler.js";

export const SCAN_TASK = "practices:scan";
export const RETENTION_TASK = "maintenance:practices-retention";
/** Bounds the reading only; the write that follows holds the slot (CLAUDE.md invariant 12). */
export const SCAN_TIMEOUT_MS = 10 * 60_000;
const RETENTION_TIMEOUT_MS = 5 * 60_000;

export interface PracticesTaskDeps {
  env: Pick<Env, "PRACTICES_GITHUB_TOKEN">;
  db: Db;
  /** Tests substitute these; production reads repos.json through the real reader. */
  repos?: readonly RepoEntry[];
  reader?: GithubReader;
  checks?: Readonly<Record<string, CheckFn>>;
  scanTimeoutMs?: number;
}

export function practicesTasks(deps: PracticesTaskDeps): Task[] {
  const scanTimeoutMs = deps.scanTimeoutMs ?? SCAN_TIMEOUT_MS;
  const repos = deps.repos ?? (reposFile.repos as RepoEntry[]);

  const scan: Task = {
    name: SCAN_TASK,
    kind: "collector",
    intervalMs: SCAN_INTERVAL_MS,
    timeoutMs: scanTimeoutMs + WRITE_DEADLINE_MS,
    holdSlotUntilSettled: true,
    async run(signal) {
      const token = deps.env.PRACTICES_GITHUB_TOKEN;
      // No token, no scan, nothing written: unread repos are not a clean board.
      if (!token && !deps.reader) {
        return { status: "unavailable", reason: "PRACTICES_GITHUB_TOKEN is not set" };
      }

      // A restart runs the first tick within a jitter window; without this every restart would
      // add a scan row and spend GitHub's rate limit on a board that is hours old.
      const last = await latestScanFinishedAt(deps.db);
      if (scannedRecently(last, clock.now())) {
        return {
          status: "ok",
          samplesWritten: 0,
          note: `skipped: the last scan finished ${last!.toISOString()}`,
        };
      }

      const startedAt = clock.now();
      const reading = new AbortController();
      const stop = () => reading.abort(signal.reason);
      signal.addEventListener("abort", stop, { once: true });
      const timer = setTimeout(
        () => reading.abort(new Error(`scan timed out after ${scanTimeoutMs}ms`)),
        scanTimeoutMs,
      );
      let cells: ScannedCell[];
      try {
        const scanning = scanRepos(repos, {
          reader: deps.reader ?? createGithubReader({ token: token! }),
          checks: deps.checks,
          signal: reading.signal,
        });
        scanning.catch(() => {}); // abandoned at the deadline; its rejection is not news
        // Raced so a hung reader cannot outlive the deadline; the reader has its own deadlines too.
        const expired = new Promise<never>((_, reject) =>
          reading.signal.addEventListener("abort", () => reject(reading.signal.reason), {
            once: true,
          }),
        );
        cells = await Promise.race([scanning, expired]);
      } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", stop);
      }

      const summary = summariseScan(cells);
      if (summary.applicableCells === 0) {
        // Counts only: this is the case "every repo unreadable", which must not be stored as data.
        return {
          status: "unavailable",
          reason: `no cell could be read (${summary.unreadableCells} unreadable of ${summary.reposTotal} repos); nothing stored`,
        };
      }
      // A result that outlived the scheduler's deadline is dropped, not written late.
      signal.throwIfAborted();
      const stored = await writeScan(
        deps.db,
        { startedAt, finishedAt: clock.now(), cells },
        { skipIfRecent: true },
      );
      // Another run wrote while this one was reading: its scan stands, this one is dropped.
      if (!stored) {
        return {
          status: "ok",
          samplesWritten: 0,
          note: "skipped: another run stored a scan first",
        };
      }
      return {
        status: "ok",
        samplesWritten: cells.length,
        note:
          stored.status === "partial"
            ? `partial scan: ${stored.reposUnreadable} of ${stored.reposTotal} repos have unreadable cells`
            : undefined,
      };
    },
  };

  const retention: Task = {
    name: RETENTION_TASK,
    kind: "maintenance",
    intervalMs: DAY_MS,
    timeoutMs: RETENTION_TIMEOUT_MS,
    async run() {
      const done = await pruneScans(deps.db);
      return {
        status: "ok",
        samplesWritten: 0,
        note: `dropped ${done.cellsDeleted} old cell(s) and ${done.scansDeleted} scan row(s)`,
      };
    },
  };

  return [scan, retention];
}
