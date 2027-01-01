// The response of `GET /api/services/{name}` (SATL-30), shared by the server that builds it and the
// Service board (SATL-47) that draws it. Docs: docs/api.md.
//
// It reuses the Overview's reading union (`value` | `unprobed` | `not_wired` | `unavailable`) and
// its rule: a value with no data is NEVER a number. Dates are ISO 8601 strings.

import type { DeliveryState } from "./index";
import type {
  ActiveCount,
  DevChip,
  OverviewEnv,
  ProbedState,
  Reading,
  StatusReading,
  Unprobed,
} from "./overview";

/** The availability windows, in the order the response carries them. */
export const AVAILABILITY_WINDOWS = {
  h24: { days: 1 },
  d7: { days: 7 },
  d30: { days: 30 },
} as const;
export type AvailabilityWindow = keyof typeof AVAILABILITY_WINDOWS;

/**
 * A window whose probed samples cover less than this fraction of what it should hold has no
 * percentage. Half is the line between "most of the window was observed" and "a few minutes of it
 * were": below it a figure such as 100% would stand on a sliver and read as a week of uptime.
 * A coverage of exactly this is enough.
 */
export const AVAILABILITY_MIN_COVERAGE = 0.5;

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
    }
  | {
      /**
       * The history is long enough but probed samples cover less than AVAILABILITY_MIN_COVERAGE of
       * the window (gaps, or mostly `unprobed`): there is no percentage, only what was seen.
       */
      result: "insufficient_coverage";
      coverage: number;
      probedSamples: number;
      expectedSamples: number;
    };

export type AvailabilityReading = Reading<AvailabilityValue> | Unprobed;

export type Availability = Record<AvailabilityWindow, AvailabilityReading>;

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
  /**
   * 5xx responses in the hour. The collector writes `errors_5xx` only for a minute that had a
   * request, so an hour with none (idle, or a gap) is a gap here, never 0.
   */
  errors5xx: PointReading<{ count: number }>;
}

/** The ranges the chart offers (SATL-66 row 1), oldest-first in the control. */
export const SERVICE_RANGES = ["1h", "3h", "24h", "3d"] as const;
export type ServiceRange = (typeof SERVICE_RANGES)[number];
export const DEFAULT_SERVICE_RANGE: ServiceRange = "24h";

/** The chart grain of each range: `buckets` of `bucketSeconds`, the last one still filling (as BOX_RANGE_SPECS). */
export const SERVICE_RANGE_SPECS: Record<ServiceRange, { bucketSeconds: number; buckets: number }> =
  {
    "1h": { bucketSeconds: 60, buckets: 60 },
    "3h": { bucketSeconds: 120, buckets: 90 },
    "24h": { bucketSeconds: 900, buckets: 96 },
    "3d": { bucketSeconds: 3600, buckets: 72 },
  };

/**
 * The chart reads only minutes whose start is at least this old. It covers a normally running
 * collector (the run that stores a minute starts by 3 min 6 s after it begins and may spend its
 * 50 s collect timeout), not a worst case: a slow write, a quiet log or a catch-up after downtime
 * still store a minute later, and it then shows as a gap that fills. A unit test holds this above
 * the collector's own figure.
 */
export const SERVICE_CHART_SETTLE_MS = 5 * 60_000;

/**
 * One metric of one chart bucket: a value, or nothing. `no_samples` is a gap, `pending` is a
 * bucket with no settled minute yet; neither is ever a 0.
 */
export type BucketReading<T> =
  ({ kind: "value" } & T) | { kind: "unavailable"; reason: "no_samples" | "pending" };

export interface ChartPoint {
  /** Start of the bucket (UTC). */
  at: string;
  /** The worst per-minute p95 of the bucket's settled minutes; percentiles do not compose. */
  p95: BucketReading<{ ms: number; minutes: number }>;
  /**
   * Requests of all the service's routers in the bucket over the minutes observed (the largest
   * count of `requests` samples of any one router). `of` is the bucket's settled minutes, so
   * `minutes < of` is an incomplete bucket.
   */
  requestRate: BucketReading<{ perMinute: number; minutes: number; of: number }>;
  /**
   * 5xx responses in the bucket. The collector writes `errors_5xx` only for a minute that had a
   * request: a gap here is a provable zero when the requests sum to 0 and "not recorded" when
   * they do not.
   */
  errors5xx: BucketReading<{ count: number }>;
}

/** The chart's window, from the validated range: the first bucket's start and the last bucket's end. */
export interface ChartWindow {
  range: ServiceRange;
  from: string;
  to: string;
  bucketSeconds: number;
}

export interface ChartDeploys {
  /** Markers inside the chart window, each the reporter's own claim. */
  markers: Array<{ reportedAt: string; basis: typeof DEPLOY_MARKER_BASIS }>;
}

export interface Traffic {
  /** The chart: buckets of the selected range, oldest first, the last one still filling. */
  chart: Reading<ChartPoint[]>;
  /** Worst per-minute p95 over the last hour of data, as on the Overview. */
  p95: Reading<{ ms: number; windowMinutes: number }>;
  requestRate: Reading<{ perMinute: number; windowMinutes: number }>;
  /** 24 hourly points, oldest first, the last is the current partial hour. */
  series24h: Reading<TrafficPoint[]>;
  /**
   * 5xx over requests for the 24 h, as a percentage. `unavailable` when there were no requests or
   * no `errors_5xx` samples: no traffic is not a 0% error rate.
   */
  errorRate: Reading<{
    percent: number;
    errors: number;
    requests: number;
    windowHours: number;
  }>;
  /**
   * WebSocket upgrades over the 24 h: excluded from p95 and the rate, counted here. The count is
   * over the minutes Traefik was observed (`coveredMinutes` of `windowMinutes`), so a collector gap
   * makes it a lower bound and says so.
   */
  wsUpgrades: Reading<{
    count: number;
    windowHours: number;
    coveredMinutes: number;
    windowMinutes: number;
  }>;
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
  /** Each marker is the stored `deployed_at` of a succeeded report: the reporter's time when sent, the ingest time when omitted. */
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
  /** The chart's own deploy markers: the ledger's claims inside `chartWindow`, failing independently of `traffic.chart`. */
  chartDeploys: Reading<ChartDeploys>;
  /** The window the chart's buckets and markers are for, whatever either reading's kind. */
  chartWindow: ChartWindow;
  comparison: Reading<Comparison>;
  delivery: Reading<DeliveryPanel>;
  /**
   * Argosy's "watching now" on the `argosy` service, Lyceum's "active in the last 15 minutes" on
   * `lyceum`; every other service has no such source (`not_in_source`, never 0).
   */
  people: Reading<ActiveCount>;
}
