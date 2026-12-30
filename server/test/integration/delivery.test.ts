import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { DELIVERY_STATE_CODES, type DeliveryResponse, type DeliveryState } from "@satlink/shared";
import postgres from "postgres";
import { createApp } from "../../src/app";
import type { CollectorStatus } from "../../src/collector/status";
import { createDatabase } from "../../src/db";
import { createDelivery, type DeliverySource } from "../../src/delivery";
import { runMigrations } from "../../src/lib/migrate";
import { insertSamples } from "../../src/store/samples";
import { clock } from "../../src/store/types";
import {
  collectorStatus,
  noCollectors,
  noBox,
  noEvals,
  noOverview,
  noPractices,
  noServices,
  noAlerts,
} from "../support";
import { passingAccess } from "../access-fixture";

// Stored ledger samples through the real reads and `GET /api/delivery`.

const { access: ACCESS, headers: ASSERTION } = await passingAccess();

const url = process.env.DATABASE_URL_TEST!;
const sql = postgres(url, { max: 1 });
const database = createDatabase(url, { pingTimeoutMs: 2000 });
const { db } = database;

const MIN = 60_000;
const INTERVAL = 5 * MIN;
const NOW = new Date("2026-12-12T12:00:00.000Z");
const realNow = clock.now;
const realLog = console.log;
beforeAll(async () => {
  console.log = () => {};
  await runMigrations(url);
});
beforeEach(async () => {
  await sql`truncate samples, hourly_rollups, collector_runs restart identity`;
  clock.now = () => NOW;
});
afterEach(() => {
  clock.now = realNow;
});
afterAll(async () => {
  console.log = realLog;
  await sql.end();
  await database.shutdown();
});

/** One ledger run `minutesAgo`, holding each `service:env` in the given state. */
async function run(minutesAgo: number, states: Record<string, DeliveryState>) {
  const ts = new Date(NOW.getTime() - minutesAgo * MIN);
  await insertSamples(db, [
    ...Object.entries(states).map(([subject, state]) => {
      const [service, env] = subject.split(":") as [string, string];
      return {
        subject,
        metric: "delivery_state",
        ts,
        value: DELIVERY_STATE_CODES[state],
        labels: { service, env },
      };
    }),
    { subject: "ledger", metric: "delivery_services", ts, value: 1 },
  ]);
}

const status = (over: Parameters<typeof collectorStatus>[1] = {}) =>
  collectorStatus("ledger", { intervalMs: INTERVAL, finishedAt: NOW, ...over });

function appFor(statuses: CollectorStatus[], delivery?: DeliverySource) {
  const collectors = { ...noCollectors, list: async () => statuses };
  return createApp({
    identity: { version: "dev", sha: null },
    probeDatabase: database.ping,
    collectors,
    overview: noOverview,
    services: noServices,
    practices: noPractices,
    evals: noEvals,
    box: noBox,
    delivery: delivery ?? createDelivery({ db, collectors, cacheTtlMs: 0 }),
    alerts: noAlerts,
    access: ACCESS,
  });
}

async function get(statuses: CollectorStatus[] = [status()]) {
  const res = await appFor(statuses).request("/api/delivery", { headers: ASSERTION });
  expect(res.status).toBe(200);
  return (await res.json()) as DeliveryResponse;
}

async function attention() {
  const { board } = await get();
  if (board.kind !== "value") throw new Error(board.kind);
  return Object.fromEntries(
    board.value.attention.map((a) => [`${a.service}:${a.env}`, a.since] as const),
  );
}

const ago = (minutes: number) => new Date(NOW.getTime() - minutes * MIN).toISOString();

describe("GET /api/delivery", () => {
  test("a state is dated from the first sample after it last differed", async () => {
    await run(20, { "a:prod": "observed" });
    await run(15, { "a:prod": "failed" });
    await run(10, { "a:prod": "observed" });
    await run(5, { "a:prod": "failed" });
    await run(0, { "a:prod": "failed" });
    expect(await attention()).toEqual({ "a:prod": { at: ago(5), exact: true } });
  });

  test("a run that reaches the oldest sample, or a hole, is only a lower bound", async () => {
    // a: failed for as long as anything is held. b: a hole longer than three intervals.
    await run(60, { "a:prod": "failed", "b:prod": "observed" });
    await run(55, { "a:prod": "failed" });
    for (const m of [10, 5, 0]) await run(m, { "a:prod": "failed", "b:prod": "failed" });
    await run(50, { "a:prod": "failed" });
    for (let m = 45; m > 10; m -= 5) await run(m, { "a:prod": "failed" });
    expect(await attention()).toEqual({
      "a:prod": { at: ago(60), exact: false },
      "b:prod": { at: ago(10), exact: false },
    });
  });

  test("a hole of exactly three intervals does not break a run", async () => {
    await run(30, { "a:prod": "observed" });
    await run(25, { "a:prod": "failed" });
    await run(10, { "a:prod": "failed" });
    await run(0, { "a:prod": "failed" });
    // 25 to 10 is three intervals; 10 to 0 is two.
    expect(await attention()).toEqual({ "a:prod": { at: ago(25), exact: true } });
  });

  test("only the newest run is shown, so a dropped service leaves the board", async () => {
    await run(5, { "gone:prod": "failed", "a:prod": "observed" });
    await run(0, { "a:prod": "observed" });
    const { board } = await get();
    if (board.kind !== "value") throw new Error(board.kind);
    expect(board.value.rows.map((r) => r.service)).toEqual(["a"]);
    expect(board.value.attention).toEqual([]);
  });

  test("an empty store is unavailable, never an empty board", async () => {
    expect((await get()).board).toMatchObject({ kind: "unavailable", reason: "no_samples" });
  });

  test("a failing collector hides the stored run", async () => {
    await run(0, { "a:prod": "failed" });
    const { board } = await get([status({ run: "unavailable" })]);
    expect(board).toMatchObject({ kind: "unavailable", lastGoodAt: NOW.toISOString() });
    expect(board).not.toHaveProperty("value");
  });

  test("403 without an Access assertion, and a failed read is a 503 with no cause", async () => {
    expect((await appFor([status()]).request("/api/delivery")).status).toBe(403);
    const broken = appFor([], async () => {
      throw new Error("secret database detail");
    });
    const res = await broken.request("/api/delivery", { headers: ASSERTION });
    expect(res.status).toBe(503);
    expect(await res.text()).toBe('{"error":"delivery unavailable"}');
  });
});
