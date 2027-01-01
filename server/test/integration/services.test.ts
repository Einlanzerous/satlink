import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  DEPLOY_MARKER_BASIS,
  SERVICE_RANGES,
  TRAFFIC_COVERAGE,
  type ChartPoint,
  type ServiceResponse,
} from "@satlink/shared";
import postgres from "postgres";
import { createApp } from "../../src/app";
import type { CollectorStatus } from "../../src/collector/status";
import { createDatabase } from "../../src/db";
import { runMigrations } from "../../src/lib/migrate";
import { createServices, SERVICE_CACHE_TTL_MS } from "../../src/services/index";
import { insertSamples, type SampleInput } from "../../src/store/samples";
import { clock, HOUR_MS } from "../../src/store/types";
import {
  collectorStatus,
  noCollectors,
  noOverview,
  noPractices,
  noEvals,
  noBox,
  noDelivery,
  noAlerts,
} from "../support";
import { passingAccess } from "../access-fixture";

const url = process.env.DATABASE_URL_TEST!;
const sql = postgres(url, { max: 1 });
const database = createDatabase(url, { pingTimeoutMs: 2000 });
const { db } = database;

beforeAll(() => runMigrations(url));
beforeEach(async () => {
  await sql`truncate samples, hourly_rollups, collector_runs restart identity`;
});
const realNow = clock.now;
const NOW = new Date("2026-06-01T12:30:00Z");
beforeEach(() => {
  clock.now = () => NOW;
});
afterEach(() => {
  clock.now = realNow;
});
afterAll(async () => {
  await sql.end();
  await database.shutdown();
});

const ago = (ms: number) => new Date(NOW.getTime() - ms);
const MIN = 60_000;
const { access: ACCESS, headers: ASSERTION } = await passingAccess();
const TARGETS = [
  "alpha",
  "alpha-dev",
  "beta",
  "gamma",
  "delta",
  "zeta",
  "zeta-dev",
  "eta",
  "eta-dev",
  "iota",
  "kappa",
  "lambda",
  "mu",
  "nu",
  "theta",
];
const PROBE_INTERVAL = 10 * MIN;
const FRESH = ago(30_000);
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const DAY = 86_400_000;
const secs = (d: Date) => Math.floor(d.getTime() / 1000);

const s = (
  subject: string,
  metric: string,
  ts: Date,
  value: number,
  labels?: Record<string, unknown>,
): SampleInput => ({ subject, metric, ts, value, ...(labels ? { labels } : {}) });

// probe_state codes, shared/PROBE_STATE_CODES: unprobed 1, unreachable 2, unhealthy 3, healthy 4.
const UNPROBED = 1;
const UNREACHABLE = 2;
const UNHEALTHY = 3;
const HEALTHY = 4;

/** `count` probe samples, one per `stepMs`, the newest FRESH; `code` picks each sample's state by its index (0 is the newest). */
const probeRun = (
  target: string,
  count: number,
  stepMs: number,
  code: (k: number) => number,
  labels?: Record<string, unknown>,
): SampleInput[] =>
  Array.from({ length: count }, (_, k) =>
    s(
      target,
      "probe_state",
      new Date(FRESH.getTime() - k * stepMs),
      code(k),
      k === 0 ? labels : undefined,
    ),
  );

const inRange = (k: number, from: number, to: number) => k >= from && k <= to;

async function seed(): Promise<void> {
  const batch: SampleInput[] = [
    // alpha: 8 days at one sample per 10 minutes. In the newest day (k 0..143) 5 unreachable, 3
    // unhealthy and 10 unprobed samples; the remaining 6 days are healthy.
    ...probeRun(
      "alpha",
      8 * 144,
      PROBE_INTERVAL,
      (k) =>
        inRange(k, 5, 9)
          ? UNREACHABLE
          : inRange(k, 20, 22)
            ? UNHEALTHY
            : inRange(k, 40, 49)
              ? UNPROBED
              : HEALTHY,
      { version: "v1.2", sha: SHA_A },
    ),
    // alpha-dev: only 3 days of history, all healthy
    ...probeRun("alpha-dev", 3 * 144, PROBE_INTERVAL, () => HEALTHY, { version: "1.3" }),
    probeRun("beta", 1, PROBE_INTERVAL, () => UNHEALTHY, { cause: "http-503" })[0]!,
    // gamma has no health endpoint: unprobed for 8 days
    ...probeRun("gamma", 8 * 144, PROBE_INTERVAL, () => UNPROBED),
    // delta: probed hourly for 2 days, so a day holds 24 of the 144 samples it should
    ...probeRun("delta", 48, HOUR_MS, () => HEALTHY, { version: "2.0" }),
    // zeta is comparable only on paper: its dev face has no health endpoint
    ...probeRun("zeta", 3, PROBE_INTERVAL, () => HEALTHY, { version: "3.0" }),
    ...probeRun("zeta-dev", 3, PROBE_INTERVAL, () => UNPROBED),
    // eta's dev face has never been probed at all
    ...probeRun("eta", 3, PROBE_INTERVAL, () => HEALTHY, { version: "4.0" }),

    // iota: 8 days of history but only 3 minutes inside the 7 d window (and one 8 d old)
    ...probeRun("iota", 3, PROBE_INTERVAL, () => HEALTHY),
    s("iota", "probe_state", ago(8 * DAY), HEALTHY),
    // kappa: 8 days unprobed hourly, then 3 healthy minutes
    ...probeRun("kappa", 3, PROBE_INTERVAL, () => HEALTHY),
    ...Array.from({ length: 8 * 24 }, (_, k) =>
      s("kappa", "probe_state", ago(HOUR_MS + k * HOUR_MS), UNPROBED),
    ),
    // lambda holds exactly half of the 144 samples a day should (72), mu one fewer; both have 3 d of history
    ...probeRun("lambda", 72, PROBE_INTERVAL, () => HEALTHY),
    s("lambda", "probe_state", ago(3 * DAY), HEALTHY),
    ...probeRun("mu", 71, PROBE_INTERVAL, () => HEALTHY),
    s("mu", "probe_state", ago(3 * DAY), HEALTHY),
    // theta: a day of healthy samples and one unreachable sample dated half an hour AHEAD of now
    // (a skewed collector clock the store tolerates up to an hour): it is in no window
    ...probeRun("theta", 3 * 144, PROBE_INTERVAL, () => HEALTHY),
    s("theta", "probe_state", new Date(NOW.getTime() + 30 * MIN), UNREACHABLE),

    // docker: alpha has measured zero restarts, its dev face three
    s("alpha", "container_restart_count", FRESH, 0, { container_id: "c1", image_revision: SHA_A }),
    s("alpha", "container_started_at_s", FRESH, secs(FRESH) - 90_000, {
      container_id: "c1",
      image_revision: SHA_A,
    }),
    s("alpha-dev", "container_restart_count", FRESH, 3, {
      container_id: "c2",
      image_revision: SHA_B,
    }),
    s("alpha-dev", "container_started_at_s", FRESH, secs(FRESH) - 600, {
      container_id: "c2",
      image_revision: SHA_B,
    }),

    // traefik, by UTC hour. H is the current hour (12:30 is in it), so 11:xx is H-1.
    // H-1: two minutes of alpha@docker (10 and 20 requests, worst p95 250) and one of alpha@file (4)
    s("alpha@docker", "requests", new Date("2026-06-01T11:10:00Z"), 10),
    s("alpha@docker", "requests", new Date("2026-06-01T11:20:00Z"), 20),
    s("alpha@docker", "latency_p95_ms", new Date("2026-06-01T11:10:00Z"), 100),
    s("alpha@docker", "latency_p95_ms", new Date("2026-06-01T11:20:00Z"), 250),
    s("alpha@file", "requests", new Date("2026-06-01T11:10:00Z"), 4),
    // H-2: idle. Zero requests is measured, and there is no latency to claim
    s("alpha@docker", "requests", new Date("2026-06-01T10:10:00Z"), 0),
    s("alpha@docker", "requests", new Date("2026-06-01T10:20:00Z"), 0),
    // H: the current partial hour
    ...[20, 25, 29].map((m) =>
      s("alpha@docker", "requests", new Date(`2026-06-01T12:${m}:00Z`), 30),
    ),
    s("alpha@docker", "latency_p95_ms", new Date("2026-06-01T12:29:00Z"), 60),
    // an observed minute at 07:05, where the upgrades below happened
    s("alpha@docker", "requests", new Date("2026-06-01T07:05:00Z"), 7),
    // 5xx: one in H-1, none in the current hour (written for every minute with a request)
    s("alpha@docker", "errors_5xx", new Date("2026-06-01T11:10:00Z"), 0),
    s("alpha@docker", "errors_5xx", new Date("2026-06-01T11:20:00Z"), 1),
    ...[20, 25, 29].map((m) =>
      s("alpha@docker", "errors_5xx", new Date(`2026-06-01T12:${m}:00Z`), 0),
    ),
    // WebSocket upgrades, in neither p95 nor the rate
    s("alpha@docker", "ws_upgrades", new Date("2026-06-01T07:05:00Z"), 40),
    s("alpha@docker", "ws_upgrades", new Date("2026-06-01T11:15:00Z"), 2),
    // beta's router is something else entirely
    s("beta@file", "requests", ago(2 * MIN), 5),

    // ledger: one run, one timestamp, a minute ago
    ...(() => {
      const t = ago(MIN);
      const state = (svc: string, env: string, code: number, version?: string, sha?: string) =>
        s(`${svc}:${env}`, "delivery_state", t, code, {
          service: svc,
          env,
          ...(version ? { version } : {}),
          ...(sha ? { sha } : {}),
        });
      return [
        state("alpha", "prod", 1, "v1.2", SHA_A),
        state("alpha", "dev", 3, "1.3"), // in_flight
        state("beta", "prod", 1, "0.9"),
        s("alpha", "delivery_releases_ahead", t, 2, { service: "alpha" }),
        s("alpha", "delivery_ahead_since_ts", t, secs(t) - 6 * 86_400),
        s("ledger", "delivery_services", t, 2),
        // The reported deploy time of alpha: a claim the ledger writes once per run. 30 h ago is
        // outside the window, 20.5 h and 2 h ago are markers, and 2 h is the newest.
        s("alpha", "delivery_last_reported_deploy_ts", ago(23 * HOUR_MS), secs(ago(30 * HOUR_MS))),
        s(
          "alpha",
          "delivery_last_reported_deploy_ts",
          ago(20 * HOUR_MS),
          secs(ago(20.5 * HOUR_MS)),
        ),
        s("alpha", "delivery_last_reported_deploy_ts", ago(5 * MIN), secs(ago(2 * HOUR_MS))),
        s("alpha", "delivery_last_reported_deploy_ts", t, secs(ago(2 * HOUR_MS))),
        // beta is in the matrix but nothing was ever reported for it
      ];
    })(),
  ];
  await insertSamples(db, batch);
  // nu has 31 days of history, which the store's 29-day write horizon would refuse to insert, as
  // a collector running for a month would have accumulated it: 144 unreachable samples in the middle
  await sql`
    INSERT INTO samples (subject, metric, ts, value)
    SELECT 'nu', 'probe_state', ${FRESH.toISOString()}::timestamptz - k * interval '10 minutes',
           CASE WHEN k BETWEEN 100 AND 243 THEN 2 ELSE 4 END
    FROM generate_series(0, 31 * 144 - 1) AS k
  `;
}

const allOk: CollectorStatus[] = [
  collectorStatus("probe", { intervalMs: PROBE_INTERVAL }),
  collectorStatus("docker"),
  collectorStatus("ledger", { intervalMs: 300_000 }),
  collectorStatus("traefik-rollup"),
];
const withStatus = (name: string, status: CollectorStatus) =>
  allOk.map((c) => (c.name === name ? status : c));

function sourceFor(statuses: CollectorStatus[], targets: readonly string[] = TARGETS) {
  let lists = 0;
  const collectors = {
    ...noCollectors,
    list: async () => {
      lists += 1;
      return statuses;
    },
  };
  return { lists: () => lists, services: createServices({ db, collectors, targets }) };
}
function appFor(statuses: CollectorStatus[]) {
  const { services, lists } = sourceFor(statuses);
  const app = createApp({
    identity: { version: "dev", sha: null },
    probeDatabase: async () => true,
    collectors: { ...noCollectors, list: async () => statuses },
    overview: noOverview,
    practices: noPractices,
    evals: noEvals,
    box: noBox,
    delivery: noDelivery,
    alerts: noAlerts,
    services,
    access: ACCESS,
  });
  return { app, lists };
}
const auth = { headers: ASSERTION };
const get = async (statuses: CollectorStatus[], name: string, query = "") => {
  const res = await appFor(statuses).app.request(`/api/services/${name}${query}`, auth);
  expect(res.status).toBe(200);
  return (await res.json()) as ServiceResponse;
};
/** The payload of a reading that must be a value; anything else fails the test with its kind. */
function value<T>(r: { kind: string }): T {
  if (r.kind !== "value") throw new Error(`expected a value, got ${r.kind}`);
  return (r as unknown as { value: T }).value;
}

/** Paths of every numeric 0 in a response. A zero is a claim, so each one must be a measurement. */
function zeroPaths(v: unknown, path = ""): string[] {
  if (v === 0) return [path];
  if (Array.isArray(v)) return v.flatMap((x, i) => zeroPaths(x, `${path}[${i}]`));
  if (v && typeof v === "object") {
    return Object.entries(v).flatMap(([k, x]) => zeroPaths(x, path ? `${path}.${k}` : k));
  }
  return [];
}

describe("availability from the probe's state history", () => {
  test("a partly unprobed week: unprobed is neither up nor down, only missing coverage", async () => {
    await seed();
    const a = (await get(allOk, "alpha", "?env=both")).prod!.availability;
    // newest 24 h: 144 samples = 5 unreachable + 3 unhealthy + 10 unprobed + 126 healthy
    expect(a.h24).toMatchObject({ kind: "value", source: "probe", stale: false });
    const h24 = value<{ percent: number; coverage: number }>(a.h24);
    expect(h24).toMatchObject({ result: "percent", probedSamples: 134, expectedSamples: 144 });
    expect(h24.percent).toBeCloseTo((126 / 134) * 100, 9);
    expect(h24.coverage).toBeCloseTo(134 / 144, 9);
    // 7 d: the same 18 + 10 bad and unprobed samples in 1008, the rest healthy
    const d7 = value<{ percent: number; coverage: number }>(a.d7);
    expect(d7).toMatchObject({ result: "percent", probedSamples: 998, expectedSamples: 1008 });
    expect(d7.percent).toBeCloseTo((990 / 998) * 100, 9);
    expect(d7.coverage).toBeCloseTo(998 / 1008, 9);
  });

  test("less history than the window is a value that says so, never a number", async () => {
    await seed();
    const r = await get(allOk, "alpha", "?env=both");
    // alpha-dev has 3 days: a full day, but not a week
    expect(value(r.dev!.availability.h24)).toMatchObject({
      result: "percent",
      percent: 100,
      coverage: 1,
    });
    const short = value<{ result: string; daysAvailable: number; windowDays: number }>(
      r.dev!.availability.d7,
    );
    expect(short).toMatchObject({ result: "insufficient_history", windowDays: 7 });
    expect(short.daysAvailable).toBeCloseTo((431 * 600 + 30) / 86_400, 9);
    expect(JSON.stringify(r.dev!.availability.d7)).not.toContain("percent");
  });

  test("a sparsely probed day has no percentage, only what was seen", async () => {
    await seed();
    const delta = (await get(allOk, "delta")).prod!.availability;
    const h24 = value<{ result: string; coverage: number }>(delta.h24);
    expect(h24).toMatchObject({
      result: "insufficient_coverage",
      probedSamples: 24,
      expectedSamples: 144,
    });
    expect(h24.coverage).toBeCloseTo(24 / 144, 9);
    expect(JSON.stringify(delta.h24)).not.toContain("percent");
    const d7 = value<{ result: string; daysAvailable: number }>(delta.d7);
    expect(d7.result).toBe("insufficient_history");
    expect(d7.daysAvailable).toBeCloseTo((47 * 3600 + 30) / 86_400, 9);
  });

  test("three healthy minutes in a week are not 100%: below half coverage there is no percentage", async () => {
    await seed();
    const iota = (await get(allOk, "iota")).prod!.availability;
    for (const w of [iota.h24, iota.d7]) {
      expect(value(w)).toMatchObject({ result: "insufficient_coverage", probedSamples: 3 });
      expect(JSON.stringify(w)).not.toContain("percent");
    }
    expect(value<{ coverage: number }>(iota.d7).coverage).toBeCloseTo(3 / 1008, 9);
    // 8 days of history, so d7 is long enough; 30 d is not
    expect(value(iota.d30)).toMatchObject({ result: "insufficient_history", windowDays: 30 });
    // seven days unprobed and three healthy minutes: still only 3 probed samples
    const kappa = (await get(allOk, "kappa")).prod!.availability;
    expect(value(kappa.d7)).toMatchObject({ result: "insufficient_coverage", probedSamples: 3 });
  });

  test("the threshold: exactly half is a percentage, one sample fewer is not", async () => {
    await seed();
    const at = value<{ result: string; coverage: number; probedSamples: number }>(
      (await get(allOk, "lambda")).prod!.availability.h24,
    );
    expect(at).toMatchObject({ result: "percent", coverage: 0.5, probedSamples: 72 });
    const under = value((await get(allOk, "mu")).prod!.availability.h24);
    expect(under).toMatchObject({ result: "insufficient_coverage", probedSamples: 71 });
  });

  test("30 days: the same rule from raw samples (31 days kept here, 144 of them unreachable)", async () => {
    await seed();
    const d30 = value<{ result: string; percent: number; coverage: number; probedSamples: number }>(
      (await get(allOk, "nu")).prod!.availability.d30,
    );
    expect(d30).toMatchObject({
      result: "percent",
      probedSamples: 4320,
      expectedSamples: 4320,
      coverage: 1,
    });
    expect(d30.percent).toBeCloseTo((4176 / 4320) * 100, 9);
  });

  test("a sample dated in the future is in no window and is not the newest", async () => {
    await seed();
    const h24 = (await get(allOk, "theta")).prod!.availability.h24;
    expect(h24).toMatchObject({ kind: "value", asOf: FRESH.toISOString() });
    expect(value(h24)).toMatchObject({ result: "percent", percent: 100, probedSamples: 144 });
  });

  test("a service that is only ever unprobed is unprobed, never 100% and never healthy", async () => {
    await seed();
    const g = (await get(allOk, "gamma")).prod!;
    expect(g.status.kind).toBe("unprobed");
    expect(g.availability.h24.kind).toBe("unprobed");
    expect(g.availability.d7.kind).toBe("unprobed");
  });

  test("a service with no probe sample at all has no availability", async () => {
    await seed();
    const e = (await get(allOk, "eta", "?env=dev")).dev!;
    expect(e.availability.h24).toMatchObject({ kind: "unavailable", reason: "no_samples" });
  });
});

describe("traffic: the 24 h series, gaps and WebSocket upgrades", () => {
  test("worst-minute p95 and rate per hour bucket; gap hours are unavailable, never 0", async () => {
    await seed();
    const t = (await get(allOk, "alpha", "?range=3d")).prod!.traffic;
    expect(t.coverage).toBe(TRAFFIC_COVERAGE);
    const points = value<ChartPoint[]>(t.chart);
    expect(points).toHaveLength(72);
    // 12:30 now: the settle line is 12:25, so the current hour has 26 settled minutes
    expect(points[71]!.at).toBe("2026-06-01T12:00:00.000Z");
    // H-1: worst of 100 and 250; the docker router's 30 requests over its 2 minutes plus the file
    // router's 4, over the 2 observed minutes (the rate is summed requests over observed minutes)
    expect(points[70]).toMatchObject({
      p95: { kind: "value", ms: 250, minutes: 2 },
      requestRate: { kind: "value", perMinute: 17, minutes: 2, of: 60 },
    });
    // H-2: idle. Zero requests is a measurement; a p95 of nothing is a gap
    expect(points[69]).toMatchObject({
      p95: { kind: "unavailable", reason: "no_samples" },
      requestRate: { kind: "value", perMinute: 0, minutes: 2, of: 60 },
    });
    // H: the current partial hour, settled minutes only: 12:20 and 12:25 (12:29 is newer than the
    // settle line, so the p95 written there is in no bucket)
    expect(points[71]).toMatchObject({
      p95: { kind: "unavailable", reason: "no_samples" },
      requestRate: { kind: "value", perMinute: 30, minutes: 2, of: 26 },
    });
    // a quiet hour with no sample is a gap in both, not a zero
    expect(points[0]).toMatchObject({
      p95: { kind: "unavailable", reason: "no_samples" },
      requestRate: { kind: "unavailable", reason: "no_samples" },
    });
    // the router of another service is not alpha's
    expect(JSON.stringify(points)).not.toContain('"perMinute":5,');
  });

  test("the current reading is the Overview's, and WebSocket upgrades are counted apart", async () => {
    await seed();
    const t = (await get(allOk, "alpha")).prod!.traffic;
    expect(t.p95).toMatchObject({ kind: "value", source: "traefik-rollup", value: { ms: 60 } });
    expect(t.requestRate).toMatchObject({
      kind: "value",
      value: { perMinute: 30, windowMinutes: 3 },
    });
    // the count is over the 8 minutes observed (7 h ago, 2 in H-2, 2 in H-1, 3 now) of the 1410
    // minutes from 13:00 yesterday to 12:30: a lower bound that says so
    expect(value(t.wsUpgrades)).toEqual({
      count: 42,
      windowHours: 24,
      coveredMinutes: 8,
      windowMinutes: 1410,
    });
    // the 40 and 2 upgrades are in neither the p95 nor the rate
    expect(JSON.stringify(value<ChartPoint[]>(t.chart))).not.toContain('"ms":40');
  });

  test("5xx per hour and over the window; no traffic is not a 0% rate", async () => {
    await seed();
    const t = (await get(allOk, "alpha")).prod!.traffic;
    const points = value<ChartPoint[]>(
      (await get(allOk, "alpha", "?range=3d")).prod!.traffic.chart,
    );
    expect(points[70]!.errors5xx).toEqual({ kind: "value", count: 1 });
    // an idle hour wrote no errors_5xx: a gap, not a 0
    expect(points[69]!.errors5xx).toEqual({ kind: "unavailable", reason: "no_samples" });
    // the current hour had requests and 5xx rows of 0: a measured 0
    expect(points[71]!.errors5xx).toEqual({ kind: "value", count: 0 });
    // 1 error in 10+20+4+0+0+90+7 = 131 requests
    const rate = value<{ percent: number; errors: number; requests: number }>(t.errorRate);
    expect(rate).toMatchObject({ errors: 1, requests: 131, windowHours: 24 });
    expect(rate.percent).toBeCloseTo(100 / 131, 9);
    // beta has requests but no errors_5xx samples: not observed, not 0%
    expect((await get(allOk, "beta")).prod!.traffic.errorRate).toMatchObject({
      kind: "unavailable",
      reason: "no_samples",
    });
  });

  test("a service with no router has no traffic in the source, not a zero", async () => {
    await seed();
    const t = (await get(allOk, "delta")).prod!.traffic;
    for (const r of [t.p95, t.requestRate, t.chart, t.errorRate, t.wsUpgrades]) {
      expect(r).toMatchObject({ kind: "unavailable", reason: "not_in_source" });
    }
  });
});

describe("restarts and uptime from Docker", () => {
  test("restarts say since recreate; zero is a measurement; uptime is to the sample", async () => {
    await seed();
    const r = await get(allOk, "alpha", "?env=both");
    expect(r.prod!.restarts).toMatchObject({
      kind: "value",
      source: "docker",
      value: { count: 0, scope: "since_recreate" },
    });
    expect(value(r.prod!.uptime)).toEqual({
      seconds: 90_000,
      startedAt: new Date((secs(FRESH) - 90_000) * 1000).toISOString(),
    });
    expect(value(r.dev!.restarts)).toEqual({ count: 3, scope: "since_recreate" });
  });

  test("a service with no container is not in the source", async () => {
    await seed();
    const b = (await get(allOk, "beta")).prod!;
    expect(b.restarts).toMatchObject({ kind: "unavailable", reason: "not_in_source" });
    expect(b.uptime).toMatchObject({ kind: "unavailable", reason: "not_in_source" });
  });
});

describe("the ledger: deploy markers, the comparison and the delivery panel", () => {
  test("markers are reported claims inside the 24 h; the newest is the last reported deploy", async () => {
    await seed();
    const r = await get(allOk, "alpha");
    expect(r.deploys).toMatchObject({ kind: "value", source: "ledger", stale: false });
    expect(value(r.deploys)).toEqual({
      markers: [
        { reportedAt: ago(20.5 * HOUR_MS).toISOString(), basis: DEPLOY_MARKER_BASIS },
        { reportedAt: ago(2 * HOUR_MS).toISOString(), basis: DEPLOY_MARKER_BASIS },
      ],
      windowHours: 24,
    });
    const cmp = value<{ lastReportedDeploy: unknown }>(r.comparison);
    expect(value(cmp.lastReportedDeploy as never)).toEqual({
      reportedAt: ago(2 * HOUR_MS).toISOString(),
      scope: "service",
      basis: DEPLOY_MARKER_BASIS,
    });
  });

  test("a service in the matrix with nothing reported has no markers to show", async () => {
    await seed();
    const r = await get(allOk, "beta");
    expect(r.deploys).toMatchObject({ kind: "unavailable", reason: "no_samples" });
    // a service the ledger does not know
    expect((await get(allOk, "delta")).deploys).toMatchObject({ reason: "not_in_source" });
  });

  test("markers exist only while the ledger collector is available", async () => {
    await seed();
    const failing = await get(
      withStatus("ledger", collectorStatus("ledger", { run: "unavailable" })),
      "alpha",
    );
    expect(failing.deploys).toMatchObject({ kind: "unavailable", reason: "collector_unavailable" });
    expect(failing.delivery).toMatchObject({
      kind: "unavailable",
      reason: "collector_unavailable",
    });
    const cmp = value<{ lastReportedDeploy: { kind: string } }>(failing.comparison);
    expect(cmp.lastReportedDeploy.kind).toBe("unavailable");
    const missing = await get(
      allOk.filter((c) => c.name !== "ledger"),
      "alpha",
    );
    expect(missing.deploys).toMatchObject({ kind: "not_wired", ticket: "SATL-22" });
  });

  test("prod beside dev: version, revision, health, last reported deploy", async () => {
    await seed();
    const cmp = value<Record<string, unknown>>((await get(allOk, "alpha")).comparison);
    expect(cmp.health).toEqual({ prod: "healthy", dev: "healthy" });
    // reported as is: the prod `v` prefix stays, dev sent no sha
    expect(cmp.version).toEqual({ prod: "v1.2", dev: "1.3" });
    expect(cmp.sha).toEqual({ prod: SHA_A, dev: null });
    expect(value(cmp.imageRevision as never)).toEqual({ prod: SHA_A, dev: SHA_B });
  });

  test("not comparable unless both sides are observed", async () => {
    await seed();
    // no dev face at all, a dev face with no health endpoint, a dev face never probed
    for (const name of ["beta", "zeta", "eta"]) {
      expect((await get(allOk, name)).comparison).toMatchObject({
        kind: "unavailable",
        source: "probe",
        reason: "not_comparable",
      });
    }
  });

  test("the comparison does not depend on env: it is there for a prod-only request", async () => {
    await seed();
    const r = await get(allOk, "alpha", "?env=prod");
    expect(r.dev).toBeUndefined();
    expect(r.comparison.kind).toBe("value");
  });

  test("the delivery panel: the ledger's states and Switchyard's drift", async () => {
    await seed();
    const d = value<{ environments: unknown[]; drift: unknown }>(
      (await get(allOk, "alpha")).delivery,
    );
    expect(d.environments).toEqual([
      { env: "dev", state: "in_flight", version: "1.3", sha: null },
      { env: "prod", state: "observed", version: "v1.2", sha: SHA_A },
    ]);
    expect(d.drift).toMatchObject({
      kind: "value",
      value: {
        releasesAhead: 2,
        devVersion: "1.3",
        aheadSince: new Date((secs(ago(MIN)) - 6 * 86_400) * 1000).toISOString(),
      },
    });
    // beta is in the matrix but dev and prod are not both observed
    const beta = value<{ drift: unknown }>((await get(allOk, "beta")).delivery);
    expect(beta.drift).toMatchObject({ kind: "unavailable", reason: "not_comparable" });
  });
});

describe("collector state is shown as it is", () => {
  test("a stale collector's values are shown with stale: true", async () => {
    await seed();
    const statuses = allOk.map((c) => ({ ...c, stale: c.name !== "ledger" }));
    const r = await get(statuses, "alpha");
    const p = r.prod!;
    expect(p.status).toMatchObject({ kind: "value", stale: true });
    expect(p.restarts).toMatchObject({ kind: "value", stale: true, value: { count: 0 } });
    expect(p.traffic.p95).toMatchObject({ kind: "value", stale: true });
    expect(p.traffic.chart).toMatchObject({ kind: "value", stale: true });
    expect(p.availability.h24).toMatchObject({ kind: "value", stale: true });
    expect(r.deploys).toMatchObject({ kind: "value", stale: false });
  });

  test("a failing collector reports a class and lastGoodAt, and its values are not shown as current", async () => {
    await seed();
    const statuses = allOk.map((c) =>
      c.name === "docker"
        ? collectorStatus("docker", {
            run: "unavailable",
            reason: "private-detail from the docker source",
          })
        : c.name === "traefik-rollup"
          ? collectorStatus("traefik-rollup", { run: "error" })
          : c.name === "probe"
            ? collectorStatus("probe", { run: "error", intervalMs: PROBE_INTERVAL })
            : c,
    );
    const r = await get(statuses, "alpha");
    const p = r.prod!;
    expect(p.restarts).toMatchObject({
      kind: "unavailable",
      reason: "collector_unavailable",
      lastGoodAt: FRESH.toISOString(),
    });
    expect(p.uptime).toMatchObject({ kind: "unavailable", reason: "collector_unavailable" });
    expect(p.status).toMatchObject({ kind: "unavailable", reason: "collector_error" });
    expect(p.traffic.p95).toMatchObject({ kind: "unavailable", reason: "collector_error" });
    expect(r.comparison).toMatchObject({ kind: "unavailable", reason: "collector_error" });
    // history is not gated by the latest run, but it is marked stale
    expect(p.availability.h24).toMatchObject({ kind: "value", stale: true });
    expect(p.traffic.chart).toMatchObject({ kind: "value", stale: true });
    expect(JSON.stringify(r)).not.toContain("private-detail");
  });

  test("with every collector failing or missing there is no zero anywhere", async () => {
    await seed();
    const failing = [
      collectorStatus("probe", { run: "unavailable", intervalMs: PROBE_INTERVAL }),
      collectorStatus("docker", { run: "error" }),
      collectorStatus("ledger", { run: "unavailable" }),
    ];
    for (const name of ["alpha", "beta", "gamma", "delta"]) {
      const r = await get(failing, name, "?env=both");
      // only the history, shown stale, can carry a number, and none of it is a zero
      expect({ name, zeros: zeroPaths(r) }).toEqual({ name, zeros: [] });
    }
  });
});

describe("no bare 0: a walker over the whole response", () => {
  test("every zero is a measurement, and the test names each one", async () => {
    await seed();
    // alpha's restarts (Docker said 0) and the idle hour's request rate (Traefik wrote 0)
    expect(zeroPaths(await get(allOk, "alpha", "?env=both")).sort()).toEqual([
      "prod.restarts.value.count",
      // the 15-minute buckets over alpha's idle hour: requests Traefik wrote as 0, and a minute
      // with requests whose 5xx row says 0
      "prod.traffic.chart.value[85].requestRate.perMinute",
      "prod.traffic.chart.value[86].requestRate.perMinute",
      "prod.traffic.chart.value[89].errors5xx.count",
      "prod.traffic.chart.value[94].errors5xx.count",
    ]);
    // beta's router is observed and wrote no WebSocket upgrade, which the collector only writes when
    // there was one: a measured 0.
    expect(zeroPaths(await get(allOk, "beta", "?env=both"))).toEqual([
      "prod.traffic.wsUpgrades.value.count",
    ]);
    expect(zeroPaths(await get(allOk, "gamma"))).toEqual([]);
    expect(zeroPaths(await get(allOk, "eta", "?env=both"))).toEqual([]);
  });

  test("the people section has no source for this service, and the cut columns are absent", async () => {
    await seed();
    const r = await get(allOk, "alpha", "?env=both");
    expect(r.people).toMatchObject({ kind: "unavailable", reason: "not_in_source" });
    const text = JSON.stringify(r);
    for (const cut of ["route", "via", "migration", "bindery", "aud"]) {
      expect(text.toLowerCase()).not.toContain(`"${cut}"`);
    }
  });
});

describe("the route", () => {
  test("blocks follow env: prod by default, dev or both on request, and only for a face that exists", async () => {
    await seed();
    const prod = await get(allOk, "alpha");
    expect(prod).toMatchObject({ name: "alpha", env: "prod", prod: { target: "alpha" } });
    expect(prod.dev).toBeUndefined();
    const dev = await get(allOk, "alpha", "?env=dev");
    expect(dev.prod).toBeUndefined();
    expect(dev.dev).toMatchObject({ env: "dev", target: "alpha-dev" });
    const both = await get(allOk, "alpha", "?env=both");
    expect(Object.keys(both).filter((k) => k === "prod" || k === "dev")).toEqual(["prod", "dev"]);
    // beta has no dev face: asked for dev, there is no block (and not an invented one)
    const noDev = await get(allOk, "beta", "?env=dev");
    expect(noDev.dev).toBeUndefined();
    expect(noDev.prod).toBeUndefined();
  });

  test("identity is as reported: the v prefix stays", async () => {
    await seed();
    const id = value<{ version: string; sha: string }>((await get(allOk, "alpha")).prod!.identity);
    expect(id).toEqual({ version: "v1.2", sha: SHA_A });
  });

  test("an unknown name is a 404 with a fixed body that does not echo it, and never reaches the store", async () => {
    const { app, lists } = appFor(allOk);
    const probes = [
      "nope",
      "alpha-dev", // a dev face is not a service name
      ["..", "..", "etc", "hosts"].join("%2F"),
      "%27%3B%20DROP%20TABLE%20samples%3B--",
      "__proto__",
      "constructor",
      "ALPHA",
    ];
    for (const name of probes) {
      const res = await app.request(`/api/services/${name}`, auth);
      expect(res.status).toBe(404);
      const text = await res.text();
      expect(text).toBe('{"error":"not found"}');
    }
    // paths that name no service at all get the same fixed body, not the framework's text
    for (const path of [
      "/api/services/",
      "/api/services//",
      "/api/services/alpha/extra",
      "/api/services",
    ]) {
      const res = await app.request(path, auth);
      expect({ path, status: res.status, body: await res.text() }).toEqual({
        path,
        status: 404,
        body: '{"error":"not found"}',
      });
    }
    // a flood of distinct unknown names builds nothing and caches nothing
    for (let i = 0; i < 200; i++) await app.request(`/api/services/unknown-${i}`, auth);
    expect(lists()).toBe(0);
  });

  test("the route inherits the fail-closed gate: 403 without a valid assertion", async () => {
    await seed();
    const set = appFor(allOk).app;
    expect((await set.request("/api/services/alpha")).status).toBe(403);
    // an unknown name is not distinguishable from outside without the assertion
    expect((await set.request("/api/services/nope")).status).toBe(403);
    expect(
      (await set.request("/api/services/alpha", { headers: { authorization: "Bearer x" } })).status,
    ).toBe(403);
    expect((await set.request("/api/services/alpha", auth)).status).toBe(200);
  });

  test("env: junk, repeated and bracketed are 400, a single good one is not", async () => {
    await seed();
    const { app } = appFor(allOk);
    const call = (q: string) => app.request(`/api/services/alpha${q}`, auth);
    for (const bad of [
      "?env=staging",
      "?env=",
      "?env=prod&env=dev",
      "?env=prod&env=prod",
      "?env[]=prod",
      "?env[x]=dev",
      "?env=PROD",
    ]) {
      expect((await call(bad)).status).toBe(400);
    }
    expect((await call("?env=dev")).status).toBe(200);
    expect((await call("")).status).toBe(200);
  });

  test("a store failure is a 503 that says nothing of the cause", async () => {
    const app = createApp({
      identity: { version: "dev", sha: null },
      probeDatabase: async () => true,
      collectors: noCollectors,
      overview: noOverview,
      practices: noPractices,
      evals: noEvals,
      box: noBox,
      delivery: noDelivery,
      alerts: noAlerts,
      services: {
        known: () => true,
        cache: { size: () => 0, limit: 0 },
        get: async () => {
          throw new Error("connection to the database host was refused");
        },
      },
      access: ACCESS,
    });
    const res = await app.request("/api/services/alpha", auth);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "service unavailable" });
  });
});

describe("the cache", () => {
  test("20 concurrent requests cause one build; the TTL serves the same response, per (name, env)", async () => {
    await seed();
    const { services, lists } = sourceFor(allOk);
    const all = await Promise.all(
      Array.from({ length: 20 }, () => services.get("alpha", "prod", "24h")),
    );
    expect(lists()).toBe(1);
    expect(new Set(all.map((r) => r.generatedAt)).size).toBe(1);
    expect(await services.get("alpha", "prod", "24h")).toBe(all[0]!);
    expect(lists()).toBe(1);
    // another env and another service are other builds: nothing is answered across them
    expect((await services.get("alpha", "dev", "24h")).env).toBe("dev");
    expect((await services.get("beta", "prod", "24h")).name).toBe("beta");
    expect(lists()).toBe(3);
  });

  test("the TTL expires, with an honest generatedAt", async () => {
    await seed();
    const { services, lists } = sourceFor(allOk);
    const first = await services.get("alpha", "prod", "24h");
    clock.now = () => new Date(NOW.getTime() + SERVICE_CACHE_TTL_MS - 1);
    expect(await services.get("alpha", "prod", "24h")).toBe(first);
    clock.now = () => new Date(NOW.getTime() + SERVICE_CACHE_TTL_MS);
    const second = await services.get("alpha", "prod", "24h");
    expect(lists()).toBe(2);
    expect(second.generatedAt).toBe(new Date(NOW.getTime() + SERVICE_CACHE_TTL_MS).toISOString());
  });

  test("the cache is bounded by the registered services times envs, whatever is asked", async () => {
    await seed();
    const { services } = sourceFor(allOk);
    const names = TARGETS.filter((x) => !x.endsWith("-dev"));
    expect(services.cache.limit).toBe(names.length * 3 * 4);
    for (const name of names)
      for (const env of ["prod", "dev", "both"] as const)
        for (const range of SERVICE_RANGES) await services.get(name, env, range);
    // unknown names never get here (the route turns them away), and asking twice adds nothing
    for (const name of names) await services.get(name, "prod", "24h");
    expect(services.cache.size()).toBe(services.cache.limit);
  });

  test("only registered services are known, and the cache is sized to them", async () => {
    const { services } = sourceFor(allOk);
    expect(services.known("alpha")).toBe(true);
    expect(services.known("zeta")).toBe(true);
    expect(services.known("alpha-dev")).toBe(false);
    expect(services.known("")).toBe(false);
    expect(services.known("toString")).toBe(false);
  });
});

describe("router aliases (SATL-48)", () => {
  test("an aliased router's samples feed the service from the store, and a stray router does not", async () => {
    await insertSamples(db, [
      { subject: "alpha@docker", metric: "requests", ts: FRESH, value: 10 },
      { subject: "alpha-public@file", metric: "requests", ts: FRESH, value: 4 },
      { subject: "alpha-public@file", metric: "latency_p95_ms", ts: FRESH, value: 300 },
      { subject: "stray@file", metric: "requests", ts: FRESH, value: 99 },
      // a settled minute (the chart reads only minutes older than five), the same traffic
      { subject: "alpha@docker", metric: "requests", ts: ago(20 * MIN), value: 10 },
      { subject: "alpha-public@file", metric: "requests", ts: ago(20 * MIN), value: 4 },
      { subject: "alpha-public@file", metric: "latency_p95_ms", ts: ago(20 * MIN), value: 300 },
      { subject: "stray@file", metric: "requests", ts: ago(20 * MIN), value: 99 },
    ]);
    const collectors = { ...noCollectors, list: async () => allOk };
    const aliased = createServices({
      db,
      collectors,
      targets: TARGETS,
      routerAliases: new Map([["alpha-public", "alpha"]]),
    });
    const t = (await aliased.get("alpha", "prod", "3d")).prod!.traffic;
    expect(t.requestRate).toMatchObject({ kind: "value", value: { perMinute: 14 } });
    expect(t.p95).toMatchObject({ kind: "value", value: { ms: 300 } });
    const hourly = value<ChartPoint[]>(t.chart);
    expect(hourly.at(-1)!.requestRate).toMatchObject({ kind: "value", perMinute: 14, minutes: 1 });

    // the same data with no table: only the exact-name router counts
    const plain = createServices({ db, collectors, targets: TARGETS, routerAliases: new Map() });
    const p = (await plain.get("alpha", "prod", "3d")).prod!.traffic;
    expect(p.requestRate).toMatchObject({ kind: "value", value: { perMinute: 10 } });
    expect(value<ChartPoint[]>(p.chart).at(-1)!.requestRate).toMatchObject({ perMinute: 10 });
    expect(p.p95).toMatchObject({ kind: "unavailable" });
  });
});

describe("the chart's range (SATL-66 row 1)", () => {
  /** One sample a minute for alpha's router and a stray one, from 4 days ago to now, through SQL (the store refuses old writes). */
  async function seedMinutes() {
    await sql`DELETE FROM samples WHERE subject LIKE '%@%'`;
    await sql`
      INSERT INTO samples (subject, metric, ts, value)
      SELECT r.subject, m.metric, ${NOW.toISOString()}::timestamptz - k * interval '1 minute', m.v
      FROM generate_series(0, 4 * 1440) AS k,
           (VALUES ('alpha@docker'), ('stray@docker')) AS r(subject),
           (VALUES ('requests', 10.0), ('errors_5xx', 1.0), ('latency_p95_ms', 40.0)) AS m(metric, v)
      WHERE r.subject = 'alpha@docker' OR k < 60
    `;
  }
  const chart = (r: ServiceResponse) => value<ChartPoint[]>(r.prod!.traffic.chart);

  test("the range defaults to 24 h, each preset is accepted, and every bad one is a fixed 400 that echoes nothing", async () => {
    const { app, lists } = appFor(allOk);
    const status = async (q: string) => {
      const res = await app.request(`/api/services/alpha${q}`, auth);
      return { status: res.status, body: await res.text() };
    };
    expect((await get(allOk, "alpha")).chartWindow.range).toBe("24h");
    for (const range of SERVICE_RANGES) {
      expect((await get(allOk, "alpha", `?range=${range}`)).chartWindow.range).toBe(range);
    }
    const bad = [
      ["?range=5d", "range must be 1h, 3h, 24h or 3d"],
      ["?range=", "range must be 1h, 3h, 24h or 3d"],
      ["?range=1H", "range must be 1h, 3h, 24h or 3d"],
      ["?range=custom", "range must be 1h, 3h, 24h or 3d"],
      ["?range=1h&range=3h", "range must be given once"],
      ["?range=1h&range=1h", "range must be given once"],
      ["?range[]=1h", "range must be given once"],
      ["?range[x]=1h", "range must be given once"],
    ] as const;
    for (const [q, error] of bad) {
      expect({ q, ...(await status(q)) }).toEqual({
        q,
        status: 400,
        body: JSON.stringify({ error }),
      });
    }
    // from and to are a later row's: refused whole, and the body does not carry them
    for (const q of [
      "?from=2026-06-01T00:00:00Z",
      "?to=x",
      "?range=3h&from=1&to=2",
      "?from[]=1",
      "?to[a]=1",
    ]) {
      const r = await status(q);
      expect({ q, status: r.status, body: r.body }).toEqual({
        q,
        status: 400,
        body: '{"error":"from and to are not accepted"}',
      });
    }
    // an unknown service is still the fixed 404, and no collector list or store read happened for it
    const before = lists();
    const res = await app.request("/api/services/nope?range=3h", auth);
    expect({ status: res.status, body: await res.text() }).toEqual({
      status: 404,
      body: '{"error":"not found"}',
    });
    expect(lists()).toBe(before);
  });

  test("each preset reads its own buckets from the store: whole value buckets, pending ones, the epoch grid, and only the service's router", async () => {
    await seed();
    await seedMinutes();
    // a sample newer than the settle line, in the filling minute, is in no bucket
    for (const range of SERVICE_RANGES) {
      const r = await get(allOk, "alpha", `?range=${range}`);
      const pts = chart(r);
      const { bucketSeconds: b } = r.chartWindow;
      expect(pts.length).toBe({ "1h": 60, "3h": 90, "24h": 96, "3d": 72 }[range]);
      for (const p of pts) {
        expect(Date.parse(p.at) % (b * 1000)).toBe(0);
        if (p.requestRate.kind === "value") {
          expect(p.requestRate.minutes).toBe(p.requestRate.of);
          // alpha's router only: the stray router has 10/min too and would double it
          expect(p.requestRate.perMinute).toBe(10);
        } else {
          expect(p.requestRate).toEqual({ kind: "unavailable", reason: "pending" });
        }
      }
      // the window: the first bucket's start, the last bucket's end
      expect(Date.parse(r.chartWindow.to) - Date.parse(r.chartWindow.from)).toBe(
        pts.length * b * 1000,
      );
      expect(pts[0]!.at).toBe(r.chartWindow.from);
    }
    // 12:30:00 now: minutes up to 12:25 are settled; the 1 h chart's last five points are pending
    const one = chart(await get(allOk, "alpha", "?range=1h"));
    expect(one.slice(-5).every((p) => p.requestRate.kind === "unavailable")).toBe(true);
    expect(one.at(-6)!.requestRate).toMatchObject({ kind: "value", of: 1, minutes: 1 });
  });

  test("the 24 h figures of a response are those of a response at another preset", async () => {
    await seed();
    await seedMinutes();
    const base = await get(allOk, "alpha", "?range=24h");
    for (const range of ["1h", "3h", "3d"] as const) {
      const r = await get(allOk, "alpha", `?range=${range}`);
      const t = r.prod!.traffic;
      for (const k of ["p95", "requestRate", "errorRate", "wsUpgrades"] as const) {
        expect(t[k]).toEqual(base.prod!.traffic[k]);
      }
      expect(r.prod!.availability).toEqual(base.prod!.availability);
      expect(r.deploys).toEqual(base.deploys);
      expect(r.comparison).toEqual(base.comparison);
      expect(r.delivery).toEqual(base.delivery);
      expect(r.people).toEqual(base.people);
    }
  });

  test("chartDeploys: a claim 2 d old is a marker on 3 d and not on 24 h, and the 24 h readings never see it", async () => {
    await seed();
    await sql`DELETE FROM samples WHERE metric = 'delivery_last_reported_deploy_ts'`;
    const t = ago(MIN);
    await insertSamples(db, [
      s("alpha", "delivery_last_reported_deploy_ts", ago(2 * DAY), secs(ago(2 * DAY))),
    ]);
    const day = await get(allOk, "alpha", "?range=24h");
    const three = await get(allOk, "alpha", "?range=3d");
    expect(value<{ markers: unknown[] }>(three.chartDeploys).markers).toHaveLength(1);
    // the 24 h read holds no claim row at all: the words main has, not an empty list
    expect(day.chartDeploys).toMatchObject({ kind: "unavailable", reason: "no_samples" });
    for (const r of [day, three]) {
      expect(r.deploys).toMatchObject({ kind: "unavailable", reason: "no_samples" });
      expect(r.comparison).toEqual(day.comparison);
    }
    // the ledger run also re-reported it a minute ago: now the 24 h readings see it too
    await insertSamples(db, [
      s("alpha", "delivery_last_reported_deploy_ts", t, secs(ago(2 * DAY))),
    ]);
    const again = await get(allOk, "alpha", "?range=3d");
    expect(value<{ markers: unknown[] }>(again.deploys).markers).toHaveLength(0);
    expect(value<{ markers: unknown[] }>(again.chartDeploys).markers).toHaveLength(1);
  });

  test("chartDeploys has every state deploys has, read from the store, and never a value with no list", async () => {
    await seed();
    const none = (r: ServiceResponse) => ({
      kind: r.chartDeploys.kind,
      reason: (r.chartDeploys as { reason?: string }).reason,
    });
    // the ledger collector not registered
    const missing = await get(
      allOk.filter((c) => c.name !== "ledger"),
      "alpha",
      "?range=3d",
    );
    expect(missing.chartDeploys).toMatchObject({ kind: "not_wired", ticket: "SATL-22" });
    // its latest run failed, unavailable, or absent: the gate's own reading, as `deploys`
    for (const run of ["error", "unavailable", "never"] as const) {
      const r = await get(
        withStatus("ledger", collectorStatus("ledger", { run })),
        "alpha",
        "?range=3d",
      );
      expect(r.chartDeploys.kind).toBe("unavailable");
      expect(none(r)).toEqual(none({ ...r, chartDeploys: r.deploys } as ServiceResponse));
    }
    // a service in the matrix with no claim row: no_samples; a service the ledger does not know: not_in_source
    expect(none(await get(allOk, "beta", "?range=3d"))).toEqual({
      kind: "unavailable",
      reason: "no_samples",
    });
    expect(none(await get(allOk, "delta", "?range=3d"))).toEqual({
      kind: "unavailable",
      reason: "not_in_source",
    });
    // claims the reporter sent with a time in the future, or older than the window: a value, no marker
    await sql`DELETE FROM samples WHERE metric = 'delivery_last_reported_deploy_ts'`;
    await insertSamples(db, [
      s("alpha", "delivery_last_reported_deploy_ts", ago(MIN), secs(ago(10 * DAY))),
      s(
        "alpha",
        "delivery_last_reported_deploy_ts",
        ago(2 * MIN),
        secs(new Date(NOW.getTime() + HOUR_MS)),
      ),
    ]);
    for (const range of SERVICE_RANGES) {
      const r = await get(allOk, "alpha", `?range=${range}`);
      expect(value<{ markers: unknown[] }>(r.chartDeploys).markers).toEqual([]);
    }
  });

  test("deploys, lastReportedDeploy and the comparison do not move with the preset, even for a claim last seen 2 d ago", async () => {
    await seed();
    await sql`DELETE FROM samples WHERE metric = 'delivery_last_reported_deploy_ts'`;
    await insertSamples(db, [
      s("alpha", "delivery_last_reported_deploy_ts", ago(2 * DAY), secs(ago(2 * DAY))),
    ]);
    const base = await get(allOk, "alpha", "?range=24h");
    for (const range of SERVICE_RANGES) {
      const r = await get(allOk, "alpha", `?range=${range}`);
      expect(r.deploys).toEqual(base.deploys);
      expect(r.comparison).toEqual(base.comparison);
    }
    expect(
      value<{ markers: unknown[] }>((await get(allOk, "alpha", "?range=3d")).chartDeploys).markers,
    ).toHaveLength(1);
  });

  test("a failed ledger is the chart's deploy words and leaves the chart alone", async () => {
    await seed();
    await seedMinutes();
    const r = await get(
      withStatus("ledger", collectorStatus("ledger", { run: "error" })),
      "alpha",
      "?range=3d",
    );
    expect(r.chartDeploys).toMatchObject({ kind: "unavailable", reason: "collector_error" });
    expect(r.prod!.traffic.chart.kind).toBe("value");
  });

  test("the cache holds at most services x envs x 4 entries, a failed build is never cached", async () => {
    await seed();
    let fail = true;
    const services = createServices({
      db,
      collectors: {
        ...noCollectors,
        list: async () => {
          if (fail) throw new Error("boom");
          return allOk;
        },
      },
      targets: TARGETS,
    });
    await expect(services.get("alpha", "prod", "3h")).rejects.toThrow();
    expect(services.cache.size()).toBe(0);
    fail = false;
    expect((await services.get("alpha", "prod", "3h")).chartWindow.range).toBe("3h");
    expect(services.cache.size()).toBe(1);
    // one entry per registered service, env and preset, whatever ranges are asked
    expect(services.cache.limit).toBe(TARGETS.filter((x) => !x.endsWith("-dev")).length * 3 * 4);
    // every range, every env, several services: the cache never holds more than its bound
    const names = ["alpha", "beta", "gamma", "delta"];
    for (const name of names)
      for (const env of ["prod", "dev", "both"] as const)
        for (const range of SERVICE_RANGES) await services.get(name, env, range);
    expect(services.cache.size()).toBeLessThanOrEqual(services.cache.limit);
    expect(services.cache.size()).toBe(names.length * 3 * SERVICE_RANGES.length);
    // asking again, in any order, grows nothing
    const before = services.cache.size();
    for (const range of [...SERVICE_RANGES].reverse()) await services.get("alpha", "prod", range);
    expect(services.cache.size()).toBe(before);
  });

  test("a build still respects the 8 s deadline", async () => {
    await seed();
    const services = createServices({
      db,
      collectors: { ...noCollectors, list: () => new Promise(() => {}) },
      targets: TARGETS,
    });
    const t0 = Date.now();
    await expect(services.get("alpha", "prod", "1h")).rejects.toThrow("read timed out");
    expect(Date.now() - t0).toBeGreaterThanOrEqual(7_900);
    expect(Date.now() - t0).toBeLessThan(9_500);
  }, 15_000);
});
