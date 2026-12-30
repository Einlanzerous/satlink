import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { LlmUsage, OverviewResponse } from "@satlink/shared";
import postgres from "postgres";
import { createLlmUsageCollector } from "../../src/collector/collectors/llm-usage";
import type { CollectorStatus } from "../../src/collector/status";
import { createDatabase } from "../../src/db";
import { runMigrations } from "../../src/lib/migrate";
import { createOverview } from "../../src/overview/index";
import { insertSamples } from "../../src/store/samples";
import { clock } from "../../src/store/types";
import { collectorStatus, noCollectors, noPractices, noEvals, noAlerts } from "../support";

// The collector's real output through the real store and the real Overview build. Synthetic data.

const url = process.env.DATABASE_URL_TEST!;
const sql = postgres(url, { max: 1 });
const database = createDatabase(url, { pingTimeoutMs: 2000 });
const { db } = database;

const realNow = clock.now;
const NOW = new Date("2026-12-06T15:20:00Z");
const MIN = 60_000;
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

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
const DAY = "2026-12-06T00:00:00.000Z";
const point = (start: string, i: number, o: number, cost: number) => ({
  start,
  input_tokens: i,
  output_tokens: o,
  cost_usd: cost,
});
const healthy = {
  subsystems: { llm_obs: { ok: true, stale: false, last_sweep_at: "2026-12-06T15:00:12Z" } },
};
type Routes = Record<string, () => Response>;
function collectorWith(routes: Routes) {
  const table: Routes = {
    "/healthz": () => json(healthy),
    "/v1/users/me": () => json({ instance_wide: true }),
    "/v1/stats/llm/kpi": () =>
      json({
        call_count: 1284,
        cost_usd: 38.4,
        cost_delta_pct: null,
        p95_latency_ms: 48000,
        input_tokens: 41_200_000,
        output_tokens: 2_900_000,
        error_rate_pct: 0,
        cache_hit_rate_pct: null,
      }),
    "/v1/stats/llm/token-spend": () =>
      json({
        bucket: "day",
        buckets: [],
        series: [
          {
            model: "model-alpha",
            provider: "prov",
            points: [
              point("2026-12-05T00:00:00.000Z", 90_000_000, 5_000_000, 174.35),
              point(DAY, 41_200_000, 2_900_000, 38.4),
            ],
          },
        ],
      }),
    ...routes,
  };
  return createLlmUsageCollector({
    env: { SWITCHYARD_URL: "http://switchyard.test", SWITCHYARD_TOKEN: "tok-x" },
    fetch: (async (input: string) => table[new URL(input).pathname]!()) as unknown as typeof fetch,
  });
}

/** Runs the collector and stores what it wrote, as the scheduler would. Returns the run's reason. */
async function runAndStore(routes: Routes = {}): Promise<string | null> {
  const r = await collectorWith(routes).collect({ signal: new AbortController().signal });
  if ("unavailable" in r) return r.unavailable;
  await insertSamples(db, r.samples);
  return null;
}

async function overviewWith(status: CollectorStatus | null): Promise<OverviewResponse> {
  const list = status ? [status] : [];
  const overview = createOverview({
    alerts: noAlerts,
    db,
    collectors: { ...noCollectors, list: async () => list },
    targets: [],
    mounts: [],
    practices: noPractices,
    evals: noEvals,
    cacheTtlMs: 0,
  });
  return overview("prod");
}
const status = (over: Parameters<typeof collectorStatus>[1] = {}) =>
  collectorStatus("llm-usage", {
    intervalMs: 30 * MIN,
    finishedAt: new Date(NOW.getTime() - 2 * MIN),
    ...over,
  });
const usage = (o: OverviewResponse) => {
  const r = o.panels.llmUsage;
  if (r.kind !== "value") throw new Error(`expected a value, got ${r.kind}`);
  return r.value as LlmUsage;
};

describe("panels.llmUsage", () => {
  test("a measured day: five figures, the model split, the error rate not wired, the card outside kpis", async () => {
    expect(await runAndStore()).toBeNull();
    const o = await overviewWith(status());
    expect(Object.keys(o.kpis)).not.toContain("llmUsage");
    const u = usage(o);
    expect(u.calls).toMatchObject({ kind: "value", value: 1284 });
    expect(u.notionalUsd.today).toMatchObject({ kind: "value", value: 38.4 });
    expect(u.notionalUsd.sevenDay).toMatchObject({ kind: "value" });
    expect(u.notionalUsd.floor).toBe(false);
    expect(u.inputTokens).toMatchObject({ value: 41_200_000 });
    expect(u.outputTokens).toMatchObject({ value: 2_900_000 });
    expect(u.turnP95Ms).toMatchObject({ kind: "value", value: 48000 });
    expect(u.models).toEqual([
      {
        name: "model-alpha",
        provider: "prov",
        tokens: 41_200_000 + 2_900_000 + 95_000_000,
        unpriced: false,
      },
    ]);
    expect(u.errorRate).toMatchObject({ kind: "not_wired", ticket: "SWY-535" });
    expect(u.producerSweepAt).toBe("2026-12-06T15:00:12.000Z");
    expect(o.panels.llmUsage).toMatchObject({ stale: false });
  });

  test("a measured quiet day: calls, spend and tokens are real zeros, the p95 is never 0", async () => {
    expect(
      await runAndStore({
        "/v1/stats/llm/kpi": () =>
          json({
            call_count: 0,
            cost_usd: 0,
            cost_delta_pct: null,
            p95_latency_ms: 0,
            input_tokens: 0,
            output_tokens: 0,
            error_rate_pct: 0,
            cache_hit_rate_pct: null,
          }),
        "/v1/stats/llm/token-spend": () => json({ bucket: "day", buckets: [], series: [] }),
      }),
    ).toBeNull();
    const u = usage(await overviewWith(status()));
    expect(u.calls).toMatchObject({ kind: "value", value: 0 });
    expect(u.notionalUsd.today).toMatchObject({ kind: "value", value: 0 });
    expect(u.notionalUsd.sevenDay).toMatchObject({ kind: "value", value: 0 });
    expect(u.inputTokens).toMatchObject({ kind: "value", value: 0 });
    expect(u.turnP95Ms).toMatchObject({ kind: "unavailable", reason: "no_samples" });
    expect(u.models).toEqual([]);
  });

  test("an unpriced model sets the floor and its tag", async () => {
    await runAndStore({
      "/v1/stats/llm/token-spend": () =>
        json({
          bucket: "day",
          buckets: [],
          series: [
            {
              model: "model-alpha",
              provider: "prov",
              points: [point(DAY, 41_200_000, 2_900_000, 38.4)],
            },
            { model: "model-new", provider: "prov", points: [point(DAY, 10, 10, 0)] },
          ],
        }),
    });
    const u = usage(await overviewWith(status()));
    expect(u.notionalUsd.floor).toBe(true);
    expect(u.models.find((m) => m.name === "model-new")?.unpriced).toBe(true);
    expect(u.models.find((m) => m.name === "model-alpha")?.unpriced).toBe(false);
  });

  test("not registered is not_wired, never a number", async () => {
    expect((await overviewWith(null)).panels.llmUsage).toMatchObject({
      kind: "not_wired",
      ticket: "SATL-102",
    });
  });

  test("registered with no run is unavailable / collector_not_run", async () => {
    expect((await overviewWith(status({ run: "never" }))).panels.llmUsage).toMatchObject({
      kind: "unavailable",
      reason: "collector_not_run",
    });
  });
});

describe("reason classes end to end", () => {
  async function failing(routes: Routes, expectClass: string) {
    expect(await runAndStore()).toBeNull(); // an earlier good run exists, so lastGoodAt can be named
    const reason = await runAndStore(routes);
    expect(reason).not.toBeNull();
    const o = await overviewWith(status({ run: "unavailable", reason: reason! }));
    expect(o.panels.llmUsage).toMatchObject({ kind: "unavailable", reason: expectClass });
    // earlier figures are hidden and the time of the last good run is named
    expect(o.panels.llmUsage).not.toHaveProperty("value");
    expect(o.panels.llmUsage).toHaveProperty("lastGoodAt", NOW.toISOString());
    // the class, never the text
    const body = JSON.stringify(o.panels.llmUsage);
    expect(body).not.toContain(reason!);
    return body;
  }

  test("a timeout or 5xx is switchyard_unreachable", async () => {
    await failing({ "/v1/stats/llm/kpi": () => json({}, 503) }, "switchyard_unreachable");
  });
  test("a timeout reason is switchyard_unreachable", async () => {
    expect(await runAndStore()).toBeNull();
    const o = await overviewWith(
      status({ run: "unavailable", reason: "Switchyard did not answer within 10000ms" }),
    );
    expect(o.panels.llmUsage).toMatchObject({ reason: "switchyard_unreachable" });
  });
  test("a stale sweep is producer_stale", async () => {
    await failing(
      {
        "/healthz": () =>
          json({
            subsystems: {
              llm_obs: { ok: true, stale: true, last_sweep_at: "2026-12-06T09:00:00Z" },
            },
          }),
      },
      "producer_stale",
    );
  });
  test("a token that is not instance-wide is token_not_instance_wide", async () => {
    await failing(
      { "/v1/users/me": () => json({ instance_wide: false }) },
      "token_not_instance_wide",
    );
  });
  test("an unknown phrase stays collector_unavailable", async () => {
    expect(await runAndStore()).toBeNull();
    const o = await overviewWith(status({ run: "unavailable", reason: "a phrase nobody wrote" }));
    expect(o.panels.llmUsage).toMatchObject({ reason: "collector_unavailable" });
  });
});

describe("stale versus unavailable", () => {
  test("no completed run for 60 minutes after an ok run keeps the figures, stale, with the run time", async () => {
    expect(await runAndStore()).toBeNull();
    const finished = new Date(NOW.getTime() - 61 * MIN);
    const o = await overviewWith(status({ stale: true, finishedAt: finished }));
    expect(o.panels.llmUsage).toMatchObject({ kind: "value", stale: true });
    const u = usage(o);
    expect(u.producerSweepAt).toBe("2026-12-06T15:00:12.000Z");
    expect(u.lastRunAt).toBe(finished.toISOString());
  });

  test("a failing latest run hides the figures instead", async () => {
    expect(await runAndStore()).toBeNull();
    const o = await overviewWith(status({ stale: true, run: "error" }));
    expect(o.panels.llmUsage).toMatchObject({ kind: "unavailable", reason: "collector_error" });
  });

  test("the card reads one run: a model from an older run does not survive", async () => {
    await runAndStore();
    clock.now = () => new Date(NOW.getTime() + 30 * MIN);
    await runAndStore({
      "/v1/stats/llm/token-spend": () =>
        json({
          bucket: "day",
          buckets: [],
          series: [
            {
              model: "model-two",
              provider: "prov",
              points: [point(DAY, 41_200_000, 2_900_000, 38.4)],
            },
          ],
        }),
    });
    const o = await overviewWith(status({ finishedAt: new Date(NOW.getTime() + 30 * MIN) }));
    expect(usage(o).models.map((m) => m.name)).toEqual(["model-two"]);
  });
});
