import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { BoxResponse } from "@satlink/shared";
import postgres from "postgres";
import { createApp } from "../../src/app";
import { createBox } from "../../src/box/index";
import { createDatabase } from "../../src/db";
import { runMigrations } from "../../src/lib/migrate";
import { rollupHour } from "../../src/store/rollup";
import { insertSamples, type SampleInput } from "../../src/store/samples";
import { clock, floorToHour, HOUR_MS } from "../../src/store/types";
import {
  collectorStatus,
  noCollectors,
  noDelivery,
  noEvals,
  noOverview,
  noPractices,
  noServices,
} from "../support";
import { passingAccess } from "../access-fixture";

const url = process.env.DATABASE_URL_TEST!;
const sql = postgres(url, { max: 1 });
const database = createDatabase(url, { pingTimeoutMs: 2000 });
const { db } = database;
const { access: ACCESS, headers: ASSERTION } = await passingAccess();

const realNow = clock.now;
const NOW = new Date("2026-06-01T12:30:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const MIN = 60_000;
const DAY = 24 * HOUR_MS;
const FRESH = ago(30_000);
const GIB = 1024 ** 3;

beforeAll(() => runMigrations(url));
beforeEach(async () => {
  await sql`truncate samples, hourly_rollups, collector_runs restart identity`;
  clock.now = () => NOW;
});
afterEach(() => {
  clock.now = realNow;
});
afterAll(async () => {
  await sql.end();
  await database.shutdown();
});

const s = (subject: string, metric: string, ts: Date, value: number): SampleInput => ({
  subject,
  metric,
  ts,
  value,
});

const STATUSES = [
  "host-system",
  "host-temps",
  "host-gpu",
  "host-memory",
  "host-disk:/data",
  "host-backup",
  "container-memory",
].map((n) => collectorStatus(n));

function app() {
  const collectors = { ...noCollectors, list: async () => STATUSES };
  return createApp({
    identity: { version: "dev", sha: null },
    probeDatabase: async () => true,
    collectors,
    overview: noOverview,
    services: noServices,
    practices: noPractices,
    evals: noEvals,
    delivery: noDelivery,
    box: createBox({ db, collectors, mounts: ["/data"], cacheTtlMs: 0 }),
    access: ACCESS,
  });
}

async function read(query = ""): Promise<BoxResponse> {
  const res = await app().request(`/api/box${query}`, { headers: ASSERTION });
  expect(res.status).toBe(200);
  return (await res.json()) as BoxResponse;
}

/** A sample as old as retention allows a writer, and one rolled-up hour older than raw is kept. */
async function seed() {
  const cpu = "host:temp:coretemp/coretemp.0/Package id 0";
  const eightDays = ago(8 * DAY);
  await insertSamples(db, [
    s("host:system", "cpu_busy_percent", FRESH, 20),
    s("host:system", "cpu_busy_percent", ago(2 * MIN), 40),
    s("host:system", "cpu_busy_percent", ago(3 * DAY), 0),
    s("host:memory", "mem_used_bytes", FRESH, 41 * GIB),
    s("host:memory", "mem_total_bytes", FRESH, 64 * GIB),
    s("host:memory", "mem_used_bytes", eightDays, 30 * GIB),
    s(cpu, "temp_c", FRESH, 50),
    s(cpu, "temp_c", ago(5 * HOUR_MS), 71),
    s(cpu, "temp_c", ago(2 * DAY), 90),
    s("alpha", "container_mem_usage_bytes", FRESH, 3 * GIB),
    s("alpha", "container_mem_usage_bytes", ago(7 * DAY - 10 * MIN), GIB),
    s("host:/data", "disk_used_bytes", FRESH, 120),
    s("host:/data", "disk_total_bytes", FRESH, 1000),
    s("host:/data", "disk_used_bytes", ago(10 * DAY), 100),
  ]);
  for (const t of [ago(7 * DAY - 10 * MIN), ago(10 * DAY), eightDays]) {
    await rollupHour(db, floorToHour(t));
  }
}

describe("GET /api/box", () => {
  test("defaults to 7 d and buckets the stored samples", async () => {
    await seed();
    const body = await read();
    expect(body.range).toBe("7d");
    const cpu = body.charts.cpu;
    if (cpu.kind !== "value") throw new Error("cpu");
    expect(cpu.value.points).toHaveLength(168);
    const values = cpu.value.points.flatMap((p) => (p.kind === "value" ? [p] : []));
    expect(values.map((p) => [p.mean, p.max])).toEqual([
      [0, 0],
      [30, 40],
    ]);
    // First seen three days ago: the chart says so.
    expect(cpu.value.since).toBe(ago(3 * DAY).toISOString());
    expect(body.now.cpuPercent).toMatchObject({ kind: "value", value: 20 });
  });

  test("history reaching past the range carries no `since`", async () => {
    await seed();
    const memory = (await read()).charts.memory;
    if (memory.kind !== "value") throw new Error("memory");
    expect(memory.value.since).toBeNull();
    expect(memory.value.totalBytes).toBe(64 * GIB);
  });

  test("the 24 h max ignores older samples; containers and drives compare with stored rollups", async () => {
    await seed();
    const body = await read("?range=24h");
    const board = body.sensors.board;
    if (board.kind !== "value") throw new Error("board");
    expect(board.value).toMatchObject([{ label: "CPU package", celsius: 50, max24h: 71 }]);
    if (body.containers.kind !== "value") throw new Error("containers");
    expect(body.containers.value.rows[0]).toMatchObject({
      name: "alpha",
      change7d: { kind: "value", bytes: 2 * GIB },
    });
    expect(body.diskGrowth["/data"]).toMatchObject({ kind: "value", bytes: 20 });
  });

  test("an empty store is all absence", async () => {
    const body = await read("?range=30d");
    expect(body.now.cpuPercent.kind).toBe("unavailable");
    expect(body.charts.cpu.kind).toBe("unavailable");
    expect(body.memory.kind).toBe("unavailable");
    expect(body.containers.kind).toBe("unavailable");
  });

  test("a bad, repeated or bracketed range is refused; no assertion is 403", async () => {
    for (const q of ["?range=1y", "?range=7d&range=24h", "?range[]=7d"]) {
      expect((await app().request(`/api/box${q}`, { headers: ASSERTION })).status).toBe(400);
    }
    expect((await app().request("/api/box")).status).toBe(403);
  });
});
