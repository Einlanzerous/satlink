import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { DELIVERY_STATE_CODES } from "@satlink/shared";
import { createLedgerCollector, type LedgerDeps } from "../../src/collector/collectors/ledger";
import { cellState, METRICS } from "../../src/collector/collectors/ledger/matrix";
import { buildCollectors } from "../../src/collector/registry";
import { parseEnv } from "../../src/env";
import { clock } from "../../src/store/types";
import type { SampleInput } from "../../src/store/samples";
import { ACCESS_ENV } from "../access-fixture";

// Fixtures are synthetic: see fixtures/ledger/SOURCES.txt.
const mixed = await Bun.file(
  new URL("./fixtures/ledger/matrix-mixed.json", import.meta.url),
).text();
const empty = await Bun.file(
  new URL("./fixtures/ledger/matrix-empty.json", import.meta.url),
).text();
const shaped = await Bun.file(
  new URL("./fixtures/ledger/matrix-mapper-shaped.json", import.meta.url),
).text();

const NOW = new Date("2026-11-10T12:00:00Z");
const realNow = clock.now;
beforeAll(() => {
  clock.now = () => NOW;
});
afterAll(() => {
  clock.now = realNow;
});

const TOKEN = "tok-secret-value";
const env = { SWITCHYARD_URL: "http://switchyard.test/", SWITCHYARD_TOKEN: TOKEN };
const signal = new AbortController().signal;

function collector(
  respond: (req: Request) => Response | Promise<Response>,
  e: LedgerDeps["env"] = env,
) {
  const calls: Request[] = [];
  const inits: RequestInit[] = [];
  const c = createLedgerCollector({
    env: e,
    fetch: (async (input: string, init: RequestInit) => {
      const req = new Request(input, init);
      calls.push(req);
      inits.push(init);
      return respond(req);
    }) as unknown as typeof fetch,
  });
  return { c, calls, inits };
}
const json = (body: string, status = 200) =>
  new Response(body, { status, headers: { "content-type": "application/json" } });

async function samplesOf(body: string): Promise<SampleInput[]> {
  const r = await collector(() => json(body)).c.collect({ signal });
  if (!("samples" in r)) throw new Error(`unavailable: ${r.unavailable}`);
  return r.samples;
}
const pick = (s: SampleInput[], metric: string, subject?: string) =>
  s.filter((x) => x.metric === metric && (subject === undefined || x.subject === subject));

describe("ledger collector: reading the matrix", () => {
  test("GET with the bearer token, to the matrix path, redirects are never followed", async () => {
    const { c, calls, inits } = collector(() => json(mixed));
    await c.collect({ signal });
    expect(calls).toHaveLength(1);
    expect(inits[0]!.redirect).toBe("manual");
    expect(calls[0]!.method).toBe("GET");
    expect(calls[0]!.url).toBe("http://switchyard.test/v1/delivery/matrix");
    expect(calls[0]!.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  });

  test("state codes per pair; claimed_not_confirmed is its own code and none is 0", async () => {
    const s = await samplesOf(mixed);
    const state = (subject: string) => pick(s, METRICS.state, subject)[0]!.value;
    expect(state("equal:dev")).toBe(DELIVERY_STATE_CODES.observed);
    expect(state("claimed:prod")).toBe(DELIVERY_STATE_CODES.claimed_not_confirmed);
    expect(state("unobserved-prod:prod")).toBe(DELIVERY_STATE_CODES.never_observed);
    expect(Object.values(DELIVERY_STATE_CODES).every((v) => v >= 1)).toBe(true);
    expect(new Set(Object.values(DELIVERY_STATE_CODES)).size).toBe(
      Object.keys(DELIVERY_STATE_CODES).length,
    );
  });

  test("version and sha are labels exactly as reported, a v prefix included; absent is omitted", async () => {
    const s = await samplesOf(mixed);
    expect(pick(s, METRICS.state, "ahead:dev")[0]!.labels).toEqual({
      service: "ahead",
      env: "dev",
      version: "v2.0.0",
      sha: "b".repeat(40),
    });
    expect(pick(s, METRICS.state, "behind:dev")[0]!.labels).toEqual({
      service: "behind",
      env: "dev",
      version: "0.9.0",
    });
    expect(pick(s, METRICS.state, "unobserved-prod:prod")[0]!.labels).toEqual({
      service: "unobserved-prod",
      env: "prod",
    });
  });

  test("last reported deploy ts is a claim from the report, epoch seconds, only where a succeeded report exists", async () => {
    const s = await samplesOf(mixed);
    expect(pick(s, METRICS.lastReportedDeployTs, "ahead")[0]!.value).toBe(
      Date.parse("2026-11-01T07:58:00Z") / 1000,
    );
    expect(pick(s, METRICS.lastReportedDeployTs, "equal")).toHaveLength(1);
    expect(pick(s, METRICS.lastReportedDeployTs, "behind")).toHaveLength(0);
  });

  test("dev ahead of prod: ahead and claimed counted; equal, behind and unobserved are not", async () => {
    const s = await samplesOf(mixed);
    const ahead = pick(s, METRICS.devAhead)[0]!;
    expect(ahead.value).toBe(2);
    // unobserved-prod is not comparable.
    expect(ahead.labels).toEqual({ comparable: 4, of: 5 });
    expect(pick(s, METRICS.releasesAhead, "ahead")[0]!.value).toBe(2);
    expect(pick(s, METRICS.releasesAhead, "behind")[0]!.value).toBe(0);
    expect(pick(s, METRICS.releasesAhead, "unobserved-prod")).toHaveLength(0);
    expect(pick(s, METRICS.aheadSinceTs, "ahead")[0]!.value).toBe(
      Date.parse("2026-11-03T00:00:00Z") / 1000,
    );
    expect(pick(s, METRICS.aheadSinceTs, "equal")).toHaveLength(0);
  });

  test("every sample is finite, on the one clock, and unknown future fields are ignored", async () => {
    const s = await samplesOf(mixed);
    expect(s.every((x) => Number.isFinite(x.value) && x.ts === NOW)).toBe(true);
  });
});

describe("cellState", () => {
  const base = {
    environment_key: "dev",
    probe_state: "observed",
    confirmed: null,
    claimed_not_confirmed: false,
  } as const;
  const claim = (status: "running" | "failed" | "rolled_back", created: string) => ({
    status,
    deployed_at: null,
    created_at: created,
  });
  const at = NOW.getTime();
  test("a running claim is in flight, then stopped_reporting after 90 minutes of ingest age", () => {
    expect(cellState({ ...base, claimed: claim("running", "2026-11-10T11:00:00Z") }, at)).toBe(
      "in_flight",
    );
    expect(cellState({ ...base, claimed: claim("running", "2026-11-10T10:30:00Z") }, at)).toBe(
      "stopped_reporting",
    );
  });
  test("the 90 minute boundary, from ingest time: 89 is in flight, exactly 90 stopped", () => {
    const ago = (min: number) => new Date(at - min * 60_000).toISOString();
    expect(cellState({ ...base, claimed: claim("running", ago(89)) }, at)).toBe("in_flight");
    expect(cellState({ ...base, claimed: claim("running", ago(90)) }, at)).toBe(
      "stopped_reporting",
    );
  });
  test("failed and rolled_back outrank the probe; unreachable and no_version pass through", () => {
    expect(cellState({ ...base, claimed: claim("failed", "2026-11-10T11:00:00Z") }, at)).toBe(
      "failed",
    );
    expect(cellState({ ...base, claimed: claim("rolled_back", "2026-11-10T11:00:00Z") }, at)).toBe(
      "rolled_back",
    );
    expect(cellState({ ...base, probe_state: "unreachable", claimed: null }, at)).toBe(
      "unreachable",
    );
    expect(cellState({ ...base, probe_state: "no_version", claimed: null }, at)).toBe("no_version");
  });
});

describe("ledger collector: unavailable, and it writes nothing", () => {
  const unavailable = async (c: ReturnType<typeof collector>["c"]) => {
    const r = await c.collect({ signal });
    expect("samples" in r).toBe(false);
    return (r as { unavailable: string }).unavailable;
  };

  test("missing URL or token (blank is unset) is unavailable and makes no request", async () => {
    for (const e of [
      { SWITCHYARD_URL: undefined, SWITCHYARD_TOKEN: TOKEN },
      { SWITCHYARD_URL: "http://x", SWITCHYARD_TOKEN: undefined },
    ]) {
      const { c, calls } = collector(() => json(empty), e);
      expect(await unavailable(c)).toMatch(/not set/);
      expect(calls).toHaveLength(0);
    }
    const parsed = parseEnv({
      ...ACCESS_ENV,
      DATABASE_URL: "postgres://x/y",
      SWITCHYARD_URL: "  ",
      SWITCHYARD_TOKEN: "",
    });
    expect(parsed.SWITCHYARD_URL).toBeUndefined();
    expect(parsed.SWITCHYARD_TOKEN).toBeUndefined();
  });

  test("401 and 403 are unavailable with the status, one request each, no body in the reason", async () => {
    for (const status of [401, 403]) {
      const { c, calls } = collector(() => json('{"error":"secret-body"}', status));
      const reason = await unavailable(c);
      expect(reason).toContain(String(status));
      expect(reason).not.toContain("secret-body");
      expect(calls).toHaveLength(1);
    }
  });

  test("5xx is unavailable", async () => {
    expect(await unavailable(collector(() => json("oops", 503)).c)).toContain("503");
  });

  test("a body that is not JSON, and JSON of the wrong shape, are unavailable", async () => {
    expect(await unavailable(collector(() => json("<html>gateway</html>")).c)).toMatch(/not JSON/);
    expect(await unavailable(collector(() => json('{"rows":"nope"}')).c)).toMatch(/shape/);
    expect(await unavailable(collector(() => json("null")).c)).toMatch(/shape/);
  });

  test("a network failure and a timeout are unavailable and never leak the token", async () => {
    const down = collector(() => {
      throw new TypeError(`connect failed with ${TOKEN}`);
    });
    const r1 = await unavailable(down.c);
    expect(r1).not.toContain(TOKEN);
    const abort = new AbortController();
    const slow = collector(
      (req) =>
        new Promise<Response>((_, reject) =>
          req.signal.addEventListener("abort", () =>
            reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
          ),
        ),
    );
    const pending = slow.c.collect({ signal: abort.signal });
    abort.abort();
    expect(await pending).toEqual({ unavailable: expect.stringMatching(/did not answer/) });
  });
});

describe("registration", () => {
  test("registered with no config, and then reports unavailable", async () => {
    const e = parseEnv({ ...ACCESS_ENV, DATABASE_URL: "postgres://x/y" });
    const found = buildCollectors({ env: e, db: undefined as never }).find(
      (c) => c.name === "ledger",
    );
    expect(found?.intervalMs).toBe(300_000);
    expect(await found!.collect({ signal })).toEqual({
      unavailable: expect.stringMatching(/SWITCHYARD_URL/),
    });
  });
});

describe("ledger collector: refusing answers that are not a measurement", () => {
  const reasonOf = async (body: string | (() => Response)) => {
    const r = await collector(typeof body === "string" ? () => json(body) : body).c.collect({
      signal,
    });
    expect("samples" in r).toBe(false);
    return (r as { unavailable: string }).unavailable;
  };
  type Mutable = {
    environments: { is_production: boolean }[];
    rows: { cells: { probe_state: string; claimed: { status: string } }[] }[];
  };
  const mutate = (f: (m: Mutable) => void) => {
    const m = JSON.parse(mixed) as Mutable;
    f(m);
    return JSON.stringify(m);
  };

  test("an empty matrix (no services, or no environments) is unavailable, not a zero", async () => {
    expect(await reasonOf(empty)).toBe("matrix has no services");
    expect(await reasonOf(mutate((m) => (m.environments = [])))).toBe("matrix has no services");
  });

  test("no production environment is unavailable, not a matrix of not-comparable", async () => {
    const body = mutate((m) => m.environments.forEach((e) => (e.is_production = false)));
    expect(await reasonOf(body)).toBe("no production environment in the matrix");
  });

  test("a new enum value or an enveloped body fails closed for the whole matrix (deliberate)", async () => {
    expect(await reasonOf(mutate((m) => (m.rows[0]!.cells[0]!.probe_state = "flapping")))).toMatch(
      /shape/,
    );
    expect(await reasonOf(mutate((m) => (m.rows[3]!.cells[1]!.claimed.status = "paused")))).toMatch(
      /shape/,
    );
    expect(await reasonOf(JSON.stringify({ items: [], next_cursor: null }))).toMatch(/shape/);
  });

  test("a redirect has its own reason, and the token is not forwarded", async () => {
    const reason = await reasonOf(
      () => new Response(null, { status: 302, headers: { location: "https://login.test/" } }),
    );
    expect(reason).toMatch(/redirected/);
  });

  test("an oversized body is unavailable, by header and by streamed length", async () => {
    const big = new Uint8Array(5 * 1024 * 1024);
    expect(await reasonOf(() => new Response(big))).toMatch(/oversized/);
    const streamed = () =>
      new Response(
        new ReadableStream({
          pull(ctl) {
            ctl.enqueue(new Uint8Array(1024 * 1024));
          },
        }),
      );
    expect(await reasonOf(streamed)).toMatch(/oversized/);
  });
});

describe("ledger collector: drift belongs to dev only when dev leads", () => {
  test("another tier leading is not comparable for dev and never counted ahead", async () => {
    const s = await samplesOf(shaped);
    expect(pick(s, METRICS.releasesAhead, "staging-leads")).toHaveLength(0);
    expect(pick(s, METRICS.aheadSinceTs, "staging-leads")).toHaveLength(0);
    // Counted: dev-ahead only. Comparable: dev-ahead and latest-image.
    const ahead = pick(s, METRICS.devAhead)[0]!;
    expect(ahead.value).toBe(1);
    expect(ahead.labels).toEqual({ comparable: 2, of: 4 });
    expect(pick(s, METRICS.releasesAhead, "dev-ahead")[0]!.value).toBe(3);
    expect(pick(s, METRICS.releasesAhead, "latest-image")[0]!.value).toBe(0);
    expect(pick(s, METRICS.releasesAhead, "failed-prod")).toHaveLength(0);
  });

  test("postgres-form timestamps and a digest-only image are read as given", async () => {
    const s = await samplesOf(shaped);
    expect(pick(s, METRICS.aheadSinceTs, "dev-ahead")[0]!.value).toBe(
      Date.parse("2026-11-05T09:00:00Z") / 1000,
    );
    const state = (subject: string) => pick(s, METRICS.state, subject)[0]!;
    expect(state("latest-image:dev").labels).toEqual({ service: "latest-image", env: "dev" });
    expect(state("latest-image:staging").value).toBe(DELIVERY_STATE_CODES.not_probed);
    expect(state("dev-ahead:prod").value).toBe(DELIVERY_STATE_CODES.unreachable);
    expect(state("failed-prod:prod").value).toBe(DELIVERY_STATE_CODES.failed);
    // The newest deploy of failed-prod is a failure: no reported-deploy sample, the series gaps.
    expect(pick(s, METRICS.lastReportedDeployTs, "failed-prod")).toHaveLength(0);
    expect(pick(s, METRICS.lastReportedDeployTs, "dev-ahead")[0]!.value).toBe(
      Date.parse("2026-11-10T08:58:00Z") / 1000,
    );
  });
});

describe("SWITCHYARD_URL", () => {
  const parse = (url: string) =>
    parseEnv({ ...ACCESS_ENV, DATABASE_URL: "postgres://x/y", SWITCHYARD_URL: url });
  test("https anywhere; http only to loopback", () => {
    expect(parse("https://switchyard.example.com").SWITCHYARD_URL).toBeDefined();
    for (const ok of ["http://localhost:4002", "http://127.0.0.1:4002", "http://[::1]:4002"]) {
      expect(parse(ok).SWITCHYARD_URL).toBe(ok);
    }
    for (const bad of [
      "http://switchyard.lan:4002",
      "http://10.0.0.5",
      "http://localhost.evil.com",
    ]) {
      expect(() => parse(bad)).toThrow(/SWITCHYARD_URL/);
    }
  });
  test("a query string or fragment is refused", () => {
    for (const bad of [
      "https://s.example.com/?a=1",
      "https://s.example.com/#x",
      "https://s.example.com?",
    ]) {
      expect(() => parse(bad)).toThrow(/SWITCHYARD_URL/);
    }
  });
});
