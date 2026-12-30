import { afterAll, expect, test } from "bun:test";
import postgres from "postgres";
import { createApp } from "../../src/app";
import {
  EMPTY_SUMMARY,
  noCollectors,
  noOverview,
  noServices,
  noPractices,
  noEvals,
  noBox,
  noDelivery,
  noAlerts,
} from "../support";
import { createDatabase } from "../../src/db";
import { runMigrations } from "../../src/lib/migrate";
import { makeGate } from "../access-fixture";

const GATE = makeGate().gate.middleware;

const url = process.env.DATABASE_URL_TEST!;
const sql = postgres(url, { max: 1 });
// Accepts connections and never answers: the failure mode where postgres-js queues
// a query instead of rejecting it (a refused port rejects immediately and would not
// exercise the deadline at all).
const mute = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
const MUTE_URL = `postgres://postgres@127.0.0.1:${mute.port}/satlink_test`;
const databases: Array<ReturnType<typeof createDatabase>> = [];

afterAll(async () => {
  await sql.end();
  mute.stop(true);
  await Promise.all(databases.map((d) => d.shutdown()));
});

function open(dbUrl: string, pingTimeoutMs: number) {
  const database = createDatabase(dbUrl, { pingTimeoutMs });
  databases.push(database);
  return database;
}

test("the integration tier is wired to a throwaway database", async () => {
  const [row] = await sql<{ name: string }[]>`select current_database() as name`;
  expect(row?.name.endsWith("_test")).toBe(true);
});

test("the migrator applies cleanly and a second run is a no-op", async () => {
  await runMigrations(url);
  const count = async () => {
    const [row] = await sql<
      { n: string }[]
    >`select count(*) as n from drizzle.__drizzle_migrations`;
    return Number(row?.n);
  };
  const first = await count();
  expect(first).toBeGreaterThanOrEqual(1);
  await runMigrations(url);
  expect(await count()).toBe(first);
});

test("/healthz is 200 against the real database", async () => {
  const database = open(url, 2000);
  const app = createApp({
    identity: { version: "dev", sha: null },
    probeDatabase: database.ping,
    collectors: noCollectors,
    overview: noOverview,
    services: noServices,
    practices: noPractices,
    evals: noEvals,
    box: noBox,
    delivery: noDelivery,
    alerts: noAlerts,
    access: GATE,
  });
  const res = await app.request("/healthz");
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({
    status: "ok",
    version: "dev",
    sha: null,
    collectors: EMPTY_SUMMARY,
  });
});

test("/healthz degrades within the deadline when the database is unreachable", async () => {
  const database = open(MUTE_URL, 300);
  const app = createApp({
    identity: { version: "1.2.3", sha: "08679beff57e82e4749793b73bd7337bfeb796e8" },
    probeDatabase: database.ping,
    collectors: noCollectors,
    overview: noOverview,
    services: noServices,
    practices: noPractices,
    evals: noEvals,
    box: noBox,
    delivery: noDelivery,
    alerts: noAlerts,
    access: GATE,
  });
  const started = Date.now();
  const res = await app.request("/healthz");
  expect(Date.now() - started).toBeLessThan(2000);
  expect(res.status).toBe(503);
  expect(await res.json()).toEqual({
    status: "degraded",
    version: "1.2.3",
    sha: "08679beff57e82e4749793b73bd7337bfeb796e8",
    collectors: null,
  });
});

test("the migrator times out instead of hanging on an unreachable database", async () => {
  await expect(runMigrations(MUTE_URL, 300)).rejects.toThrow(/did not finish within 300ms/);
});
