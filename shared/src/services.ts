// The response of `GET /api/services/{name}` (SATL-30), shared by the server that builds it and the
// Service board (SATL-47) that draws it. Docs: docs/api.md.
//
// It reuses the Overview's reading union (`value` | `unprobed` | `not_wired` | `unavailable`) and
// its rule: a value with no data is NEVER a number. Dates are ISO 8601 strings.

import type { DeliveryState } from "./index";
import type {
  DevChip,
  NotWired,
  OverviewEnv,
  ProbedState,
  Reading,
  StatusReading,
  Unprobed,
} from "./overview";

/** The two availability windows, in the order the response carries them. */
export const AVAILABILITY_WINDOWS = { h24: { days: 1 }, d7: { days: 7 } } as const;

/**
 * Availability over a window from the probe's own state history. `unprobed` samples are neither up
 * nor down: they are left out of `percent` and show only in `coverage`, so a service nobody probes
 * cannot read 100%.
 */
export type AvailabilityValue =
  | {
      result: "percent";
      /** Healthy samples / probed samples * 100. Unhealthy and unreachable count as down. */
      percent: number;
      /** Probed samples / the samples the window should hold at the probe's interval, at most 1. */
      coverage: number;
      probedSamples: number;
      expectedSamples: number;
    }
  | {
      /** Less history exists than the window asks for: a statement, not a number. */
      result: "insufficient_history";
      daysAvailable: number;
      windowDays: number;
    };

export type AvailabilityReading = Reading<AvailabilityValue> | Unprobed;

export interface Availability {
  h24: AvailabilityReading;
  d7: AvailabilityReading;
}

/** One hour of a metric: a value, or a gap (never 0 for "nothing observed"). */
export type PointReading<T> =
  ({ kind: "value" } & T) | { kind: "unavailable"; reason: "no_samples" };

export interface TrafficPoint {
  /** Start of the UTC hour. */
  hour: string;
  /** The worst per-minute p95 of the hour (percentiles do not compose, so no hourly p95 is claimed). */
  p95: PointReading<{ ms: number; minutes: number }>;
  /** Mean requests per minute over the hour's minutes (summed across the service's routers). */
  requestRate: PointReading<{ perMinute: number; minutes: number }>;
}

export interface Traffic {
  /** Worst per-minute p95 over the last hour of data, as on the Overview. */
  p95: Reading<{ ms: number; windowMinutes: number }>;
  requestRate: Reading<{ perMinute: number; windowMinutes: number }>;
  /** 24 hourly points, oldest first, the last is the current partial hour. */
  series24h: Reading<TrafficPoint[]>;
  /** WebSocket upgrades over the 24 h: excluded from p95 and the rate, counted here. */
  wsUpgrades: Reading<{ count: number; windowHours: number }>;
  /** Always TRAFFIC_COVERAGE: what the columns count. */
  coverage: string;
}

export interface Restarts {
  count: number;
  /** A recreate resets Docker's counter, so this is never a lifetime figure. */
  scope: "since_recreate";
}

export interface Uptime {
  /** Seconds from the container's start to the sample the reading stands for. */
  seconds: number;
  startedAt: string;
}

/** One environment's face of the service. Present when `env` asks for it and a probe target exists. */
export interface ServiceEnvBlock {
  env: "prod" | "dev";
  /** The probe target and container this block was joined on (dev variants are `<name>-dev`). */
  target: string;
  status: StatusReading;
  /** Exactly as the service reported it: a `v` prefix stays, nothing is repaired. */
  identity: Reading<{ version: string | null; sha: string | null }>;
  availability: Availability;
  traffic: Traffic;
  restarts: Reading<Restarts>;
  uptime: Reading<Uptime>;
}

/** What a deploy marker is: the reporter's own claim, never an observation. */
export const DEPLOY_MARKER_BASIS = "reported_claim";

export interface DeployMarkers {
  /** Each marker is the caller-supplied `deployed_at` of a succeeded report, as the ledger stored it. */
  markers: Array<{ reportedAt: string; basis: typeof DEPLOY_MARKER_BASIS }>;
  windowHours: number;
}

export interface Pair<T> {
  prod: T;
  dev: T;
}

/** Prod beside dev. Only built when both are observed by the probe. */
export interface Comparison {
  health: Pair<ProbedState>;
  version: Pair<string | null>;
  /** The sha each service reported on its probe. */
  sha: Pair<string | null>;
  /** The OCI revision label of each running container (Docker), which can differ from what the service says. */
  imageRevision: Reading<Pair<string | null>>;
  lastReportedDeploy: Reading<ReportedDeploy>;
}

/**
 * The ledger keeps one reported-deploy time per service (the newest succeeded report in any
 * environment), so it cannot be split into prod and dev. It is a claim, not an observation.
 */
export interface ReportedDeploy {
  reportedAt: string;
  scope: "service";
  basis: typeof DEPLOY_MARKER_BASIS;
}

export interface DeliveryPanel {
  /** Every environment the ledger tracks for the service, by key. `state` is the ledger's own word. */
  environments: Array<{
    env: string;
    state: DeliveryState;
    version: string | null;
    sha: string | null;
  }>;
  /** Switchyard's `releases_ahead` / `ahead_since`; not comparable unless both ends are observed. */
  drift: Reading<DevChip>;
}

export interface ServiceResponse {
  generatedAt: string;
  name: string;
  env: OverviewEnv;
  prod?: ServiceEnvBlock;
  dev?: ServiceEnvBlock;
  /** From the ledger, whatever `env` is. Only when the ledger collector is available. */
  deploys: Reading<DeployMarkers>;
  comparison: Reading<Comparison>;
  delivery: Reading<DeliveryPanel>;
  /** Argosy watching now and Lyceum last seen arrive with SATL-32. */
  people: NotWired;
}
