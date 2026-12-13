import { z } from "zod";
import { MAX_ABS_VALUE } from "../../../store/types";
import type { PrRoundsWindow } from "./metrics";

// Switchyard SWY-602, `GET /v1/stats/llm/pr-review-rounds`. Unknown keys are stripped rather than
// refused: the contract is additive-only, and stripping is what keeps a field this collector never
// asked for (a PR reference, say) from being held at all.

const Count = z.number().int().min(0).max(MAX_ABS_VALUE);
const Instant = z.iso.datetime();

export const PrRoundsSchema = (window: PrRoundsWindow) =>
  z.object({
    window: z.literal(window),
    since: Instant,
    until: Instant,
    covers_from: Instant,
    latest_observation_at: Instant.nullable(),
    scope: z.enum(["instance_wide", "restricted"]),
    prs: Count,
    first_pass_converged: Count,
    exhausted: Count,
    passes_1: Count,
    passes_2: Count,
    passes_3: Count,
    passes_4: Count,
    passes_5plus: Count,
    tokens_p50: Count.nullable(),
    tokens_p90: Count.nullable(),
    tokens_total: Count,
    unattributed_calls: Count,
    unattributed_tokens: Count,
  });

export type PrRounds = z.infer<ReturnType<typeof PrRoundsSchema>>;

/** The invariants the route states. An answer that breaks one is not drawn in part. */
export function countsAgree(r: PrRounds): boolean {
  const buckets = r.passes_1 + r.passes_2 + r.passes_3 + r.passes_4 + r.passes_5plus;
  const percentiles =
    r.prs === 0
      ? r.tokens_p50 === null && r.tokens_p90 === null && r.tokens_total === 0
      : r.tokens_p50 !== null && r.tokens_p90 !== null && r.tokens_p50 <= r.tokens_p90;
  return (
    buckets === r.prs &&
    r.first_pass_converged <= r.passes_1 &&
    r.exhausted <= r.prs &&
    r.first_pass_converged + r.exhausted <= r.prs &&
    percentiles &&
    (r.unattributed_calls > 0 || r.unattributed_tokens === 0) &&
    Date.parse(r.covers_from) >= Date.parse(r.since)
  );
}
