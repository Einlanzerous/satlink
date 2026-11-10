import { applyRetention } from "../store/retention";
import { latestRolledHour, rollupHour } from "../store/rollup";
import { newestSampleTs } from "../store/samples";
import {
  DAY_MS,
  HOUR_MS,
  RAW_RETENTION_DAYS,
  WRITE_HORIZON_DAYS,
  clock,
  floorToHour,
  type Db,
} from "../store/types";
import type { Task } from "./scheduler";

/** The store calls the jobs make; a seam so the contract is testable without a DB. */
export interface MaintenanceStore {
  rollupHour(hour: Date): Promise<number>;
  applyRetention(): Promise<{ deletedSamples: number; trimmedRuns: number; skippedHours: Date[] }>;
  latestRolledHour(): Promise<Date | null>;
  newestSampleTs(): Promise<Date | null>;
}

export const dbMaintenanceStore = (db: Db): MaintenanceStore => ({
  rollupHour: (hour) => rollupHour(db, hour),
  applyRetention: () => applyRetention(db),
  latestRolledHour: () => latestRolledHour(db),
  newestSampleTs: () => newestSampleTs(db),
});

/** Run names in the run history; the prefix keeps them apart from collectors. */
export const ROLLUP_TASK = "maintenance:rollup";
export const RETENTION_TASK = "maintenance:retention";

const ROLLUP_INTERVAL_MS = 5 * 60_000;
const RETENTION_INTERVAL_MS = DAY_MS;
// A first run after downtime may roll up to 29 days of hours one by one.
const MAINTENANCE_TIMEOUT_MS = 10 * 60_000;

/**
 * Hours whose rollup is out of date because a run inserted rows into them. Shared
 * between the collector tasks (which add) and the rollup job (which drains). In
 * memory on purpose: if the process dies with entries pending, retention's count
 * check keeps that hour's raw and its skippedHours pass re-rolls it.
 */
export class TouchedHours {
  private readonly hours = new Set<number>();
  add(hours: readonly Date[]): void {
    for (const h of hours) this.hours.add(h.getTime());
  }
  pending(): Date[] {
    return [...this.hours].sort((a, b) => a - b).map((ms) => new Date(ms));
  }
  done(hour: Date): void {
    this.hours.delete(hour.getTime());
  }
}

export interface MaintenanceDeps {
  store: MaintenanceStore;
  touched: TouchedHours;
  /**
   * Longest `intervalMs + timeoutMs` among the collectors: how long after an hour
   * ends its last minute can still be landing. Rolling earlier is safe but wasteful.
   */
  collectorLagMs: number;
}

/**
 * The store's scheduler contract (docs/design.md, "Scheduler contract"), as two
 * ordinary tasks run by the same scheduler as the collectors.
 */
export function maintenanceTasks(deps: MaintenanceDeps): Task[] {
  const { store, touched, collectorLagMs } = deps;
  // The next hour to roll, once known. Advances only after a successful roll, so a
  // failed or timed-out run resumes where it stopped.
  let nextHour: Date | null = null;

  const rollup: Task = {
    name: ROLLUP_TASK,
    kind: "maintenance",
    intervalMs: ROLLUP_INTERVAL_MS,
    timeoutMs: MAINTENANCE_TIMEOUT_MS,
    async run(signal) {
      const now = clock.now();
      const horizon = floorToHour(new Date(now.getTime() - WRITE_HORIZON_DAYS * DAY_MS));
      if (nextHour === null) {
        // Resume at the newest rolled hour (re-rolled: it may have been half done),
        // else at the write horizon. Older unrolled hours are not lost: retention
        // keeps unrolled raw and its skippedHours pass rolls them.
        const latest = await store.latestRolledHour();
        nextHour = latest && latest.getTime() > horizon.getTime() ? latest : horizon;
      }

      // Hour H is rollable once H + 1h + lag has passed.
      const lastRollable = floorToHour(new Date(now.getTime() - HOUR_MS - collectorLagMs));
      let hoursRolled = 0;
      while (nextHour.getTime() <= lastRollable.getTime()) {
        signal.throwIfAborted();
        await store.rollupHour(nextHour);
        nextHour = new Date(nextHour.getTime() + HOUR_MS);
        hoursRolled += 1;
      }

      // Hours that took inserts after being rolled (a late minute, a backfill).
      // Those not yet rolled are covered by the pass above, so drop them.
      let rerolled = 0;
      for (const hour of touched.pending()) {
        if (hour.getTime() >= nextHour.getTime() || hour.getTime() < horizon.getTime()) {
          touched.done(hour);
          continue;
        }
        signal.throwIfAborted();
        await store.rollupHour(hour);
        touched.done(hour);
        rerolled += 1;
      }
      return {
        status: "ok",
        samplesWritten: 0,
        note: `rolled ${hoursRolled} hour(s), re-rolled ${rerolled} touched hour(s)`,
      };
    },
  };

  const retention: Task = {
    name: RETENTION_TASK,
    kind: "maintenance",
    intervalMs: RETENTION_INTERVAL_MS,
    timeoutMs: MAINTENANCE_TIMEOUT_MS,
    async run(signal) {
      // Retention deletes by the store clock. A clock far ahead of the data (a bad tick) would
      // roll and prune the CURRENT hour; once the clock is fixed that hour's later samples
      // could never be rolled in (a smaller recomputation is refused), and retention would
      // throw on it daily forever. So refuse when the cutoff is not behind the newest sample.
      const newest = await store.newestSampleTs();
      if (newest !== null) {
        const cutoff = floorToHour(new Date(clock.now().getTime() - RAW_RETENTION_DAYS * DAY_MS));
        if (cutoff.getTime() > newest.getTime() - DAY_MS) {
          throw new Error("clock ahead of data: refusing to prune live hours");
        }
      }
      const first = await store.applyRetention();
      // skippedHours are stuck, not finished: roll each (allowed at any age, its raw
      // is complete), then retention again. Rolling first, always, is the point:
      // retention only deletes what a rollup already counted.
      for (const hour of first.skippedHours) {
        signal.throwIfAborted();
        await store.rollupHour(hour);
      }
      const second = first.skippedHours.length > 0 ? await store.applyRetention() : first;
      if (second.skippedHours.length > 0) {
        const oldest = second.skippedHours[0]!.toISOString();
        throw new Error(
          `${second.skippedHours.length} hour(s) past retention still hold raw rows after ` +
            `re-rolling (oldest ${oldest}); raw is accumulating`,
        );
      }
      const deleted = first.deletedSamples + (second === first ? 0 : second.deletedSamples);
      const trimmed = first.trimmedRuns + (second === first ? 0 : second.trimmedRuns);
      return {
        status: "ok",
        samplesWritten: 0,
        note: `deleted ${deleted} raw sample(s), trimmed ${trimmed} run(s), re-rolled ${first.skippedHours.length} stuck hour(s)`,
      };
    },
  };

  return [rollup, retention];
}
