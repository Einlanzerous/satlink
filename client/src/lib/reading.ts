import type {
  Reading,
  TrendPoint,
  Unavailable,
  UnavailableReason,
  Unprobed,
} from "@satlink/shared";
import { formatTime } from "./format";

/** Every kind a reading can be. The views switch on this; the Service board reuses it. */
export type AnyReading<T> = Reading<T> | Unprobed;

/** A reason class in human words. Typed as a Record so a new reason is a compile error. */
export const REASON_TEXT: Record<UnavailableReason, string> = {
  collector_unavailable: "The collector could not read its source.",
  collector_error: "The collector's latest run failed.",
  switchyard_unreachable: "Switchyard could not be reached.",
  producer_stale: "Switchyard's transcript sweep is behind.",
  token_not_instance_wide: "Satlink's Switchyard token cannot see the whole estate.",
  collector_not_run: "The collector has not finished a run yet.",
  no_samples: "No sample in the last 24 hours.",
  not_in_source: "The source has nothing for this service.",
  not_comparable: "Dev and prod are not both observed.",
  unrecognised_value: "A newer collector wrote a value this build does not know.",
  collector_stale: "The task has not finished a run recently, so its last answer is not current.",
  source_unreadable: "The store could not be read for this just now.",
};

export interface ReadingText {
  /** Short name of the state, shown before the detail. Empty for a value (the slot draws it). */
  label: string;
  detail: string;
}

function unavailableDetail(r: Unavailable): string {
  const parts = [REASON_TEXT[r.reason]];
  if (r.lastGoodAt !== undefined) parts.push(`Last good ${formatTime(r.lastGoodAt)}.`);
  return parts.join(" ");
}

export function assertNever(value: never): never {
  throw new Error(`unhandled reading kind: ${JSON.stringify(value)}`);
}

/**
 * The time to name in a "stale, as of" mark, or null when the reading is not stale or has no
 * moment to name. Exhaustive for the same reason describeReading is.
 */
export function staleAsOf<T>(r: AnyReading<T>): string | null {
  switch (r.kind) {
    case "value":
    case "unprobed":
    case "unavailable":
      return r.stale && r.asOf !== null ? r.asOf : null;
    case "not_wired":
      return null;
    default:
      return assertNever(r);
  }
}

/**
 * The words for a reading of any kind. The `default` branch is the exhaustiveness check: add a
 * kind to the shared types and this stops compiling until it is handled here and in ReadingView.
 */
export function describeReading<T>(r: AnyReading<T>): ReadingText {
  switch (r.kind) {
    case "value":
      return { label: "", detail: "" };
    case "unprobed":
      return { label: "Unprobed", detail: "No health endpoint is registered." };
    case "not_wired":
      return { label: "Not wired", detail: `${r.note} Wired by ${r.ticket}.` };
    case "unavailable":
      return { label: "Unavailable", detail: unavailableDetail(r) };
    default:
      return assertNever(r);
  }
}

/** The chart's points: an hour with no probe is a gap (null), never a number. */
export function trendPoints(trend: TrendPoint[]): Array<number | null> {
  return trend.map((p) => {
    switch (p.kind) {
      case "value":
        return p.healthy;
      case "unavailable":
        return null;
      default:
        return assertNever(p);
    }
  });
}
