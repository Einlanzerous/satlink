import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createPrRoundsCollector } from "../../src/collector/collectors/pr-rounds";
import {
  PR_ROUNDS_INTERVAL_MS,
  PR_ROUNDS_METRIC as M,
} from "../../src/collector/collectors/pr-rounds/metrics";
import { PR_ROUNDS_REASON as REASON } from "../../src/collector/collectors/pr-rounds/reasons";
import { buildCollectors } from "../../src/collector/registry";
import { parseEnv } from "../../src/env";
import type { SampleInput } from "../../src/store/samples";
import { clock } from "../../src/store/types";
import { ACCESS_ENV } from "../access-fixture";

// Fixtures are Switchyard's contract examples (fixtures/pr-rounds/SOURCES.txt). No database, no env.

const fixture = (name: string) =>
  JSON.parse(readFileSync(join(import.meta.dir, "fixtures/pr-rounds", name), "utf8")) as Record<
    string,
    unknown
  >;
const FULL = fixture("rounds-openapi-7d.json");
const EMPTY = fixture("rounds-empty-7d.json");
const RESTRICTED = fixture("rounds-restricted-30d.json");

const HOUR = 3_600_000;
const NOW = new Date("2026-12-06T16:30:00.000Z");
const realNow = clock.now;
const realLog = console.log;
let logged: string[] = [];
beforeAll(() => {
  clock.now = () => NOW;
  console.log = (...args: unknown[]) => void logged.push(args.join(" "));
});
afterAll(() => {
  clock.now = realNow;
  console.log = realLog;
});
beforeEach(() => {
  logged = [];
});

const TOKEN = "tok-sentinel-rounds";
const env = { SWITCHYARD_URL: "http://switchyard.test", SWITCHYARD_TOKEN: TOKEN };
const signal = new AbortController().signal;

type Body = Record<string, unknown>;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const json = (b: unknown, status = 200) =>
  new Response(typeof b === "string" ? b : JSON.stringify(b), {
    status,
    headers: { "content-type": "application/json" },
  });

/** Both windows answer `base` with its own `window`, then `over`. */
const bodies =
  (base: Body, over: Body = {}) =>
  (window: string) =>
    json({ ...base, window, ...over });

function make(answer: (window: string) => Response | Promise<Response>, e: object = env) {
  const urls: URL[] = [];
  const inits: RequestInit[] = [];
  const collector = createPrRoundsCollector({
    env: e as typeof env,
    fetch: (async (input: string, init: RequestInit) => {
      const u = new URL(input);
      urls.push(u);
      inits.push(init);
      return answer(u.searchParams.get("window")!);
    }) as unknown as typeof fetch,
  });
  return { collector, urls, inits };
}

async function samples(answer = bodies(FULL)): Promise<SampleInput[]> {
  const r = await make(answer).collector.collect({ signal });
  if (!("samples" in r)) throw new Error(`unavailable: ${r.unavailable}`);
  return r.samples;
}
async function reason(answer: (w: string) => Response | Promise<Response>, e?: object) {
  const r = await make(answer, e).collector.collect({ signal });
  // Exactly the one shape: an unavailable run carries no sample, so nothing can read as 0.
  expect(Object.keys(r)).toEqual(["unavailable"]);
  const text = (r as { unavailable: string }).unavailable;
  expect(text).not.toContain(TOKEN);
  return text;
}
const val = (s: SampleInput[], subject: string, metric: string) =>
  s.find((x) => x.subject === subject && x.metric === metric)?.value;

describe("pr-rounds: a clean run", () => {
  test("one bearer GET per window", async () => {
    const { collector, urls, inits } = make(bodies(FULL));
    await collector.collect({ signal });
    expect(urls.map((u) => `${u.pathname}${u.search}`).sort()).toEqual([
      "/v1/stats/llm/pr-review-rounds?window=30d",
      "/v1/stats/llm/pr-review-rounds?window=7d",
    ]);
    for (const i of inits) {
      expect(i.method).toBe("GET");
      expect((i.headers as Record<string, string>).authorization).toBe(`Bearer ${TOKEN}`);
    }
  });

  test("stores each window under its own subject, at the store clock", async () => {
    const s = await samples((w) => json({ ...FULL, window: w, ...(w === "30d" && { prs: 14 }) }));
    expect(new Set(s.map((x) => x.subject))).toEqual(new Set(["pr-review:7d", "pr-review:30d"]));
    expect(s.every((x) => x.ts === NOW)).toBe(true);
    for (const subject of ["pr-review:7d", "pr-review:30d"]) {
      expect(Object.values(M).map((m) => val(s, subject, m))).toEqual([
        14, 6, 1, 7, 3, 2, 1, 1, 412000, 1930000, 6120000, 38, 210000,
      ]);
    }
  });

  test("tokens per PR are Switchyard's attributed figures; unattributed ones are kept apart", async () => {
    const s = await samples();
    expect(val(s, "pr-review:7d", M.tokensTotal)).toBe(6120000);
    expect(val(s, "pr-review:7d", M.unattributedTokens)).toBe(210000);
    expect(val(s, "pr-review:7d", M.unattributedCalls)).toBe(38);
  });

  test("covers_from and the freshness instant are labels, nothing else is", async () => {
    const late = ago(2 * 24 * HOUR);
    const s = await samples(bodies(FULL, { covers_from: late }));
    expect(s.filter((x) => x.labels).map((x) => [x.metric, x.labels])).toEqual([
      ["prs", { covers_from: late, latest_observation_at: FULL.latest_observation_at }],
      ["prs", { covers_from: late, latest_observation_at: FULL.latest_observation_at }],
    ]);
  });

  test("an empty window with a fresh feed is a measured 0 PRs and no percentile", async () => {
    const s = await samples(bodies(EMPTY));
    expect(val(s, "pr-review:7d", M.prs)).toBe(0);
    expect(val(s, "pr-review:7d", M.tokensTotal)).toBe(0);
    expect(s.some((x) => x.metric === M.tokensP50 || x.metric === M.tokensP90)).toBe(false);
  });

  test("anything identifying that it is sent is discarded", async () => {
    const s = await samples(
      bodies(FULL, {
        pr_ref: "owner/secret-repo#12",
        repo: "secret-repo",
        branch: "feat/secret",
        actor: "somebody",
        prompt: "text",
      }),
    );
    expect(JSON.stringify(s)).not.toMatch(/secret|somebody|pr_ref|prompt/);
  });

  test("logs window, PR count, freshness age and the unattributed counts", async () => {
    await samples();
    expect(logged[0]).toBe(
      "[pr-rounds] window=7d prs=14 latest_observation_age_s=4639 unattributed_calls=38 unattributed_tokens=210000",
    );
    expect(logged).toHaveLength(2);
  });
});

describe("pr-rounds: freshness", () => {
  const at = (iso: string | null, base: Body = FULL) =>
    bodies(base, { latest_observation_at: iso });
  for (const [name, base] of [
    ["with PRs", FULL],
    ["with 0 PRs", EMPTY],
  ] as const) {
    test(`${name}: 71h59m is believed, 72h01m, null and the future are not`, async () => {
      expect((await samples(at(ago(72 * HOUR - 60_000), base))).length).toBeGreaterThan(0);
      expect((await samples(at(ago(72 * HOUR), base))).length).toBeGreaterThan(0);
      expect(await reason(at(ago(72 * HOUR + 60_000), base))).toBe(REASON.observationStale);
      expect(await reason(at(null, base))).toBe(REASON.noObservation);
      expect(await reason(at(ago(-1000), base))).toBe(REASON.observationAhead);
    });
  }
});

describe("pr-rounds: unreadable is unavailable, never zero", () => {
  test("URL or token unset", async () => {
    expect(await reason(bodies(FULL), { SWITCHYARD_TOKEN: TOKEN })).toBe(
      "SWITCHYARD_URL is not set",
    );
    expect(await reason(bodies(FULL), { SWITCHYARD_URL: env.SWITCHYARD_URL })).toContain(
      "SWITCHYARD_TOKEN is not set",
    );
  });

  test.each([
    [401, "Switchyard refused the token (HTTP 401)"],
    [403, "Switchyard refused the token (HTTP 403)"],
    [404, REASON.routeNotFound],
    [503, "Switchyard answered HTTP 503"],
  ])("HTTP %i", async (status, expected) => {
    expect(await reason(() => json({ error: {} }, status))).toBe(expected);
  });

  test("redirect, timeout, oversize body and a body that is not JSON", async () => {
    expect(
      await reason(() => new Response(null, { status: 302, headers: { location: "/login" } })),
    ).toContain("redirected");
    expect(
      await reason(() => Promise.reject(Object.assign(new Error("t"), { name: "TimeoutError" }))),
    ).toContain("did not answer within");
    expect(await reason(() => json(" ".repeat(5 * 1024 * 1024)))).toContain("oversized");
    expect(await reason(() => json("<html>"))).toContain("not JSON");
  });

  const shape = "Switchyard's PR review rounds did not have the expected shape";

  test("every contract field is required", async () => {
    for (const key of Object.keys(FULL)) {
      const answer = (w: string) => {
        const body: Body = { ...FULL, window: w };
        delete body[key];
        return json(body);
      };
      expect(await reason(answer)).toBe(shape);
    }
  });

  test.each([
    ["an unknown scope", { scope: "partial" }],
    ["an unknown window", { window: "90d" }],
    ["a negative count", { prs: -1 }],
    ["a non-integer count", { exhausted: 0.5 }],
    ["a count as a string", { passes_1: "7" }],
    ["an instant that is not ISO", { latest_observation_at: "yesterday" }],
    ["a count past the store's bound", { tokens_total: 2e15 }],
  ])("%s", async (_name, over) => {
    expect(await reason(bodies(FULL, over))).toBe(shape);
  });

  test("the other window's answer is refused", async () => {
    expect(await reason(() => json(FULL))).toBe(shape);
  });

  test.each([
    ["buckets that do not sum to prs", { passes_1: 8 }],
    ["more first-pass than single-pass", { first_pass_converged: 8 }],
    ["more exhausted than PRs", { exhausted: 15 }],
    ["first pass and exhausted overlapping", { exhausted: 9 }],
    ["PRs without percentiles", { tokens_p50: null }],
    ["p50 above p90", { tokens_p50: 2_000_000 }],
    ["unattributed tokens with no calls", { unattributed_calls: 0 }],
    ["covers_from before since", { covers_from: "2026-11-01T00:00:00.000Z" }],
  ])("%s", async (_name, over) => {
    expect(await reason(bodies(FULL, over))).toBe(REASON.countsDisagree);
  });

  test("percentiles beside 0 PRs", async () => {
    expect(await reason(bodies(EMPTY, { tokens_p50: 10 }))).toBe(REASON.countsDisagree);
  });

  test("a restricted answer is never drawn as a total", async () => {
    expect(await reason((w) => json({ ...RESTRICTED, window: w }))).toBe(REASON.notInstanceWide);
    expect(await reason(bodies(FULL, { scope: "restricted" }))).toBe(REASON.notInstanceWide);
  });

  test("one bad window costs the whole run", async () => {
    expect(await reason((w) => (w === "30d" ? json({}, 503) : json(FULL)))).toBe(
      "Switchyard answered HTTP 503",
    );
  });
});

describe("pr-rounds: registration", () => {
  test("registered hourly even with no Switchyard configured", async () => {
    const e = parseEnv({ ...ACCESS_ENV, DATABASE_URL: "postgres://localhost/x" });
    const found = buildCollectors({ env: e, db: undefined as never }).find(
      (c) => c.name === "pr-rounds",
    )!;
    expect(found.intervalMs).toBe(PR_ROUNDS_INTERVAL_MS);
    expect(PR_ROUNDS_INTERVAL_MS).toBe(HOUR);
    expect(await found.collect({ signal })).toEqual({ unavailable: "SWITCHYARD_URL is not set" });
  });
});
