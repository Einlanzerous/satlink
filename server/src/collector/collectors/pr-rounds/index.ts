import type { Env } from "../../../env";
import { createSwitchyardClient, type SwitchyardClient } from "../../../lib/switchyard-client";
import type { SampleInput } from "../../../store/samples";
import { clock } from "../../../store/types";
import type { Collector, CollectResult } from "../../types";
import { countsAgree, PrRoundsSchema, type PrRounds } from "./contract";
import {
  LATEST_OBSERVATION_MAX_AGE_MS,
  PR_ROUNDS_COLLECTOR,
  PR_ROUNDS_INTERVAL_MS,
  PR_ROUNDS_METRIC as M,
  PR_ROUNDS_TIMEOUT_MS,
  PR_ROUNDS_WINDOWS,
  prRoundsSubject,
  type PrRoundsWindow,
} from "./metrics";
import { PR_ROUNDS_REASON as REASON } from "./reasons";

export interface PrRoundsDeps {
  env: Pick<Env, "SWITCHYARD_URL" | "SWITCHYARD_TOKEN">;
  /** Injectable so tests never touch the network. */
  fetch?: typeof fetch;
}

/**
 * The PR reviewer's rounds and tokens, as window totals from Switchyard. One GET per window; both
 * must be believable or the run is `unavailable` and writes nothing. No `/healthz` or `/users/me`
 * read: the answer itself carries `scope` and `latest_observation_at`.
 */
export function createPrRoundsCollector(deps: PrRoundsDeps): Collector {
  const client = createSwitchyardClient({ env: deps.env, fetch: deps.fetch });
  return {
    name: PR_ROUNDS_COLLECTOR,
    intervalMs: PR_ROUNDS_INTERVAL_MS,
    timeoutMs: PR_ROUNDS_TIMEOUT_MS,
    collect: ({ signal }) => collectOnce(client, signal),
  };
}

type Read = { ok: true; body: PrRounds } | { ok: false; reason: string };

async function read(
  client: SwitchyardClient,
  window: PrRoundsWindow,
  signal: AbortSignal,
): Promise<Read> {
  const res = await client.get("/v1/stats/llm/pr-review-rounds", PrRoundsSchema(window), {
    signal,
    noun: "PR review rounds",
    query: { window },
  });
  if (res.ok) return { ok: true, body: res.body };
  // A Switchyard older than SWY-602. Named apart from an outage: the Evals API draws it `not_wired`.
  const missing = res.reason === "Switchyard answered HTTP 404";
  return { ok: false, reason: missing ? REASON.routeNotFound : res.reason };
}

/** Why this answer must not be stored, or null. */
function refusal(r: PrRounds, now: Date): string | null {
  // A restricted caller gets smaller counts, not an error.
  if (r.scope !== "instance_wide") return REASON.notInstanceWide;
  if (r.latest_observation_at === null) return REASON.noObservation;
  const age = now.getTime() - Date.parse(r.latest_observation_at);
  if (age < 0) return REASON.observationAhead;
  if (age > LATEST_OBSERVATION_MAX_AGE_MS) return REASON.observationStale;
  return countsAgree(r) ? null : REASON.countsDisagree;
}

async function collectOnce(client: SwitchyardClient, signal: AbortSignal): Promise<CollectResult> {
  const reads = await Promise.all(PR_ROUNDS_WINDOWS.map((w) => read(client, w, signal)));
  // The store clock, read after the answers so that an observation swept in while they were in
  // flight does not look like one from the future.
  const now = clock.now();
  const bodies: PrRounds[] = [];
  for (const r of reads) {
    if (!r.ok) return { unavailable: r.reason };
    const reason = refusal(r.body, now);
    if (reason !== null) return { unavailable: reason };
    bodies.push(r.body);
  }

  const samples: SampleInput[] = [];
  for (const b of bodies) {
    const subject = prRoundsSubject(b.window);
    const at = (metric: string, value: number, labels?: Record<string, unknown>) =>
      samples.push({ subject, metric, ts: now, value, ...(labels ? { labels } : {}) });
    at(M.prs, b.prs, {
      covers_from: b.covers_from,
      latest_observation_at: b.latest_observation_at,
    });
    at(M.firstPassConverged, b.first_pass_converged);
    at(M.exhausted, b.exhausted);
    at(M.passes1, b.passes_1);
    at(M.passes2, b.passes_2);
    at(M.passes3, b.passes_3);
    at(M.passes4, b.passes_4);
    at(M.passes5plus, b.passes_5plus);
    // Null with no PRs: there is no median of nothing, so no sample rather than a 0.
    if (b.tokens_p50 !== null) at(M.tokensP50, b.tokens_p50);
    if (b.tokens_p90 !== null) at(M.tokensP90, b.tokens_p90);
    at(M.tokensTotal, b.tokens_total);
    at(M.unattributedCalls, b.unattributed_calls);
    at(M.unattributedTokens, b.unattributed_tokens);

    const age = Math.round((now.getTime() - Date.parse(b.latest_observation_at!)) / 1000);
    console.log(
      `[pr-rounds] window=${b.window} prs=${b.prs} latest_observation_age_s=${age} ` +
        `unattributed_calls=${b.unattributed_calls} unattributed_tokens=${b.unattributed_tokens}`,
    );
  }
  return { samples };
}
