import { TIMED_OUT, withTimeout } from "../lib/with-timeout";
import type { StoredRun } from "../store/runs";
import type { Scheduler } from "./scheduler";

export const STALE_AFTER_INTERVALS = 2;
const READ_TIMEOUT_MS = 2_000;

export interface CollectorStatus {
  name: string;
  kind: "collector" | "maintenance";
  intervalMs: number;
  /** The latest run, or null before the first one finishes. */
  lastRun: {
    status: StoredRun["status"];
    reason: string | null;
    samplesWritten: number;
    startedAt: string;
    finishedAt: string;
  } | null;
  /** No run finished within 2x the interval (counted from boot until the first one). */
  stale: boolean;
  running: boolean;
  skippedTicks: number;
  lastSkippedAt: string | null;
}

/** Counts for /healthz. `stale` overlaps the status counts: a stale collector keeps its last status. */
export interface CollectorSummary {
  total: number;
  ok: number;
  unavailable: number;
  error: number;
  stale: number;
}

export interface CollectorStatusSource {
  list(): Promise<CollectorStatus[]>;
  summary(): Promise<CollectorSummary>;
}

export interface StatusDeps {
  scheduler: Pick<Scheduler, "status">;
  latestRuns: () => Promise<StoredRun[]>;
  now: () => Date;
  /** When the scheduler started: a never-run collector is only stale after 2 intervals from here. */
  startedAt: Date;
}

export function createCollectorStatus(deps: StatusDeps): CollectorStatusSource {
  async function list(): Promise<CollectorStatus[]> {
    // Bounded: a pool query against an unreachable database queues instead of failing.
    const runs = await withTimeout(deps.latestRuns(), READ_TIMEOUT_MS);
    if (runs === TIMED_OUT) throw new Error("run status read timed out");
    const byName = new Map(runs.map((r) => [r.collector, r]));
    const now = deps.now().getTime();

    // Driven from the registered tasks, not from run history: a collector that has
    // never run still appears, and one removed from the registry does not.
    return deps.scheduler.status().map((t) => {
      const run = byName.get(t.name);
      const since = run ? run.finishedAt.getTime() : deps.startedAt.getTime();
      return {
        name: t.name,
        kind: t.name.startsWith("maintenance:") ? "maintenance" : "collector",
        intervalMs: t.intervalMs,
        lastRun: run
          ? {
              status: run.status,
              reason: run.reason,
              samplesWritten: run.samplesWritten,
              startedAt: run.startedAt.toISOString(),
              finishedAt: run.finishedAt.toISOString(),
            }
          : null,
        stale: now - since > STALE_AFTER_INTERVALS * t.intervalMs,
        running: t.running,
        skippedTicks: t.skippedTicks,
        lastSkippedAt: t.lastSkippedAt?.toISOString() ?? null,
      };
    });
  }

  return {
    list,
    async summary() {
      const all = await list();
      const count = (s: StoredRun["status"]) => all.filter((c) => c.lastRun?.status === s).length;
      return {
        total: all.length,
        ok: count("ok"),
        unavailable: count("unavailable"),
        error: count("error"),
        stale: all.filter((c) => c.stale).length,
      };
    },
  };
}
