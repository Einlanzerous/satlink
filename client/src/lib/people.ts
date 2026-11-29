import type { PeopleMeasure } from "@satlink/shared";

/**
 * What each count means, in the words the board prints next to the number. A Record over the
 * union, so a new measure is a compile error here rather than a number with no label.
 */
export const MEASURE_LABEL: Record<PeopleMeasure, string> = {
  watching_now: "watching now",
  active_last_15m: "active in the last 15 minutes",
};

/** The app that reports each measure. */
export const MEASURE_APP: Record<PeopleMeasure, string> = {
  watching_now: "Argosy",
  active_last_15m: "Lyceum",
};

/**
 * Which measure a service's own page carries, by service name: the same two names the server
 * joins on (`PEOPLE_SOURCES`). Any other service has none, so its tile says so and draws no number.
 */
export function measureOfService(service: string): PeopleMeasure | null {
  switch (service) {
    case "argosy":
      return "watching_now";
    case "lyceum":
      return "active_last_15m";
    default:
      return null;
  }
}
