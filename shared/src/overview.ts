// The response of `GET /api/overview` (SATL-28), shared by the server that builds it and the
// Overview board (SATL-29) that draws it. Docs: docs/api.md.
//
// The rule behind every type here: a value with no data is NEVER a number. Each reading is a
// discriminated union on `kind`, so a client that forgets a case fails to compile instead of
// drawing a zero. Dates are ISO 8601 strings, durations seconds.

import type { PrReviewerEval } from "./evals";
import type { BACKUP_RESULT } from "./host";
import type { PRACTICE_SCAN_STATUSES } from "./practices";

export const OVERVIEW_ENVS = ["prod", "dev", "both"] as const;
export type OverviewEnv = (typeof OVERVIEW_ENVS)[number];

/**
 * Why a reading has no value. Fixed strings: a collector's own reason can carry detail from the
 * source it read, so the API reports the class and never the text.
 */
export const UNAVAILABLE_REASONS = [
  /** The collector's latest run was `unavailable`: its source could not be read. */
  "collector_unavailable",
  /** The collector's latest run ended in `error`. */
  "collector_error",
  /**
   * `llm-usage` could not get an answer from Switchyard (timeout, network, a 5xx, a body that is not
   * the shape asked for). Its own class so the card can say so and when Satlink tries again.
   */
  "switchyard_unreachable",
  /** Switchyard answered, but its transcript sweep is stale, never ran, or its status is not ok. */
  "producer_stale",
  /** Switchyard answered, but the token is not instance-wide, so its totals would be a partial view. */
  "token_not_instance_wide",
  /** The collector is registered but has not finished a run yet. */
  "collector_not_run",
  /** The collector is fine but this series has no sample in the read window. */
  "no_samples",
  /** The collector is fine but the source has nothing for this service (no container, router or ledger entry). */
  "not_in_source",
  /** Dev and prod are not both observed, so dev-versus-prod cannot be asked. */
  "not_comparable",
  /** A stored code this build does not know (a newer collector than this reader). */
  "unrecognised_value",
  /** The task ran, but not within twice its interval: it has stopped, so what it last said is not current. */
  "collector_stale",
  /** The store could not be read for this figure just now. */
  "source_unreadable",
] as const;
export type UnavailableReason = (typeof UNAVAILABLE_REASONS)[number];

/** Where a reading came from and how old it is. */
export interface Provenance {
  /** The collector name, or the store series when a reading spans collectors. */
  source: string;
  /** The sample time the value stands for. */
  asOf: string;
  /** Older than 2x its collector's interval, or its collector has not run within that. Still shown. */
  stale: boolean;
}

export interface ValueReading<T> extends Provenance {
  kind: "value";
  value: T;
}

/** Nothing is measured here yet and a ticket will wire it. Never a number. */
export interface NotWired {
  kind: "not_wired";
  ticket: string;
  note: string;
}

export interface Unavailable {
  kind: "unavailable";
  source: string;
  reason: UnavailableReason;
  /** When this was observed (a failing run's end), or null when there is no such moment. */
  asOf: string | null;
  /**
   * Only on a failing run (`collector_unavailable`, `collector_error` and the three `llm-usage`
   * classes): the sample time of the newest
   * good sample the collector wrote, so a client can say "last good 12 min ago" without being handed
   * a value. Absent when there is none in the read window.
   */
  lastGoodAt?: string;
  stale: boolean;
}

/** The service is registered without a health endpoint: a state of its own, never healthy. */
export interface Unprobed extends Provenance {
  kind: "unprobed";
}

export type Reading<T> = ValueReading<T> | NotWired | Unavailable;

export type ProbedState = "healthy" | "unhealthy" | "unreachable";
export interface ProbeStatus {
  state: ProbedState;
  /** Why it is not healthy (`timeout`, `http-503`, ...), as the probe labelled it. */
  cause: string | null;
}
export type StatusReading = Reading<ProbeStatus> | Unprobed;

/** The traffic columns count what Traefik routed, nothing else. */
export const TRAFFIC_COVERAGE =
  "Traefik-routed traffic only; LAN and tailnet hits are not counted. WebSocket upgrades are excluded.";

/** One hour of a service's 24 h status bar. `unavailable` is a gap, not a healthy hour. */
export type StatusCell = { hour: string } & (
  | { kind: "value"; state: ProbedState }
  | { kind: "unprobed" }
  | { kind: "unavailable"; reason: "no_samples" }
);

/** One environment's face of a service. */
export interface EnvBlock {
  env: "prod" | "dev";
  /** The probe target and container this block was joined on (dev variants are `<name>-dev`). */
  target: string;
  status: StatusReading;
  /** Exactly as the service reported it: a `v` prefix stays, nothing is repaired. A field it did not send is null. */
  identity: Reading<{ version: string | null; sha: string | null }>;
  restarts: Reading<number>;
  startedAt: Reading<string>;
  /** Worst per-minute p95 over the last hour of data (not an hourly percentile). */
  p95: Reading<{ ms: number; windowMinutes: number }>;
  /** Mean requests per minute over the same hour of data. */
  requestRate: Reading<{ perMinute: number; windowMinutes: number }>;
  /** Always TRAFFIC_COVERAGE: carried so a cell can print what it counts. */
  coverage: string;
  /** 24 cells, oldest first, the last is the current (partial) hour. */
  series24h: StatusCell[];
}

export interface DevChip {
  /** Switchyard's drift: distinct dev versions after prod's. 0 is a measured "in sync". */
  releasesAhead: number;
  /** The version dev reports, as reported. */
  devVersion: string | null;
  /** When the oldest un-promoted dev version was first seen; null when not ahead. */
  aheadSince: string | null;
}

export interface ServiceRow {
  name: string;
  /** Present when `env` is `prod` or `both`. */
  prod?: EnvBlock;
  /** Present when `env` is `dev` or `both`. */
  dev?: EnvBlock;
  /** From the ledger, whatever `env` is: the blue chip on the prod view. */
  devChip: Reading<DevChip>;
}

export interface StatusCounts {
  healthy: number;
  unhealthy: number;
  unreachable: number;
  unprobed: number;
  /** Targets with no usable probe sample: not healthy, not anything else. */
  noData: number;
  /** healthy + unhealthy + unreachable: the "M" of "N of M probed healthy". */
  probed: number;
  /** Of the services counted above (not `noData`), how many read from a stale sample or collector. */
  stale: number;
}

/**
 * The banner's tone, derived here so the board does not invent it from counts. Never `ok` while a
 * probed service is unhealthy or unreachable, a service has no data, or the data is stale.
 * Rule (docs/api.md): `down` if any service is unreachable; else `degraded` if any is unhealthy;
 * else `unknown` if nothing is probed, any counted service is stale or any has no data; else `ok`.
 * `unprobed` services alone do not change it: they are in the text.
 */
export type BannerSeverity = "ok" | "degraded" | "down" | "unknown";

export interface Banner {
  severity: BannerSeverity;
  /** The service the headline refers to: the first unreachable, else unhealthy one (by name). Absent for `ok` and `unknown`. */
  worst?: { service: string; env: "prod" | "dev"; state: "unreachable" | "unhealthy" };
  counts: StatusCounts;
  /** "N of M probed healthy, K unprobed", plus ", J with no data" and ", S stale" when J or S > 0. */
  text: string;
}

export type TrendPoint = { hour: string } & (
  { kind: "value"; healthy: number; probed: number } | { kind: "unavailable"; reason: "no_samples" }
);

export interface ServicesHealthyKpi {
  healthy: number;
  probed: number;
  /** 10 hourly points, oldest first. */
  trend: TrendPoint[];
}

export interface DevAheadKpi {
  ahead: number;
  /** Services both environments are observed on; the rest are unknown, never counted ahead. */
  comparable: number;
  /** Age of the oldest un-promoted dev version; null when none is ahead. */
  oldestAgeS: number | null;
}

export interface DiskMount {
  mount: string;
  usedBytes: number;
  totalBytes: number;
  /** used / total: lower than `df` on a disk with a root reserve (docs/collectors/host.md). */
  usedFraction: number;
  /**
   * The filesystem's device id (`st_dev`), so the client can count two paths on one filesystem
   * once. Null is "not known" (an older sample, or the collector could not stat the path), never
   * a guess: the client then cannot dedupe that drive and says so (SATL-62).
   */
  deviceId: number | null;
  forecast: DiskForecastView;
}

/** `forecastDiskFull`'s answer as a value: `not_enough_history` is a result, not an error. */
export type DiskForecastView =
  | { kind: "days_to_full"; days: number }
  | { kind: "not_filling" }
  | { kind: "not_enough_history"; daysOfHistory: number }
  | { kind: "not_forecastable" };

export interface MemoryUse {
  usedBytes: number;
  totalBytes: number;
}

export interface BackupDestination {
  destination: string;
  /** The name of the stored BACKUP_RESULT code. */
  result: keyof typeof BACKUP_RESULT;
  /** Null while the destination has never succeeded. */
  lastSuccessAt: string | null;
  ageS: number | null;
}

export interface ContainerMemoryRow {
  name: string;
  usedBytes: number;
  /** Null: the container has no memory limit. Never the host total, never 0. */
  limitBytes: number | null;
}

export interface BoxCard {
  disks: Array<{ mount: string; reading: Reading<DiskMount> }>;
  memory: Reading<MemoryUse>;
  gpu: Reading<{ cards: Array<MemoryUse & { card: string }> }>;
  backup: Reading<{ destinations: BackupDestination[] }>;
  containerMemory: Reading<{ containers: ContainerMemoryRow[] }>;
}

/** What each active-users count means. The label of each is one table on the client. */
export const PEOPLE_MEASURES = ["watching_now", "active_last_15m"] as const;
export type PeopleMeasure = (typeof PEOPLE_MEASURES)[number];

/** The "active in" window of `active_last_15m`, in minutes: it is part of the measure's name. */
export const ACTIVE_WINDOW_MINUTES = 15;

/**
 * Stored by the two active-users collectors (SATL-32). The subject is the app (`argosy`,
 * `lyceum`), so the Service board finds its own series by the service name. A count is only ever
 * a measurement: an unreadable app writes no sample (an `unavailable` run), never a 0.
 */
export const ACTIVE_USERS_METRIC = {
  watchingNow: "active_watching_now",
  activeLast15m: "active_last_15m",
} as const;

/** A count as the app itself reports it. Aggregates only: no names, no emails. */
export interface ActiveCount {
  measure: PeopleMeasure;
  /** A real 0 is a measurement ("the app answered and nobody is on it"). */
  count: number;
}

/** Argosy's and Lyceum's numbers: two readings, never summed (they are different measures). */
export interface ActiveUsersKpi {
  /** Argosy: playback sessions whose state is `playing`. */
  argosy: Reading<ActiveCount>;
  /** Lyceum: members whose last-seen is within the last 15 minutes. */
  lyceum: Reading<ActiveCount>;
}

/**
 * One row of the Overview's Practice coverage panel, from the board's own per-column figures
 * (`PracticesColumn`) for the same scan. A column with no applicable cell is `not_measured` and
 * says why: it is never 0 of 0 and never an empty bar.
 */
export type PracticeCoverageRow = { id: string; column: string } & (
  | {
      kind: "value";
      /** Cells `present`. */
      present: number;
      /** Applicable cells (present, stale, missing): at least 1. Unreadable cells are not in it. */
      of: number;
      /** Unreadable cells in this column: not counted either way. */
      unreadable: number;
    }
  | {
      kind: "not_measured";
      why: "not_defined" | "not_implemented" | "unreadable" | "not_applicable";
      /** The ticket that decides an undefined practice. */
      decidedBy: string | null;
    }
);

export interface PracticeCoverage {
  /** In board column order. */
  columns: PracticeCoverageRow[];
  /** `partial`: some cells were unreadable and are counted apart. */
  scanStatus: (typeof PRACTICE_SCAN_STATUSES)[number];
  reposUnreadable: number;
}

export interface OverviewKpis {
  servicesHealthy: Reading<ServicesHealthyKpi>;
  devAhead: Reading<DevAheadKpi>;
  /** SATL-185: the open incidents, only while the evaluator is running. */
  openAlerts: Reading<{ open: number }>;
  mtta: NotWired;
  activeUsers: ActiveUsersKpi;
}

/**
 * One model's share of the 7 day token total. `name` is as Switchyard recorded it, or `other` for
 * everything past the cap (then `folded` counts the models in it). Shares are `tokens` over the sum
 * of every entry, which is the whole 7 day total: they add to 100 percent.
 */
export interface LlmModelShare {
  name: string;
  /** The provider, or `multiple` for `other` and for a model served by more than one. */
  provider: string;
  /** Input plus output tokens; cache tokens are never counted. */
  tokens: number;
  /**
   * Switchyard's own cost for this model summed to $0 over tokens above 0. An inference, not a flag
   * Switchyard sets: wrong for a model priced at $0 and for one priced for only part of the window
   * (docs/collectors/llm-usage.md).
   */
  unpriced: boolean;
  /** Only on `other`: how many models it holds. */
  folded?: number;
  /** Only on `other`: at least one of them is unpriced. */
  containsUnpriced?: boolean;
}

/**
 * Switchyard's recorded LLM usage as estate totals (SATL-102): UTC-day windows, notional (API
 * list-price equivalent) spend, never per ticket, project, session or prompt. Every figure is its
 * own Reading, so a window with no calls has a p95 that is `unavailable / no_samples`, never 0,
 * while a measured quiet day has calls, spend and tokens of a real 0.
 */
export interface LlmUsage {
  /** Calls since 00:00 UTC. */
  calls: Reading<number>;
  notionalUsd: {
    today: Reading<number>;
    sevenDay: Reading<number>;
    /** At least one model is unpriced, so both spend figures are a lower bound. */
    floor: boolean;
  };
  inputTokens: Reading<number>;
  outputTokens: Reading<number>;
  /** Approximate: a call-weighted mean of daily p95s of turn time, not API latency. */
  turnP95Ms: Reading<number>;
  /** Biggest first, `other` last. Empty when the 7 day total is 0: no split, never 0 percent. */
  models: LlmModelShare[];
  /** The producer hour the figures run to: Switchyard's last completed sweep. */
  producerSweepAt: string;
  /** When this collector last completed a run (the stale sentence's "since HH:MM"). */
  lastRunAt: string;
  /** Always not wired: the producer records finished calls, never failed ones (SWY-535). */
  errorRate: NotWired;
}

/** The lower row's panels (the design has no Practices or Evals KPI tile). */
export interface OverviewPanels {
  practiceCoverage: Reading<PracticeCoverage>;
  /** The PR reviewer card of `GET /api/evals` (SATL-164), copied, never recounted. */
  evals: Reading<PrReviewerEval>;
  /** The full-width LLM usage card, between the Services/The box row and the lower row. */
  llmUsage: Reading<LlmUsage>;
}

/** How the Traefik routers seen in the last day map to services (SATL-48). */
export interface TrafficAttribution {
  /** Distinct routers with samples in the read window. */
  routers: number;
  /**
   * Of those, routers that feed no target and that nobody declared intentional: a new router
   * shows up here. It narrows what it used to mean (feeds no target); `intentional` is additive.
   */
  unattributed: number;
  /**
   * Of those, routers that feed no target by declaration: an intentional row of the checked-in
   * table, or Traefik's own `internal` provider (a code rule nothing verifies). Counts only.
   */
  intentional: number;
}

export interface OverviewResponse {
  generatedAt: string;
  env: OverviewEnv;
  /** Counts of the services whose probe is in `env` (prod targets, dev targets, or both). */
  banner: Reading<Banner>;
  kpis: OverviewKpis;
  panels: OverviewPanels;
  /** Unattributed-router count: unavailable, never 0, when the access-log collector has nothing readable. */
  traffic: Reading<TrafficAttribution>;
  /** Attention first (unreachable, unhealthy, no data, unprobed, healthy), then by name. */
  services: ServiceRow[];
  box: BoxCard;
}
