// A SYNTHETIC estate for screenshots and the mock API: invented names, invented states, no
// value copied from the real estate. Trestle is public and permanent, so anything drawn from
// this file may be uploaded and anything drawn from a real server may not.
import {
  TRAFFIC_COVERAGE,
  type ActiveCount,
  type PeopleMeasure,
  type CoverageTrend,
  type PracticesColumn,
  type PracticesResponse,
  type PracticeCoverage,
  type PracticeCoverageRow,
  type PracticesRow,
  type EnvBlock,
  type LlmUsage,
  type PrReviewerEval,
  type PrReviewWindow,
  type EvalWindow,
  type EvalsResponse,
  type HarnessId,
  type OverviewEnv,
  type OverviewResponse,
  type DiskForecastView,
  type ProbedState,
  type Reading,
  type ServiceRow,
  type StatusCell,
  type StatusReading,
  type Unavailable,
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
    traffic: { p95: 91, perMinute: 37.5 },
    restarts: 0,
    uptimeH: 190,
    devAhead: { version: "2.5.0", ageDays: 4 },
    hasDev: true,
  },
  {
    name: "svc-bravo",
    probe: "unhealthy",
    cause: "http-503",
    version: "7.3.0",
    sha: "0f1e2d3c4b5a69788796a5b4c3d2e1f001234567",
    badHours: [20, 21, 22, 23],
    traffic: { p95: 377, perMinute: 6.2 },
    restarts: 3,
    uptimeH: 2,
    devAhead: { version: "7.4.0", ageDays: 2 },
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

/** The PR reviewer's states (SATL-37). Synthetic numbers; no real pull request is behind them. */
export const EVALS_SCENARIOS = [
  "value",
  "few",
  "empty",
  "stale",
  "unavailable",
  "not_wired",
] as const;
export type EvalsScenario = (typeof EVALS_SCENARIOS)[number];

function syntheticWindow(window: EvalWindow, scenario: EvalsScenario, now: Date): PrReviewWindow {
  const days = window === "7d" ? 7 : 30;
  const [one, two, three, four, fivePlus] = (
    scenario === "empty"
      ? [0, 0, 0, 0, 0]
      : scenario === "few"
        ? window === "7d"
          ? [2, 1, 0, 0, 0]
          : [3, 1, 0, 0, 0]
        : window === "7d"
          ? [11, 5, 3, 1, 1]
          : [46, 22, 11, 5, 4]
  ) as [number, number, number, number, number];
  const prs = one + two + three + four + fivePlus;
  const share = (n: number): PrReviewWindow["exhausted"] =>
    prs === 0
      ? { n, of: prs, share: null, reason: "no_prs" }
      : prs < 5
        ? { n, of: prs, share: null, reason: "too_few_prs" }
        : { n, of: prs, share: n / prs, reason: null };
  return {
    window,
    prs,
    firstPassConverged: share(one === 0 ? 0 : one - 1),
    exhausted: share(prs === 0 ? 0 : window === "7d" ? 1 : 6),
    passes: { one, two, three, four, fivePlus },
    tokensPerPr: {
      p50: prs === 0 ? null : window === "7d" ? 384_000 : 402_000,
      p90: prs === 0 ? null : window === "7d" ? 1_720_000 : 1_910_000,
      basis: "attributed rows only",
    },
    tokensTotal: prs * 540_000,
    unattributed:
      window === "7d" ? { calls: 41, tokens: 236_000 } : { calls: 188, tokens: 1_140_000 },
    coversFrom: new Date(now.getTime() - days * 24 * HOUR).toISOString(),
    latestObservationAt: new Date(now.getTime() - HOUR / 3).toISOString(),
  };
}

export function syntheticEvalsReading(scenario: EvalsScenario, now: Date): Reading<PrReviewerEval> {
  const at = new Date(now.getTime() - (scenario === "stale" ? 5 * HOUR : HOUR / 4));
  if (scenario === "not_wired") {
    return {
      kind: "not_wired",
      ticket: "SWY-602",
      note: "Switchyard does not serve the PR-review rounds route.",
    };
  }
  if (scenario === "unavailable") {
    return {
      kind: "unavailable",
      source: "pr-rounds",
      reason: "token_not_instance_wide",
      asOf: at.toISOString(),
      lastGoodAt: new Date(now.getTime() - 3 * HOUR).toISOString(),
      stale: false,
    };
  }
  return {
    kind: "value",
    source: "pr-rounds",
    asOf: at.toISOString(),
    stale: scenario === "stale",
    value: {
      windows: {
        "7d": syntheticWindow("7d", scenario, now),
        "30d": syntheticWindow("30d", scenario, now),
      },
    },
  };
}

/**
 * The LLM usage card's states (SATL-102; the design's LlmUsage* frames). Synthetic: model names,
 * counts and dollars are invented, so a screenshot of any of them is safe on Trestle.
 */
export type LlmScenario =
  | "value"
  | "lower_bound"
  | "stale"
  | "unreachable"
  | "producer_stale"
  | "token_not_instance_wide"
  | "generic_unavailable"
  | "not_wired"
  | "not_run"
  | "zero_calls"
  | "fold";
export const LLM_SCENARIOS: readonly LlmScenario[] = [
  "value",
  "lower_bound",
  "stale",
  "unreachable",
  "producer_stale",
  "token_not_instance_wide",
  "generic_unavailable",
  "not_wired",
  "not_run",
  "zero_calls",
  "fold",
];

const ERROR_RATE: LlmUsage["errorRate"] = {
  kind: "not_wired",
  ticket: "SWY-535",
  note: "Nothing records failed calls.",
};

export function syntheticLlmUsage(scenario: LlmScenario, now: Date): Reading<LlmUsage> {
  const hour = (back: number) =>
    new Date(Math.floor(now.getTime() / 3_600_000) * 3_600_000 - back * 3_600_000);
  const n = (v: number, at: Date = now): Reading<number> => value(v, at, "llm-usage");
  const gone = (reason: Unavailable["reason"], lastGoodAt?: Date): Reading<LlmUsage> => ({
    kind: "unavailable",
    source: "llm-usage",
    reason,
    asOf: now.toISOString(),
    stale: false,
    ...(lastGoodAt ? { lastGoodAt: lastGoodAt.toISOString() } : {}),
  });
  const MODELS: LlmUsage["models"] = [
    { name: "model-alpha", provider: "provider-a", tokens: 54_000_000, unpriced: false },
    { name: "model-beta", provider: "provider-a", tokens: 31_000_000, unpriced: false },
    { name: "model-gamma", provider: "provider-a", tokens: 11_000_000, unpriced: false },
    { name: "other", provider: "multiple", tokens: 4_000_000, unpriced: false, folded: 2 },
  ];
  const usage = (over: Partial<LlmUsage> = {}, at: Date = now): LlmUsage => ({
    calls: n(1284, at),
    notionalUsd: { today: n(38.4, at), sevenDay: n(212.75, at), floor: false },
    inputTokens: n(41_200_000, at),
    outputTokens: n(2_900_000, at),
    turnP95Ms: n(48_000, at),
    models: MODELS,
    producerSweepAt: hour(0).toISOString(),
    lastRunAt: at.toISOString(),
    errorRate: ERROR_RATE,
    ...over,
  });
  switch (scenario) {
    case "value":
      return value(usage(), now, "llm-usage");
    case "lower_bound":
      return value(
        usage({
          calls: n(1496),
          notionalUsd: { today: n(41.95), sevenDay: n(233.1), floor: true },
          inputTokens: n(47_800_000),
          outputTokens: n(3_300_000),
          turnP95Ms: n(51_000),
          models: [
            { name: "model-alpha", provider: "provider-a", tokens: 51_000_000, unpriced: false },
            { name: "model-beta", provider: "provider-a", tokens: 27_000_000, unpriced: false },
            { name: "model-delta", provider: "provider-b", tokens: 13_000_000, unpriced: true },
            { name: "other", provider: "multiple", tokens: 9_000_000, unpriced: false, folded: 2 },
          ],
        }),
        now,
        "llm-usage",
      );
    case "stale": {
      // The collector has not completed a run for 4 hours; the figures are the 11:00 ones.
      const at = new Date(now.getTime() - 4 * 3_600_000);
      return value(
        usage(
          {
            calls: n(702, at),
            notionalUsd: { today: n(21.15, at), sevenDay: n(195.5, at), floor: false },
            inputTokens: n(22_600_000, at),
            outputTokens: n(1_600_000, at),
            turnP95Ms: n(44_000, at),
            producerSweepAt: hour(4).toISOString(),
            lastRunAt: at.toISOString(),
          },
          at,
        ),
        at,
        "llm-usage",
        true,
      );
    }
    case "unreachable":
      return gone("switchyard_unreachable", new Date(now.getTime() - 4 * 3_600_000));
    case "producer_stale":
      return gone("producer_stale", new Date(now.getTime() - 6 * 3_600_000));
    case "token_not_instance_wide":
      return gone("token_not_instance_wide", new Date(now.getTime() - 3 * 86_400_000));
    case "generic_unavailable":
      return gone("collector_unavailable");
    case "not_wired":
      return {
        kind: "not_wired",
        ticket: "SATL-102",
        note: "collector llm-usage is not registered",
      };
    case "not_run":
      return {
        kind: "unavailable",
        source: "llm-usage",
        reason: "collector_not_run",
        asOf: null,
        stale: false,
      };
    case "zero_calls":
      return value(
        usage({
          calls: n(0),
          notionalUsd: { today: n(0), sevenDay: n(186.1), floor: false },
          inputTokens: n(0),
          outputTokens: n(0),
          turnP95Ms: {
            kind: "unavailable",
            source: "llm-usage",
            reason: "no_samples",
            asOf: null,
            stale: false,
          },
          models: [
            { name: "model-alpha", provider: "provider-a", tokens: 57_000_000, unpriced: false },
            { name: "model-beta", provider: "provider-a", tokens: 29_000_000, unpriced: false },
            { name: "model-gamma", provider: "provider-a", tokens: 10_000_000, unpriced: false },
            { name: "other", provider: "multiple", tokens: 4_000_000, unpriced: false, folded: 1 },
          ],
        }),
        now,
        "llm-usage",
      );
    case "fold":
      // Twelve invented models folded to the store's cap of eight (seven named and `other`).
      return value(
        usage({
          calls: n(1496),
          notionalUsd: { today: n(41.95), sevenDay: n(233.1), floor: true },
          models: [
            ...[40, 22, 12, 9, 6, 4, 3].map((t, i) => ({
              name: `model-${"abcdefg"[i]}`,
              provider: "provider-a",
              tokens: t * 1_000_000,
              unpriced: i === 6,
            })),
            { name: "other", provider: "multiple", tokens: 4_000_000, unpriced: false, folded: 5 },
          ],
        }),
        now,
        "llm-usage",
      );
    default:
      return assertNeverScenario(scenario);
  }
}

function assertNeverScenario(x: never): never {
  throw new Error(`unknown LLM scenario ${String(x)}`);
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

// ---- Active users (SATL-32): invented counts only. ----

/**
 * `default` has both numbers, `zero` is a real 0 on both (the apps answered and nobody is on),
 * `unavailable` is both collectors failing, `not_wired` is the collectors not registered. A zero
 * and an unavailable reading must never look alike on the card.
 */
export type PeopleScenario = "default" | "zero" | "unavailable" | "not_wired";
export const PEOPLE_SCENARIOS: readonly PeopleScenario[] = [
  "default",
  "zero",
  "unavailable",
  "not_wired",
];

export function syntheticActiveUsers(
  scenario: PeopleScenario,
  now: Date,
): OverviewResponse["kpis"]["activeUsers"] {
  const count = (measure: PeopleMeasure, n: number, source: string): Reading<ActiveCount> =>
    value({ measure, count: n }, now, source);
  const down = (source: string): Reading<ActiveCount> => ({
    kind: "unavailable",
    source,
    reason: "collector_unavailable",
    asOf: null,
    stale: false,
  });
  const unwired: Reading<ActiveCount> = {
    kind: "not_wired",
    ticket: "SATL-32",
    note: "The active-users collector is not registered.",
  };
  switch (scenario) {
    case "default":
      return {
        argosy: count("watching_now", 3, "active-users-argosy"),
        lyceum: count("active_last_15m", 2, "active-users-lyceum"),
      };
    case "zero":
      return {
        argosy: count("watching_now", 0, "active-users-argosy"),
        lyceum: count("active_last_15m", 0, "active-users-lyceum"),
      };
    case "unavailable":
      return { argosy: down("active-users-argosy"), lyceum: down("active-users-lyceum") };
    case "not_wired":
      return { argosy: unwired, lyceum: unwired };
    default: {
      const never: never = scenario;
      throw new Error(`unhandled scenario: ${String(never)}`);
    }
  }
}

// ---- Storage (SATL-62): invented drive names and sizes only. ----

/** `default` is the two-drive box; the others are screenshots of the storage tile's cases. */
export type StorageScenario = "default" | "levels" | "many";
export const STORAGE_SCENARIOS: readonly StorageScenario[] = ["default", "levels", "many"];

type Disks = OverviewResponse["box"]["disks"];

const GIB = 1024 ** 3;
const NO_HISTORY: DiskForecastView = { kind: "not_enough_history", daysOfHistory: 3 };

/** A readable drive: `freePct` of `totalGib` is free. Device ids are invented. */
function drive(
  mount: string,
  totalGib: number,
  freePct: number,
  deviceId: number | null,
  now: Date,
  forecast: DiskForecastView = NO_HISTORY,
): Disks[number] {
  const totalBytes = totalGib * GIB;
  const usedBytes = Math.round((totalBytes * (100 - freePct)) / 100);
  return {
    mount,
    reading: value(
      { mount, usedBytes, totalBytes, usedFraction: usedBytes / totalBytes, deviceId, forecast },
      now,
      "disk",
    ),
  };
}

const broken = (mount: string): Disks[number] => ({
  mount,
  reading: {
    kind: "unavailable",
    source: `host-disk:${mount}`,
    reason: "collector_unavailable",
    asOf: null,
    stale: false,
  },
});

const unwired = (mount: string): Disks[number] => ({
  mount,
  reading: { kind: "not_wired", ticket: "SATL-61", note: "Nothing measures this yet." },
});

export function syntheticDisks(scenario: StorageScenario, now: Date): Disks {
  const filling: DiskForecastView = { kind: "days_to_full", days: 37 };
  switch (scenario) {
    case "default":
      return [
        drive("/vol-a", 1536, (100 * 699) / 1536, 101, now, filling),
        drive("/vol-b", 960, (100 * 837) / 960, 102, now),
      ];
    case "levels":
      // ok, exactly yellow, red, an unreadable drive and a second path on /vol-a's filesystem.
      return [
        drive("/vol-a", 1536, 46, 101, now, filling),
        drive("/vol-b", 960, 15, 102, now),
        drive("/vol-c", 480, 6, 103, now, { kind: "days_to_full", days: 9 }),
        broken("/vol-d"),
        drive("/vol-a-bind", 1536, 46, 101, now, filling),
      ];
    case "many":
      // A dozen configured paths: one yellow, one red, one unreadable, one not wired, one duplicate.
      return [
        drive("/pool-01", 3724, 62, 201, now, filling),
        drive("/pool-02", 3724, 58, 202, now),
        drive("/pool-03", 7452, 41, 203, now, filling),
        drive("/pool-04", 7452, 14, 204, now, { kind: "days_to_full", days: 52 }),
        drive("/pool-05", 1862, 33, 205, now),
        drive("/pool-06", 1862, 5, 206, now, { kind: "days_to_full", days: 11 }),
        drive("/pool-07", 931, 71, 207, now),
        drive("/pool-08", 931, 88, 208, now),
        broken("/pool-09"),
        unwired("/pool-10"),
        drive("/pool-11", 465, 52, 209, now),
        drive("/pool-01-alias", 3724, 62, 201, now, filling),
      ];
    default: {
      const never: never = scenario;
      throw new Error(`unknown storage scenario: ${String(never)}`);
    }
  }
}

export function syntheticOverview(
  env: OverviewEnv,
  now: Date = new Date(),
  storage: StorageScenario = "default",
  people: PeopleScenario = "default",
  practices: PracticesScenario = "ok",
  llm: LlmScenario = "value",
  evals: EvalsScenario = "value",
): OverviewResponse {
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
      devAhead: value({ ahead: 2, comparable: 3, oldestAgeS: 4 * 86_400 }, now, "ledger"),
      openAlerts: value({ open: 1 }, now, "alerts-evaluate"),
      mtta: wired("SATL-9"),
      activeUsers: syntheticActiveUsers(people, now),
    },
    panels: {
      practiceCoverage: syntheticCoverage(syntheticPractices(practices, now)),
      evals: syntheticEvalsReading(evals, now),
      llmUsage: syntheticLlmUsage(llm, now),
    },
    traffic: value({ routers: 9, unattributed: 0, intentional: 2 }, now, "traefik-rollup"),
    services: SPECS.map((s) => row(s, env, now)),
    box: {
      disks: syntheticDisks(storage, now),
      memory: value({ usedBytes: 23.5 * GIB, totalBytes: 48 * GIB }, now, "memory"),
      gpu: value(
        { cards: [{ card: "gpu0", usedBytes: 7.3 * GIB, totalBytes: 24 * GIB }] },
        now,
        "gpu",
      ),
      backup: value(
        {
          destinations: [
            {
              destination: "mirror-a",
              result: "ok",
              lastSuccessAt: new Date(now.getTime() - 7 * HOUR).toISOString(),
              ageS: 7 * 3600,
            },
            { destination: "mirror-b", result: "neverRun", lastSuccessAt: null, ageS: null },
          ],
        },
        now,
        "backup",
      ),
      containerMemory: value(
        {
          containers: [
            { name: "svc-alpha", usedBytes: Math.round(6.2 * GIB), limitBytes: 8 * GIB },
            { name: "svc-bravo", usedBytes: Math.round(1.4 * GIB), limitBytes: null },
            { name: "svc-charlie", usedBytes: 310 * 1024 ** 2, limitBytes: 512 * 1024 ** 2 },
            {
              name: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef-registry.example.test/team/synthetic-image:1.2.3",
              usedBytes: 120 * 1024 ** 2,
              limitBytes: null,
            },
          ],
        },
        now,
        "container-memory",
      ),
    },
  };
}

// ---- Practices (SATL-36): invented repos, invented states and counts. ----

export type PracticesScenario =
  | "ok"
  | "partial"
  | "short_history"
  | "no_baseline"
  | "stale"
  | "future"
  | "unavailable"
  | "not_wired"
  /** The last column has no decided definition: its cells are not_defined and it has no figure. */
  | "undecided";

const COLUMNS: PracticesColumn[] = [
  [
    "pr",
    "PR",
    ".github/workflows/pr-review.yml",
    "Add a pr-review.yml caller for the reusable PR reviewer workflow.",
  ],
  [
    "plan",
    "Plan doctrine",
    "REVIEW.md",
    'Add a "## Reviewing a plan" section to REVIEW.md (PRINCIPLES.md section 5).',
  ],
  [
    "runner",
    "Runner",
    "~/runners/<repo>",
    "Onboard a self-hosted runner for the repo and register it.",
  ],
  [
    "wiki",
    "Wiki",
    "docs/architecture.archify.json",
    "Commit a valid architecture map so the repo has a page on the wiki.",
  ],
  [
    "portfolio",
    "Portfolio",
    "portfolio: systems.ts",
    "Add the repo to the systems list in the portfolio site.",
  ],
  [
    "semver",
    "Semver",
    "release-please-config.json",
    "Configure release-please and release without a v prefix on the version.",
  ],
  ["base_image", "Base image", "Dockerfile", "Move the base image to a version still in support."],
].map(([id, column, path, wording]) => ({
  id: id as string,
  column: column as string,
  state: path === null ? "not_defined" : "defined",
  fix: path === null ? null : { path: path as string, wording: wording as string },
  decidedBy: path === null ? "SATL-33" : null,
  missingCells: 0,
  unreadableCells: 0,
  presentCells: 0,
  applicableCells: 0,
}));

// One letter per column: y present, p stale, n missing, x not applicable, u unreadable, - undefined.
const REPOS: Array<[string, PracticesRow["kind"], string]> = [
  ["repo-alpha", "service", "yyyyyyy"],
  ["repo-bravo", "service", "yyynyyp"],
  ["repo-charlie", "service", "nnnnyyy"],
  ["repo-delta", "service", "yyyyyyy"],
  ["repo-echo", "host", "yyyyyyy"],
  ["repo-foxtrot", "service", "pyyyuyy"],
  ["repo-golf", "service", "ynnnnyy"],
  ["repo-hotel", "library", "yyyyxyy"],
  ["repo-india", "service", "yuuuuuu"],
  ["repo-juliet", "site", "yyyyxyx"],
  ["repo-kilo", "service", "nnynyyp"],
  ["repo-lima", "service", "yyyyyyy"],
  ["repo-mike", "service", "yypyyyp"],
];

const LETTER = {
  y: "present",
  p: "stale",
  n: "missing",
  x: "not_applicable",
  u: "unreadable",
  "-": "not_defined",
} as const;
// Evidence fits its column (docs/design.md "Practice definitions"): a stale PR cell is not a stale
// Base image cell. Absent columns fall back to the state's generic text.
const EVIDENCE: Record<string, string> = {
  present: "found and valid",
  stale: "needs attention",
  missing: "no file at the expected path",
  unreadable: "the read was rate limited",
};
const EVIDENCE_BY_COLUMN: Record<string, Partial<Record<string, string>>> = {
  pr: { stale: "the workflow does not call the reusable reviewer" },
  runner: {
    stale: "a runner is registered but all are offline",
    missing: "no runner is registered",
  },
  wiki: { stale: "the architecture map would be refused by archify" },
  portfolio: {
    stale: "listed in the portfolio as pending",
    missing: "not listed in the portfolio",
  },
  semver: { stale: "one release-please file is missing" },
  base_image: { stale: "a floating base image tag" },
};

// Which synthetic services each synthetic repo runs, for the Service page's practices card. The
// names deliberately differ from the repos', as a compose service's can; `svc-delta` and the rest
// are recorded against no repo, so the card's "no repo" state can be drawn too.
const SYNTHETIC_SERVICES_OF: Record<string, string[]> = {
  "repo-alpha": ["argosy"],
  "repo-charlie": ["svc-bravo"],
  "repo-foxtrot": ["svc-alpha", "svc-alpha-worker"],
};

export function syntheticPractices(
  scenario: PracticesScenario = "ok",
  now: Date = new Date(),
): PracticesResponse {
  const generatedAt = now.toISOString();
  if (scenario === "unavailable") {
    return { kind: "unavailable", generatedAt, reason: "scanner_unavailable" };
  }
  if (scenario === "not_wired") return { kind: "not_wired", generatedAt, ticket: "SATL-35" };

  const scannedAt = new Date(
    now.getTime() -
      (scenario === "stale"
        ? 3 * 86_400_000
        : scenario === "future"
          ? -2 * 86_400_000
          : 2 * 3_600_000),
  ).toISOString();
  const rows: PracticesRow[] = REPOS.map(([repo, kind, pattern]) => ({
    repo,
    kind,
    composeServices: SYNTHETIC_SERVICES_OF[repo] ?? [],
    cells: Object.fromEntries(
      COLUMNS.map((c, i) => {
        const undecided = scenario === "undecided" && c.id === "base_image";
        const state = undecided ? "not_defined" : LETTER[pattern[i] as keyof typeof LETTER];
        return [
          c.id,
          {
            state,
            evidence: EVIDENCE_BY_COLUMN[c.id]?.[state] ?? EVIDENCE[state] ?? "",
            observedAt: scannedAt,
          },
        ];
      }),
    ),
  }));
  const columns = COLUMNS.map((c) => {
    const states = rows.map((r) => r.cells[c.id]!.state);
    const count = (...of: string[]) => states.filter((s) => of.includes(s)).length;
    const undecided = scenario === "undecided" && c.id === "base_image";
    return {
      ...c,
      ...(undecided ? { state: "not_defined" as const, fix: null, decidedBy: "SATL-33" } : {}),
      missingCells: count("missing"),
      unreadableCells: count("unreadable"),
      presentCells: count("present"),
      applicableCells: count("present", "stale", "missing"),
    };
  });
  const defined = columns.filter((c) => c.state === "defined");
  const states = (r: PracticesRow) => defined.map((c) => r.cells[c.id]!.state);
  const covered = rows.filter((r) => {
    const s = states(r);
    return s.every((x) => x === "present" || x === "not_applicable") && s.includes("present");
  });
  const undetermined = rows.filter((r) => {
    const s = states(r);
    return s.includes("unreadable") && !s.includes("missing") && !s.includes("stale");
  });
  const worst = defined.reduce((a, c) => (c.missingCells > a.missingCells ? c : a), defined[0]!);
  const unreadable = columns.reduce((n, c) => n + c.unreadableCells, 0);
  const trend: CoverageTrend =
    scenario === "short_history"
      ? { kind: "not_enough_history", reason: "short_history", daysOfHistory: 9, daysNeeded: 30 }
      : scenario === "no_baseline"
        ? {
            kind: "not_enough_history",
            reason: "no_baseline_in_window",
            daysOfHistory: 41,
            daysNeeded: 30,
          }
        : {
            kind: "value",
            deltaPoints: 6.3,
            from: { day: "2026-10-10", coveragePct: 61.5 },
            to: { day: "2026-11-09", coveragePct: 67.8 },
          };

  return {
    kind: "ok",
    generatedAt,
    scan: {
      scannedAt,
      status: unreadable > 0 ? "partial" : "ok",
      reposTotal: rows.length,
      reposUnreadable: rows.filter((r) => states(r).includes("unreadable")).length,
      stale: scenario === "stale" || scenario === "future",
      datedInFuture: scenario === "future",
      latestRun: "ok",
    },
    columns,
    rows,
    kpis: {
      fullyCovered: {
        count: covered.length,
        of: rows.length,
        undetermined: undetermined.length,
        excludedColumns: columns.filter((c) => c.state !== "defined").map((c) => c.column),
      },
      biggestGap:
        worst.missingCells > 0
          ? { kind: "gap", practice: worst.id, column: worst.column, repos: worst.missingCells }
          : { kind: "none" },
      staleCells: rows.reduce((n, r) => n + states(r).filter((s) => s === "stale").length, 0),
      unreadableCells: unreadable,
      coverageTrend: trend,
    },
  };
}

/**
 * The Overview's Practice coverage panel for the same synthetic scan the board shows: it takes the
 * board's own per-column figures, as the server does, so a screenshot cannot show two different
 * figures for one scan.
 */
function syntheticCoverage(res: PracticesResponse): Reading<PracticeCoverage> {
  if (res.kind === "not_wired") {
    return {
      kind: "not_wired",
      ticket: res.ticket,
      note: "The practices scan task is not registered.",
    };
  }
  if (res.kind === "unavailable") {
    return {
      kind: "unavailable",
      source: "practices",
      reason: "collector_unavailable",
      asOf: null,
      stale: false,
    };
  }
  const { scan, columns } = res;
  return {
    kind: "value",
    source: "practices",
    asOf: scan.scannedAt,
    stale: scan.stale,
    value: {
      columns: columns.map((c): PracticeCoverageRow => {
        const id = { id: c.id, column: c.column };
        if (c.state !== "defined") {
          return { ...id, kind: "not_measured", why: c.state, decidedBy: c.decidedBy };
        }
        return {
          ...id,
          kind: "value",
          present: c.presentCells,
          of: c.applicableCells,
          unreadable: c.unreadableCells,
        };
      }),
      scanStatus: scan.status,
      reposUnreadable: scan.reposUnreadable,
    },
  };
}

export function syntheticEvals(scenario: EvalsScenario, now: Date = new Date()): EvalsResponse {
  const harness = (id: HarnessId, title: string, ticket: string | null, note: string) => ({
    id,
    title,
    reading: { kind: "not_wired" as const, ticket, note },
  });
  const reading = syntheticEvalsReading(scenario, now);
  return {
    ...(reading.kind === "value" ? { asOf: reading.asOf } : {}),
    cards: [
      { id: "pr_reviewer", title: "PR reviewer: cost and convergence", reading },
      harness(
        "plan_reviewer",
        "Plan reviewer",
        "SATL-38",
        "No rubric harness exists, so there is no score.",
      ),
      harness(
        "verifier",
        "Post-deploy verifier",
        null,
        "No totals route in Switchyard; no verifications recorded yet. Agreement with a human also needs a recorded human verdict (SATL-38).",
      ),
      harness("dispatch_agent", "dispatch-agent", null, "No measure is defined yet."),
      harness("eidolon", "Eidolon suite", null, "Eidolon publishes no results yet."),
    ],
  };
}
