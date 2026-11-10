// A SYNTHETIC estate for screenshots and the mock API: invented names, invented states, no
// value copied from the real estate. Trestle is public and permanent, so anything drawn from
// this file may be uploaded and anything drawn from a real server may not.
import {
  TRAFFIC_COVERAGE,
  type EnvBlock,
  type OverviewEnv,
  type OverviewResponse,
  type ProbedState,
  type Reading,
  type ServiceRow,
  type StatusCell,
  type StatusReading,
} from "@satlink/shared";

interface Spec {
  name: string;
  probe: ProbedState | "unprobed" | "no_data";
  cause?: string;
  version: string | null;
  sha: string | null;
  /** Hours (0 = oldest of 24) probed unhealthy / with no probe at all. */
  badHours?: number[];
  gapHours?: number[];
  stale?: boolean;
  traffic?: { p95: number; perMinute: number } | null;
  restarts?: number | null;
  uptimeH?: number;
  /** The version dev reports, when dev is ahead of prod. */
  devAhead?: { version: string; ageDays: number };
  hasDev?: boolean;
}

const SPECS: Spec[] = [
  {
    name: "svc-alpha",
    probe: "healthy",
    version: "2.4.1",
    sha: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
    gapHours: [3],
    traffic: { p95: 84, perMinute: 41.5 },
    restarts: 0,
    uptimeH: 190,
    devAhead: { version: "2.5.0", ageDays: 6 },
    hasDev: true,
  },
  {
    name: "svc-bravo",
    probe: "unhealthy",
    cause: "http-503",
    version: "0.20.0",
    sha: "0f1e2d3c4b5a69788796a5b4c3d2e1f001234567",
    badHours: [20, 21, 22, 23],
    traffic: { p95: 412, perMinute: 6.2 },
    restarts: 3,
    uptimeH: 2,
    devAhead: { version: "0.21.0", ageDays: 2 },
    hasDev: true,
  },
  {
    name: "svc-echo",
    probe: "no_data",
    version: null,
    sha: null,
    gapHours: [18, 19, 20, 21, 22, 23],
    traffic: null,
    restarts: null,
  },
  {
    name: "svc-charlie",
    probe: "unprobed",
    version: "1.0.0",
    sha: null,
    traffic: null,
    restarts: 0,
    uptimeH: 400,
  },
  {
    name: "svc-delta",
    probe: "healthy",
    version: "v0.9.2",
    sha: "99aa88bb77cc66dd55ee44ff33001122aabbccdd",
    traffic: { p95: 33, perMinute: 0 },
    restarts: 1,
    uptimeH: 72,
    hasDev: true,
  },
  {
    name: "svc-foxtrot",
    probe: "healthy",
    stale: true,
    version: "3.1.0",
    sha: null,
    traffic: { p95: 120, perMinute: 12.8 },
    restarts: 0,
    uptimeH: 500,
  },
];

const HOUR = 3_600_000;

function hourStart(now: Date, back: number): string {
  return new Date(Math.floor(now.getTime() / HOUR) * HOUR - back * HOUR).toISOString();
}

function value<T>(v: T, now: Date, source: string, stale = false): Reading<T> {
  return { kind: "value", value: v, source, asOf: now.toISOString(), stale };
}

function cells(spec: Spec, now: Date): StatusCell[] {
  return Array.from({ length: 24 }, (_, i): StatusCell => {
    const hour = hourStart(now, 23 - i);
    if (spec.probe === "unprobed") return { hour, kind: "unprobed" };
    if (spec.gapHours?.includes(i)) return { hour, kind: "unavailable", reason: "no_samples" };
    if (spec.badHours?.includes(i)) return { hour, kind: "value", state: "unhealthy" };
    return { hour, kind: "value", state: "healthy" };
  });
}

function status(spec: Spec, now: Date): StatusReading {
  switch (spec.probe) {
    case "unprobed":
      return { kind: "unprobed", source: "probe", asOf: now.toISOString(), stale: false };
    case "no_data":
      return {
        kind: "unavailable",
        source: "probe",
        reason: "no_samples",
        asOf: null,
        stale: false,
      };
    default:
      return value({ state: spec.probe, cause: spec.cause ?? null }, now, "probe", spec.stale);
  }
}

function block(spec: Spec, env: "prod" | "dev", now: Date): EnvBlock {
  const noSamples = {
    kind: "unavailable",
    source: "docker",
    reason: "no_samples",
    asOf: null,
    stale: false,
  } as const;
  const noTraffic = { ...noSamples, source: "traefik" };
  const version =
    env === "dev" && spec.devAhead !== undefined ? spec.devAhead.version : spec.version;
  return {
    env,
    target: env === "prod" ? spec.name : `${spec.name}-dev`,
    status: status(spec, now),
    identity: value({ version, sha: spec.sha }, now, "probe", spec.stale),
    restarts: spec.restarts == null ? noSamples : value(spec.restarts, now, "docker"),
    startedAt:
      spec.uptimeH === undefined
        ? noSamples
        : value(new Date(now.getTime() - spec.uptimeH * HOUR).toISOString(), now, "docker"),
    p95:
      spec.traffic == null
        ? noTraffic
        : value({ ms: spec.traffic.p95, windowMinutes: 60 }, now, "traefik", spec.stale),
    requestRate:
      spec.traffic == null
        ? noTraffic
        : value(
            { perMinute: spec.traffic.perMinute, windowMinutes: 60 },
            now,
            "traefik",
            spec.stale,
          ),
    coverage: TRAFFIC_COVERAGE,
    series24h: cells(spec, now),
  };
}

function row(spec: Spec, env: OverviewEnv, now: Date): ServiceRow {
  const wantProd = env !== "dev";
  const wantDev = env !== "prod";
  return {
    name: spec.name,
    ...(wantProd ? { prod: block(spec, "prod", now) } : {}),
    ...(wantDev && spec.hasDev ? { dev: block(spec, "dev", now) } : {}),
    devChip:
      spec.hasDev === true
        ? value(
            {
              releasesAhead: spec.devAhead === undefined ? 0 : 1,
              devVersion: spec.devAhead?.version ?? spec.version,
              aheadSince:
                spec.devAhead === undefined
                  ? null
                  : new Date(now.getTime() - spec.devAhead.ageDays * 24 * HOUR).toISOString(),
            },
            now,
            "ledger",
          )
        : {
            kind: "unavailable",
            source: "ledger",
            reason: "not_comparable",
            asOf: null,
            stale: false,
          },
  };
}

export function syntheticOverview(env: OverviewEnv, now: Date = new Date()): OverviewResponse {
  const GIB = 1024 ** 3;
  const wired = (ticket: string) => ({
    kind: "not_wired" as const,
    ticket,
    note: "Nothing measures this yet.",
  });
  return {
    generatedAt: now.toISOString(),
    env,
    banner: value(
      {
        severity: "degraded",
        worst: { service: "svc-bravo", env: "prod", state: "unhealthy" },
        counts: {
          healthy: 3,
          unhealthy: 1,
          unreachable: 0,
          unprobed: 1,
          noData: 1,
          probed: 4,
          stale: 1,
        },
        text: "3 of 4 probed healthy, 1 unprobed, 1 with no data, 1 stale",
      },
      now,
      "probe",
    ),
    kpis: {
      servicesHealthy: value(
        {
          healthy: 3,
          probed: 4,
          trend: Array.from({ length: 10 }, (_, i) =>
            i === 4
              ? {
                  hour: hourStart(now, 9 - i),
                  kind: "unavailable" as const,
                  reason: "no_samples" as const,
                }
              : {
                  hour: hourStart(now, 9 - i),
                  kind: "value" as const,
                  healthy: i > 7 ? 3 : 4,
                  probed: 4,
                },
          ),
        },
        now,
        "probe",
      ),
      devAhead: value({ ahead: 2, comparable: 3, oldestAgeS: 6 * 86_400 }, now, "ledger"),
      openAlerts: wired("SATL-9"),
      mtta: wired("SATL-32"),
      activeUsers: wired("SATL-37"),
      practices: wired("SATL-35"),
      evals: wired("SATL-37"),
    },
    services: SPECS.map((s) => row(s, env, now)),
    box: {
      disks: [
        {
          mount: "/data",
          reading: value(
            {
              mount: "/data",
              usedBytes: 1.42 * 1024 * GIB,
              totalBytes: 2 * 1024 * GIB,
              usedFraction: 0.71,
              forecast: { kind: "days_to_full", days: 19 },
            },
            now,
            "disk",
          ),
        },
        {
          mount: "/archive",
          reading: value(
            {
              mount: "/archive",
              usedBytes: 0.4 * 1024 * GIB,
              totalBytes: 3.6 * 1024 * GIB,
              usedFraction: 0.11,
              forecast: { kind: "not_enough_history", daysOfHistory: 2 },
            },
            now,
            "disk",
          ),
        },
      ],
      memory: value({ usedBytes: 41 * GIB, totalBytes: 64 * GIB }, now, "memory"),
      gpu: value(
        { cards: [{ card: "gpu0", usedBytes: 18.4 * GIB, totalBytes: 32 * GIB }] },
        now,
        "gpu",
      ),
      backup: value(
        {
          destinations: [
            {
              destination: "offsite-a",
              result: "ok",
              lastSuccessAt: new Date(now.getTime() - 6 * HOUR).toISOString(),
              ageS: 6 * 3600,
            },
            { destination: "offsite-b", result: "neverRun", lastSuccessAt: null, ageS: null },
          ],
        },
        now,
        "backup",
      ),
      containerMemory: wired("SATL-45"),
    },
  };
}
