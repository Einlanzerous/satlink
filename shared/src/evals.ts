// The response of `GET /api/evals` (SATL-164), shared by the server that builds it and the Overview
// panel and Evals board that draw it. Docs: docs/api.md.
//
// The Overview's rule holds here: a value with no data is never a number, and a percentage never
// travels without the count it is of.

import type { NotWired, Reading, Unprobed } from "./overview";

/** `share` is null, with the reason, when there are too few pull requests to state a percentage. */
export type EvalShare = { n: number; of: number } & (
  { share: number; reason: null } | { share: null; reason: "no_prs" | "too_few_prs" }
);

export const EVAL_WINDOWS = ["7d", "30d"] as const;
export type EvalWindow = (typeof EVAL_WINDOWS)[number];

/** The PR reviewer over one trailing window. Definitions: docs/collectors/pr-rounds.md. */
export interface PrReviewWindow {
  window: EvalWindow;
  prs: number;
  /** One pass, neither out of turns nor malfunctioning. Not "approved": that is not recorded. */
  firstPassConverged: EvalShare;
  /** The reviewer ran out of turns. Not "failed to converge". */
  exhausted: EvalShare;
  /** Pull requests by number of passes; they sum to `prs`. */
  passes: { one: number; two: number; three: number; four: number; fivePlus: number };
  /** Null only when `prs` is 0. A lower bound: rows with no PR are in `unattributed` instead. */
  tokensPerPr: { p50: number | null; p90: number | null; basis: "attributed rows only" };
  tokensTotal: number;
  /** Reviewer calls in the window that carry no PR, and their tokens. In no PR's figures. */
  unattributed: { calls: number; tokens: number };
  /** From when the window is complete; later than its start when retention is shorter. */
  coversFrom: string;
  /** The newest pr-review observation Switchyard held when this was read. */
  latestObservationAt: string;
}

export interface PrReviewerEval {
  windows: Record<EvalWindow, PrReviewWindow>;
}

export const HARNESS_IDS = ["plan_reviewer", "verifier", "dispatch_agent", "eidolon"] as const;
export type HarnessId = (typeof HARNESS_IDS)[number];

/** A harness with no source. `ticket` is null when nobody has filed the work yet. */
export type HarnessNotWired = Omit<NotWired, "ticket"> & { ticket: string | null };

export interface PrReviewerCard {
  id: "pr_reviewer";
  title: string;
  /** This build never says `unprobed` (nothing here is a probe); the client still handles it. */
  reading: Reading<PrReviewerEval> | Unprobed;
}

export interface HarnessCard {
  id: HarnessId;
  title: string;
  reading: HarnessNotWired;
}

export interface EvalsResponse {
  /** When the PR reviewer figures were read, when there are any. */
  asOf?: string;
  cards: [PrReviewerCard, ...HarnessCard[]];
}
