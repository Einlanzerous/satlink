// A SYNTHETIC `GET /api/services/{name}` for screenshots and the mock API: invented services and
// numbers, nothing copied from the real estate (Trestle is public and permanent). The four
// profiles cover what the board must draw: a healthy service with a gap hour and one reported
// deploy, a degraded one whose windows lack coverage, one with nothing readable, and an unprobed one.
import {
  SERVICE_CHART_SETTLE_MS,
  SERVICE_RANGE_SPECS,
  TRAFFIC_COVERAGE,
  type AvailabilityReading,
  type ChartDeploys,
  type ChartPoint,
  type ChartWindow,
  type OverviewEnv,
  type Reading,
  type ServiceRange,
  type ServiceEnvBlock,
  type ServiceResponse,
  type StatusReading,
  type TrafficPoint,
  type Unavailable,
} from "@satlink/shared";

import { syntheticActiveUsers, type PeopleScenario } from "./seed";

type Profile = "rich" | "degraded" | "empty" | "unprobed" | "spiky";

const SERVICES: Record<string, { profile: Profile; hasDev: boolean }> = {
  "svc-alpha": { profile: "rich", hasDev: true },
  "svc-bravo": { profile: "degraded", hasDev: true },
  "svc-charlie": { profile: "unprobed", hasDev: false },
  "svc-delta": { profile: "rich", hasDev: true },
  "svc-echo": { profile: "empty", hasDev: false },
  "svc-foxtrot": { profile: "rich", hasDev: false },
  "svc-golf": { profile: "spiky", hasDev: true },
  argosy: { profile: "rich", hasDev: false },
  lyceum: { profile: "rich", hasDev: false },
};

const HOUR = 3_600_000;
const SHA_PROD = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const SHA_DEV = "5be2d19c0ffee0123456789abcdef0123456789a";

const hourStart = (now: Date, back: number): string =>
  new Date(Math.floor(now.getTime() / HOUR) * HOUR - back * HOUR).toISOString();

const value = <T>(v: T, now: Date, source: string): Reading<T> => ({
  kind: "value",
  value: v,
  source,
  asOf: now.toISOString(),
  stale: false,
});

const gap = (source: string, reason: Unavailable["reason"] = "no_samples"): Unavailable => ({
  kind: "unavailable",
  source,
  reason,
  asOf: null,
  stale: false,
});

// A realistic day for the combined chart (SATL-64), invented: bursty traffic, five quiet hours that
// were measured (requests sampled, all zero, so no p95 and no 5xx row, as the collector writes
// them), one hour with no sample at all, a deploy 7.5 h ago and one 5xx spike after it.
const SPIKY_RATE = [
  14.2, 0, 0, 0, 0, 0, 3.4, 18.6, 42.1, 65.8, 38.2, 120.5, 48.7, 55.3, 61.9, 88.4, 52.6, 47.1, 70.3,
  96.7, 58.2, 41.5, 33.8, 24.6,
];
const SPIKY_5XX = [1, 0, 0, 0, 0, 0, 0, 0, 2, 1, 0, 3, 0, 0, 1, 14, 6, 2, 1, 0, 0, 2, 0, 0];
const SPIKY_GAP = 12;

function spikySeries(env: "prod" | "dev", now: Date): TrafficPoint[] {
  const scale = env === "dev" ? 0.3 : 1;
  const none = { kind: "unavailable", reason: "no_samples" } as const;
  return SPIKY_RATE.map((rate, i): TrafficPoint => {
    const hour = hourStart(now, 23 - i);
    if (i === SPIKY_GAP) return { hour, p95: none, requestRate: none, errors5xx: none };
    const perMinute = Math.round(rate * scale * 10) / 10;
    if (perMinute === 0) {
      return {
        hour,
        p95: none,
        requestRate: { kind: "value", perMinute, minutes: 60 },
        errors5xx: none,
      };
    }
    return {
      hour,
      p95: { kind: "value", ms: 60 + ((i * 37) % 90), minutes: 60 },
      requestRate: { kind: "value", perMinute, minutes: 60 },
      errors5xx: { kind: "value", count: Math.round((SPIKY_5XX[i] ?? 0) * scale) },
    };
  });
}

function series(profile: Profile, env: "prod" | "dev", now: Date): TrafficPoint[] {
  if (profile === "spiky") return spikySeries(env, now);
  const scale = env === "dev" ? 0.3 : 1;
  return Array.from({ length: 24 }, (_, i): TrafficPoint => {
    const hour = hourStart(now, 23 - i);
    if (i === 3 || (profile === "degraded" && i > 19 && i < 22)) {
      return {
        hour,
        p95: { kind: "unavailable", reason: "no_samples" },
        requestRate: { kind: "unavailable", reason: "no_samples" },
        errors5xx: { kind: "unavailable", reason: "no_samples" },
      };
    }
    // An idle hour: a measured 0 requests per minute, with no p95 and no 5xx sample.
    if (i === 8) {
      return {
        hour,
        p95: { kind: "unavailable", reason: "no_samples" },
        requestRate: { kind: "value", perMinute: 0, minutes: 60 },
        errors5xx: { kind: "unavailable", reason: "no_samples" },
      };
    }
    const rate = Math.round((22 + 14 * Math.sin(i / 3.2) + i * 0.8) * scale * 10) / 10;
    const bad = profile === "degraded" && i >= 22;
    return {
      hour,
      p95: {
        kind: "value",
        ms: Math.round((70 + 30 * Math.cos(i / 4) + (bad ? 260 : 0)) * scale + 20),
        minutes: 60,
      },
      requestRate: { kind: "value", perMinute: rate, minutes: 60 },
      errors5xx: { kind: "value", count: bad ? 40 + i : i === 14 ? 2 : 0 },
    };
  });
}

// --- the chart (SATL-66) --------------------------------------------------------------------------
// The window of a preset as the server counts it: `buckets` of `bucketSeconds` back from now on the
// epoch grid, the last one still filling. Settled minutes are those older than the settle line.
function chartWindowOf(range: ServiceRange, now: Date): ChartWindow & { first: number } {
  const { bucketSeconds, buckets } = SERVICE_RANGE_SPECS[range];
  const first = Math.floor(now.getTime() / 1000 / bucketSeconds) - buckets + 1;
  return {
    range,
    bucketSeconds,
    first,
    from: new Date(first * bucketSeconds * 1000).toISOString(),
    to: new Date((first + buckets) * bucketSeconds * 1000).toISOString(),
  };
}

const settledIn = (startMs: number, bucketSeconds: number, now: Date): number => {
  const last = Math.floor((now.getTime() - SERVICE_CHART_SETTLE_MS - startMs) / 60_000);
  return Math.max(0, Math.min(bucketSeconds / 60, last + 1));
};

/**
 * Synthetic buckets for one profile. Every state the chart draws appears in the spiky profile: a
 * leading gap (nothing before a router was seen), a gap in the middle, a measured-zero stretch, a
 * router that appears (the rate steps up) and one that disappears (it steps down), an incomplete
 * bucket with fewer minutes recorded than settled, and the pending tail the settle line always
 * leaves. The other live profiles have a middle gap and one idle bucket.
 */
function chartPoints(
  profile: Profile,
  env: "prod" | "dev",
  range: ServiceRange,
  now: Date,
): ChartPoint[] {
  const win = chartWindowOf(range, now);
  const { buckets } = SERVICE_RANGE_SPECS[range];
  const scale = env === "dev" ? 0.3 : 1;
  const spiky = profile === "spiky";
  const none = { kind: "unavailable", reason: "no_samples" } as const;
  const pending = { kind: "unavailable", reason: "pending" } as const;
  return Array.from({ length: buckets }, (_, i): ChartPoint => {
    const startMs = (win.first + i) * win.bucketSeconds * 1000;
    const at = new Date(startMs).toISOString();
    const of = settledIn(startMs, win.bucketSeconds, now);
    if (of === 0) return { at, p95: pending, requestRate: pending, errors5xx: pending };
    const f = i / buckets;
    const leadingGap = spiky && f < 0.06;
    const middleGap = spiky ? Math.abs(f - 0.47) < 0.02 : i === Math.floor(buckets * 0.15);
    if (leadingGap || middleGap) return { at, p95: none, requestRate: none, errors5xx: none };
    const quiet = spiky ? f > 0.2 && f < 0.3 : i === Math.floor(buckets * 0.35);
    if (quiet) {
      return {
        at,
        p95: none,
        requestRate: { kind: "value", perMinute: 0, minutes: of, of },
        errors5xx: none,
      };
    }
    // Two routers: one from the start, one that appears at 60% and one that leaves at 80%.
    const base = 22 + 14 * Math.sin(i / (buckets / 7.5)) + f * 20;
    const rate =
      Math.round((base + (spiky && f > 0.6 ? 30 : 0) - (spiky && f > 0.8 ? 18 : 0)) * scale * 10) /
      10;
    const bad = profile === "degraded" && f > 0.9;
    const short = spiky && (i === Math.floor(buckets * 0.55) || i === Math.floor(buckets * 0.72));
    const minutes = short ? Math.max(1, of - Math.ceil(of / 3)) : of;
    // The bucket still filling carries only its settled minutes, so it reads "so far".
    const errors = bad
      ? 6 + (i % 5)
      : spiky && i === Math.floor(buckets * 0.66)
        ? 14
        : i % 9 === 0
          ? 1
          : 0;
    return {
      at,
      p95: {
        kind: "value",
        ms: Math.round((70 + 30 * Math.cos(i / 4) + (bad ? 260 : 0)) * scale + 20),
        minutes,
      },
      requestRate: { kind: "value", perMinute: rate, minutes, of },
      errors5xx: { kind: "value", count: Math.round(errors * scale) },
    };
  });
}

/** What the ledger says of the chart's markers, by profile: every state the card words. */
function chartDeploysOf(
  name: string,
  profile: Profile,
  range: ServiceRange,
  win: ChartWindow,
  now: Date,
): Reading<ChartDeploys> {
  if (profile === "empty") return gap("ledger", "not_in_source");
  if (profile === "degraded") return gap("ledger", "collector_error");
  if (profile === "unprobed" || name === "svc-foxtrot") {
    return value({ markers: [] }, now, "ledger");
  }
  // Reported 7.5 h and 2 d ago: the older one is on the 3 d chart and not on the shorter ones.
  const claims = [now.getTime() - 7.5 * HOUR, now.getTime() - 2 * 24 * HOUR]
    .filter((t) => t >= Date.parse(win.from) && t <= Date.parse(win.to))
    .map((t) => ({ reportedAt: new Date(t).toISOString(), basis: "reported_claim" as const }));
  return value({ markers: claims }, now, "ledger");
}

function availability(
  profile: Profile,
  now: Date,
): Record<"h24" | "d7" | "d30", AvailabilityReading> {
  const v = <T>(x: T) => value(x, now, "probe");
  const unprobed: AvailabilityReading = {
    kind: "unprobed",
    source: "probe",
    asOf: now.toISOString(),
    stale: false,
  };
  switch (profile) {
    case "rich":
    case "spiky":
      return {
        h24: v({
          result: "percent",
          percent: 99.93,
          coverage: 0.97,
          probedSamples: 1397,
          expectedSamples: 1440,
        }),
        d7: v({
          result: "percent",
          percent: 99.81,
          coverage: 0.93,
          probedSamples: 9374,
          expectedSamples: 10080,
        }),
        d30: v({ result: "insufficient_history", daysAvailable: 9.4, windowDays: 30 }),
      };
    case "degraded":
      return {
        h24: v({
          result: "percent",
          percent: 91.2,
          coverage: 0.9,
          probedSamples: 1296,
          expectedSamples: 1440,
        }),
        d7: v({
          result: "insufficient_coverage",
          coverage: 0.31,
          probedSamples: 3124,
          expectedSamples: 10080,
        }),
        d30: v({ result: "insufficient_history", daysAvailable: 9.4, windowDays: 30 }),
      };
    case "unprobed":
      return { h24: unprobed, d7: unprobed, d30: unprobed };
    case "empty":
      return { h24: gap("probe"), d7: gap("probe"), d30: gap("probe") };
    default: {
      const never: never = profile;
      return never;
    }
  }
}

function status(profile: Profile, now: Date): StatusReading {
  switch (profile) {
    case "rich":
    case "spiky":
      return value({ state: "healthy", cause: null }, now, "probe");
    case "degraded":
      return value({ state: "unhealthy", cause: "http-503" }, now, "probe");
    case "unprobed":
      return { kind: "unprobed", source: "probe", asOf: now.toISOString(), stale: false };
    case "empty":
      return gap("probe");
    default: {
      const never: never = profile;
      return never;
    }
  }
}

function block(
  profile: Profile,
  env: "prod" | "dev",
  name: string,
  now: Date,
  range: ServiceRange,
): ServiceEnvBlock {
  const dev = env === "dev";
  const traffic = profile === "rich" || profile === "degraded" || profile === "spiky";
  const points = series(profile, env, now);
  const degraded = profile === "degraded";
  return {
    env,
    target: dev ? `${name}-dev` : name,
    status: status(profile, now),
    identity:
      profile === "empty"
        ? gap("probe")
        : value(
            {
              version: dev ? "2.5.0" : "2.4.1",
              sha: profile === "unprobed" ? null : dev ? SHA_DEV : SHA_PROD,
            },
            now,
            "probe",
          ),
    availability: availability(profile, now),
    traffic: {
      p95: traffic
        ? value({ ms: degraded ? 377 : dev ? 58 : 91, windowMinutes: 60 }, now, "traefik")
        : gap("traefik"),
      requestRate: traffic
        ? value({ perMinute: dev ? 11.2 : 37.5, windowMinutes: 60 }, now, "traefik")
        : gap("traefik"),
      chart: traffic
        ? value(chartPoints(profile, env, range, now), now, "traefik")
        : gap("traefik"),
      series24h: traffic ? value(points, now, "traefik") : gap("traefik"),
      errorRate: traffic
        ? value(
            degraded
              ? { percent: 4.8, errors: 176, requests: 3667, windowHours: 24 }
              : { percent: 0.04, errors: 2, requests: 5120, windowHours: 24 },
            now,
            "traefik",
          )
        : gap("traefik"),
      wsUpgrades: traffic
        ? value(
            { count: dev ? 3 : 18, windowHours: 24, coveredMinutes: 1380, windowMinutes: 1440 },
            now,
            "traefik",
          )
        : gap("traefik"),
      coverage: TRAFFIC_COVERAGE,
    },
    restarts:
      profile === "empty"
        ? gap("docker", "not_in_source")
        : value({ count: degraded ? 3 : 0, scope: "since_recreate" }, now, "docker"),
    uptime:
      profile === "empty"
        ? gap("docker", "not_in_source")
        : value(
            {
              seconds: (degraded ? 2 : dev ? 30 : 190) * 3600,
              startedAt: new Date(now.getTime() - (degraded ? 2 : 190) * HOUR).toISOString(),
            },
            now,
            "docker",
          ),
  };
}

/** Only `argosy` and `lyceum` have a count; any other service has no such source, never a 0. */
function peopleOf(name: string, scenario: PeopleScenario, now: Date): ServiceResponse["people"] {
  const kpi = syntheticActiveUsers(scenario, now);
  if (name === "argosy") return kpi.argosy;
  if (name === "lyceum") return kpi.lyceum;
  return gap("active-users", "not_in_source");
}

/** The synthetic response, or null for a name that is not a synthetic service (the mock's 404). */
export function syntheticService(
  name: string,
  env: OverviewEnv,
  now: Date = new Date(),
  scenario: PeopleScenario = "default",
  range: ServiceRange = "24h",
): ServiceResponse | null {
  // hasOwn: a plain lookup would find "constructor" and "__proto__" on the prototype.
  if (!Object.hasOwn(SERVICES, name)) return null;
  const spec = SERVICES[name];
  if (spec === undefined) return null;
  const { profile, hasDev } = spec;
  const live = profile === "rich" || profile === "degraded" || profile === "spiky";
  const both = live && hasDev;
  const window: ChartWindow = (({ range: r, from, to, bucketSeconds }) => ({
    range: r,
    from,
    to,
    bucketSeconds,
  }))(chartWindowOf(range, now));
  return {
    generatedAt: now.toISOString(),
    name,
    env,
    ...(env !== "dev" ? { prod: block(profile, "prod", name, now, range) } : {}),
    ...(env !== "prod" && hasDev ? { dev: block(profile, "dev", name, now, range) } : {}),
    chartWindow: window,
    chartDeploys: chartDeploysOf(name, profile, range, window, now),
    deploys:
      profile === "empty"
        ? gap("ledger", "collector_unavailable")
        : value(
            {
              markers: live
                ? [
                    {
                      reportedAt: new Date(now.getTime() - 7.5 * HOUR).toISOString(),
                      basis: "reported_claim",
                    },
                  ]
                : [],
              windowHours: 24,
            },
            now,
            "ledger",
          ),
    comparison: both
      ? value(
          {
            health: { prod: profile === "degraded" ? "unhealthy" : "healthy", dev: "healthy" },
            version: { prod: "2.4.1", dev: "2.5.0" },
            sha: { prod: SHA_PROD, dev: SHA_DEV },
            imageRevision: value({ prod: "9a41c07", dev: "5be2d19" }, now, "docker"),
            lastReportedDeploy: value(
              {
                reportedAt: new Date(now.getTime() - 7.5 * HOUR).toISOString(),
                scope: "service",
                basis: "reported_claim",
              },
              now,
              "ledger",
            ),
          },
          now,
          "probe",
        )
      : gap("probe", "not_comparable"),
    delivery:
      profile === "empty"
        ? gap("ledger", "not_in_source")
        : value(
            {
              environments: [
                { env: "prod", state: "observed", version: "2.4.1", sha: SHA_PROD },
                ...(hasDev
                  ? [
                      {
                        env: "dev",
                        state: "claimed_not_confirmed" as const,
                        version: "2.5.0",
                        sha: SHA_DEV,
                      },
                    ]
                  : []),
              ],
              drift: hasDev
                ? value(
                    {
                      releasesAhead: 1,
                      devVersion: "2.5.0",
                      aheadSince: new Date(now.getTime() - 4 * 24 * HOUR).toISOString(),
                    },
                    now,
                    "ledger",
                  )
                : gap("ledger", "not_comparable"),
            },
            now,
            "ledger",
          ),
    people: peopleOf(name, scenario, now),
  };
}
