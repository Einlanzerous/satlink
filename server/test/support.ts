import type { CollectorStatusSource, CollectorSummary } from "../src/collector/status";

export const EMPTY_SUMMARY: CollectorSummary = {
  total: 0,
  ok: 0,
  unavailable: 0,
  error: 0,
  stale: 0,
};

/** A status source with nothing registered, for tests that are not about collectors. */
export const noCollectors: CollectorStatusSource = {
  list: async () => [],
  summary: async () => EMPTY_SUMMARY,
};
