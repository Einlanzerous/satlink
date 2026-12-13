import type { UnavailableReason } from "@satlink/shared";
import { switchyardReasonKind } from "../../../lib/switchyard-client";
import { SWITCHYARD_KIND_CLASS } from "../../../lib/switchyard-reason-class";

/** Every `unavailable` reason this collector adds to the Switchyard client's own. Closed. */
export const PR_ROUNDS_REASON = {
  routeNotFound: "route not found",
  notInstanceWide: "token is not instance-wide",
  noObservation: "no pr-review observation recorded",
  observationStale: "newest pr-review observation is older than 72h",
  observationAhead: "newest pr-review observation is ahead of the store clock",
  countsDisagree: "counts disagree",
} as const;

const PHRASE_CLASS: Record<
  (typeof PR_ROUNDS_REASON)[keyof typeof PR_ROUNDS_REASON],
  UnavailableReason
> = {
  // The Evals reading draws this one `not_wired` before it asks for a class.
  [PR_ROUNDS_REASON.routeNotFound]: "collector_unavailable",
  [PR_ROUNDS_REASON.notInstanceWide]: "token_not_instance_wide",
  [PR_ROUNDS_REASON.noObservation]: "producer_stale",
  [PR_ROUNDS_REASON.observationStale]: "producer_stale",
  // Switchyard answered and its sweep is not behind, so neither of the above would be true.
  [PR_ROUNDS_REASON.observationAhead]: "collector_unavailable",
  [PR_ROUNDS_REASON.countsDisagree]: "collector_unavailable",
};

/** The API class of a stored `pr-rounds` reason; an unknown phrase is `collector_unavailable`. */
export function prRoundsReasonClass(reason: string | null): UnavailableReason {
  if (reason === null) return "collector_unavailable";
  const phrase = (PHRASE_CLASS as Record<string, UnavailableReason | undefined>)[reason];
  if (phrase) return phrase;
  const kind = switchyardReasonKind(reason);
  return kind ? SWITCHYARD_KIND_CLASS[kind] : "collector_unavailable";
}
