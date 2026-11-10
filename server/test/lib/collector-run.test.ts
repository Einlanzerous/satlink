import { describe, expect, test } from "bun:test";
import { collectorTask, WRITE_DEADLINE_MS } from "../../src/collector/run";
import { createScheduler } from "../../src/collector/scheduler";
import type { RunRecord } from "../../src/store/runs";
import { deferred, fakeTimers } from "../fake-timers";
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

describe("collectorTask under a scheduler: the deadline bounds collect, not the write", () => {
  const gate = () => deferred();
  function build(insertGate: ReturnType<typeof gate>, collect?: Collector["collect"]) {
    const timers = fakeTimers();
    const runs: RunRecord[] = [];
    const inserts: number[] = [];
    const task = collectorTask(
      {
        name: "c",
        intervalMs: 1000,
        timeoutMs: 300,
        collect: collect ?? (async () => ({ samples: [sample(1)] })),
      },
      {
        timers,
        insertSamples: async (b) => {
          inserts.push(b.length);
          await insertGate.promise;
          return { inserted: b.length, rejectedStale: 0, rejectedFuture: 0, touchedHours: [] };
        },
        onTouched: () => {},
      },
    );
    const scheduler = createScheduler({
      tasks: [task],
      timers,
      random: () => 0.5,
      record: async (r) => void runs.push(r),
    });
    return { timers, runs, inserts, scheduler };
  }

  // Regression (review A2/B4): the old runtime put collect AND the write under one
  // deadline, recorded `error / 0` while the insert was still running, freed the slot
  // and let a second run write concurrently.
  test("a write still running past timeoutMs is not recorded as error, and no second run starts", async () => {
    const g = gate();
    const { timers, runs, inserts, scheduler } = build(g);
    scheduler.start();
    await timers.advance(400); // collect finished at once; write is stuck past timeoutMs
    expect(runs).toEqual([]);
    expect(scheduler.status()[0]!.running).toBe(true);
    await timers.advance(2000); // several ticks while the write is in flight
    expect(inserts).toEqual([1]); // no overlapping run reached the database
    expect(scheduler.status()[0]!.skippedTicks).toBeGreaterThan(0);

    g.resolve();
    await timers.advance(0);
    expect(runs[0]).toMatchObject({ status: "ok", samplesWritten: 1 }); // the real count
    const stopping = scheduler.stop(10);
    await timers.advance(10);
    await stopping;
  });

  test("a hung write is recorded error at the write deadline but keeps the slot until it settles", async () => {
    const g = gate();
    const { timers, runs, inserts, scheduler } = build(g);
    scheduler.start();
    await timers.advance(WRITE_DEADLINE_MS + 1000);
    expect(runs[0]).toMatchObject({ status: "error" });
    expect(runs[0]!.reason).toContain("timed out");
    expect(scheduler.status()[0]!.running).toBe(true);
    expect(inserts).toEqual([1]);
    g.resolve();
    await timers.advance(2000);
    expect(inserts.length).toBe(2); // slot freed only once the write settled
    g.resolve();
    const stopping = scheduler.stop(10);
    await timers.advance(10);
    await stopping;
  });

  test("a collect that exceeds timeoutMs is an error, aborts its signal and writes nothing", async () => {
    let signal: AbortSignal | undefined;
    const g = gate();
    const { timers, runs, inserts, scheduler } = build(g, (ctx) => {
      signal = ctx.signal;
      return new Promise(() => {});
    });
    scheduler.start();
    await timers.advance(400);
    expect(runs[0]).toMatchObject({ status: "error", reason: "Error: timed out after 300ms" });
    expect(signal?.aborted).toBe(true);
    expect(inserts).toEqual([]);
    expect(scheduler.status()[0]!.running).toBe(false);
    const stopping = scheduler.stop(10);
    await timers.advance(10);
    await stopping;
  });

  test("a collector may not take the maintenance: prefix", () => {
    expect(() =>
      collectorTask(
        {
          name: "maintenance:x",
          intervalMs: 1,
          timeoutMs: 1,
          collect: async () => ({ unavailable: "x" }),
        },
        {
          insertSamples: async () => ({
            inserted: 0,
            rejectedStale: 0,
            rejectedFuture: 0,
            touchedHours: [],
          }),
          onTouched: () => {},
        },
      ),
    ).toThrow("maintenance:");
  });
});
