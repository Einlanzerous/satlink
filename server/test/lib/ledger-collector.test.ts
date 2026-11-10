import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { DELIVERY_STATE_CODES } from "@satlink/shared";
import { createLedgerCollector, type LedgerDeps } from "../../src/collector/collectors/ledger";
import { cellState, METRICS } from "../../src/collector/collectors/ledger/matrix";
import { buildCollectors } from "../../src/collector/registry";
import { parseEnv } from "../../src/env";
import { clock } from "../../src/store/types";
import type { SampleInput } from "../../src/store/samples";

// Fixtures are synthetic: see fixtures/ledger/SOURCES.txt.
const mixed = await Bun.file(
  new URL("./fixtures/ledger/matrix-mixed.json", import.meta.url),
).text();
const empty = await Bun.file(
  new URL("./fixtures/ledger/matrix-empty.json", import.meta.url),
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
  const c = createLedgerCollector({
    env: e,
    fetch: (async (input: string, init: RequestInit) => {
      const req = new Request(input, init);
      calls.push(req);
      return respond(req);
    }) as unknown as typeof fetch,
  });
  return { c, calls };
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
  test("GET with the bearer token, to the matrix path, no redirects", async () => {
    const { c, calls } = collector(() => json(empty));
    await c.collect({ signal });
    expect(calls).toHaveLength(1);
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

  test("last deploy ts is the reported deploy time, epoch seconds, only where a report exists", async () => {
    const s = await samplesOf(mixed);
    expect(pick(s, METRICS.lastDeployTs, "ahead")[0]!.value).toBe(
      Date.parse("2026-11-01T07:58:00Z") / 1000,
    );
    expect(pick(s, METRICS.lastDeployTs, "equal")).toHaveLength(1);
    expect(pick(s, METRICS.lastDeployTs, "behind")).toHaveLength(0);
  });

  test("dev ahead of prod: ahead and claimed counted; equal, behind and unobserved are not", async () => {
    const s = await samplesOf(mixed);
    const ahead = pick(s, METRICS.devAhead)[0]!;
    expect(ahead.value).toBe(2);
    // unobserved-prod is not comparable; the archived service is not a service.
    expect(ahead.labels).toEqual({ comparable: 4, of: 5 });
    expect(pick(s, METRICS.releasesAhead, "ahead")[0]!.value).toBe(2);
    expect(pick(s, METRICS.releasesAhead, "behind")[0]!.value).toBe(0);
    expect(pick(s, METRICS.releasesAhead, "unobserved-prod")).toHaveLength(0);
    expect(pick(s, METRICS.aheadSinceTs, "ahead")[0]!.value).toBe(
      Date.parse("2026-11-03T00:00:00Z") / 1000,
    );
    expect(pick(s, METRICS.aheadSinceTs, "equal")).toHaveLength(0);
  });

  test("an archived service writes nothing", async () => {
    const s = await samplesOf(mixed);
    expect(s.some((x) => x.subject.startsWith("archived"))).toBe(false);
  });

  test("every sample is finite, on the one clock, and unknown future fields are ignored", async () => {
    const s = await samplesOf(mixed);
    expect(s.every((x) => Number.isFinite(x.value) && x.ts === NOW)).toBe(true);
  });

  test("an empty matrix from a successful call is a real zero, not unavailable", async () => {
    const s = await samplesOf(empty);
    expect(pick(s, METRICS.services)[0]!.value).toBe(0);
    expect(pick(s, METRICS.devAhead)[0]!.value).toBe(0);
    expect(s).toHaveLength(2);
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
    const e = parseEnv({ DATABASE_URL: "postgres://x/y" });
    const found = buildCollectors({ env: e, db: undefined as never }).find(
      (c) => c.name === "ledger",
    );
    expect(found?.intervalMs).toBe(300_000);
    expect(await found!.collect({ signal })).toEqual({
      unavailable: expect.stringMatching(/SWITCHYARD_URL/),
    });
  });
});
