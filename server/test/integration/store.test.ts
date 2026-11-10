import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import postgres from "postgres";
import { createDatabase } from "../../src/db";
import { runMigrations } from "../../src/lib/migrate";
import { applyRetention } from "../../src/store/retention";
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
    expect(await insertSamples(db, [row])).toBe(1);
    expect(await insertSamples(db, [{ ...row, value: 99 }])).toBe(0);
    expect(await count("samples")).toBe(1);
    expect(await latestSample(db, "svc", "up")).toEqual({
      ts: row.ts,
      value: 1,
      labels: { container: "abc123" },
    });
  });

  test("latestSample is the newest, and null (not 0) for a series with no samples", async () => {
    await insertSamples(db, [
      s("svc", "up", "2026-01-01T10:00:00Z", 5),
      s("svc", "up", "2026-01-01T10:02:00Z", 7),
      s("svc", "up", "2026-01-01T10:01:00Z", 6),
    ]);
    expect((await latestSample(db, "svc", "up"))?.value).toBe(7);
    expect(await latestSample(db, "svc", "other")).toBeNull();
    expect(await latestSample(db, "nobody", "up")).toBeNull();
  });

  test("seriesRange is [from, to), ordered, and scoped to the series", async () => {
    await insertSamples(db, [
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
      await expect(
        insertSamples(db, [good, s("svc", "m", "2026-01-01T10:01:00Z", value)]),
      ).rejects.toThrow(/non-finite/);
    }
    expect(await count("samples")).toBe(0);
  });

  test("the database itself refuses NaN and Infinity, for a writer that bypasses the store", async () => {
    for (const v of ["NaN", "Infinity", "-Infinity"]) {
      await expect(
        sql`insert into samples (subject, metric, ts, value) values ('x', 'm', now(), ${v}::float8)`,
      ).rejects.toThrow(/samples_value_finite/);
    }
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
    expect(await rollupHour(db, t)).toBe(0);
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
  await insertSamples(db, [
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
    expect(await rollupHour(db, at(H))).toBe(4);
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
    await rollupHour(db, at(H));
    const first = await sql`select * from hourly_rollups order by subject, metric`;
    await rollupHour(db, at(H));
    await rollupHour(db, at(H));
    const again = await sql`select * from hourly_rollups order by subject, metric`;
    expect(again).toEqual(first);
    expect(again.length).toBe(4);
  });

  test("a re-roll picks up a late sample and updates the row in place", async () => {
    await seedLatencyHour();
    await rollupHour(db, at(H));
    await insertSamples(db, [s("host", "disk_used_pct", "2026-01-01T10:59:00Z", 60)]);
    await rollupHour(db, at(H));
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
    expect(await rollupHour(db, at(H))).toBe(0);
    expect(await count("hourly_rollups")).toBe(0);
  });

  test("zero request minutes give a null weighted mean, not 0 or NaN", async () => {
    await insertSamples(db, [
      s("r", "latency_p50_ms", "2026-01-01T10:00:00Z", 5),
      s("r", "requests", "2026-01-01T10:00:00Z", 0),
    ]);
    await rollupHour(db, at(H));
    const [row] = await rollupRange(db, "r", "latency_p50_ms", at(H), at("2026-01-01T11:00:00Z"));
    expect(row?.weightedMean).toBeNull();
  });
});

describe("retention", () => {
  const now = at("2026-03-01T12:30:00Z");

  test("deletes raw only for rolled-up hours, keeps the rest, never touches rollups", async () => {
    await insertSamples(db, [
      // A: old and rolled up -> deleted.
      s("a", "m", "2026-01-10T10:00:00Z", 1),
      s("a", "m", "2026-01-10T10:30:00Z", 2),
      // B: old, never rolled up -> kept.
      s("b", "m", "2026-01-11T10:00:00Z", 3),
      // C: old, rolled up, then a late sample arrived -> kept whole until re-rolled.
      s("c", "m", "2026-01-12T10:00:00Z", 4),
      // D: recent and rolled up -> kept, it is inside the 30 days.
      s("d", "m", "2026-02-20T10:00:00Z", 5),
      // E: the hour straddling the cutoff (2026-01-30T12:30) is kept whole;
      //    the hour before it is dropped.
      s("e", "m", "2026-01-30T12:10:00Z", 6),
      s("e", "m", "2026-01-30T11:59:00Z", 7),
    ]);
    for (const h of [
      "2026-01-10T10:00:00Z",
      "2026-01-12T10:00:00Z",
      "2026-02-20T10:00:00Z",
      "2026-01-30T12:00:00Z",
      "2026-01-30T11:00:00Z",
    ]) {
      await rollupHour(db, at(h));
    }
    await insertSamples(db, [s("c", "m", "2026-01-12T10:20:00Z", 8)]);
    const rollupsBefore = await count("hourly_rollups");

    const result = await applyRetention(db, now);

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

    // Once the late sample is rolled in, the hour becomes deletable.
    await rollupHour(db, at("2026-01-12T10:00:00Z"));
    expect((await applyRetention(db, now)).deletedSamples).toBe(2);
    expect(await count("samples")).toBe(3);
  });

  test("a second run deletes nothing", async () => {
    await insertSamples(db, [s("a", "m", "2026-01-10T10:00:00Z", 1)]);
    await rollupHour(db, at("2026-01-10T10:00:00Z"));
    expect((await applyRetention(db, now)).deletedSamples).toBe(1);
    expect((await applyRetention(db, now)).deletedSamples).toBe(0);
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
    expect((await applyRetention(db, now)).trimmedRuns).toBe(3);
    const [a] = await sql<{ n: string; oldest: Date }[]>`
      select count(*) as n, min(started_at) as oldest from collector_runs where collector = 'a'`;
    expect(Number(a?.n)).toBe(500);
    expect(a?.oldest).toEqual(at("2026-02-01T00:04:00Z"));
    const [b] = await sql<
      { n: string }[]
    >`select count(*) as n from collector_runs where collector = 'b'`;
    expect(Number(b?.n)).toBe(3);
  });
});
