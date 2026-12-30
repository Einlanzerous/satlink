import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import postgres from "postgres";
import { createApp } from "../../src/app";
import { collectorTask } from "../../src/collector/run";
import {
  dbMaintenanceStore,
  maintenanceTasks,
  RETENTION_TASK,
  ROLLUP_TASK,
  TouchedHours,
} from "../../src/collector/maintenance";
import { createScheduler } from "../../src/collector/scheduler";
import { createCollectorStatus } from "../../src/collector/status";
import type { Collector } from "../../src/collector/types";
import { createDatabase } from "../../src/db";
import { runMigrations } from "../../src/lib/migrate";
import { applyRetention } from "../../src/store/retention";
import { rollupRange } from "../../src/store/rollup";
import { latestRuns, recordRun, type RunRecord } from "../../src/store/runs";
import { insertSamples, type SampleInput } from "../../src/store/samples";
import { clock } from "../../src/store/types";
import {
  noOverview,
  noServices,
  noPractices,
  noEvals,
  noBox,
  noDelivery,
  noAlerts,
} from "../support";
import { fakeTimers } from "../fake-timers";
import { passingAccess } from "../access-fixture";

const { access: ACCESS, headers: ASSERTION } = await passingAccess();

const url = process.env.DATABASE_URL_TEST!;
const sql = postgres(url, { max: 1 });
const database = createDatabase(url, { pingTimeoutMs: 2000 });
const { db } = database;

beforeAll(() => runMigrations(url));
beforeEach(async () => {
  await sql`truncate samples, hourly_rollups, collector_runs restart identity`;
});
const realNow = clock.now;
afterEach(() => {
  clock.now = realNow;
});
afterAll(async () => {
  await sql.end();
  await database.shutdown();
});

const NOW = new Date("2026-06-01T12:30:00Z");
const count = async (table: "samples" | "hourly_rollups" | "collector_runs") => {
  const [row] = await sql<{ n: string }[]>`select count(*) as n from ${sql(table)}`;
  return Number(row?.n);
};
const sampleAt = (ts: Date, value: number, metric = "up"): SampleInput => ({
  subject: "svc",
  metric,
  ts,
  value,
});

/** Real scheduler, real store, fake time: runs `ms` of the schedule. */
async function runCollectors(collectors: Collector[], ms: number) {
  const timers = fakeTimers(NOW.toISOString());
  clock.now = () => timers.now();
  const touched = new TouchedHours();
  const scheduler = createScheduler({
    tasks: collectors.map((c) =>
      collectorTask(c, {
        insertSamples: (b) => insertSamples(db, b),
        onTouched: (h) => touched.add(h),
      }),
    ),
    timers,
    random: () => 0,
    record: (r) => recordRun(db, r),
  });
  scheduler.start();
  // Real DB round trips need real turns of the event loop, which the fake clock's
  // settle does not give: step in small slices with a real pause between.
  for (let t = 0; t < ms; t += 50) {
    await timers.advance(50);
    await new Promise((r) => setTimeout(r, 15));
  }
  // Wait in real time, without advancing the fake clock (that could start a run or fire
  // a deadline), for any run still in its real DB round trip. Stopping with one in flight
  // returns `abandoned` and lets the late write land after the next test's truncate.
  const until = Date.now() + 5000;
  while (scheduler.status().some((t) => t.running) && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 5));
  }
  const stopping = scheduler.stop(100);
  await timers.advance(100);
  // A leak must fail here, in the test that caused it, not in the next one.
  expect(await stopping).toEqual({ abandoned: [] });
  return { scheduler, timers, touched };
}

const col = (name: string, collect: Collector["collect"], timeoutMs = 800): Collector => ({
  name,
  intervalMs: 1000,
  timeoutMs: timeoutMs,
  collect,
});

describe("run recording against a real database", () => {
  test("ok, unavailable, error and a throwing collector each leave one honest run row", async () => {
    await runCollectors(
      [
        col("good", async () => ({ samples: [sampleAt(NOW, 1)] })),
        col("down", async () => ({ unavailable: "docker socket not readable" })),
        col("nan", async () => ({ samples: [sampleAt(NOW, Number.NaN, "nan")] })),
        col("boom", async () => {
          throw new Error("kaboom");
        }),
      ],
      200,
    );
    const runs = Object.fromEntries((await latestRuns(db)).map((r) => [r.collector, r]));
    expect(runs.good).toMatchObject({ status: "ok", samplesWritten: 1, reason: null });
    expect(runs.down).toMatchObject({
      status: "unavailable",
      samplesWritten: 0,
      reason: "docker socket not readable",
    });
    expect(runs.nan).toMatchObject({ status: "error", samplesWritten: 0 });
    expect(runs.nan!.reason).toContain("non-finite");
    expect(runs.boom).toMatchObject({ status: "error", reason: "Error: kaboom" });
    // Only the healthy collector wrote a sample: unavailable and NaN wrote nothing.
    const rows = await sql<{ metric: string }[]>`select metric from samples`;
    expect(rows.map((r) => r.metric)).toEqual(["up"]);
  });

  test("refused stale samples are visible in the ok run's reason", async () => {
    const old = new Date(NOW.getTime() - 40 * 86_400_000);
    await runCollectors(
      [col("late", async () => ({ samples: [sampleAt(NOW, 1), sampleAt(old, 1)] }))],
      100,
    );
    const [run] = await latestRuns(db);
    expect(run).toMatchObject({ status: "ok", samplesWritten: 1, reason: "1 refused as stale" });
  });
});

describe("a slow write is not cut off by the collect deadline (review B4)", () => {
  // The old runtime recorded `error / 0` at timeoutMs while a large insert was still
  // running, and the rows landed anyway.
  test("a 60k-sample batch with timeoutMs 5 is recorded ok with its real count", async () => {
    const batch: SampleInput[] = [];
    for (let i = 0; i < 60_000; i++) batch.push(sampleAt(new Date(NOW.getTime() - i * 1000), i));
    const runs: RunRecord[] = [];
    clock.now = () => NOW;
    const scheduler = createScheduler({
      tasks: [
        collectorTask(
          col("big", async () => ({ samples: batch }), 5),
          { insertSamples: (b) => insertSamples(db, b), onTouched: () => {} },
        ),
      ],
      random: () => 0, // real timers, first run immediately
      record: async (r) => {
        runs.push(r);
        await recordRun(db, r);
      },
    });
    scheduler.start();
    const until = Date.now() + 30_000;
    while (runs.length === 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
    expect(await scheduler.stop(5000)).toEqual({ abandoned: [] });
    expect(runs[0]).toMatchObject({ status: "ok", samplesWritten: 60_000 });
    expect(await count("samples")).toBe(60_000);
  });
});

describe("the /api surface and /healthz over real run history", () => {
  async function appWith(now = NOW) {
    const timers = fakeTimers(now.toISOString());
    const scheduler = createScheduler({
      tasks: [
        {
          name: "probe",
          kind: "collector" as const,
          intervalMs: 60_000,
          timeoutMs: 1000,
          run: async () => ({ status: "ok", samplesWritten: 0 }),
        },
      ],
      timers,
      record: async () => {},
    });
    const status = createCollectorStatus({
      scheduler,
      latestRuns: () => latestRuns(db),
      now: () => now,
      startedAt: new Date(now.getTime() - 3_600_000),
    });
    return createApp({
      identity: { version: "dev", sha: null },
      probeDatabase: database.ping,
      collectors: status,
      overview: noOverview,
      services: noServices,
      practices: noPractices,
      evals: noEvals,
      box: noBox,
      delivery: noDelivery,
      alerts: noAlerts,
      access: ACCESS,
    });
  }
  const seedRun = (status: "ok" | "error", finished: Date) =>
    recordRun(
      db,
      status === "ok"
        ? {
            collector: "probe",
            status,
            samplesWritten: 2,
            startedAt: finished,
            finishedAt: finished,
          }
        : {
            collector: "probe",
            status,
            reason: "source exploded",
            startedAt: finished,
            finishedAt: finished,
          },
    );

  test("403 for everything under /api without a valid assertion, a bearer included", async () => {
    const app = await appWith();
    await seedRun("ok", NOW);
    for (const path of ["/api/collectors", "/api", "/api/other"]) {
      expect((await app.request(path)).status).toBe(403);
      expect((await app.request(path, { headers: { authorization: "Bearer x" } })).status).toBe(
        403,
      );
    }
  });

  test("a valid assertion gets 200 with the latest run and its staleness", async () => {
    const app = await appWith();
    await seedRun("ok", new Date(NOW.getTime() - 200_000)); // older than 2 x 60s
    await seedRun("error", new Date(NOW.getTime() - 10_000));
    const res = await app.request("/api/collectors", { headers: ASSERTION });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { collectors: Record<string, unknown>[] };
    expect(body.collectors).toHaveLength(1);
    expect(body.collectors[0]).toMatchObject({
      name: "probe",
      kind: "collector",
      stale: false,
      lastRun: { status: "error", reason: "source exploded" },
    });
  });

  test("a stale collector is reported stale", async () => {
    const app = await appWith();
    await seedRun("ok", new Date(NOW.getTime() - 121_000));
    const res = await app.request("/api/collectors", { headers: ASSERTION });
    const body = (await res.json()) as { collectors: { stale: boolean }[] };
    expect(body.collectors[0]!.stale).toBe(true);
  });

  test("/healthz stays 200 with only a summary while a collector is failing and stale", async () => {
    const app = await appWith();
    await seedRun("error", new Date(NOW.getTime() - 500_000));
    const res = await app.request("/healthz");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      status: "ok",
      version: "dev",
      sha: null,
      collectors: { total: 1, ok: 0, unavailable: 0, error: 1, stale: 1 },
    });
    // A summary only: no run reasons, no names.
    expect(JSON.stringify(body)).not.toContain("source exploded");
    expect(JSON.stringify(body)).not.toContain("probe");
  });
});

describe("maintenance against the real store: the scheduler contract", () => {
  const signal = () => new AbortController().signal;
  const old = new Date("2026-04-01T05:00:00Z"); // 61 days before NOW: past retention
  const seedOld = async () => {
    // Insert while the clock is back then, as the collector would have.
    clock.now = () => new Date("2026-04-01T06:30:00Z");
    await insertSamples(db, [
      sampleAt(old, 1),
      sampleAt(new Date(old.getTime() + 60_000), 3),
      sampleAt(new Date(old.getTime() + 120_000), 5),
    ]);
    clock.now = () => NOW;
  };

  test("retention BEFORE any rollup loses nothing: it keeps the raw and names the hour", async () => {
    await seedOld();
    clock.now = () => NOW;
    const result = await applyRetention(db);
    expect(result.deletedSamples).toBe(0);
    expect(result.skippedHours).toEqual([new Date("2026-04-01T05:00:00Z")]);
    expect(await count("samples")).toBe(3);
  });

  test("the retention job rolls the stuck hour first, then prunes: history survives as a rollup", async () => {
    await seedOld();
    // A live series: with only 61-day-old data the clock guard would (rightly) not trust "now".
    clock.now = () => NOW;
    await insertSamples(db, [sampleAt(NOW, 9, "live")]);
    const tasks = maintenanceTasks({
      store: dbMaintenanceStore(db),
      touched: new TouchedHours(),
      collectorLagMs: 0,
    });
    const retention = tasks.find((t) => t.name === RETENTION_TASK)!;
    const out = await retention.run(signal());
    expect(out.status).toBe("ok");
    expect(await count("samples")).toBe(1); // only the live sample is left
    const rolled = await rollupRange(db, "svc", "up", new Date("2026-04-01T00:00:00Z"), NOW);
    expect(rolled).toHaveLength(1);
    expect(rolled[0]).toMatchObject({ n: 3, min: 1, max: 5, mean: 3 });
  });

  // Regression (review C1): one retention tick under a clock 60 days fast used to roll and
  // prune the CURRENT hour; its later samples were then refused as a smaller re-roll and
  // retention threw for that hour every day, forever.
  test("a retention tick under a fast clock refuses, and the live hour is still rolled correctly", async () => {
    clock.now = () => NOW;
    await insertSamples(db, [
      sampleAt(new Date("2026-06-01T12:00:00Z"), 1),
      sampleAt(new Date("2026-06-01T12:10:00Z"), 2),
    ]);
    const touched = new TouchedHours();
    const [rollup, retention] = ["maintenance:rollup", "maintenance:retention"].map((n) =>
      maintenanceTasks({ store: dbMaintenanceStore(db), touched, collectorLagMs: 0 }).find(
        (t) => t.name === n,
      )!,
    );
    clock.now = () => new Date(NOW.getTime() + 60 * 86_400_000);
    await expect(retention!.run(signal())).rejects.toThrow("clock ahead of data");
    expect(await count("samples")).toBe(2);

    clock.now = () => NOW; // clock fixed, the hour continues
    const late = await insertSamples(db, [sampleAt(new Date("2026-06-01T12:20:00Z"), 3)]);
    touched.add(late.touchedHours);
    clock.now = () => new Date(NOW.getTime() + 3 * 3_600_000);
    await rollup!.run(signal());
    const rows = await rollupRange(
      db,
      "svc",
      "up",
      new Date("2026-06-01T12:00:00Z"),
      new Date("2026-06-01T13:00:00Z"),
    );
    expect(rows[0]).toMatchObject({ n: 3 });
    clock.now = () => new Date(NOW.getTime() + 40 * 86_400_000);
    // Collectors keep running in the meantime: the newest sample is current.
    await insertSamples(db, [sampleAt(clock.now(), 9, "other")]);
    await expect(retention!.run(signal())).resolves.toMatchObject({ status: "ok" });
  });

  test("the rollup job rolls a finished hour, then re-rolls it when a late minute lands", async () => {
    const hour = new Date("2026-06-01T10:00:00Z");
    clock.now = () => NOW;
    const touched = new TouchedHours();
    const rollup = maintenanceTasks({
      store: dbMaintenanceStore(db),
      touched,
      collectorLagMs: 0,
    }).find((t) => t.name === ROLLUP_TASK)!;
    const put = async (min: number, v: number) => {
      const r = await insertSamples(db, [sampleAt(new Date(hour.getTime() + min * 60_000), v)]);
      touched.add(r.touchedHours);
    };

    await put(0, 10);
    await put(1, 20);
    await rollup.run(signal()); // 12:30 now: hours up to 11:00 are rollable
    expect((await rollupRange(db, "svc", "up", hour, NOW))[0]).toMatchObject({ n: 2, max: 20 });

    await put(59, 90); // the last minute lands after its hour was rolled
    await rollup.run(signal());
    expect((await rollupRange(db, "svc", "up", hour, NOW))[0]).toMatchObject({ n: 3, max: 90 });
  });
});
