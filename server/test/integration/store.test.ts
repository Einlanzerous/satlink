import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import postgres from "postgres";
import { createDatabase } from "../../src/db";
import { runMigrations } from "../../src/lib/migrate";
import { applyRetention } from "../../src/store/retention";
import { clock } from "../../src/store/types";
import { rollupHour, rollupRange } from "../../src/store/rollup";
import { latestRuns, recordRun } from "../../src/store/runs";
import {
  insertSamples,
  latestSample,
  seriesRange,
  type SampleInput,
} from "../../src/store/samples";

const url = process.env.DATABASE_URL_TEST!;
const sql = postgres(url, { max: 1 });
const database = createDatabase(url, { pingTimeoutMs: 2000 });
const { db } = database;

beforeAll(() => runMigrations(url));
beforeEach(async () => {
  await sql`truncate samples, hourly_rollups, collector_runs restart identity`;
});
afterAll(async () => {
  await sql.end();
  await database.shutdown();
});

// "Now" for tests that seed data around 2026-01-01: inside every window.
const T0 = new Date("2026-01-02T00:00:00Z");
// The store reads one injectable clock; tests move it and always put it back.
const realNow = clock.now;
afterEach(() => {
  clock.now = realNow;
});
const setNow = (now: Date) => {
  clock.now = () => now;
};
const put = (batch: SampleInput[], now: Date = T0) => {
  setNow(now);
  return insertSamples(db, batch);
};
const retain = (now: Date) => {
  setNow(now);
  return applyRetention(db);
};
const roll = (hour: Date) => rollupHour(db, hour);
const at = (iso: string) => new Date(iso);
const count = async (table: "samples" | "hourly_rollups" | "collector_runs") => {
  const [row] = await sql<{ n: string }[]>`select count(*) as n from ${sql(table)}`;
  return Number(row?.n);
};
const s = (subject: string, metric: string, iso: string, value: number): SampleInput => ({
  subject,
  metric,
  ts: at(iso),
  value,
});

describe("insert and read", () => {
  test("round-trips value and labels, ignores a repeated (subject, metric, ts)", async () => {
    const row = { ...s("svc", "up", "2026-01-01T10:00:00Z", 1), labels: { container: "abc123" } };
    expect(await put([row])).toMatchObject({ inserted: 1, rejectedStale: 0 });
    expect((await put([{ ...row, value: 99 }])).inserted).toBe(0);
    // First write wins: a re-send with a different value does not rewrite history.
    expect((await latestSample(db, "svc", "up"))?.value).toBe(1);
    expect(await count("samples")).toBe(1);
    expect(await latestSample(db, "svc", "up")).toEqual({
      ts: row.ts,
      value: 1,
      labels: { container: "abc123" },
    });
  });

  test("latestSample is the newest, and null (not 0) for a series with no samples", async () => {
    await put([
      s("svc", "up", "2026-01-01T10:00:00Z", 5),
      s("svc", "up", "2026-01-01T10:02:00Z", 7),
      s("svc", "up", "2026-01-01T10:01:00Z", 6),
    ]);
    expect((await latestSample(db, "svc", "up"))?.value).toBe(7);
    expect(await latestSample(db, "svc", "other")).toBeNull();
    expect(await latestSample(db, "nobody", "up")).toBeNull();
  });

  test("seriesRange is [from, to), ordered, and scoped to the series", async () => {
    await put([
      s("a", "m", "2026-01-01T10:03:00Z", 3),
      s("a", "m", "2026-01-01T10:01:00Z", 1),
      s("a", "m", "2026-01-01T10:02:00Z", 2),
      s("a", "m", "2026-01-01T10:04:00Z", 4),
      s("b", "m", "2026-01-01T10:02:00Z", 99),
    ]);
    const got = await seriesRange(
      db,
      "a",
      "m",
      at("2026-01-01T10:01:00Z"),
      at("2026-01-01T10:04:00Z"),
    );
    expect(got.map((r) => r.value)).toEqual([1, 2, 3]);
    expect(
      await seriesRange(db, "a", "m", at("2027-01-01T00:00:00Z"), at("2027-01-02T00:00:00Z")),
    ).toEqual([]);
  });
});

describe("no data is never zero", () => {
  test("a batch containing NaN or Infinity writes nothing at all", async () => {
    const good = s("svc", "m", "2026-01-01T10:00:00Z", 1);
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      await expect(put([good, s("svc", "m", "2026-01-01T10:01:00Z", value)])).rejects.toThrow(
        /non-finite/,
      );
    }
    expect(await count("samples")).toBe(0);
  });

  test("the database itself refuses NaN, Infinity, out-of-range values and negative weights, for a writer that bypasses the store", async () => {
    for (const v of ["NaN", "Infinity", "-Infinity"]) {
      await expect(
        sql`insert into samples (subject, metric, ts, value) values ('x', 'm', now(), ${v}::float8)`,
      ).rejects.toThrow(/samples_value_range/);
    }
    await expect(
      sql`insert into samples (subject, metric, ts, value) values ('x', 'm', now(), 1e16)`,
    ).rejects.toThrow(/samples_value_range/);
    await expect(
      sql`insert into samples (subject, metric, ts, value) values ('x', 'requests', now(), -1)`,
    ).rejects.toThrow(/samples_requests_nonnegative/);
    expect(await count("samples")).toBe(0);
  });

  test("an unavailable run records its reason and leaves no sample or rollup", async () => {
    const t = at("2026-01-01T10:00:00Z");
    await recordRun(db, {
      collector: "traefik",
      startedAt: t,
      finishedAt: t,
      status: "unavailable",
      reason: "access log not readable: ENOENT",
    });
    expect(await count("samples")).toBe(0);
    expect(await roll(t)).toBe(0);
    expect(await count("hourly_rollups")).toBe(0);
    expect(await latestRuns(db)).toEqual([
      {
        collector: "traefik",
        startedAt: t,
        finishedAt: t,
        status: "unavailable",
        reason: "access log not readable: ENOENT",
        samplesWritten: 0,
      },
    ]);
  });

  test("run-status CHECKs: unavailable cannot carry samples, a failure needs a reason", async () => {
    const insert = (status: string, reason: string | null, written: number) =>
      sql`insert into collector_runs (collector, started_at, finished_at, status, reason, samples_written)
          values ('c', now(), now(), ${status}, ${reason}, ${written})`;
    await expect(insert("unavailable", "why", 3)).rejects.toThrow(
      /collector_runs_unavailable_empty/,
    );
    await expect(insert("error", null, 0)).rejects.toThrow(/collector_runs_reason/);
    await expect(insert("healthy", "x", 0)).rejects.toThrow(/collector_runs_status/);
    await expect(insert("ok", null, -1)).rejects.toThrow(/collector_runs_samples_written/);
    expect(await count("collector_runs")).toBe(0);
  });

  test("latestRuns is one row per collector, the most recent", async () => {
    const run = (collector: string, iso: string, written: number) =>
      recordRun(db, {
        collector,
        startedAt: at(iso),
        finishedAt: at(iso),
        status: "ok",
        samplesWritten: written,
      });
    await run("probe", "2026-01-01T10:00:00Z", 1);
    await run("probe", "2026-01-01T10:01:00Z", 2);
    await run("docker", "2026-01-01T09:00:00Z", 3);
    const got = await latestRuns(db);
    expect(got.map((r) => [r.collector, r.samplesWritten])).toEqual([
      ["docker", 3],
      ["probe", 2],
    ]);
  });
});

const H = "2026-01-01T10:00:00Z";

async function seedLatencyHour() {
  await put([
    // p50 minutes 0-2 with request counts; minute 3 has a p50 but no request count.
    s("r1", "latency_p50_ms", "2026-01-01T10:00:00Z", 10),
    s("r1", "latency_p50_ms", "2026-01-01T10:01:00Z", 20),
    s("r1", "latency_p50_ms", "2026-01-01T10:02:00Z", 30),
    s("r1", "latency_p50_ms", "2026-01-01T10:03:00Z", 1000),
    s("r1", "requests", "2026-01-01T10:00:00Z", 100),
    s("r1", "requests", "2026-01-01T10:01:00Z", 100),
    s("r1", "requests", "2026-01-01T10:02:00Z", 200),
    s("r1", "latency_p95_ms", "2026-01-01T10:00:00Z", 50),
    s("r1", "latency_p95_ms", "2026-01-01T10:01:00Z", 80),
    s("r1", "latency_p95_ms", "2026-01-01T10:02:00Z", 200),
    s("host", "disk_used_pct", "2026-01-01T10:15:00Z", 40),
    s("host", "disk_used_pct", "2026-01-01T10:45:00Z", 50),
    // Neighbouring hours: the end of the hour is exclusive, the start inclusive.
    s("host", "disk_used_pct", "2026-01-01T09:59:59Z", 1),
    s("host", "disk_used_pct", "2026-01-01T11:00:00Z", 2),
  ]);
}

describe("hourly rollup", () => {
  test("known answers, including what a latency rollup means", async () => {
    await seedLatencyHour();
    expect(await roll(at(H))).toBe(4);
    const from = at(H);
    const to = at("2026-01-01T11:00:00Z");

    // p50: n counts all four minutes; the weighted mean uses only the three with a
    // request count: (10*100 + 20*100 + 30*200) / 400 = 22.5, where the plain mean
    // of those minutes would be 20 and of all four 265.
    const [p50] = await rollupRange(db, "r1", "latency_p50_ms", from, to);
    expect(p50).toEqual({
      hourStart: from,
      n: 4,
      min: 10,
      max: 1000,
      mean: 265,
      weightedMean: 22.5,
    });

    // p95: no hourly percentile exists; the honest number is the worst minute.
    const [p95] = await rollupRange(db, "r1", "latency_p95_ms", from, to);
    expect(p95).toEqual({
      hourStart: from,
      n: 3,
      min: 50,
      max: 200,
      mean: 110,
      weightedMean: null,
    });

    const [req] = await rollupRange(db, "r1", "requests", from, to);
    expect(req).toMatchObject({ n: 3, min: 100, max: 200, mean: 400 / 3, weightedMean: null });

    const [disk] = await rollupRange(db, "host", "disk_used_pct", from, to);
    expect(disk).toEqual({ hourStart: from, n: 2, min: 40, max: 50, mean: 45, weightedMean: null });
  });

  test("re-rolling an hour is idempotent", async () => {
    await seedLatencyHour();
    await roll(at(H));
    const first = await sql`select * from hourly_rollups order by subject, metric`;
    await roll(at(H));
    await roll(at(H));
    const again = await sql`select * from hourly_rollups order by subject, metric`;
    expect(again).toEqual(first);
    expect(again.length).toBe(4);
  });

  test("a re-roll picks up a late sample and updates the row in place", async () => {
    await seedLatencyHour();
    await roll(at(H));
    await put([s("host", "disk_used_pct", "2026-01-01T10:59:00Z", 60)]);
    await roll(at(H));
    const [disk] = await rollupRange(
      db,
      "host",
      "disk_used_pct",
      at(H),
      at("2026-01-01T11:00:00Z"),
    );
    expect(disk).toMatchObject({ n: 3, min: 40, max: 60, mean: 50 });
    expect(await count("hourly_rollups")).toBe(4);
  });

  test("an hour with no samples writes no row", async () => {
    expect(await roll(at(H))).toBe(0);
    expect(await count("hourly_rollups")).toBe(0);
  });

  test("zero request minutes give a null weighted mean, not 0 or NaN", async () => {
    await put([
      s("r", "latency_p50_ms", "2026-01-01T10:00:00Z", 5),
      s("r", "requests", "2026-01-01T10:00:00Z", 0),
    ]);
    await roll(at(H));
    const [row] = await rollupRange(db, "r", "latency_p50_ms", at(H), at("2026-01-01T11:00:00Z"));
    expect(row?.weightedMean).toBeNull();
  });
});

describe("store refusals", () => {
  test("a value that would overflow an hour's sum is refused by the store", async () => {
    await expect(put([s("svc", "m", "2026-01-01T10:00:00Z", 1.7e308)])).rejects.toThrow(
      /out-of-range/,
    );
    await expect(put([s("svc", "requests", "2026-01-01T10:00:00Z", -1)])).rejects.toThrow(
      /negative weight/,
    );
    expect(await count("samples")).toBe(0);
  });

  test("samples older than the 29-day write horizon are counted, not stored", async () => {
    const r = await put([
      s("svc", "m", "2025-12-03T23:59:59Z", 1), // before the horizon (T0 - 29 d, hour-floored)
      s("svc", "m", "2025-12-03T10:00:00Z", 2),
      s("svc", "m", "2025-11-01T00:00:00Z", 3),
      s("svc", "m", "2025-12-04T00:00:00Z", 4), // exactly on it: accepted
      s("svc", "m", "2026-01-01T10:00:00Z", 5),
    ]);
    expect(r).toMatchObject({ inserted: 2, rejectedStale: 3, rejectedFuture: 0 });
    expect(await count("samples")).toBe(2);
  });

  test("an ok run may carry a note, for example how many samples were refused as stale", async () => {
    const t = at("2026-01-01T10:00:00Z");
    await recordRun(db, {
      collector: "traefik",
      startedAt: t,
      finishedAt: t,
      status: "ok",
      samplesWritten: 5,
      reason: "3 samples older than 29 days refused",
    });
    expect((await latestRuns(db))[0]?.reason).toBe("3 samples older than 29 days refused");
  });
});

describe("retention", () => {
  const now = at("2026-03-01T12:30:00Z");
  // Each seed is written, and rolled up, at a "now" just after the data's own time, as
  // a running collector would; only retention runs at `now`.
  const feb21 = at("2026-02-21T00:00:00Z");

  test("deletes raw only for rolled-up hours, keeps the rest, never touches rollups", async () => {
    await put(
      [
        // A: old and rolled up -> deleted.
        s("a", "m", "2026-01-10T10:00:00Z", 1),
        s("a", "m", "2026-01-10T10:30:00Z", 2),
        // B: old, never rolled up -> kept.
        s("b", "m", "2026-01-11T10:00:00Z", 3),
        // C: old, rolled up, then a late sample arrived -> kept whole until re-rolled.
        s("c", "m", "2026-01-12T10:00:00Z", 4),
        // E: the hour straddling the cutoff (2026-01-30T12:30) is kept whole;
        //    the hour before it is dropped.
        s("e", "m", "2026-01-30T12:10:00Z", 6),
        s("e", "m", "2026-01-30T11:59:00Z", 7),
      ],
      at("2026-01-30T13:00:00Z"),
    );
    // D: recent and rolled up -> kept, it is inside the 30 days.
    await put([s("d", "m", "2026-02-20T10:00:00Z", 5)], feb21);
    for (const h of [
      "2026-01-10T10:00:00Z",
      "2026-01-12T10:00:00Z",
      "2026-01-30T12:00:00Z",
      "2026-01-30T11:00:00Z",
    ]) {
      await roll(at(h));
    }
    await roll(at("2026-02-20T10:00:00Z"));
    await put([s("c", "m", "2026-01-12T10:20:00Z", 8)], at("2026-01-30T13:00:00Z"));
    const rollupsBefore = await count("hourly_rollups");

    const result = await retain(now);

    expect(result.deletedSamples).toBe(3); // a x2, e 11:59
    const left = await sql<
      { subject: string; value: number }[]
    >`select subject, value from samples order by subject, ts`;
    expect([...left]).toEqual([
      { subject: "b", value: 3 },
      { subject: "c", value: 4 },
      { subject: "c", value: 8 },
      { subject: "d", value: 5 },
      { subject: "e", value: 6 },
    ]);
    expect(await count("hourly_rollups")).toBe(rollupsBefore);

    // Once the late sample is rolled in (still possible: the raw is complete), the
    // hour becomes deletable.
    await roll(at("2026-01-12T10:00:00Z"));
    expect((await retain(now)).deletedSamples).toBe(2);
    expect(await count("samples")).toBe(3);
  });

  test("a second run deletes nothing", async () => {
    await put([s("a", "m", "2026-01-10T10:00:00Z", 1)], at("2026-01-13T00:00:00Z"));
    await roll(at("2026-01-10T10:00:00Z"));
    expect((await retain(now)).deletedSamples).toBe(1);
    expect((await retain(now)).deletedSamples).toBe(0);
  });

  test("trims each collector's runs to the latest 500 and no further", async () => {
    await sql`
      insert into collector_runs (collector, started_at, finished_at, status, samples_written)
      select 'a', '2026-02-01'::timestamptz + g * interval '1 minute',
             '2026-02-01'::timestamptz + g * interval '1 minute', 'ok', 1
      from generate_series(1, 503) g`;
    await sql`
      insert into collector_runs (collector, started_at, finished_at, status, samples_written)
      select 'b', '2026-02-01'::timestamptz + g * interval '1 minute',
             '2026-02-01'::timestamptz + g * interval '1 minute', 'ok', 1
      from generate_series(1, 3) g`;
    expect((await retain(now)).trimmedRuns).toBe(3);
    const [a] = await sql<{ n: string; oldest: Date }[]>`
      select count(*) as n, min(started_at) as oldest from collector_runs where collector = 'a'`;
    expect(Number(a?.n)).toBe(500);
    expect(a?.oldest).toEqual(at("2026-02-01T00:04:00Z"));
    const [b] = await sql<{ n: string }[]>`
      select count(*) as n from collector_runs where collector = 'b'`;
    expect(Number(b?.n)).toBe(3);
  });
});

// The review's three data-loss scenarios. The hour is 2026-01-10T10:00Z, rolled and
// pruned by `now`; every "late" write happens after the prune.
describe("late samples after an hour was rolled up and pruned", () => {
  const hour = at("2026-01-10T10:00:00Z");
  const written = at("2026-01-10T12:00:00Z");
  const now = at("2026-03-01T12:30:00Z"); // the hour is 50 days old: past retention
  const minute = (m: number) => new Date(hour.getTime() + m * 60_000).toISOString();

  async function rolledAndPruned() {
    await put(
      Array.from({ length: 60 }, (_, m) => s("svc", "disk_used_pct", minute(m), m + 1)),
      written,
    );
    await roll(hour);
    expect((await retain(now)).deletedSamples).toBe(60);
    expect(await count("samples")).toBe(0);
  }
  const rollup = async () =>
    (await rollupRange(db, "svc", "disk_used_pct", hour, at("2026-01-10T11:00:00Z")))[0];

  test("1: a late sample is refused and re-rolling cannot overwrite the 60-minute history", async () => {
    await rolledAndPruned();
    const before = await rollup();
    expect(before).toMatchObject({ n: 60, min: 1, max: 60 });

    const r = await put([s("svc", "disk_used_pct", minute(30.5), 99)], now);
    expect(r).toMatchObject({ inserted: 0, rejectedStale: 1 });
    expect(await roll(hour)).toBe(0); // the old hour's existing row is left alone
    expect(await rollup()).toEqual(before);
    expect(await count("samples")).toBe(0);
  });

  test("1b: a remainder of raw rows (forced in behind the API) cannot overwrite the rollup either", async () => {
    await rolledAndPruned();
    const before = await rollup();
    await sql`insert into samples (subject, metric, ts, value)
      values ('svc', 'disk_used_pct', ${minute(30.5)}, 99)`;
    expect(await roll(hour)).toBe(0); // recomputed n = 1 < stored 60: refused
    expect(await rollup()).toEqual(before);
  });

  test("2: 60 new samples at other offsets are refused, not deleted uncounted", async () => {
    await rolledAndPruned();
    const r = await put(
      Array.from({ length: 60 }, (_, m) => s("svc", "disk_used_pct", minute(m + 0.5), 500)),
      now,
    );
    expect(r).toMatchObject({ inserted: 0, rejectedStale: 60 });
    expect((await retain(now)).deletedSamples).toBe(0);
    expect(await rollup()).toMatchObject({ n: 60, min: 1, max: 60 });
  });

  test("3: a late requests sample cannot leave a stale weighted_sum behind", async () => {
    const p50 = (m: number, v: number) => s("r1", "latency_p50_ms", minute(m), v);
    const req = (m: number, v: number) => s("r1", "requests", minute(m), v);
    await put([p50(0, 10), p50(1, 30), req(0, 100), req(1, 300)], written);
    await roll(hour);
    expect((await retain(now)).deletedSamples).toBe(4);
    const range = () => rollupRange(db, "r1", "latency_p50_ms", hour, at("2026-01-10T11:00:00Z"));
    const before = await range();
    expect(before[0]?.weightedMean).toBe(25); // (10*100 + 30*300) / 400

    const r = await put([req(2, 9999), p50(2, 5000)], now);
    expect(r).toMatchObject({ inserted: 0, rejectedStale: 2 });
    expect(await roll(hour)).toBe(0);
    expect(await range()).toEqual(before);
  });

  test("a series never rolled before is still rolled for an old hour (recovery after a long outage)", async () => {
    await put([s("svc", "m", minute(0), 1)], written);
    // Pretend the scheduler was down: the hour is first rolled long after it ended.
    expect(await roll(hour)).toBe(1);
    expect((await retain(now)).deletedSamples).toBe(1);
  });

  test("a weight series is not pruned while its dependent p50 raw rows are unrolled", async () => {
    await put(
      [s("r1", "latency_p50_ms", minute(0), 10), s("r1", "requests", minute(0), 100)],
      written,
    );
    // Only `requests` rolled: a p50 rolled later would read weights that were gone.
    await sql`insert into hourly_rollups (subject, metric, hour_start, n, min_value, max_value, sum_value)
      values ('r1', 'requests', ${hour}, 1, 100, 100, 100)`;
    expect((await retain(now)).deletedSamples).toBe(0);
    expect(await count("samples")).toBe(2);
  });

  test("a weight sample that arrives after the p50 rollup keeps both series raw until re-rolled", async () => {
    await put(
      [
        s("r1", "latency_p50_ms", minute(0), 10),
        s("r1", "latency_p50_ms", minute(1), 30),
        s("r1", "requests", minute(0), 100),
      ],
      written,
    );
    await roll(hour); // weight_n = 1
    await put([s("r1", "requests", minute(1), 300)], written); // pairs the second p50
    // Isolate the weight_n check: pretend `requests` alone was re-rolled (n now matches)
    // while the p50 rollup still carries the old weighted_sum.
    await sql`update hourly_rollups set n = 2 where subject = 'r1' and metric = 'requests'`;
    expect((await retain(now)).deletedSamples).toBe(0);
    expect(await count("samples")).toBe(4);

    await roll(hour);
    expect((await retain(now)).deletedSamples).toBe(4);
  });
});

// Regressions from the second review: the store has one clock, nobody can hand it a
// different "now", and the scheduler is told which hours to re-roll.
describe("one clock, and hours the scheduler must re-roll", () => {
  const hour = at("2026-01-10T10:00:00Z");
  const written = at("2026-01-10T12:00:00Z");
  const far = at("2026-03-01T12:30:00Z"); // `hour` is 50 days old
  const minute = (m: number) => new Date(hour.getTime() + m * 60_000);
  const minutes = (n: number, offset = 0, value?: number) =>
    Array.from({ length: n }, (_, m) =>
      s("svc", "m", minute(m + offset).toISOString(), value ?? m + 1),
    );
  const rollup = async () =>
    (await rollupRange(db, "svc", "m", hour, at("2026-01-10T11:00:00Z")))[0];

  test("7: a backdated 'now' handed to insertSamples cannot write into a pruned hour", async () => {
    await put(minutes(60), written);
    await roll(hour);
    expect((await retain(far)).deletedSamples).toBe(60);
    const before = await rollup();

    setNow(far);
    // The old signature took `now`; the argument is now an error and, if passed anyway
    // from untyped code, ignored. The replay is stale by the store's own clock.
    // @ts-expect-error insertSamples takes no clock argument
    const r = await insertSamples(db, minutes(60, 0.5, 500), new Date(hour.getTime() + 3_600_000));
    expect(r).toMatchObject({ inserted: 0, rejectedStale: 60, touchedHours: [] });
    expect(await roll(hour)).toBe(0);
    expect(await rollup()).toEqual(before);
  });

  test("8: a future 'now' handed to applyRetention cannot prune a live hour", async () => {
    await put(minutes(30), written);
    await roll(hour);
    setNow(written);
    // @ts-expect-error applyRetention takes no clock argument
    const result = await applyRetention(db, new Date(written.getTime() + 40 * 86_400_000));
    expect(result.deletedSamples).toBe(0);
    await put(minutes(30, 30), written);
    await roll(hour);
    expect(await rollup()).toMatchObject({ n: 60, min: 1, max: 30 });
  });

  test("insertSamples reports the hours it actually touched, so the scheduler can re-roll", async () => {
    const r = await put(
      [
        s("a", "m", "2026-01-10T10:59:00Z", 1),
        s("a", "m", "2026-01-10T10:00:00Z", 2),
        s("a", "m", "2026-01-10T12:05:00Z", 3),
      ],
      written,
    );
    expect(r.touchedHours).toEqual([at("2026-01-10T10:00:00Z"), at("2026-01-10T12:00:00Z")]);
    // A duplicate inserts nothing and so touches nothing.
    expect((await put([s("a", "m", "2026-01-10T10:00:00Z", 9)], written)).touchedHours).toEqual([]);
  });

  test("a minute landing after the hour was rolled is reported by retention until re-rolled", async () => {
    await put(minutes(59), written);
    await roll(hour);
    await put(minutes(1, 59), written); // HH:59 arrives after the roll
    const first = await retain(far);
    expect(first.deletedSamples).toBe(0);
    expect(first.skippedHours).toEqual([hour]);

    await roll(hour);
    const second = await retain(far);
    expect(second).toMatchObject({ deletedSamples: 60, skippedHours: [] });
    expect(await count("samples")).toBe(0);
  });

  test("an hour that was never rolled is reported as skipped too", async () => {
    await put(minutes(3), written);
    expect((await retain(far)).skippedHours).toEqual([hour]);
  });

  test("a sample more than an hour in the future is refused, not parked as the latest", async () => {
    const r = await put(
      [
        s("a", "m", minute(0).toISOString(), 1),
        s("a", "m", new Date(written.getTime() + 400 * 86_400_000).toISOString(), 2),
        s("a", "m", new Date(written.getTime() + 30 * 60_000).toISOString(), 3), // within 1 h: ok
      ],
      written,
    );
    expect(r).toMatchObject({ inserted: 2, rejectedFuture: 1, rejectedStale: 0 });
    expect((await latestSample(db, "a", "m"))?.value).toBe(3);
  });

  test("hourly_rollups refuses rows a rollup could never produce", async () => {
    const ins = (n: number, sum: string, extra = "null, null, null") =>
      sql.unsafe(
        `insert into hourly_rollups (subject, metric, hour_start, n, min_value, max_value, sum_value, weighted_sum, weight_sum, weight_n)
         values ('z', 'm', '2026-01-10T10:00:00Z', ${n}, 0, 0, '${sum}', ${extra})`,
      );
    await expect(ins(0, "0")).rejects.toThrow(/hourly_rollups_n_positive/);
    await expect(ins(1, "NaN")).rejects.toThrow(/hourly_rollups_values/);
    await expect(ins(1, "0", "1, -1, 1")).rejects.toThrow(/hourly_rollups_weight_sum/);
    await expect(ins(1, "0", "1, 1, 2")).rejects.toThrow(/hourly_rollups_weight_n/);
    expect(await count("hourly_rollups")).toBe(0);
  });

  test("hourly_rollups has a real primary key on the series-hour", async () => {
    await put(minutes(1), written);
    await roll(hour);
    await expect(
      sql`insert into hourly_rollups (subject, metric, hour_start, n, min_value, max_value, sum_value)
        values ('svc', 'm', ${hour.toISOString()}, 1, 1, 1, 1)`,
    ).rejects.toThrow(/hourly_rollups_subject_metric_hour_start_pk/);
  });
});
