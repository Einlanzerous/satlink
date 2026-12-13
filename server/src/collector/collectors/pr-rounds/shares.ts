import type { EvalShare } from "@satlink/shared";

/**
 * The shares of the PR-reviewer figures. The counts and their definitions are Switchyard's
 * (docs/pr-review-rounds.md there); this only decides when a percentage may be stated, and keeps
 * the denominator beside it.
 */

/** Below this many pull requests a percentage is noise, so only the counts are stated. */
export const MIN_PRS_FOR_SHARE = 5;

export function shareOf(n: number, of: number): EvalShare {
  if (of === 0) return { n, of, share: null, reason: "no_prs" };
  if (of < MIN_PRS_FOR_SHARE) return { n, of, share: null, reason: "too_few_prs" };
  return { n, of, share: n / of, reason: null };
}
