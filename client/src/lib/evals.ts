import type { EvalShare, PrReviewWindow } from "@satlink/shared";
import { formatCount, formatPercent, formatTokens } from "./format";
import { assertNever } from "./reading";

// The words for the PR reviewer's figures, shared by the Overview panel and the Evals board so the
// two cannot word one number differently.

export interface ShareText {
  /** The percentage, or null when there are too few pull requests to state one. */
  percent: string | null;
  /** The count the percentage is of. Always drawn. */
  count: string;
}

export function shareText(s: EvalShare): ShareText {
  const count = `${formatCount(s.n)} of ${formatCount(s.of)}`;
  if (s.share !== null) return { percent: formatPercent(s.share), count };
  const { reason } = s;
  switch (reason) {
    case "no_prs":
      return { percent: null, count: "no PRs in window" };
    case "too_few_prs":
      return { percent: null, count: `${count}, too few for a percentage` };
    default:
      return assertNever(reason);
  }
}

/** A share on one line: "43% (6 of 14)", or only the words when there is no percentage. */
export function shareLine(s: EvalShare): string {
  const { percent, count } = shareText(s);
  return percent === null ? count : `${percent} (${count})`;
}

/** A percentile of nothing is said in words, never as 0. */
export const percentileText = (tokens: number | null): string =>
  tokens === null ? "no PRs" : formatTokens(tokens);

export function unattributedText(w: PrReviewWindow): string {
  const { calls, tokens } = w.unattributed;
  return `${formatCount(calls)} reviewer calls (${formatTokens(tokens)} tokens) carried no PR and are in none of these figures.`;
}
