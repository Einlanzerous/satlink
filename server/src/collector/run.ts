import type { InsertResult, SampleInput } from "../store/samples";
import { MAX_TIMER_MS, realTimers, type Task, type TaskOutcome, type Timers } from "./scheduler";
import type { Collector } from "./types";

export interface CollectorTaskDeps {
  /** Injectable so tests drive the collect deadline by hand. */
  timers?: Timers;
  insertSamples: (batch: readonly SampleInput[]) => Promise<InsertResult>;
  /** Hours whose rollup this run made out of date (feeds the rollup job). */
  onTouched: (hours: Date[]) => void;
}

/**
 * How long the store write may take, on top of the collector's own `timeoutMs`. The write
 * is one transaction and cannot be aborted, so this only bounds how long a stuck one is
 * left unrecorded: at this deadline the run is recorded `error` but the slot stays held
 * until the write settles (the pool and the DB watchdog are what end a truly dead one).
 */
export const WRITE_DEADLINE_MS = 120_000;

const COLLECT_TIMEOUT = Symbol("collect-timeout");

/**
 * Wraps a collector as a scheduler task. `timeoutMs` bounds `collect()` only; the write
 * that follows is not under it (see WRITE_DEADLINE_MS).
 *
 * This is where the "never zero" rule is made
 * structural: the only way to write is a non-empty `samples` array, `insertSamples`
 * refuses a batch holding a non-finite or out-of-range value before anything is
 * stored, and `unavailable` needs a real reason or the run is an error instead.
 */
export function collectorTask(collector: Collector, deps: CollectorTaskDeps): Task {
  // The "maintenance:" prefix names the store jobs in run history and the API.
  if (collector.name.startsWith("maintenance:")) {
    throw new Error(`collector name must not start with "maintenance:": ${collector.name}`);
  }
  const timers = deps.timers ?? realTimers;
  return {
    name: collector.name,
    kind: "collector",
    intervalMs: collector.intervalMs,
    // The scheduler's deadline covers collect plus write; collect has its own, below.
    timeoutMs: Math.min(collector.timeoutMs + WRITE_DEADLINE_MS, MAX_TIMER_MS),
    holdSlotUntilSettled: true,
    async run(signal): Promise<TaskOutcome> {
      // Only collect() is raced against its deadline. The collector gets its own signal so
      // a collect timeout aborts it, and the scheduler's (stop, write deadline) too.
      const inner = new AbortController();
      const forward = () => inner.abort(signal.reason);
      signal.addEventListener("abort", forward, { once: true });
      let handle: unknown;
      const deadline = new Promise<typeof COLLECT_TIMEOUT>((resolve) => {
        handle = timers.setTimeout(() => resolve(COLLECT_TIMEOUT), collector.timeoutMs);
      });
      const pending = (async () => collector.collect({ signal: inner.signal }))();
      pending.catch(() => {}); // an abandoned collect may reject later
      let result: unknown;
      try {
        const raced = await Promise.race([pending, deadline]);
        if (raced === COLLECT_TIMEOUT) {
          const reason = `timed out after ${collector.timeoutMs}ms`;
          inner.abort(new Error(reason));
          throw new Error(reason);
        }
        result = raced;
      } finally {
        timers.clearTimeout(handle);
        signal.removeEventListener("abort", forward);
      }
      // Collectors are typed, but a JS-shaped mistake must not become a write.
      const r = (typeof result === "object" && result !== null ? result : {}) as Record<
        string,
        unknown
      >;
      const hasSamples = "samples" in r;
      const hasUnavailable = "unavailable" in r;
      if (hasSamples === hasUnavailable) {
        throw new Error("collector must return exactly one of { samples } or { unavailable }");
      }

      if (hasUnavailable) {
        const reason = r.unavailable;
        if (typeof reason !== "string" || reason.trim() === "") {
          throw new Error("collector returned unavailable without a reason");
        }
        return { status: "unavailable", reason: reason.trim() };
      }

      const batch = r.samples;
      if (!Array.isArray(batch) || batch.length === 0) {
        // Nothing to report is not an ok run: that reads as "healthy and quiet".
        throw new Error("collector returned no samples; return unavailable with a reason instead");
      }
      // A result that outlived its timeout is dropped, not written late.
      signal.throwIfAborted();

      const done = await deps.insertSamples(batch as SampleInput[]);
      deps.onTouched(done.touchedHours);

      const refused: string[] = [];
      if (done.rejectedStale > 0) refused.push(`${done.rejectedStale} refused as stale`);
      if (done.rejectedFuture > 0) refused.push(`${done.rejectedFuture} refused as future-dated`);
      const note = refused.join(", ");
      // Dropped data must be visible (docs/design.md). If the whole batch was
      // refused the run stored nothing, which is a failure, not a note.
      const refusedCount = done.rejectedStale + done.rejectedFuture;
      if (refusedCount === batch.length) throw new Error(`all samples ${note}`);
      return {
        status: "ok",
        samplesWritten: done.inserted,
        ...(note ? { note } : {}),
      };
    },
  };
}
