import type {
  AvailabilityValue,
  DeliveryState,
  PointReading,
  Restarts,
  TrafficPoint,
} from "@satlink/shared";
import { assertNever } from "./reading";

const HOUR_MS = 3_600_000;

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

export type HourMetric = "requestRate" | "p95" | "errors5xx";

function pointNumber<T>(p: PointReading<T>, pick: (v: T) => number): number | null {
  switch (p.kind) {
    case "value":
      return pick(p);
    case "unavailable":
      return null;
    default:
      return assertNever(p);
  }
}

/** One number per hour, or null for an hour with no sample: a gap is never 0. */
export function hourlyValues(series: TrafficPoint[], metric: HourMetric): Array<number | null> {
  return series.map((p) => {
    switch (metric) {
      case "requestRate":
        return pointNumber(p.requestRate, (v) => v.perMinute);
      case "p95":
        return pointNumber(p.p95, (v) => v.ms);
      case "errors5xx":
        return pointNumber(p.errors5xx, (v) => v.count);
      default:
        return assertNever(metric);
    }
  });
}

/**
 * Where a reported deploy falls on the chart, 0 to 1 across the series' hours, or null when it is
 * outside them (or not a time): a marker is only drawn where it can be placed.
 */
export function markerFraction(reportedAt: string, series: TrafficPoint[]): number | null {
  const first = series[0];
  if (first === undefined) return null;
  const start = Date.parse(first.hour);
  const at = Date.parse(reportedAt);
  if (Number.isNaN(start) || Number.isNaN(at)) return null;
  const f = (at - start) / (series.length * HOUR_MS);
  return f >= 0 && f <= 1 ? f : null;
}
