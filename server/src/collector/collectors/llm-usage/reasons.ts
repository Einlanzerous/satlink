import type { UnavailableReason } from "@satlink/shared";
import { switchyardReasonKind } from "../../../lib/switchyard-client";
import { SWITCHYARD_KIND_CLASS } from "../../../lib/switchyard-reason-class";

/**
 * Every `unavailable` reason this collector adds to the client's own taxonomy. A closed table: the
 * Overview gate matches a stored reason against it and reports a class, never the text, and a
 * phrase it does not know stays `collector_unavailable`.
 */
export const LLM_REASON = {
  producerStale: "producer sweep stale",
  producerNeverSwept: "producer never swept",
  producerNotOk: "producer status not ok",
  healthzUnreadable: "healthz unreadable",
  notInstanceWide: "token is not instance-wide",
  readsDisagree: "reads disagree",
  valueOutOfRange: "value out of range",
} as const;

const PHRASE_CLASS: Record<(typeof LLM_REASON)[keyof typeof LLM_REASON], UnavailableReason> = {
  [LLM_REASON.producerStale]: "producer_stale",
  [LLM_REASON.producerNeverSwept]: "producer_stale",
  [LLM_REASON.producerNotOk]: "producer_stale",
  [LLM_REASON.healthzUnreadable]: "switchyard_unreachable",
  [LLM_REASON.notInstanceWide]: "token_not_instance_wide",
  // Switchyard answered, so "unreachable" would be false; no design sentence names these two.
  [LLM_REASON.readsDisagree]: "collector_unavailable",
  [LLM_REASON.valueOutOfRange]: "collector_unavailable",
};

/** The Overview class of a stored `llm-usage` reason; an unknown phrase is `collector_unavailable`. */
export function llmUsageReasonClass(reason: string | null): UnavailableReason {
  if (reason === null) return "collector_unavailable";
  const phrase = (PHRASE_CLASS as Record<string, UnavailableReason | undefined>)[reason];
  if (phrase) return phrase;
  const kind = switchyardReasonKind(reason);
  return kind ? SWITCHYARD_KIND_CLASS[kind] : "collector_unavailable";
}
