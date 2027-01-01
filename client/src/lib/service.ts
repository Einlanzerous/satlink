import {
  DEFAULT_SERVICE_RANGE,
  SERVICE_RANGES,
  type AvailabilityValue,
  type BucketReading,
  type ChartPoint,
  type ChartWindow,
  type DeliveryState,
  type Restarts,
  type ServiceRange,
  type ServiceResponse,
  type StatusReading,
} from "@satlink/shared";
import { assertNever } from "./reading";
import { STATE_SPECS, type Tone } from "./state-spec";

/** The coverage as a whole percent, rounded DOWN: 49.9% observed must not read "50%". */
// The epsilon absorbs binary error (0.29 * 100 is 28.999...) without ever rounding up a real shortfall.
const floorTo = (x: number, scale: number): number => Math.floor(x * scale + 1e-9);

export const formatCoverage = (fraction: number): string => `${floorTo(fraction, 100)}%`;

/**
 * An availability percent that never rounds up into a claim it did not earn: 99.996 is
 * "99.99", and only an exact 100 reads "100".
 */
export function formatAvailability(percent: number): string {
  return percent >= 100 ? "100" : (floorTo(percent, 100) / 100).toFixed(2);
}

export interface AvailabilityText {
  /** The percentage, only for a `percent` result: the other two never carry one. */
  percent: string | null;
  note: string;
}

/** Exhaustive over `result`: a new kind of availability result does not compile until it is worded. */
export function describeAvailability(v: AvailabilityValue): AvailabilityText {
  switch (v.result) {
    case "percent":
      return {
        percent: formatAvailability(v.percent),
        note: `${formatCoverage(v.coverage)} of the window observed`,
      };
    case "insufficient_coverage":
      return { percent: null, note: `${formatCoverage(v.coverage)} of the window observed` };
    case "insufficient_history": {
      const days = Math.round(v.daysAvailable * 10) / 10;
      return { percent: null, note: `${days} ${days === 1 ? "day" : "days"} of history` };
    }
    default:
      return assertNever(v);
  }
}

/** The error-rate figure: a real but tiny share is "<0.01", never rounded down to 0. */
export function formatErrorPercent(percent: number, errors: number): string {
  if (errors > 0 && percent < 0.01) return "<0.01";
  return String(Math.round(percent * 100) / 100);
}

export const RESTARTS_SCOPE_TEXT: Record<Restarts["scope"], string> = {
  since_recreate: "since the container was last recreated",
};

/** The ledger's own state names in words; a Record so a new state is a compile error. */
export const DELIVERY_STATE_TEXT: Record<DeliveryState, string> = {
  observed: "Observed",
  claimed_not_confirmed: "Claimed, not confirmed",
  in_flight: "In flight",
  stopped_reporting: "Stopped reporting",
  failed: "Failed",
  rolled_back: "Rolled back",
  unreachable: "Unreachable",
  no_version: "No version",
  never_observed: "Never observed",
  not_probed: "Not probed",
};

/**
 * The tone of the dot beside the service's name. Only a current observation gets a state's colour:
 * a stale one, and every kind that is no observation, is the neutral hollow dot.
 */
export function statusDotTone(r: StatusReading): Tone {
  switch (r.kind) {
    case "value":
      return r.stale ? "neutral" : STATE_SPECS[r.value.state].tone;
    case "unprobed":
    case "unavailable":
    case "not_wired":
      return "neutral";
    default:
      return assertNever(r);
  }
}

/** The words for each range, in the card's title, the control and the empty deploy note. */
export const SERVICE_RANGE_LABEL: Record<ServiceRange, string> = {
  "1h": "1 h",
  "3h": "3 h",
  "24h": "24 h",
  "3d": "3 d",
};

/** The range a URL asks for: one of the four, anything else is the default (24 h). */
export const serviceRangeOf = (raw: unknown): ServiceRange =>
  SERVICE_RANGES.find((r) => r === raw) ?? DEFAULT_SERVICE_RANGE;

/**
 * Whether an answer is the one for the selected range. The plot and the deploy band are drawn only
 * for such an answer, so a kept answer for another range is never put under the new range's title.
 * The one place this is decided.
 */
export const answersRange = (data: ServiceResponse, selected: ServiceRange): boolean =>
  data.chartWindow.range === selected;

/** The bucket's unit in the chart's words: "min", "2 min", "15 min", "hour". */
export function bucketUnit(bucketSeconds: number): string {
  if (bucketSeconds === 3600) return "hour";
  if (bucketSeconds === 60) return "min";
  return `${bucketSeconds / 60} min`;
}

/** What one bucket's requests are: a rate, a gap (no sample), or not settled yet (never 0). */
export type BucketRequests =
  | { kind: "value"; perMinute: number; minutes: number; of: number }
  | { kind: "gap" }
  | { kind: "pending" };

/**
 * What the chart knows about 5xx for one bucket. 5xx is a subset of requests and the collector
 * writes a 5xx row only for a minute that had a request, so:
 * - `count`: a 5xx row exists;
 * - `none_no_requests`: requests were measured and were all zero, so there were provably no 5xx
 *   (a measured zero, drawn on the baseline);
 * - `not_recorded`: requests were measured and non-zero but no 5xx row came back, which proves
 *   nothing: the line breaks, it is never a zero;
 * - `no_data`: no requests sample for the bucket, so nothing is known;
 * - `pending`: no settled minute yet.
 */
export type BucketErrors =
  | { kind: "count"; count: number }
  | { kind: "none_no_requests" }
  | { kind: "not_recorded" }
  | { kind: "no_data" }
  | { kind: "pending" };

export interface BucketTraffic {
  at: string;
  requests: BucketRequests;
  errors: BucketErrors;
  /** The minutes a whole bucket holds, so `of` below it is a bucket still filling ("so far"). */
  full: number;
}

type Member<T> = BucketReading<T>;
const requestsOf = (
  p: Member<{ perMinute: number; minutes: number; of: number }>,
): BucketRequests => {
  switch (p.kind) {
    case "value":
      return { kind: "value", perMinute: p.perMinute, minutes: p.minutes, of: p.of };
    case "unavailable":
      switch (p.reason) {
        case "no_samples":
          return { kind: "gap" };
        case "pending":
          return { kind: "pending" };
        default:
          return assertNever(p.reason);
      }
    default:
      return assertNever(p);
  }
};

const errorsOf = (p: Member<{ count: number }>, requests: BucketRequests): BucketErrors => {
  switch (requests.kind) {
    // 5xx is a subset of requests: without a requests sample there is nothing to count against.
    case "pending":
      return { kind: "pending" };
    case "gap":
      return { kind: "no_data" };
    case "value":
      switch (p.kind) {
        case "value":
          return { kind: "count", count: p.count };
        case "unavailable":
          switch (p.reason) {
            case "pending":
              return { kind: "pending" };
            case "no_samples":
              return requests.perMinute === 0
                ? { kind: "none_no_requests" }
                : { kind: "not_recorded" };
            default:
              return assertNever(p.reason);
          }
        default:
          return assertNever(p);
      }
    default:
      return assertNever(requests);
  }
};

/** The chart's reading of each bucket. A gap is only a bucket with settled minutes and no requests sample. */
export function bucketTraffic(points: ChartPoint[], window: ChartWindow): BucketTraffic[] {
  return points.map((p): BucketTraffic => {
    const requests = requestsOf(p.requestRate);
    return {
      at: p.at,
      requests,
      errors: errorsOf(p.errors5xx, requests),
      full: window.bucketSeconds / 60,
    };
  });
}

/** The number to plot for a bucket's requests per minute, or null where the line must break. */
export function requestsValue(r: BucketRequests): number | null {
  switch (r.kind) {
    case "value":
      return r.perMinute;
    case "gap":
    case "pending":
      return null;
    default:
      return assertNever(r);
  }
}

/** The number to plot for a bucket's 5xx, or null where the line must break. */
export function errorsValue(e: BucketErrors): number | null {
  switch (e.kind) {
    case "count":
      return e.count;
    case "none_no_requests":
      return 0;
    case "not_recorded":
    case "no_data":
    case "pending":
      return null;
    default:
      return assertNever(e);
  }
}

/**
 * Where a reported deploy falls on the chart, 0 to 1 across the chart's window, or null when it is
 * outside it (or not a time): a marker is only drawn where it can be placed.
 */
export function markerFraction(reportedAt: string, window: ChartWindow): number | null {
  const from = Date.parse(window.from);
  const to = Date.parse(window.to);
  const at = Date.parse(reportedAt);
  if (Number.isNaN(from) || Number.isNaN(to) || Number.isNaN(at) || to <= from) return null;
  const f = (at - from) / (to - from);
  return f >= 0 && f <= 1 ? f : null;
}

/**
 * What the Traffic card's plot shows: `ready` only for an answer of the selected range. While the
 * range's own answer is on its way, or has not come, the card says so at the plot's height, and the
 * kept answer's plot (another range) is never drawn under this range's title. `flagged` is the
 * board's notice (4 failures in a row, or old data), which turns "loading" into "has not loaded".
 */
export type ChartState = "ready" | "loading" | "not_loaded";

export function chartState(
  data: ServiceResponse,
  selected: ServiceRange,
  flagged: boolean,
): ChartState {
  if (answersRange(data, selected)) return "ready";
  return flagged ? "not_loaded" : "loading";
}

/**
 * The deploy band of the chart, switched on its own reading (it is the ledger's, and fails apart from
 * the chart's): markers to draw, a value with none (the empty note names the range), or any other
 * kind, which is printed as "Deploy markers: <reason>" and is never an empty band.
 */
export type DeployBand =
  { kind: "markers"; reportedAt: string[] } | { kind: "none"; text: string } | { kind: "reading" };

export function deployBand(
  deploys: ServiceResponse["chartDeploys"],
  range: ServiceRange,
): DeployBand {
  switch (deploys.kind) {
    case "value":
      return deploys.value.markers.length === 0
        ? { kind: "none", text: `No reported deploy in the last ${SERVICE_RANGE_LABEL[range]}.` }
        : { kind: "markers", reportedAt: deploys.value.markers.map((m) => m.reportedAt) };
    case "not_wired":
    case "unavailable":
      return { kind: "reading" };
    default:
      return assertNever(deploys);
  }
}
