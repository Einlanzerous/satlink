import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createLlmUsageCollector } from "../../src/collector/collectors/llm-usage";
import {
  LLM_METRIC,
  MODEL_SUBJECT_PREFIX,
  OTHER_SUBJECT,
} from "../../src/collector/collectors/llm-usage/metrics";
import { LLM_REASON } from "../../src/collector/collectors/llm-usage/reasons";
import { buildCollectors } from "../../src/collector/registry";
import { parseEnv } from "../../src/env";
import type { SampleInput } from "../../src/store/samples";
import { clock } from "../../src/store/types";
import { ACCESS_ENV } from "../access-fixture";

// Synthetic fixtures throughout: model names and numbers are invented. No database, no env.

const realNow = clock.now;
let NOW = new Date("2026-12-06T15:20:00Z");
beforeAll(() => {
  clock.now = () => NOW;
});
afterAll(() => {
  clock.now = realNow;
});

const TOKEN = "tok-sentinel-llm";
const env = { SWITCHYARD_URL: "http://switchyard.test", SWITCHYARD_TOKEN: TOKEN };
const signal = new AbortController().signal;
const DAY = "2026-12-06T00:00:00.000Z";

const healthy = {
  subsystems: { llm_obs: { ok: true, stale: false, last_sweep_at: "2026-12-06T15:00:12Z" } },
};
const kpi = (over: Record<string, unknown> = {}) => ({
  call_count: 10,
  cost_usd: 5,
  cost_delta_pct: 12,
  p95_latency_ms: 4000,
  input_tokens: 1000,
  output_tokens: 200,
  error_rate_pct: 0,
  cache_hit_rate_pct: 97,
  ...over,
});
const point = (start: string, i: number, o: number, cost: number) => ({
  start,
  input_tokens: i,
  output_tokens: o,
  cost_usd: cost,
});
const spend = (series: unknown[] = defaultSeries()) => ({ bucket: "day", buckets: [], series });
const defaultSeries = () => [
  {
    model: "model-a",
    provider: "prov",
    points: [point("2026-12-05T00:00:00.000Z", 5000, 500, 20), point(DAY, 800, 150, 4)],
  },
  { model: "model-b", provider: "prov", points: [point(DAY, 200, 50, 1)] },
];

type Routes = Partial<Record<string, () => Response | Promise<Response>>>;
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });

function run(routes: Routes = {}, e: typeof env | Record<string, undefined | string> = env) {
  const urls: URL[] = [];
  const merged: Routes = {
    "/healthz": () => json(healthy),
    "/v1/users/me": () => json({ instance_wide: true }),
    "/v1/stats/llm/kpi": () => json(kpi()),
    "/v1/stats/llm/token-spend": () => json(spend()),
    ...routes,
  };
  const c = createLlmUsageCollector({
    env: e as typeof env,
    fetch: (async (input: string) => {
      const u = new URL(input);
      urls.push(u);
      const h = merged[u.pathname];
      if (!h) throw new Error(`unexpected request to ${u.pathname}`);
      return h();
    }) as unknown as typeof fetch,
  });
  return { c, urls };
}
async function samples(routes?: Routes): Promise<SampleInput[]> {
  const r = await run(routes).c.collect({ signal });
  if (!("samples" in r)) throw new Error(`unavailable: ${r.unavailable}`);
  return r.samples;
}
async function reason(routes?: Routes, e?: typeof env): Promise<string> {
  const { c, urls } = run(routes, e);
  const r = await c.collect({ signal });
  if ("samples" in r) throw new Error("expected unavailable");
  expect(Object.keys(r)).toEqual(["unavailable"]);
  expect(r.unavailable).not.toContain(TOKEN);
  void urls;
  return r.unavailable;
}
const val = (s: SampleInput[], metric: string, subject = "llm") =>
  s.find((x) => x.metric === metric && x.subject === subject)?.value;

describe("llm-usage: a clean run", () => {
  test("writes the totals on the store clock, from today's kpi and the 7 day spend", async () => {
    const s = await samples();
    expect(s.every((x) => x.ts === NOW && Number.isFinite(x.value) && x.value >= 0)).toBe(true);
    expect(val(s, LLM_METRIC.callsToday)).toBe(10);
    expect(val(s, LLM_METRIC.notionalUsdToday)).toBe(5);
    expect(val(s, LLM_METRIC.notionalUsd7d)).toBe(25);
    expect(val(s, LLM_METRIC.inputTokensToday)).toBe(1000);
    expect(val(s, LLM_METRIC.outputTokensToday)).toBe(200);
    expect(val(s, LLM_METRIC.turnP95MsToday)).toBe(4000);
    expect(val(s, LLM_METRIC.obsLastSweepTs)).toBe(Date.parse("2026-12-06T15:00:12Z") / 1000);
    expect(val(s, LLM_METRIC.unpricedModels7d)).toBe(0);
    expect(val(s, LLM_METRIC.modelTokens7d, `${MODEL_SUBJECT_PREFIX}model-a`)).toBe(6450);
    expect(val(s, LLM_METRIC.modelTokens7d, `${MODEL_SUBJECT_PREFIX}model-b`)).toBe(250);
  });

  test("tokens are input plus output only: cache fields are discarded", async () => {
    const s = await samples({
      "/v1/stats/llm/kpi": () => json(kpi({ cache_read_tokens: 9e9, cache_creation_tokens: 9e9 })),
    });
    expect(val(s, LLM_METRIC.inputTokensToday)).toBe(1000);
    expect(JSON.stringify(s)).not.toContain("cache");
    expect(JSON.stringify(s)).not.toContain("error_rate");
  });

  test("never requests the excluded endpoints, writes no error-rate series", async () => {
    const { c, urls } = run();
    const r = await c.collect({ signal });
    const paths = urls.map((u) => u.pathname);
    expect(paths.sort()).toEqual(
      ["/healthz", "/v1/stats/llm/kpi", "/v1/stats/llm/token-spend", "/v1/users/me"].sort(),
    );
    for (const banned of [
      "error-rate",
      "cost-leaderboard",
      "allocation-breakdown",
      "hitl-stalls",
      "plan-allocation",
    ]) {
      expect(paths.some((p) => p.includes(banned))).toBe(false);
    }
    const metrics = ("samples" in r ? r.samples : []).map((x) => x.metric);
    expect(metrics.some((m) => /error|cache/.test(m))).toBe(false);
  });

  test("a stored subject, metric or label never carries a ticket, project, actor or session", async () => {
    const s = await samples({
      "/v1/stats/llm/token-spend": () =>
        json(
          spend([
            { model: "model-a", provider: "prov", points: [point(DAY, 1, 1, 1)] },
            { model: "SATL-102", provider: "prov", points: [point(DAY, 5, 5, 1)] },
            {
              model: "3f2b8c1e-aaaa-4bbb-8ccc-123456789abc",
              provider: "prov",
              points: [point(DAY, 5, 5, 1)],
            },
          ]),
        ),
      "/v1/stats/llm/kpi": () => json(kpi({ cost_usd: 3, input_tokens: 11, output_tokens: 11 })),
    });
    const modelSubjects = s
      .filter((x) => x.metric === LLM_METRIC.modelTokens7d)
      .map((x) => x.subject);
    expect(modelSubjects.sort()).toEqual([`${MODEL_SUBJECT_PREFIX}model-a`, OTHER_SUBJECT].sort());
    const labelKeys = new Set(s.flatMap((x) => Object.keys(x.labels ?? {})));
    expect(
      [...labelKeys].every((k) =>
        ["provider", "unpriced", "folded", "contains_unpriced"].includes(k),
      ),
    ).toBe(true);
    expect(JSON.stringify(s)).not.toMatch(/SATL|3f2b8c1e/);
  });
});

describe("llm-usage: windows are UTC-day aligned on the store clock", () => {
  for (const [label, now, midnight] of [
    ["00:05Z", "2026-12-06T00:05:00Z", "2026-12-06T00:00:00.000Z"],
    ["23:55Z", "2026-12-06T23:55:00Z", "2026-12-06T00:00:00.000Z"],
  ] as const) {
    test(`at ${label}`, async () => {
      NOW = new Date(now);
      try {
        const { c, urls } = run({
          "/healthz": () => json(healthy),
          "/v1/stats/llm/token-spend": () => json(spend([])),
          "/v1/stats/llm/kpi": () =>
            json(kpi({ call_count: 0, cost_usd: 0, input_tokens: 0, output_tokens: 0 })),
        });
        await c.collect({ signal });
        const k = urls.find((u) => u.pathname.endsWith("/kpi"))!;
        expect(k.searchParams.get("since")).toBe(midnight);
        expect(k.searchParams.get("until")).toBe(NOW.toISOString());
        const t = urls.find((u) => u.pathname.endsWith("/token-spend"))!;
        expect(t.searchParams.get("since")).toBe("2026-11-30T00:00:00.000Z");
        expect(t.searchParams.get("until")).toBe(NOW.toISOString());
        expect(t.searchParams.get("bucket")).toBe("day");
        expect(k.searchParams.get("since")).toMatch(/Z$/);
      } finally {
        NOW = new Date("2026-12-06T15:20:00Z");
      }
    });
  }
});

describe("llm-usage: zero calls is a measurement only past the guards", () => {
  const quiet: Routes = {
    "/v1/stats/llm/kpi": () =>
      json(
        kpi({ call_count: 0, cost_usd: 0, p95_latency_ms: 0, input_tokens: 0, output_tokens: 0 }),
      ),
    "/v1/stats/llm/token-spend": () => json(spend([])),
  };
  test("a fresh sweep and 0 calls: real zeros, no p95, no model split", async () => {
    const s = await samples(quiet);
    expect(val(s, LLM_METRIC.callsToday)).toBe(0);
    expect(val(s, LLM_METRIC.notionalUsdToday)).toBe(0);
    expect(val(s, LLM_METRIC.inputTokensToday)).toBe(0);
    expect(val(s, LLM_METRIC.outputTokensToday)).toBe(0);
    expect(s.some((x) => x.metric === LLM_METRIC.turnP95MsToday)).toBe(false);
    expect(s.some((x) => x.metric === LLM_METRIC.modelTokens7d)).toBe(false);
  });
  test("the same all-zero kpi from a scoped token is unavailable, not a quiet day", async () => {
    const r = await reason({ ...quiet, "/v1/users/me": () => json({ instance_wide: false }) });
    expect(r).toBe(LLM_REASON.notInstanceWide);
  });
});

describe("llm-usage: refusals write nothing", () => {
  test("a stale, never-run or not-ok producer", async () => {
    const h = (llm_obs: Record<string, unknown>) => () =>
      json({ subsystems: { llm_obs: { ...healthy.subsystems.llm_obs, ...llm_obs } } });
    expect(await reason({ "/healthz": h({ stale: true }) })).toBe(LLM_REASON.producerStale);
    expect(await reason({ "/healthz": h({ last_sweep_at: null }) })).toBe(
      LLM_REASON.producerNeverSwept,
    );
    expect(await reason({ "/healthz": h({ ok: false }) })).toBe(LLM_REASON.producerNotOk);
  });

  test("healthz answers 503 with the same shape: still read", async () => {
    const s = await samples({ "/healthz": () => json(healthy, 503) });
    expect(val(s, LLM_METRIC.callsToday)).toBe(10);
  });

  test("healthz that is not the expected shape is unreadable", async () => {
    expect(await reason({ "/healthz": () => json({ status: "ok" }) })).toBe(
      LLM_REASON.healthzUnreadable,
    );
  });

  test("a token that is not instance-wide", async () => {
    expect(await reason({ "/v1/users/me": () => json({ instance_wide: false }) })).toBe(
      LLM_REASON.notInstanceWide,
    );
  });

  test("the two reads disagree on today's cost", async () => {
    expect(await reason({ "/v1/stats/llm/kpi": () => json(kpi({ cost_usd: 5.01 })) })).toBe(
      LLM_REASON.readsDisagree,
    );
    // within 1e-6 relative is the same read
    const s = await samples({ "/v1/stats/llm/kpi": () => json(kpi({ cost_usd: 5.000001 })) });
    expect(val(s, LLM_METRIC.callsToday)).toBe(10);
  });

  test("negative or non-finite values", async () => {
    expect(await reason({ "/v1/stats/llm/kpi": () => json(kpi({ call_count: -1 })) })).toBe(
      LLM_REASON.valueOutOfRange,
    );
    expect(
      await reason({
        "/v1/stats/llm/token-spend": () =>
          new Response(
            '{"series":[{"model":"m","provider":"p","points":[{"start":"x","input_tokens":1e999,"output_tokens":0,"cost_usd":0}]}]}',
          ),
      }),
    ).toBe(LLM_REASON.valueOutOfRange);
  });

  test("transport failures carry the client's fixed reasons", async () => {
    expect(await reason({ "/v1/stats/llm/kpi": () => json({}, 503) })).toBe(
      "Switchyard answered HTTP 503",
    );
    expect(await reason({ "/v1/stats/llm/token-spend": () => json({ nope: 1 }) })).toMatch(/shape/);
    expect(await reason({ "/v1/users/me": () => json({}, 403) })).toMatch(/refused the token/);
  });

  test("URL or token unset is unavailable with a fixed reason and no request", async () => {
    for (const e of [
      { SWITCHYARD_URL: undefined, SWITCHYARD_TOKEN: TOKEN },
      { SWITCHYARD_URL: "http://x", SWITCHYARD_TOKEN: undefined },
    ]) {
      const { c, urls } = run({}, e);
      const r = await c.collect({ signal });
      expect("unavailable" in r && r.unavailable).toMatch(/not set/);
      expect(urls).toHaveLength(0);
    }
  });
});

describe("registration and cadence", () => {
  test("registered by one line with the planned cadence, unavailable without config", async () => {
    const e = parseEnv({ ...ACCESS_ENV, DATABASE_URL: "postgres://x/y" });
    const found = buildCollectors({ env: e, db: undefined as never }).find(
      (c) => c.name === "llm-usage",
    );
    expect(found?.intervalMs).toBe(30 * 60_000);
    expect(found?.timeoutMs).toBe(45_000);
    expect(await found!.collect({ signal })).toEqual({
      unavailable: expect.stringMatching(/SWITCHYARD_URL/),
    });
  });

  test("with jitter at +-10 percent every UTC hour of a day gets a run", () => {
    const interval = 30 * 60_000;
    // Adversarial gaps: always the longest, always the shortest, and alternating, from the worst
    // first-run offset (the first tick lands within the first 10 percent of the interval).
    const patterns = [() => 1.1, () => 0.9, (i: number) => (i % 2 ? 1.1 : 0.9)];
    for (const gap of patterns) {
      for (const first of [0, 0.1 * interval]) {
        const hit = new Set<number>();
        let t = first;
        for (let i = 0; t < 48 * 3_600_000; i++) {
          hit.add(Math.floor(t / 3_600_000));
          t += interval * gap(i);
        }
        for (let h = 0; h < 48; h++) expect(hit.has(h)).toBe(true);
      }
    }
  });
});
