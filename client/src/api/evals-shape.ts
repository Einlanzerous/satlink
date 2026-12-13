import { EVAL_WINDOWS } from "@satlink/shared";
import { num, rec, str } from "./overview-shape";

// A structural check of exactly what the Evals views dereference (same stance as
// overview-shape.ts): a body they would crash or draw a blank figure on is refused.

const share = (s: unknown): boolean =>
  rec(s) &&
  num(s.n) &&
  num(s.of) &&
  ((num(s.share) && s.reason === null) ||
    (s.share === null && (s.reason === "no_prs" || s.reason === "too_few_prs")));

const percentile = (v: unknown): boolean => v === null || num(v);

const window = (w: unknown, name: string): boolean =>
  rec(w) &&
  w.window === name &&
  num(w.prs) &&
  share(w.firstPassConverged) &&
  share(w.exhausted) &&
  rec(w.passes) &&
  [w.passes.one, w.passes.two, w.passes.three, w.passes.four, w.passes.fivePlus].every(num) &&
  rec(w.tokensPerPr) &&
  percentile(w.tokensPerPr.p50) &&
  percentile(w.tokensPerPr.p90) &&
  str(w.tokensPerPr.basis) &&
  num(w.tokensTotal) &&
  rec(w.unattributed) &&
  num(w.unattributed.calls) &&
  num(w.unattributed.tokens) &&
  str(w.coversFrom) &&
  str(w.latestObservationAt);

export const prReviewerEval = (v: unknown): boolean => {
  if (!rec(v) || !rec(v.windows)) return false;
  const windows = v.windows;
  return EVAL_WINDOWS.every((name) => window(windows[name], name));
};
