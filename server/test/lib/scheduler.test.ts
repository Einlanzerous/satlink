import { describe, expect, test } from "bun:test";
import { createScheduler, JITTER_FRACTION, type Task } from "../../src/collector/scheduler";
import type { RunRecord } from "../../src/store/runs";
import { deferred, fakeTimers } from "../fake-timers";

// random() = 0.5 means zero jitter on a tick and a first run at 5% of the interval.
const MID = () => 0.5;

function harness(tasks: Task[], random: () => number = MID) {
  const timers = fakeTimers();
  const runs: RunRecord[] = [];
  const logs: string[] = [];
  const scheduler = createScheduler({
    tasks,
    timers,
    random,
    record: async (r) => {
      runs.push(r);
    },
    log: (m) => logs.push(m),
  });
  return { timers, runs, logs, scheduler };
}

const okTask = (name: string, over: Partial<Task> = {}): Task => ({
  name,
  kind: "collector",
  intervalMs: 1000,
  timeoutMs: 400,
  run: async () => ({ status: "ok", samplesWritten: 1 }),
  ...over,
});

describe("scheduler", () => {
  test("runs each task on its interval and records every run", async () => {
    const { timers, runs, scheduler } = harness([okTask("a")]);
    scheduler.start();
    await timers.advance(3200); // first run at 50ms, then 1050, 2050, 3050
    expect(runs.map((r) => r.collector)).toEqual(["a", "a", "a", "a"]);
    expect(runs.every((r) => r.status === "ok" && r.samplesWritten === 1)).toBe(true);
    await scheduler.stop(100);
  });

  test("never overlaps a task with itself: later ticks are skipped, not queued", async () => {
    const gate = deferred();
    let started = 0;
    const { timers, runs, scheduler } = harness([
      okTask("slow", {
        timeoutMs: 60_000,
        run: async () => {
          started += 1;
          await gate.promise;
          return { status: "ok", samplesWritten: 1 };
        },
      }),
    ]);
    scheduler.start();
    await timers.advance(3100); // ticks at 50, 1050, 2050, 3050
    expect(started).toBe(1);
    expect(scheduler.status()[0]).toMatchObject({ running: true, skippedTicks: 3 });
    expect(scheduler.status()[0]!.lastSkippedAt).not.toBeNull();

    gate.resolve();
    await timers.advance(0);
    expect(runs).toHaveLength(1);
    // Nothing was queued behind it: the next run waits for the next tick.
    expect(started).toBe(1);
    await timers.advance(1000);
    expect(started).toBe(2);
    await scheduler.stop(100);
  });

  test("a timeout records error with a reason, fires the abort signal and frees the slot", async () => {
    let signal: AbortSignal | undefined;
    let started = 0;
    const { timers, runs, scheduler } = harness([
      okTask("hang", {
        timeoutMs: 300,
        run: (s) => {
          signal = s;
          started += 1;
          return new Promise(() => {}); // never settles, ignores the signal
        },
      }),
    ]);
    scheduler.start();
    await timers.advance(400); // starts at 50, deadline at 350
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: "error", reason: "timed out after 300ms" });
    expect(signal?.aborted).toBe(true);
    expect(scheduler.status()[0]!.running).toBe(false);
    await timers.advance(1000);
    expect(started).toBe(2); // not stuck forever behind the hung run
    await scheduler.stop(100);
  });

  test("a throwing, a rejecting and a hanging task never delay or stop a healthy one", async () => {
    const { timers, runs, scheduler } = harness([
      okTask("throws", {
        run: () => {
          throw new Error("synchronous boom");
        },
      }),
      okTask("rejects", { run: async () => Promise.reject(new TypeError("async boom")) }),
      okTask("hangs", { timeoutMs: 300, run: () => new Promise(() => {}) }),
      okTask("healthy"),
    ]);
    scheduler.start();
    await timers.advance(3200);

    const by = (n: string) => runs.filter((r) => r.collector === n);
    expect(by("healthy")).toHaveLength(4);
    expect(by("healthy").every((r) => r.status === "ok")).toBe(true);
    // Healthy ran at exactly the same instants it would have alone: no delay.
    expect(by("healthy").map((r) => r.startedAt.getTime() - timers.now().getTime())).toEqual([
      -3150, -2150, -1150, -150,
    ]);
    expect(by("throws")[0]).toMatchObject({ status: "error", reason: "Error: synchronous boom" });
    expect(by("rejects")[0]).toMatchObject({ status: "error", reason: "TypeError: async boom" });
    expect(by("hangs")[0]).toMatchObject({ status: "error", reason: "timed out after 300ms" });
    expect(by("throws")).toHaveLength(4);
    // The hanging task is still in flight, so stop needs the fake clock to reach its deadline.
    const stopping = scheduler.stop(100);
    await timers.advance(100);
    expect(await stopping).toEqual({ abandoned: ["hangs"] });
  });

  test("a failing recorder is logged and does not stop the schedule", async () => {
    const timers = fakeTimers();
    const logs: string[] = [];
    let calls = 0;
    const scheduler = createScheduler({
      tasks: [okTask("a")],
      timers,
      random: MID,
      record: async () => {
        calls += 1;
        throw new Error("db down");
      },
      log: (m) => logs.push(m),
    });
    scheduler.start();
    await timers.advance(2200);
    expect(calls).toBe(3);
    expect(logs.some((l) => l.includes("could not record"))).toBe(true);
    await scheduler.stop(100);
  });

  test("an unavailable outcome is recorded with its reason", async () => {
    const { timers, runs, scheduler } = harness([
      okTask("u", { run: async () => ({ status: "unavailable", reason: "no token" }) }),
    ]);
    scheduler.start();
    await timers.advance(100);
    expect(runs[0]).toMatchObject({ status: "unavailable", reason: "no token" });
    await scheduler.stop(100);
  });

  test("jitter stays within +-10% of the interval, first run within 10%", async () => {
    for (const r of [0, 0.999999]) {
      const { timers, scheduler } = harness([okTask("j", { timeoutMs: 77 })], () => r);
      scheduler.start();
      await timers.advance(5000);
      await scheduler.stop(10);
      const ticks = timers.delays.filter((d) => d !== 77 && d !== 10);
      const [first, ...rest] = ticks;
      expect(first!).toBeGreaterThanOrEqual(0);
      expect(first!).toBeLessThanOrEqual(1000 * JITTER_FRACTION);
      expect(rest.length).toBeGreaterThan(2);
      for (const d of rest) {
        expect(d).toBeGreaterThanOrEqual(1000 * (1 - JITTER_FRACTION));
        expect(d).toBeLessThanOrEqual(1000 * (1 + JITTER_FRACTION));
      }
    }
  });

  test("stop waits for an in-flight run that finishes inside the deadline", async () => {
    const gate = deferred();
    const { timers, runs, scheduler } = harness([
      okTask("w", {
        timeoutMs: 60_000,
        run: async () => {
          await gate.promise;
          return { status: "ok", samplesWritten: 2 };
        },
      }),
    ]);
    scheduler.start();
    await timers.advance(100);
    let result: { abandoned: string[] } | undefined;
    const stopping = scheduler.stop(5000).then((r) => (result = r));
    await timers.advance(10);
    expect(result).toBeUndefined(); // still waiting on the run
    gate.resolve();
    await stopping;
    expect(result).toEqual({ abandoned: [] });
    expect(runs).toHaveLength(1); // the run was recorded before stop returned
  });

  test("stop gives up at the deadline, aborts what is left and names it", async () => {
    let signal: AbortSignal | undefined;
    const { timers, scheduler } = harness([
      okTask("stuck", {
        timeoutMs: 60_000,
        run: (s) => {
          signal = s;
          return new Promise(() => {});
        },
      }),
      okTask("fine"),
    ]);
    scheduler.start();
    await timers.advance(100);
    let result: { abandoned: string[] } | undefined;
    void scheduler.stop(2000).then((r) => (result = r));
    await timers.advance(1999);
    expect(result).toBeUndefined();
    await timers.advance(2);
    expect(result).toEqual({ abandoned: ["stuck"] });
    expect(signal?.aborted).toBe(true);
  });

  test("after stop nothing is scheduled and no tick runs", async () => {
    const { timers, runs, scheduler } = harness([okTask("a")]);
    scheduler.start();
    await timers.advance(100);
    await scheduler.stop(100);
    const before = runs.length;
    expect(timers.pending()).toBe(0);
    await timers.advance(10_000);
    expect(runs).toHaveLength(before);
  });

  test("refuses a bad registration up front", () => {
    const mk = (tasks: Task[]) => () => harness(tasks);
    expect(mk([okTask("a"), okTask("a")])).toThrow("duplicate task name: a");
    expect(mk([okTask("a", { intervalMs: 0 })])).toThrow("intervalMs");
    expect(mk([okTask("a", { timeoutMs: Number.NaN })])).toThrow("timeoutMs");
    expect(mk([okTask(" ")])).toThrow("needs a name");
    expect(mk([okTask("a", { intervalMs: 2_147_483_648 })])).toThrow("intervalMs");
    expect(mk([okTask("a", { timeoutMs: 2_147_483_648 })])).toThrow("timeoutMs");
    expect(() =>
      harness([okTask("a", { intervalMs: 2_147_483_647, timeoutMs: 2_147_483_647 })]),
    ).not.toThrow();
  });
});
