import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { EvalsResponse, PrReviewerEval } from "@satlink/shared";
import { PR_ROUNDS_REASON as REASON } from "../../src/collector/collectors/pr-rounds/reasons";
import { buildEvals } from "../../src/evals/build";
import type { PrRoundsRun } from "../../src/evals/read";
import { evalsReading } from "../../src/overview/evals";
import { collectorStatus } from "../support";

// Pure: a status, one run's rows and a clock in, the response out. No database, no env.

const HOUR = 3_600_000;
const NOW = new Date("2026-12-06T16:30:00.000Z");
const fixture = JSON.parse(
  readFileSync(join(import.meta.dir, "fixtures/pr-rounds/rounds-openapi-7d.json"), "utf8"),
) as Record<string, number | string>;

/** The rows `pr-rounds` stores for one answer (the collector test pins that mapping). */
function rowsFor(window: "7d" | "30d", over: Record<string, number | null> = {}) {
  const v: Record<string, number | null> = {
    prs: 14,
    first_pass_converged: 6,
    exhausted: 1,
    passes_1: 7,
    passes_2: 3,
    passes_3: 2,
    passes_4: 1,
    passes_5plus: 1,
    tokens_p50: 412000,
    tokens_p90: 1930000,
    tokens_total: 6120000,
    unattributed_calls: 38,
    unattributed_tokens: 210000,
    ...over,
  };
  return Object.entries(v)
    .filter((e): e is [string, number] => e[1] !== null)
    .map(([metric, value]) => ({
      subject: `pr-review:${window}`,
      metric,
      value,
      labels:
        metric === "prs"
          ? {
              covers_from: String(fixture.covers_from),
              latest_observation_at: String(fixture.latest_observation_at),
            }
          : null,
    }));
}
const run = (
  over: Record<string, number | null> = {},
  ts = new Date(NOW.getTime() - 60_000),
): PrRoundsRun => ({ ts, rows: [...rowsFor("7d", over), ...rowsFor("30d", over)] });

const ok = (over: Parameters<typeof collectorStatus>[1] = {}) =>
  new Map([
    ["pr-rounds", collectorStatus("pr-rounds", { intervalMs: HOUR, finishedAt: NOW, ...over })],
  ]);

const card = (r: EvalsResponse) => r.cards[0].reading;
function value(r: EvalsResponse): PrReviewerEval {
  const reading = card(r);
  if (reading.kind !== "value") throw new Error(`not a value: ${reading.kind}`);
  return reading.value;
}

describe("evals: the PR reviewer card", () => {
  test("both windows, each share beside its count, and what carries no PR", () => {
    const res = buildEvals(ok(), run(), NOW);
    const w = value(res).windows["7d"];
    expect(w).toEqual({
      window: "7d",
      prs: 14,
      firstPassConverged: { n: 6, of: 14, share: 6 / 14, reason: null },
      exhausted: { n: 1, of: 14, share: 1 / 14, reason: null },
      passes: { one: 7, two: 3, three: 2, four: 1, fivePlus: 1 },
      tokensPerPr: { p50: 412000, p90: 1930000, basis: "attributed rows only" },
      tokensTotal: 6120000,
      unattributed: { calls: 38, tokens: 210000 },
      coversFrom: String(fixture.covers_from),
      latestObservationAt: String(fixture.latest_observation_at),
    });
    expect(value(res).windows["30d"].window).toBe("30d");
    expect(res.asOf).toBe(new Date(NOW.getTime() - 60_000).toISOString());
  });

  test("no PRs: every share and percentile is absent with a reason, never 0%", () => {
    const none = {
      prs: 0,
      first_pass_converged: 0,
      exhausted: 0,
      passes_1: 0,
      passes_2: 0,
      passes_3: 0,
      passes_4: 0,
      passes_5plus: 0,
      tokens_p50: null,
      tokens_p90: null,
      tokens_total: 0,
    };
    const w = value(buildEvals(ok(), run(none), NOW)).windows["7d"];
    expect(w.exhausted).toEqual({ n: 0, of: 0, share: null, reason: "no_prs" });
    expect(w.firstPassConverged.share).toBeNull();
    expect(w.tokensPerPr).toMatchObject({ p50: null, p90: null });
  });

  test("below the minimum the counts stand alone", () => {
    const few = { prs: 4, first_pass_converged: 2, exhausted: 0 };
    const w = value(buildEvals(ok(), run(few), NOW)).windows["7d"];
    expect(w.firstPassConverged).toEqual({ n: 2, of: 4, share: null, reason: "too_few_prs" });
  });

  test("stale only past two intervals, and it says as of when", () => {
    const at = (age: number) => card(buildEvals(ok(), run({}, new Date(NOW.getTime() - age)), NOW));
    expect(at(2 * HOUR)).toMatchObject({ kind: "value", stale: false });
    expect(at(2 * HOUR + 1)).toMatchObject({
      kind: "value",
      stale: true,
      asOf: new Date(NOW.getTime() - 2 * HOUR - 1).toISOString(),
    });
  });

  test("a failed latest run hides the figures and reports the last good one", () => {
    const res = buildEvals(ok({ run: "unavailable", reason: REASON.countsDisagree }), run(), NOW);
    expect(res.asOf).toBeUndefined();
    expect(card(res)).toEqual({
      kind: "unavailable",
      source: "pr-rounds",
      reason: "collector_unavailable",
      asOf: NOW.toISOString(),
      stale: false,
      lastGoodAt: new Date(NOW.getTime() - 60_000).toISOString(),
    });
  });

  test.each([
    [REASON.notInstanceWide, "token_not_instance_wide"],
    [REASON.observationStale, "producer_stale"],
    [REASON.noObservation, "producer_stale"],
    [REASON.observationAhead, "collector_unavailable"],
    ["Switchyard answered HTTP 503", "switchyard_unreachable"],
    ["something new", "collector_unavailable"],
  ])("%s is the class %s, never the text", (reason, expected) => {
    const res = buildEvals(ok({ run: "unavailable", reason }), null, NOW);
    expect(card(res)).toMatchObject({ kind: "unavailable", reason: expected });
    expect(JSON.stringify(res)).not.toContain(reason);
  });

  test("never run, errored, not registered and no sample are each said, none as a number", () => {
    expect(card(buildEvals(ok({ run: "never" }), null, NOW))).toMatchObject({
      reason: "collector_not_run",
    });
    expect(card(buildEvals(ok({ run: "error" }), null, NOW))).toMatchObject({
      reason: "collector_error",
    });
    expect(card(buildEvals(ok(), null, NOW))).toMatchObject({ reason: "no_samples" });
    expect(card(buildEvals(new Map(), run(), NOW))).toEqual({
      kind: "not_wired",
      ticket: "SATL-163",
      note: "collector pr-rounds is not registered",
    });
  });

  test("a Switchyard without the route is not wired, naming its ticket", () => {
    const res = buildEvals(ok({ run: "unavailable", reason: REASON.routeNotFound }), run(), NOW);
    expect(card(res)).toMatchObject({ kind: "not_wired", ticket: "SWY-602" });
  });

  test("a run with a figure missing or not a count is not drawn", () => {
    expect(card(buildEvals(ok(), run({ exhausted: null }), NOW))).toMatchObject({
      reason: "no_samples",
    });
    expect(card(buildEvals(ok(), run({ tokens_p50: null }), NOW))).toMatchObject({
      reason: "no_samples",
    });
    expect(card(buildEvals(ok(), run({ prs: 1.5 }), NOW))).toMatchObject({
      reason: "unrecognised_value",
    });
  });
});

describe("evals: the other cards", () => {
  const res = buildEvals(ok(), run(), NOW);

  test("every other harness is not wired, says why and carries no number", () => {
    const rest = res.cards.slice(1);
    expect(rest.map((c) => c.id)).toEqual([
      "plan_reviewer",
      "verifier",
      "dispatch_agent",
      "eidolon",
    ]);
    for (const c of rest) {
      expect(c.reading.kind).toBe("not_wired");
      expect((c.reading as { note: string }).note.length).toBeGreaterThan(0);
      expect(c.reading).not.toHaveProperty("value");
    }
  });

  test("nothing here is ever unprobed, and no bakeoff is listed", () => {
    const text = JSON.stringify(res);
    expect(text).not.toContain("unprobed");
    expect(text).not.toMatch(/bakeoff/i);
  });
});

describe("evals: the Overview panel", () => {
  test("is the card's own reading", () => {
    const res = buildEvals(ok(), run(), NOW);
    expect(evalsReading(res)).toEqual(card(res) as never);
  });

  test("a failed read is unavailable, not a number", () => {
    expect(evalsReading(null)).toMatchObject({ kind: "unavailable", reason: "collector_error" });
  });
});
