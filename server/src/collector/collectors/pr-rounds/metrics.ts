/**
 * What `pr-rounds` stores (docs/collectors/pr-rounds.md). Window aggregates only: no pull request,
 * repository, branch or actor ever reaches a subject, a metric or a label.
 */
export const PR_ROUNDS_COLLECTOR = "pr-rounds";

export const PR_ROUNDS_WINDOWS = ["7d", "30d"] as const;
export type PrRoundsWindow = (typeof PR_ROUNDS_WINDOWS)[number];

/**
 * A series is (subject, metric) and labels are never part of the key, so the window has to be in
 * the subject or the two windows would collide at the same instant.
 */
export const prRoundsSubject = (window: PrRoundsWindow): string => `pr-review:${window}`;

export const PR_ROUNDS_METRIC = {
  prs: "prs",
  firstPassConverged: "first_pass_converged",
  exhausted: "exhausted",
  passes1: "passes_1",
  passes2: "passes_2",
  passes3: "passes_3",
  passes4: "passes_4",
  passes5plus: "passes_5plus",
  /**
   * Percentiles are read from the newest raw sample only. An hour of them in the rollup is a mean
   * or a max of percentiles, which is not a percentile.
   */
  tokensP50: "tokens_p50",
  tokensP90: "tokens_p90",
  tokensTotal: "tokens_total",
  unattributedCalls: "unattributed_calls",
  unattributedTokens: "unattributed_tokens",
} as const;

export const PR_ROUNDS_INTERVAL_MS = 60 * 60_000;
export const PR_ROUNDS_TIMEOUT_MS = 45_000;

/**
 * How old Switchyard's newest pr-review observation may be before a window is not believed. A
 * judgment: the estate reviews pull requests most days and 72 h spans a weekend. A stopped sweep and
 * an idle week look the same from here, so both read `unavailable` and neither reads 0 PRs.
 */
export const LATEST_OBSERVATION_MAX_AGE_MS = 72 * 60 * 60_000;
