import { EVAL_WINDOWS, HARNESS_IDS, type EvalsResponse } from "@satlink/shared";
import { num, reading, rec, str } from "./overview-shape";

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

const prCard = (c: unknown): boolean =>
  rec(c) && c.id === "pr_reviewer" && str(c.title) && reading(c.reading, prReviewerEval, true);

const harnessCard = (c: unknown): boolean =>
  rec(c) &&
  HARNESS_IDS.some((id) => id === c.id) &&
  str(c.title) &&
  rec(c.reading) &&
  c.reading.kind === "not_wired" &&
  (c.reading.ticket === null || str(c.reading.ticket)) &&
  str(c.reading.note);

export function isEvals(body: unknown): body is EvalsResponse {
  if (!rec(body) || !Array.isArray(body.cards)) return false;
  const [first, ...rest] = body.cards;
  return prCard(first) && rest.every(harnessCard);
}
