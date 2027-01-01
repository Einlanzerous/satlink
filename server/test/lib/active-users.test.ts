import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { ACTIVE_USERS_METRIC } from "@satlink/shared";
import {
  createArgosyCollector,
  parseWatchingNow,
} from "../../src/collector/collectors/active-users/argosy";
import {
  createLyceumCollector,
  parseActive,
} from "../../src/collector/collectors/active-users/lyceum";
import { buildCollectors } from "../../src/collector/registry";
import type { Collector } from "../../src/collector/types";
import { parseEnv } from "../../src/env";
import { buildOverview } from "../../src/overview/build";
import { latestKey } from "../../src/overview/shape";
import type { Latest, Snapshot } from "../../src/overview/types";
import { buildService } from "../../src/services/build";
import type { ServiceSnapshot } from "../../src/services/types";
import { clock } from "../../src/store/types";
import { ACCESS_ENV } from "../access-fixture";
import { collectorStatus } from "../support";

const fixture = (name: string) =>
  Bun.file(new URL(`./fixtures/active-users/${name}`, import.meta.url)).text();
const argosySummary = await fixture("argosy-summary.json");
const lyceumActive = await fixture("lyceum-active.json");

const NOW = new Date("2026-11-10T12:00:00Z");
const realNow = clock.now;
beforeAll(() => {
  clock.now = () => NOW;
});
afterAll(() => {
  clock.now = realNow;
});

const TOKEN = "tok-secret-value";
const signal = new AbortController().signal;
const json = (body: string, status = 200) =>
  new Response(body, { status, headers: { "content-type": "application/json" } });

function argosy(respond: (req: Request) => Response | Promise<Response> | Error, set = true) {
  const calls: Request[] = [];
  const c = createArgosyCollector({
    env: {
      ARGOSY_URL: set ? "http://argosy.test/" : undefined,
      SATLINK_ARGOSY_TOKEN: set ? TOKEN : undefined,
    },
    fetch: (async (input: string, init: RequestInit) => {
      const req = new Request(input, init);
      calls.push(req);
      const r = await respond(req);
      if (r instanceof Error) throw r;
      return r;
    }) as unknown as typeof fetch,
  });
  return { c, calls };
}
function lyceum(respond: (req: Request) => Response | Promise<Response> | Error, set = true) {
  const calls: Request[] = [];
  const c = createLyceumCollector({
    env: {
      LYCEUM_URL: set ? "http://lyceum.test" : undefined,
      SATLINK_LYCEUM_TOKEN: set ? TOKEN : undefined,
    },
    fetch: (async (input: string, init: RequestInit) => {
      const req = new Request(input, init);
      calls.push(req);
      const r = await respond(req);
      if (r instanceof Error) throw r;
      return r;
    }) as unknown as typeof fetch,
  });
  return { c, calls };
}
const run = (c: Collector) => c.collect({ signal });

const unreadable = async (c: Collector) => {
  const r = await run(c);
  expect(r).toHaveProperty("unavailable");
  expect(r).not.toHaveProperty("samples");
  return r as { unavailable: string };
};

describe("Argosy: watching now", () => {
  test("GET /api/v1/sessions/summary with the bearer token, redirects never followed", async () => {
    const { c, calls } = argosy(() => json(argosySummary));
    await run(c);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe("GET");
    expect(calls[0]!.url).toBe("http://argosy.test/api/v1/sessions/summary");
    expect(calls[0]!.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(calls[0]!.redirect).toBe("manual");
  });

  test("the count is the sample, stamped by the store clock, with no labels", async () => {
    const r = await run(argosy(() => json(argosySummary)).c);
    expect(r).toEqual({
      samples: [{ subject: "argosy", metric: ACTIVE_USERS_METRIC.watchingNow, ts: NOW, value: 2 }],
    });
  });

  test("watchingNow 0 is a real 0: the app answered and nobody is watching", async () => {
    const r = await run(argosy(() => json('{"watchingNow":0,"asOf":"2026-11-10T11:59:58Z"}')).c);
    expect(r).toEqual({
      samples: [{ subject: "argosy", metric: ACTIVE_USERS_METRIC.watchingNow, ts: NOW, value: 0 }],
    });
  });

  test("404 (no presence registry) is unavailable and names the cause, never 0", async () => {
    const r = await unreadable(argosy(() => json("{}", 404)).c);
    expect(r.unavailable).toContain("presence registry");
  });

  test("an UNREACHABLE service is unavailable and writes no sample, never 0", async () => {
    for (const failure of [
      () => new TypeError("fetch failed"),
      () => Object.assign(new Error("t"), { name: "TimeoutError" }),
    ]) {
      await unreadable(argosy(failure).c);
    }
  });

  test("401, 403, 500, 503, a redirect and a non-JSON body are unavailable", async () => {
    const bodies: Array<() => Response> = [
      () => json("{}", 401),
      () => json("{}", 403),
      () => json("{}", 500),
      () => json("{}", 503),
      () =>
        new Response(null, { status: 302, headers: { location: "https://login.example.test/" } }),
      () => json("<html>login</html>"),
    ];
    for (const res of bodies) await unreadable(argosy(res).c);
  });

  test("exactly {watchingNow, asOf}: any other key set or value is unreadable, never a count", () => {
    const asOf = "2026-11-10T11:59:58Z";
    expect(parseWatchingNow({ watchingNow: 3, asOf })).toBe(3);
    expect(parseWatchingNow({ watchingNow: 0, asOf })).toBe(0);
    for (const bad of [
      { watchingNow: 3 },
      { asOf },
      { watching_now: 3, asOf },
      { watchingNow: 3, asOf, extra: 1 },
      { watchingNow: 3, asOf: 5 },
      { watchingNow: 3, asOf: "" },
      { watchingNow: -1, asOf },
      { watchingNow: 1.5, asOf },
      { watchingNow: "3", asOf },
      { watchingNow: null, asOf },
      { watchingNow: Number.NaN, asOf },
      [],
      [{ state: "playing" }],
      null,
      "3",
    ]) {
      expect(parseWatchingNow(bad)).toBeNull();
    }
  });

  test("a wrong-shaped 200 writes no sample", async () => {
    await unreadable(argosy(() => json('{"sessions":[]}')).c);
    await unreadable(argosy(() => json("[]")).c);
  });

  test("an unset URL or token is unavailable without a request, and reasons never carry the token", async () => {
    const { c, calls } = argosy(() => json(argosySummary), false);
    const r = await run(c);
    expect(calls).toHaveLength(0);
    expect(r).toMatchObject({ unavailable: expect.stringContaining("ARGOSY_URL") });
    const refused = await run(argosy(() => json("{}", 401)).c);
    expect(JSON.stringify(refused)).not.toContain(TOKEN);
  });
});

describe("Lyceum: active in the last 15 minutes", () => {
  test("GET /admin/users/active with no query and the bearer token", async () => {
    const { c, calls } = lyceum(() => json(lyceumActive));
    await run(c);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe("GET");
    expect(calls[0]!.url).toBe("http://lyceum.test/admin/users/active");
    expect(calls[0]!.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(calls[0]!.redirect).toBe("manual");
  });

  test("the count is the sample, stamped by the store clock", async () => {
    const r = await run(lyceum(() => json(lyceumActive)).c);
    expect(r).toEqual({
      samples: [
        { subject: "lyceum", metric: ACTIVE_USERS_METRIC.activeLast15m, ts: NOW, value: 2 },
      ],
    });
  });

  test("active 0 is a real 0", async () => {
    const body = '{"active":0,"window_seconds":900,"asOf":"2026-11-10T11:59:58Z"}';
    expect(await run(lyceum(() => json(body)).c)).toMatchObject({ samples: [{ value: 0 }] });
  });

  test("503 (text/plain, as Lyceum sends it) is unavailable and names both causes, never 0", async () => {
    const r = await unreadable(
      lyceum(
        () =>
          new Response(
            "active-user count unavailable: LYCEUM_AUTH is off, so sessions are not tracked",
            {
              status: 503,
              headers: { "content-type": "text/plain" },
            },
          ),
      ).c,
    );
    expect(r.unavailable).toContain("auth off or database unreachable");
  });

  test("an UNREACHABLE service, 401, 403, 404, 500 and a redirect are unavailable", async () => {
    for (const respond of [
      () => new TypeError("fetch failed"),
      () => json("{}", 401),
      () => json("{}", 403),
      () => json("{}", 404),
      () => json("{}", 500),
      () =>
        new Response(null, { status: 302, headers: { location: "https://login.example.test/" } }),
    ]) {
      await unreadable(lyceum(respond).c);
    }
  });

  test("exactly {active, window_seconds: 900, asOf}: a changed window or key set is unreadable", () => {
    const asOf = "2026-11-10T11:59:58Z";
    expect(parseActive({ active: 4, window_seconds: 900, asOf })).toBe(4);
    expect(parseActive({ active: 0, window_seconds: 900, asOf })).toBe(0);
    for (const bad of [
      { active: 4, window_seconds: 600, asOf },
      { active: 4, window_seconds: 1800, asOf },
      { active: 4, window_seconds: "900", asOf },
      { active: 4, asOf },
      { active: 4, window_seconds: 900 },
      { active: 4, window_seconds: 900, asOf: "" },
      { count: 4, window_seconds: 900, asOf },
      { active: 4, window_seconds: 900, asOf, extra: 1 },
      { active: -1, window_seconds: 900, asOf },
      { active: 1.5, window_seconds: 900, asOf },
      { active: "4", window_seconds: 900, asOf },
      { active: null, window_seconds: 900, asOf },
      [],
      [{ last_seen_at: null }],
      null,
    ]) {
      expect(parseActive(bad)).toBeNull();
    }
  });

  test("a wrong-window 200 writes no sample", async () => {
    await unreadable(
      lyceum(() => json('{"active":4,"window_seconds":600,"asOf":"2026-11-10T11:59:58Z"}')).c,
    );
  });

  test("an unset token is unavailable without a request", async () => {
    const { c, calls } = lyceum(() => json(lyceumActive), false);
    expect(await run(c)).toMatchObject({ unavailable: expect.stringContaining("LYCEUM_URL") });
    expect(calls).toHaveLength(0);
  });
});

describe("isolation and registration", () => {
  const env = parseEnv({ ...ACCESS_ENV, DATABASE_URL: "postgres://u:p@db.test/satlink" });
  test("both are registered with no config, separately named, each with its own timer", () => {
    const cs = buildCollectors({ env, db: {} as never }).filter((c) =>
      c.name.startsWith("active-users-"),
    );
    expect(cs.map((c) => c.name).sort()).toEqual(["active-users-argosy", "active-users-lyceum"]);
  });

  test("Lyceum failing does not touch Argosy's result", async () => {
    const [a, l] = await Promise.all([
      run(argosy(() => json(argosySummary)).c),
      run(lyceum(() => new TypeError("down")).c),
    ]);
    expect(a).toHaveProperty("samples");
    expect(l).toHaveProperty("unavailable");
  });

  test("the new env vars: blank is unset, http is loopback or the one named host only", () => {
    const base = { ...ACCESS_ENV, DATABASE_URL: "postgres://u:p@db.test/satlink" };
    const blank = parseEnv({
      ...base,
      ARGOSY_URL: "",
      SATLINK_ARGOSY_TOKEN: " ",
      LYCEUM_URL: "",
      SATLINK_LYCEUM_TOKEN: "",
    });
    expect(blank.ARGOSY_URL).toBeUndefined();
    expect(blank.SATLINK_LYCEUM_TOKEN).toBeUndefined();
    expect(() => parseEnv({ ...base, ARGOSY_URL: "http://argosy:8080" })).toThrow(
      /ARGOSY_ALLOW_HTTP_HOST/,
    );
    expect(
      parseEnv({ ...base, LYCEUM_URL: "http://lyceum:8080", LYCEUM_ALLOW_HTTP_HOST: "lyceum" })
        .LYCEUM_URL,
    ).toBe("http://lyceum:8080");
    expect(() =>
      parseEnv({
        ...base,
        LYCEUM_URL: "http://lyceum.evil.test",
        LYCEUM_ALLOW_HTTP_HOST: "lyceum",
      }),
    ).toThrow(/LYCEUM_ALLOW_HTTP_HOST/);
    expect(() => parseEnv({ ...base, ARGOSY_URL: "https://argosy.test/x?y=1" })).toThrow(
      /query or fragment/,
    );
  });
});

describe("the readings: absence is never a number (invariants 15 and 18)", () => {
  const INTERVAL = 60_000;
  const FRESH = new Date(NOW.getTime() - 20_000);
  const smp = (
    subject: string,
    metric: string,
    value: number,
    ts = FRESH,
  ): [string, Latest extends Map<string, infer V> ? V : never] => [
    latestKey(subject, metric),
    { subject, metric, ts, value, labels: null },
  ];
  const both = (
    over: {
      argosy?: Parameters<typeof collectorStatus>[1];
      lyceum?: Parameters<typeof collectorStatus>[1];
    } = {},
  ) =>
    new Map([
      [
        "active-users-argosy",
        collectorStatus("active-users-argosy", { intervalMs: INTERVAL, ...over.argosy }),
      ],
      [
        "active-users-lyceum",
        collectorStatus("active-users-lyceum", { intervalMs: INTERVAL, ...over.lyceum }),
      ],
    ]);
  const snap = (over: Partial<Snapshot>): Snapshot => ({
    now: NOW,
    statuses: both(),
    targets: [],
    mounts: [],
    latest: new Map(),
    probeHistory: [],
    traffic: [],
    routerAliases: new Map(),
    intentionalRouters: new Map(),
    ledger: null,
    llmUsage: null,
    diskDaily: new Map(),
    practices: null,
    evals: null,
    alerts: null,
    ...over,
  });
  const latest = (a: number, l: number) =>
    new Map([
      smp("argosy", ACTIVE_USERS_METRIC.watchingNow, a),
      smp("lyceum", ACTIVE_USERS_METRIC.activeLast15m, l),
    ]);

  test("stored counts are values with the measure they mean", () => {
    const r = buildOverview(snap({ latest: latest(3, 2) }), "prod");
    expect(r.kpis.activeUsers.argosy).toMatchObject({
      kind: "value",
      source: "active-users-argosy",
      stale: false,
      value: { measure: "watching_now", count: 3 },
    });
    expect(r.kpis.activeUsers.lyceum).toMatchObject({
      kind: "value",
      value: { measure: "active_last_15m", count: 2 },
    });
  });

  test("a stored 0 is a measurement and reads as a value 0", () => {
    const r = buildOverview(snap({ latest: latest(0, 0) }), "prod");
    expect(r.kpis.activeUsers.argosy).toMatchObject({ kind: "value", value: { count: 0 } });
    expect(r.kpis.activeUsers.lyceum).toMatchObject({ kind: "value", value: { count: 0 } });
  });

  test("a collector that could not read hides what it wrote before; the other is untouched", () => {
    const r = buildOverview(
      snap({ latest: latest(3, 2), statuses: both({ argosy: { run: "unavailable" } }) }),
      "prod",
    );
    const a = r.kpis.activeUsers.argosy;
    expect(a).toMatchObject({ kind: "unavailable", reason: "collector_unavailable" });
    expect(a).toHaveProperty("lastGoodAt");
    expect(JSON.stringify(a)).not.toContain('"count"');
    expect(r.kpis.activeUsers.lyceum).toMatchObject({ kind: "value", value: { count: 2 } });
  });

  test("not registered is not_wired, registered but never run is collector_not_run, no sample is no_samples", () => {
    const none = buildOverview(snap({ statuses: new Map() }), "prod");
    expect(none.kpis.activeUsers.argosy).toMatchObject({ kind: "not_wired", ticket: "SATL-32" });
    const never = buildOverview(snap({ statuses: both({ lyceum: { run: "never" } }) }), "prod");
    expect(never.kpis.activeUsers.lyceum).toMatchObject({ reason: "collector_not_run" });
    const empty = buildOverview(snap({}), "prod");
    expect(empty.kpis.activeUsers.argosy).toMatchObject({
      kind: "unavailable",
      reason: "no_samples",
    });
  });

  test("an old sample is shown with its asOf and marked stale; a non-count value is unrecognised", () => {
    const old = new Date(NOW.getTime() - 3 * INTERVAL);
    const r = buildOverview(
      snap({ latest: new Map([smp("argosy", ACTIVE_USERS_METRIC.watchingNow, 4, old)]) }),
      "prod",
    );
    expect(r.kpis.activeUsers.argosy).toMatchObject({
      kind: "value",
      stale: true,
      asOf: old.toISOString(),
    });
    const bad = buildOverview(snap({ latest: latest(-1, 1.5) }), "prod");
    expect(bad.kpis.activeUsers.argosy).toMatchObject({ reason: "unrecognised_value" });
    expect(bad.kpis.activeUsers.lyceum).toMatchObject({ reason: "unrecognised_value" });
  });

  const service = (name: string, over: Partial<ServiceSnapshot> = {}) =>
    buildService(
      {
        now: NOW,
        statuses: both(),
        name,
        targets: { prod: name },
        latest: latest(3, 2),
        probeHistory: new Map(),
        traffic: [],
        routerAliases: new Map(),
        trafficHours: [],
        range: "24h",
        chartRows: [],
        ledger: null,
        reportedDeploys: [],
        ...over,
      },
      "prod",
    );

  test("the Service board carries each app's own number, and any other service has no source", () => {
    expect(service("argosy").people).toMatchObject({
      kind: "value",
      value: { measure: "watching_now", count: 3 },
    });
    expect(service("lyceum").people).toMatchObject({
      kind: "value",
      value: { measure: "active_last_15m", count: 2 },
    });
    expect(service("alpha").people).toMatchObject({ kind: "unavailable", reason: "not_in_source" });
    expect(service("constructor").people).toMatchObject({ reason: "not_in_source" });
  });

  test("a failing collector makes the Service number unavailable, not the old count", () => {
    const r = service("argosy", { statuses: both({ argosy: { run: "error" } }) });
    expect(r.people).toMatchObject({ kind: "unavailable", reason: "collector_error" });
  });
});
