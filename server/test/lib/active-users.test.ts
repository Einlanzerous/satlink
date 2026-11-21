import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { ACTIVE_USERS_METRIC } from "@satlink/shared";
import { createArgosyCollector } from "../../src/collector/collectors/active-users/argosy";
import {
  createLyceumCollector,
  countActive,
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
const argosyMixed = await fixture("argosy-sessions-mixed.json");
const argosyEmpty = await fixture("argosy-sessions-empty.json");
const lyceumMixed = await fixture("lyceum-members-mixed.json");
const lyceumEmpty = await fixture("lyceum-members-empty.json");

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

describe("Argosy: watching now", () => {
  test("GET /api/v1/sessions with the bearer token, redirects never followed", async () => {
    const { c, calls } = argosy(() => json(argosyMixed));
    await run(c);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe("GET");
    expect(calls[0]!.url).toBe("http://argosy.test/api/v1/sessions");
    expect(calls[0]!.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  });

  test("counts the sessions that are playing; a paused one is not watching", async () => {
    const r = await run(argosy(() => json(argosyMixed)).c);
    expect(r).toEqual({
      samples: [{ subject: "argosy", metric: ACTIVE_USERS_METRIC.watchingNow, ts: NOW, value: 2 }],
    });
  });

  test("an EMPTY session list is a real 0: the app answered and nobody is watching", async () => {
    const r = await run(argosy(() => json(argosyEmpty)).c);
    expect(r).toEqual({
      samples: [{ subject: "argosy", metric: ACTIVE_USERS_METRIC.watchingNow, ts: NOW, value: 0 }],
    });
  });

  test("an UNREACHABLE service is unavailable and writes no sample, never 0", async () => {
    for (const failure of [
      () => new TypeError("fetch failed"),
      () => Object.assign(new Error("t"), { name: "TimeoutError" }),
    ]) {
      const r = await run(argosy(failure).c);
      expect(r).toHaveProperty("unavailable");
      expect(r).not.toHaveProperty("samples");
    }
  });

  test("every non-2xx, a redirect, a non-JSON body and a wrong shape is unavailable", async () => {
    const bodies: Array<() => Response> = [
      () => json("{}", 401),
      () => json("{}", 403),
      () => json("{}", 500),
      () => json("{}", 503),
      () =>
        new Response(null, { status: 302, headers: { location: "https://login.example.test/" } }),
      () => json("<html>login</html>"),
      () => json('{"sessions": []}'),
      () => json('[{"userId": "x"}]'),
      () => json('[{"state": 1}]'),
      () => json("[null]"),
    ];
    for (const res of bodies) {
      const r = await run(argosy(res).c);
      expect(r).toHaveProperty("unavailable");
      expect(r).not.toHaveProperty("samples");
    }
  });

  test("an unset URL or token is unavailable without a request, and reasons never carry the token", async () => {
    const { c, calls } = argosy(() => json(argosyMixed), false);
    const r = await run(c);
    expect(calls).toHaveLength(0);
    expect(r).toMatchObject({ unavailable: expect.stringContaining("ARGOSY_URL") });
    const refused = await run(argosy(() => json("{}", 401)).c);
    expect(JSON.stringify(refused)).not.toContain(TOKEN);
  });

  test("the stored sample holds the count only: no ids, no labels", async () => {
    const r = await run(argosy(() => json(argosyMixed)).c);
    if (!("samples" in r)) throw new Error("expected samples");
    expect(r.samples[0]!.labels).toBeUndefined();
    expect(JSON.stringify(r)).not.toContain("00000000-0000");
  });
});

describe("Lyceum: active in the last 15 minutes", () => {
  test("GET /admin/users with the bearer token", async () => {
    const { c, calls } = lyceum(() => json(lyceumMixed));
    await run(c);
    expect(calls[0]!.url).toBe("http://lyceum.test/admin/users");
    expect(calls[0]!.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  });

  test("counts last-seen within 15 minutes of the store clock; the edge is inclusive; null is not active", async () => {
    const r = await run(lyceum(() => json(lyceumMixed)).c);
    // seen 2 min ago and exactly 15 min ago count; 16 min ago, a day ago and never do not.
    expect(r).toEqual({
      samples: [
        { subject: "lyceum", metric: ACTIVE_USERS_METRIC.activeLast15m, ts: NOW, value: 2 },
      ],
    });
  });

  test("the parser needs no email or name: the projection without them parses", () => {
    const members = [{ last_seen_at: "2026-11-10T11:59:00Z" }, { last_seen_at: null }];
    expect(JSON.stringify(JSON.parse(lyceumMixed))).not.toContain("email");
    expect(countActive(members, NOW)).toBe(1);
  });

  test("an EMPTY member list is a real 0, and so is a household where nobody is recent", async () => {
    const r = await run(lyceum(() => json(lyceumEmpty)).c);
    expect(r).toMatchObject({ samples: [{ value: 0 }] });
    const idle = JSON.stringify([{ last_seen_at: "2026-11-01T00:00:00Z" }, { last_seen_at: null }]);
    expect(await run(lyceum(() => json(idle)).c)).toMatchObject({ samples: [{ value: 0 }] });
  });

  test("an UNREACHABLE service, and a 503 (Lyceum auth off), are unavailable, never 0", async () => {
    for (const respond of [
      () => new TypeError("fetch failed"),
      () => json('{"error":"auth disabled"}', 503),
      () => json("{}", 401),
      () => json("{}", 403),
    ]) {
      const r = await run(lyceum(respond).c);
      expect(r).toHaveProperty("unavailable");
      expect(r).not.toHaveProperty("samples");
    }
  });

  test("a missing last_seen_at, a bad timestamp, a non-array and a far-future time are unreadable, never idle", () => {
    expect(countActive([{ lastSeen: "2026-11-10T11:59:00Z" }], NOW)).toBeNull();
    expect(countActive([{ last_seen_at: "yesterday" }], NOW)).toBeNull();
    expect(countActive([{ last_seen_at: 5 }], NOW)).toBeNull();
    expect(countActive({ members: [] }, NOW)).toBeNull();
    expect(countActive(["x"], NOW)).toBeNull();
    expect(countActive([{ last_seen_at: "2026-11-10T13:00:00Z" }], NOW)).toBeNull();
    // A few seconds of drift ahead is normal, and counts.
    expect(countActive([{ last_seen_at: "2026-11-10T12:00:30Z" }], NOW)).toBe(1);
  });

  test("an unset token is unavailable without a request", async () => {
    const { c, calls } = lyceum(() => json(lyceumMixed), false);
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
      run(argosy(() => json(argosyMixed)).c),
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
    diskDaily: new Map(),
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
