import type { LlmModelShare, LlmUsage, Reading } from "@satlink/shared";
import {
  LLM_METRIC,
  LLM_SUBJECT,
  MODEL_SUBJECT_PREFIX,
  OTHER_SUBJECT,
} from "../collector/collectors/llm-usage/metrics.js";
import { noSamples, provenance, type Gate } from "./gate.js";
import { unrecognised } from "./readings.js";
import type { LlmUsageRun } from "./types.js";

const NOT_WIRED_ERROR_RATE: LlmUsage["errorRate"] = {
  kind: "not_wired",
  ticket: "SWY-535",
  note: "Switchyard records calls that finished, never ones that failed, so a rate would read 0%",
};

const valid = (v: number) => Number.isFinite(v) && v >= 0;

/**
 * The LLM usage card (SATL-102) from the newest `llm-usage` run, read as one consistent snapshot so
 * a model that left the top set, or a p95 left out of a no-calls run, cannot survive from an older
 * run. A closed gate hides everything (the gate says why); a stale one keeps its figures and says
 * so. Each figure is its own reading: the p95 of a window with no calls is `unavailable`, never 0,
 * while a quiet day's calls, spend and tokens are real zeros the collector wrote past its guards.
 */
export function llmUsageReading(gate: Gate, run: LlmUsageRun | null, now: Date): Reading<LlmUsage> {
  if (!gate.open) return gate.reading;
  if (!run || gate.lastRunAt === null) return noSamples(gate);
  const prov = provenance(gate, run.ts, now);

  const find = (metric: string) =>
    run.rows.find((r) => r.subject === LLM_SUBJECT && r.metric === metric);
  const figure = (metric: string): Reading<number> => {
    const r = find(metric);
    if (!r) return noSamples(gate);
    if (!valid(r.value)) return unrecognised(gate);
    return { kind: "value", ...prov, value: r.value };
  };

  const sweep = find(LLM_METRIC.obsLastSweepTs);
  const unpriced = find(LLM_METRIC.unpricedModels7d);
  if (!sweep || !unpriced) return noSamples(gate);
  if (!valid(sweep.value) || !valid(unpriced.value)) return unrecognised(gate);

  const models: LlmModelShare[] = [];
  for (const r of run.rows) {
    if (r.metric !== LLM_METRIC.modelTokens7d) continue;
    const isOther = r.subject === OTHER_SUBJECT;
    if (!isOther && !r.subject.startsWith(MODEL_SUBJECT_PREFIX)) continue;
    if (!valid(r.value)) return unrecognised(gate);
    const l = r.labels ?? {};
    models.push({
      name: isOther ? "other" : r.subject.slice(MODEL_SUBJECT_PREFIX.length),
      provider: typeof l.provider === "string" ? l.provider : "multiple",
      tokens: r.value,
      unpriced: l.unpriced === "1",
      ...(isOther && typeof l.folded === "number" ? { folded: l.folded } : {}),
      ...(isOther && l.contains_unpriced === "1" ? { containsUnpriced: true } : {}),
    });
  }
  // Biggest first, the fold last; ties by name so the strip does not reshuffle between reads.
  models.sort(
    (a, b) =>
      Number(a.name === "other") - Number(b.name === "other") ||
      b.tokens - a.tokens ||
      a.name.localeCompare(b.name),
  );

  return {
    kind: "value",
    ...prov,
    value: {
      calls: figure(LLM_METRIC.callsToday),
      notionalUsd: {
        today: figure(LLM_METRIC.notionalUsdToday),
        sevenDay: figure(LLM_METRIC.notionalUsd7d),
        floor: unpriced.value > 0,
      },
      inputTokens: figure(LLM_METRIC.inputTokensToday),
      outputTokens: figure(LLM_METRIC.outputTokensToday),
      turnP95Ms: figure(LLM_METRIC.turnP95MsToday),
      models: models.reduce((s, m) => s + m.tokens, 0) > 0 ? models : [],
      producerSweepAt: new Date(sweep.value * 1000).toISOString(),
      lastRunAt: gate.lastRunAt,
      errorRate: NOT_WIRED_ERROR_RATE,
    },
  };
}
