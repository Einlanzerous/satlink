import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { EvalsResponse, OverviewResponse } from "@satlink/shared";
import postgres from "postgres";
import { createApp } from "../../src/app";
import { createPrRoundsCollector } from "../../src/collector/collectors/pr-rounds";
import type { CollectorStatus } from "../../src/collector/status";
import { createDatabase } from "../../src/db";
import { createEvals, type EvalsSource } from "../../src/evals";
import { runMigrations } from "../../src/lib/migrate";
import { createOverview } from "../../src/overview/index";
import { insertSamples } from "../../src/store/samples";
import { clock } from "../../src/store/types";
import {
  collectorStatus,
  noBox,
  noCollectors,
  noPractices,
  noServices,
  noDelivery,
  noAlerts,
} from "../support";
import { passingAccess } from "../access-fixture";

// The collector's real output through the real store, `GET /api/evals` and the Overview. Fixtures
// are the SWY-602 contract examples.

const { access: ACCESS, headers: ASSERTION } = await passingAccess();

const url = process.env.DATABASE_URL_TEST!;
const sql = postgres(url, { max: 1 });
const database = createDatabase(url, { pingTimeoutMs: 2000 });
const { db } = database;

const HOUR = 3_600_000;
const NOW = new Date("2026-12-06T16:30:00.000Z");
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

const FULL = JSON.parse(
  readFileSync(join(import.meta.dir, "../lib/fixtures/pr-rounds/rounds-openapi-7d.json"), "utf8"),
) as Record<string, unknown>;

function collector(respond: (window: string) => Response) {
  return createPrRoundsCollector({
    env: { SWITCHYARD_URL: "http://switchyard.test", SWITCHYARD_TOKEN: "t" },
    fetch: (async (input: string) =>
      respond(new URL(input).searchParams.get("window")!)) as unknown as typeof fetch,
  });
}

/** One collector run at `at`, stored. `over` changes the answer of every window. */
async function collect(at: Date, over: Record<string, unknown> = {}) {
  clock.now = () => at;
  const fresh = { latest_observation_at: new Date(at.getTime() - HOUR).toISOString() };
  const result = await collector(
    (window) => new Response(JSON.stringify({ ...FULL, ...fresh, window, ...over })),
  ).collect({ signal: new AbortController().signal });
  if (!("samples" in result)) throw new Error(result.unavailable);
  await insertSamples(db, result.samples);
  clock.now = () => NOW;
}

const status = (over: Parameters<typeof collectorStatus>[1] = {}) =>
  collectorStatus("pr-rounds", { intervalMs: HOUR, finishedAt: NOW, ...over });

function appFor(statuses: CollectorStatus[], evals?: EvalsSource) {
  const collectors = { ...noCollectors, list: async () => statuses };
  const source = evals ?? createEvals({ db, collectors, cacheTtlMs: 0 });
  return createApp({
    identity: { version: "dev", sha: null },
    probeDatabase: async () => true,
    collectors,
    overview: createOverview({
      alerts: noAlerts,
      db,
      collectors,
      targets: [],
      mounts: [],
      practices: noPractices,
      evals: source,
      cacheTtlMs: 0,
    }),
    services: noServices,
    practices: noPractices,
    evals: source,
    box: noBox,
    delivery: noDelivery,
    alerts: noAlerts,
    access: ACCESS,
  });
}

async function read(statuses: CollectorStatus[]) {
  const app = appFor(statuses);
  const get = async <T>(path: string) => {
    const res = await app.request(path, { headers: ASSERTION });
    expect(res.status).toBe(200);
    return (await res.json()) as T;
  };
  const evals = await get<EvalsResponse>("/api/evals");
  const overview = await get<OverviewResponse>("/api/overview");
  return { evals, card: evals.cards[0].reading, panel: overview.panels.evals, overview };
}

describe("GET /api/evals and the Overview panel", () => {
  test("serve the same PR reviewer figures, unattributed ones beside them", async () => {
    await collect(new Date(NOW.getTime() - 60_000), { pr_ref: "owner/secret-repo#1" });
    const { evals, card, panel } = await read([status()]);
    expect(card).toMatchObject({ kind: "value", stale: false });
    expect(panel).toEqual(card as never);
    if (card.kind !== "value") throw new Error("unreachable");
    expect(card.value.windows["7d"]).toMatchObject({
      prs: 14,
      unattributed: { calls: 38, tokens: 210000 },
      tokensPerPr: { p50: 412000, basis: "attributed rows only" },
    });
    expect(JSON.stringify(evals)).not.toMatch(/pr_ref|secret-repo/);
    expect(JSON.stringify(evals)).not.toContain("unprobed");
  });

  test("two runs in one UTC hour: the newest is read whole", async () => {
    await collect(new Date("2026-12-06T15:02:00Z"));
    await collect(new Date("2026-12-06T15:58:00Z"), {
      prs: 15,
      passes_1: 8,
      latest_observation_at: "2026-12-06T15:00:00.000Z",
    });
    const { card } = await read([status()]);
    if (card.kind !== "value") throw new Error(card.kind);
    expect(card.asOf).toBe("2026-12-06T15:58:00.000Z");
    expect(card.value.windows["7d"]).toMatchObject({ prs: 15, passes: { one: 8 } });
  });

  test("an hour with no run keeps the older figures, stale past two hours", async () => {
    await collect(new Date(NOW.getTime() - 2 * HOUR - 60_000));
    const { card, panel } = await read([status()]);
    expect(card).toMatchObject({ kind: "value", stale: true });
    expect(panel).toMatchObject({ kind: "value", stale: true });
  });

  test("percentiles are never read from the rollup", async () => {
    const hour = new Date("2026-12-06T15:00:00Z").toISOString();
    for (const metric of ["prs", "tokens_p50", "tokens_p90"]) {
      await sql`INSERT INTO hourly_rollups (subject, metric, hour_start, n, min_value, max_value, sum_value)
        VALUES ('pr-review:7d', ${metric}, ${hour}, 1, 999, 999, 999)`;
    }
    // Only the rollup: nothing is shown.
    expect((await read([status()])).card).toMatchObject({
      kind: "unavailable",
      reason: "no_samples",
    });
    await collect(new Date(NOW.getTime() - 60_000));
    const { card } = await read([status()]);
    if (card.kind !== "value") throw new Error(card.kind);
    expect(card.value.windows["7d"].tokensPerPr).toMatchObject({ p50: 412000, p90: 1930000 });
  });

  test("registered and never run, or never a sample: unavailable, never a number", async () => {
    for (const s of [status({ run: "never" }), status()]) {
      const { card, panel } = await read([s]);
      expect(card.kind).toBe("unavailable");
      expect(panel).toEqual(card as never);
    }
  });

  test("not registered is not wired", async () => {
    const { card, panel } = await read([]);
    expect(card).toMatchObject({ kind: "not_wired", ticket: "SATL-163" });
    expect(panel).toEqual(card as never);
  });

  test("a Switchyard answering 404 reads not wired, naming SWY-602", async () => {
    const result = await collector(() => new Response("{}", { status: 404 })).collect({
      signal: new AbortController().signal,
    });
    expect(result).toEqual({ unavailable: "route not found" });
    const { card, panel } = await read([status({ run: "unavailable", reason: "route not found" })]);
    expect(card).toMatchObject({ kind: "not_wired", ticket: "SWY-602" });
    expect(panel).toEqual(card as never);
  });

  test("a failed latest run hides the figures and says when they were last good", async () => {
    const at = new Date(NOW.getTime() - HOUR);
    await collect(at);
    const { card } = await read([status({ run: "unavailable", reason: "counts disagree" })]);
    expect(card).toMatchObject({ kind: "unavailable", lastGoodAt: at.toISOString() });
    expect(card).not.toHaveProperty("value");
  });

  test("a failing evals read costs the panel only", async () => {
    const app = appFor([status()], async () => {
      throw new Error("secret database detail");
    });
    const overview = await app.request("/api/overview", { headers: ASSERTION });
    expect(overview.status).toBe(200);
    expect(((await overview.json()) as OverviewResponse).panels.evals).toMatchObject({
      kind: "unavailable",
      reason: "collector_error",
    });
    const res = await app.request("/api/evals", { headers: ASSERTION });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "evals unavailable" });
  });

  test("without a valid assertion: a bare 403 and no data", async () => {
    await collect(new Date(NOW.getTime() - 60_000));
    const app = appFor([status()]);
    for (const headers of [{}, { "Cf-Access-Jwt-Assertion": "junk" }]) {
      const res = await app.request("/api/evals", { headers: headers as Record<string, string> });
      expect(res.status).toBe(403);
      expect(await res.text()).not.toContain("pr_reviewer");
    }
  });

  test("no route under /api takes anything but GET", async () => {
    const app = appFor([status()]);
    // `ALL` is the gate and the JSON 404 catch-alls, which serve no data.
    const methods = new Set(
      app.routes.filter((r) => r.path.startsWith("/api/")).map((r) => r.method),
    );
    expect([...methods].sort()).toEqual(["ALL", "GET"]);
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const res = await app.request("/api/evals", { method, headers: ASSERTION });
      expect(res.status).toBe(404);
    }
  });
});
