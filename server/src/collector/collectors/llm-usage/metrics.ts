/**
 * What `llm-usage` stores (docs/collectors/llm-usage.md). Aggregates only: no ticket, project,
 * actor or session ever reaches a subject, a metric or a label.
 */
export const LLM_USAGE_COLLECTOR = "llm-usage";

/** Subject of every estate-wide figure. */
export const LLM_SUBJECT = "llm";
/** Subject prefix of a per-model token total; the rest is the model name as Switchyard recorded it. */
export const MODEL_SUBJECT_PREFIX = "model:";
/**
 * The fold of every model past the cap. Not under `model:` so a model that is really named
 * "other" cannot collide with it.
 */
export const OTHER_SUBJECT = "models:other";

export const LLM_METRIC = {
  callsToday: "llm_calls_today",
  notionalUsdToday: "llm_notional_usd_today",
  notionalUsd7d: "llm_notional_usd_7d",
  inputTokensToday: "llm_input_tokens_today",
  outputTokensToday: "llm_output_tokens_today",
  turnP95MsToday: "llm_turn_p95_ms_today",
  obsLastSweepTs: "llm_obs_last_sweep_ts",
  modelTokens7d: "llm_model_tokens_7d",
  unpricedModels7d: "llm_unpriced_models_7d",
} as const;

/** Stored models are capped here, the `other` fold included. */
export const MAX_MODEL_SUBJECTS = 8;

/** Run cadence (ruling 4): the rollup is hourly, so a 30 minute tick always lands one per UTC hour. */
export const LLM_USAGE_INTERVAL_MS = 30 * 60_000;
export const LLM_USAGE_TIMEOUT_MS = 45_000;
