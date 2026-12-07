import { z } from "zod";
import type { Env } from "../../../env";
import {
  createSwitchyardClient,
  readWhoAmI,
  type SwitchyardClient,
} from "../../../lib/switchyard-client";
import type { SampleInput } from "../../../store/samples";
import { clock, DAY_MS } from "../../../store/types";
import type { Collector, CollectResult } from "../../types";
import { foldModels, type ModelRow } from "./fold";
import {
  LLM_METRIC,
  LLM_SUBJECT,
  LLM_USAGE_COLLECTOR,
  LLM_USAGE_INTERVAL_MS,
  LLM_USAGE_TIMEOUT_MS,
  MODEL_SUBJECT_PREFIX,
  OTHER_SUBJECT,
} from "./metrics";
import { LLM_REASON } from "./reasons";

/** Per request, shorter than the 45 s collect deadline (worst case 4 x 10 s sequential/parallel is 30 s). */
const REQUEST_TIMEOUT_MS = 10_000;
/** A kpi strip is a few hundred bytes and 7 days of a handful of models is well under this. */
const MAX_BODY_BYTES = 1024 * 1024;
/** Relative tolerance of the cross-check between the two reads. */
const AGREE_REL = 1e-6;

// A number that may be non-finite or negative: those are refused below as "value out of range",
// not as a schema mismatch, so zod's own number check is bypassed on purpose.
const Num = z.custom<number>((v) => typeof v === "number");

// Only the fields this collector reads. Everything else (cache fields, error_rate_pct, cost
// delta) is stripped by the parse and never held.
const Kpi = z.object({
  call_count: Num,
  cost_usd: Num,
  p95_latency_ms: Num,
  input_tokens: Num,
  output_tokens: Num,
});
const TokenSpend = z.object({
  series: z.array(
    z.object({
      model: z.string(),
      provider: z.string(),
      points: z.array(
        z.object({ start: z.string(), input_tokens: Num, output_tokens: Num, cost_usd: Num }),
      ),
    }),
  ),
});
const Healthz = z.object({
  subsystems: z.object({
    llm_obs: z.object({
      ok: z.boolean(),
      stale: z.boolean(),
      last_sweep_at: z.string().nullable(),
    }),
  }),
});

export interface LlmUsageDeps {
  env: Pick<Env, "SWITCHYARD_URL" | "SWITCHYARD_TOKEN">;
  /** Injectable so tests never touch the network. */
  fetch?: typeof fetch;
}

/** UTC midnight of the day `now` falls in. */
export const utcDayStart = (now: Date): Date => new Date(now.getTime() - (now.getTime() % DAY_MS));

/**
 * Switchyard's recorded LLM usage, as estate totals. Per run, in order: `/healthz` (refuse a stale
 * or never-run producer), `/v1/users/me` (refuse a token that is not instance-wide, since a scoped
 * actor gets a 200 of filtered or all-zero totals), then `/kpi` for today and `/token-spend` for
 * the 7 UTC days in parallel, a cross-check, and the samples. Anything that is not a clean reading
 * is `unavailable` with a fixed reason and writes nothing: a zero here is a measurement.
 *
 * Never requested: error-rate, cost-leaderboard, allocation-breakdown, hitl-stalls,
 * plan-allocation. No per-ticket, per-project, per-actor or per-session datum is read or kept.
 */
export function createLlmUsageCollector(deps: LlmUsageDeps): Collector {
  const client = createSwitchyardClient({
    env: deps.env,
    fetch: deps.fetch,
    requestTimeoutMs: REQUEST_TIMEOUT_MS,
    maxBodyBytes: MAX_BODY_BYTES,
  });
  return {
    name: LLM_USAGE_COLLECTOR,
    intervalMs: LLM_USAGE_INTERVAL_MS,
    timeoutMs: LLM_USAGE_TIMEOUT_MS,
    collect: ({ signal }) => collectOnce(client, signal),
  };
}

async function collectOnce(client: SwitchyardClient, signal: AbortSignal): Promise<CollectResult> {
  // One clock read decides every window and every sample time: the store clock, not a caller's.
  const now = clock.now();
  const today = utcDayStart(now);
  const weekStart = new Date(today.getTime() - 6 * DAY_MS);

  const health = await client.get("/healthz", Healthz, {
    signal,
    acceptStatuses: [200, 503],
    noun: "healthz",
  });
  if (!health.ok) {
    // A body that is not the healthz shape means we cannot tell the producer's state.
    const unreadable = health.kind === "shape" || health.kind === "not_json";
    return { unavailable: unreadable ? LLM_REASON.healthzUnreadable : health.reason };
  }
  const obs = health.body.subsystems.llm_obs;
  if (!obs.ok) return { unavailable: LLM_REASON.producerNotOk };
  if (obs.last_sweep_at === null) return { unavailable: LLM_REASON.producerNeverSwept };
  if (obs.stale) return { unavailable: LLM_REASON.producerStale };
  const sweepMs = Date.parse(obs.last_sweep_at);
  if (!Number.isFinite(sweepMs)) return { unavailable: LLM_REASON.healthzUnreadable };

  const me = await readWhoAmI(client, { signal });
  if (!me.ok) return { unavailable: me.reason };
  if (!me.body.instance_wide) return { unavailable: LLM_REASON.notInstanceWide };

  const [kpiRes, spendRes] = await Promise.all([
    client.get("/v1/stats/llm/kpi", Kpi, {
      signal,
      noun: "usage totals",
      query: { since: today.toISOString(), until: now.toISOString() },
    }),
    client.get("/v1/stats/llm/token-spend", TokenSpend, {
      signal,
      noun: "token spend",
      query: { since: weekStart.toISOString(), until: now.toISOString(), bucket: "day" },
    }),
  ]);
  if (!kpiRes.ok) return { unavailable: kpiRes.reason };
  if (!spendRes.ok) return { unavailable: spendRes.reason };
  const kpi = kpiRes.body;

  // Aggregate the daily points: per (model, provider) over 7 days, and today's bucket alone.
  const rows: ModelRow[] = [];
  let spend7d = 0;
  let todayCost = 0;
  let todayTokens = 0;
  const values: number[] = [
    kpi.call_count,
    kpi.cost_usd,
    kpi.p95_latency_ms,
    kpi.input_tokens,
    kpi.output_tokens,
  ];
  for (const s of spendRes.body.series) {
    let tokens = 0;
    let cost = 0;
    for (const p of s.points) {
      values.push(p.input_tokens, p.output_tokens, p.cost_usd);
      const t = p.input_tokens + p.output_tokens;
      tokens += t;
      cost += p.cost_usd;
      if (Date.parse(p.start) === today.getTime()) {
        todayCost += p.cost_usd;
        todayTokens += t;
      }
    }
    spend7d += cost;
    rows.push({ model: s.model, provider: s.provider, tokens, costUsd: cost });
  }
  if (values.some((v) => !Number.isFinite(v) || v < 0)) {
    return { unavailable: LLM_REASON.valueOutOfRange };
  }
  // A rollup tick between the two reads moves one of them; the next run is the retry.
  if (
    !agree(kpi.cost_usd, todayCost) ||
    !agree(kpi.input_tokens + kpi.output_tokens, todayTokens)
  ) {
    return { unavailable: LLM_REASON.readsDisagree };
  }

  const folded = foldModels(rows);
  const at = (
    metric: string,
    value: number,
    subject = LLM_SUBJECT,
    labels?: Record<string, unknown>,
  ) => ({ subject, metric, ts: now, value, ...(labels ? { labels } : {}) }) satisfies SampleInput;
  const samples: SampleInput[] = [
    at(LLM_METRIC.callsToday, kpi.call_count),
    at(LLM_METRIC.notionalUsdToday, kpi.cost_usd),
    at(LLM_METRIC.notionalUsd7d, spend7d),
    at(LLM_METRIC.inputTokensToday, kpi.input_tokens),
    at(LLM_METRIC.outputTokensToday, kpi.output_tokens),
    at(LLM_METRIC.obsLastSweepTs, Math.floor(sweepMs / 1000)),
    at(LLM_METRIC.unpricedModels7d, folded.unpricedCount),
  ];
  // The source writes 0 for the p95 of a window with no calls, which is absence, not a latency.
  if (kpi.call_count > 0) samples.push(at(LLM_METRIC.turnP95MsToday, kpi.p95_latency_ms));
  for (const m of folded.models) {
    const isOther = m.folded !== undefined;
    samples.push(
      at(
        LLM_METRIC.modelTokens7d,
        m.tokens,
        isOther ? OTHER_SUBJECT : `${MODEL_SUBJECT_PREFIX}${m.name}`,
        {
          provider: m.provider,
          ...(m.unpriced ? { unpriced: "1" } : {}),
          ...(isOther ? { folded: m.folded } : {}),
          ...(m.containsUnpriced ? { contains_unpriced: "1" } : {}),
        },
      ),
    );
  }
  return { samples };
}

function agree(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.max(AGREE_REL * Math.max(Math.abs(a), Math.abs(b)), 1e-9);
}
