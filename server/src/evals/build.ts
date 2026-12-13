import {
  EVAL_WINDOWS,
  type EvalsResponse,
  type EvalWindow,
  type HarnessCard,
  type PrReviewerCard,
  type PrReviewWindow,
} from "@satlink/shared";
import {
  PR_ROUNDS_METRIC as M,
  prRoundsSubject,
} from "../collector/collectors/pr-rounds/metrics.js";
import { PR_ROUNDS_REASON } from "../collector/collectors/pr-rounds/reasons.js";
import { shareOf } from "../collector/collectors/pr-rounds/shares.js";
import type { CollectorStatus } from "../collector/status.js";
import { COLLECTOR, gateFor, noSamples, provenance } from "../overview/gate.js";
import { unrecognised } from "../overview/readings.js";
import type { PrRoundsRun } from "./read.js";

/** The Switchyard route's ticket: what a Switchyard without it is missing. */
const ROUTE_TICKET = "SWY-602";

/** Every harness of the design with no source. Each says what would give it one. */
const HARNESSES: readonly HarnessCard[] = [
  {
    id: "plan_reviewer",
    title: "Plan reviewer",
    reading: {
      kind: "not_wired",
      ticket: "SATL-38",
      note: "No rubric harness exists, so there is no score.",
    },
  },
  {
    id: "verifier",
    title: "Post-deploy verifier",
    reading: {
      kind: "not_wired",
      ticket: null,
      note: "No totals route in Switchyard; no verifications recorded yet. Agreement with a human also needs a recorded human verdict (SATL-38).",
    },
  },
  {
    id: "dispatch_agent",
    title: "dispatch-agent",
    reading: { kind: "not_wired", ticket: null, note: "No measure is defined yet." },
  },
  {
    id: "eidolon",
    title: "Eidolon suite",
    reading: { kind: "not_wired", ticket: null, note: "Eidolon publishes no results yet." },
  },
];

const count = (v: number) => Number.isSafeInteger(v) && v >= 0;

/** One window out of the run, `"missing"` when a figure is absent, `"invalid"` when one is not a count. */
function windowOf(run: PrRoundsRun, window: EvalWindow): PrReviewWindow | "missing" | "invalid" {
  const rows = new Map(
    run.rows.filter((r) => r.subject === prRoundsSubject(window)).map((r) => [r.metric, r]),
  );
  let missing = false;
  let invalid = false;
  const get = (metric: string): number => {
    const r = rows.get(metric);
    if (!r) missing = true;
    else if (!count(r.value)) invalid = true;
    return r?.value ?? NaN;
  };

  const prs = get(M.prs);
  const firstPass = get(M.firstPassConverged);
  const exhausted = get(M.exhausted);
  const passes = {
    one: get(M.passes1),
    two: get(M.passes2),
    three: get(M.passes3),
    four: get(M.passes4),
    fivePlus: get(M.passes5plus),
  };
  // Omitted by the collector with no PRs, and required with any: there is a median of one.
  const p50 = prs === 0 ? null : get(M.tokensP50);
  const p90 = prs === 0 ? null : get(M.tokensP90);
  const tokensTotal = get(M.tokensTotal);
  const unattributed = { calls: get(M.unattributedCalls), tokens: get(M.unattributedTokens) };
  const labels = rows.get(M.prs)?.labels;
  const coversFrom = labels?.covers_from;
  const latestObservationAt = labels?.latest_observation_at;

  if (missing || typeof coversFrom !== "string" || typeof latestObservationAt !== "string") {
    return "missing";
  }
  if (invalid) return "invalid";
  return {
    window,
    prs,
    firstPassConverged: shareOf(firstPass, prs),
    exhausted: shareOf(exhausted, prs),
    passes,
    tokensPerPr: { p50, p90, basis: "attributed rows only" },
    tokensTotal,
    unattributed,
    coversFrom,
    latestObservationAt,
  };
}

/**
 * The PR reviewer card from the newest `pr-rounds` run: the one function behind `GET /api/evals`
 * and the Overview's Evals panel. A closed gate hides what was stored earlier; a Switchyard without
 * the route is `not_wired`, which is a different statement from one that cannot be read.
 */
export function prReviewerReading(
  statuses: ReadonlyMap<string, CollectorStatus>,
  run: PrRoundsRun | null,
  now: Date,
): PrReviewerCard["reading"] {
  const last = statuses.get(COLLECTOR.prRounds)?.lastRun;
  if (last?.status === "unavailable" && last.reason === PR_ROUNDS_REASON.routeNotFound) {
    return {
      kind: "not_wired",
      ticket: ROUTE_TICKET,
      note: "Switchyard does not serve the PR-review rounds route.",
    };
  }
  const gate = gateFor(statuses, COLLECTOR.prRounds, run?.ts ?? null);
  if (!gate.open) return gate.reading;
  if (!run) return noSamples(gate);

  const windows = {} as Record<EvalWindow, PrReviewWindow>;
  for (const w of EVAL_WINDOWS) {
    const read = windowOf(run, w);
    if (read === "missing") return noSamples(gate);
    if (read === "invalid") return unrecognised(gate);
    windows[w] = read;
  }
  return { kind: "value", ...provenance(gate, run.ts, now), value: { windows } };
}

/** The whole response. Pure: the reads are done and the clock is passed in. */
export function buildEvals(
  statuses: ReadonlyMap<string, CollectorStatus>,
  run: PrRoundsRun | null,
  now: Date,
): EvalsResponse {
  const reading = prReviewerReading(statuses, run, now);
  return {
    ...(reading.kind === "value" ? { asOf: reading.asOf } : {}),
    cards: [
      { id: "pr_reviewer", title: "PR reviewer: cost and convergence", reading },
      ...HARNESSES,
    ],
  };
}
