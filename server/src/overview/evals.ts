import type { EvalsResponse, PrReviewerEval, Reading } from "@satlink/shared";

/**
 * The Overview's Evals panel is the PR reviewer card of `GET /api/evals`, copied and never
 * recounted, so the two cannot disagree. `null` is a failed read, which costs this panel only.
 */
export function evalsReading(res: EvalsResponse | null): Reading<PrReviewerEval> {
  const reading = res?.cards[0].reading;
  // `unprobed` is in the card's type and never produced: nothing about a reviewer is a probe.
  if (reading === undefined || reading.kind === "unprobed") {
    return {
      kind: "unavailable",
      source: "pr-rounds",
      reason: "collector_error",
      asOf: null,
      stale: false,
    };
  }
  return reading;
}
