import type { InsertResult, SampleInput } from "../store/samples";
import type { Task, TaskOutcome } from "./scheduler";
import type { Collector } from "./types";

export interface CollectorTaskDeps {
  insertSamples: (batch: readonly SampleInput[]) => Promise<InsertResult>;
  /** Hours whose rollup this run made out of date (feeds the rollup job). */
  onTouched: (hours: Date[]) => void;
}

/**
 * Wraps a collector as a scheduler task. This is where the "never zero" rule is made
 * structural: the only way to write is a non-empty `samples` array, `insertSamples`
 * refuses a batch holding a non-finite or out-of-range value before anything is
 * stored, and `unavailable` needs a real reason or the run is an error instead.
 */
export function collectorTask(collector: Collector, deps: CollectorTaskDeps): Task {
  return {
    name: collector.name,
    intervalMs: collector.intervalMs,
    timeoutMs: collector.timeoutMs,
    async run(signal): Promise<TaskOutcome> {
      const result: unknown = await collector.collect({ signal });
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
