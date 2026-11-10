import { describe, expect, test } from "bun:test";
import { collectorTask } from "../../src/collector/run";
import type { CollectResult, Collector } from "../../src/collector/types";
import type { InsertResult, SampleInput } from "../../src/store/samples";

const sample = (value: number): SampleInput => ({
  subject: "svc",
  metric: "up",
  ts: new Date("2026-06-01T00:00:00Z"),
  value,
});

function setup(result: () => Promise<CollectResult | unknown>, insert?: Partial<InsertResult>) {
  const inserted: SampleInput[][] = [];
  const touched: Date[][] = [];
  const collector: Collector = {
    name: "c",
    intervalMs: 1000,
    timeoutMs: 500,
    collect: result as Collector["collect"],
  };
  const task = collectorTask(collector, {
    insertSamples: async (batch) => {
      inserted.push([...batch]);
      return {
        inserted: batch.length,
        rejectedStale: 0,
        rejectedFuture: 0,
        touchedHours: [],
        ...insert,
      };
    },
    onTouched: (h) => touched.push(h),
  });
  return { task, inserted, touched };
}
const run = (task: ReturnType<typeof setup>["task"], signal = new AbortController().signal) =>
  task.run(signal);

describe("collectorTask", () => {
  test("unavailable writes nothing and carries its reason", async () => {
    const { task, inserted } = setup(async () => ({ unavailable: "  token missing " }));
    expect(await run(task)).toEqual({ status: "unavailable", reason: "token missing" });
    expect(inserted).toEqual([]);
  });

  test("an unavailable with an empty, blank or non-string reason is an error, not a run", async () => {
    for (const reason of ["", "   ", undefined, 7]) {
      const { task, inserted } = setup(async () => ({ unavailable: reason }));
      await expect(run(task)).rejects.toThrow("without a reason");
      expect(inserted).toEqual([]);
    }
  });

  test("a result with both shapes, neither, or no samples is an error and writes nothing", async () => {
    const bad: unknown[] = [{ samples: [sample(1)], unavailable: "x" }, {}, null, { samples: [] }];
    for (const result of bad) {
      const { task, inserted } = setup(async () => result);
      await expect(run(task)).rejects.toThrow();
      expect(inserted).toEqual([]);
    }
  });

  test("samples are written, reported and their touched hours handed on", async () => {
    const hours = [new Date("2026-06-01T00:00:00Z")];
    const { task, inserted, touched } = setup(async () => ({ samples: [sample(0), sample(2)] }), {
      touchedHours: hours,
    });
    expect(await run(task)).toEqual({ status: "ok", samplesWritten: 2 });
    expect(inserted[0]).toHaveLength(2);
    expect(touched).toEqual([hours]);
  });

  test("refused samples are put in the run note", async () => {
    const { task } = setup(async () => ({ samples: [sample(1), sample(2), sample(3)] }), {
      inserted: 1,
      rejectedStale: 1,
      rejectedFuture: 1,
    });
    expect(await run(task)).toEqual({
      status: "ok",
      samplesWritten: 1,
      note: "1 refused as stale, 1 refused as future-dated",
    });
  });

  test("a batch refused in full stored nothing, so the run is an error", async () => {
    const { task } = setup(async () => ({ samples: [sample(1)] }), {
      inserted: 0,
      rejectedStale: 1,
    });
    await expect(run(task)).rejects.toThrow("all samples 1 refused as stale");
  });

  test("a result that arrives after the abort is dropped, not written", async () => {
    const controller = new AbortController();
    const { task, inserted } = setup(async () => {
      controller.abort(new Error("timed out"));
      return { samples: [sample(1)] };
    });
    await expect(run(task, controller.signal)).rejects.toThrow("timed out");
    expect(inserted).toEqual([]);
  });

  test("a collector that throws surfaces as a rejection for the scheduler to record", async () => {
    const { task } = setup(async () => {
      throw new Error("source exploded");
    });
    await expect(run(task)).rejects.toThrow("source exploded");
  });
});
