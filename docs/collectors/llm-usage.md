# LLM usage collector (SATL-102)

`llm-usage`, every 30 minutes (timeout 45 s). Switchyard's recorded LLM calls (its transcript sweep,
rolled up hourly into `llm_observations_daily`) as estate totals for the Overview's "LLM usage" card.
Satlink reads totals and keeps no per-call, per-ticket, per-project, per-actor or per-session datum.
The credential is Satlink's existing `SWITCHYARD_TOKEN` through the shared client
(`server/src/lib/switchyard-client.ts`); no new env var. It is not only Claude Code: `llm_observations`
is multi-producer and `/kpi` has no service filter, so the card says "recorded by Switchyard".

## Per run

1. `GET /healthz`: refuse unless `subsystems.llm_obs.ok`, `last_sweep_at` is set and `stale` is false.
   Both 200 and 503 are read (same shape).
2. `GET /v1/users/me`: refuse unless `instance_wide` is true. Switchyard answers a scoped actor with a
   200 of filtered or all-zero totals (`emptyKpi`), so a 200 proves nothing about reach.
3. In parallel, `GET /v1/stats/llm/kpi` for today and `GET /v1/stats/llm/token-spend?bucket=day` for
   the 7 UTC days ending today.
4. Cross-check, then write the samples. An `unavailable` run records a reason and zero samples.

Never requested: `error-rate`, `cost-leaderboard`, `allocation-breakdown`, `hitl-stalls`,
`plan-allocation`. `/kpi`'s cache fields and `error_rate_pct` are parsed away and never held.

## Window arithmetic

Windows come from the store clock (`clock.now()`), once per run, and are UTC-day aligned because the
rollup's `bucket_date` is midnight UTC: today is UTC midnight to now, the 7 days are UTC midnight six
days earlier to now, both as ISO-8601 with `Z`. A "last 24 h" would only return the current UTC day.
The cross-check requires `/kpi` today cost and tokens to equal the today bucket of `/token-spend`
(cost within 1e-6 relative): they are two reads and a rollup tick can land between them; the next run
is the retry. Any negative or non-finite value is refused.

## Unavailable reasons and their Overview class

The API reports the class, never the text. The gate matches the stored phrase exactly against this
table; an unknown phrase is `collector_unavailable`.

| Stored reason                                                    | Overview class            |
| ---------------------------------------------------------------- | ------------------------- |
| `producer sweep stale`                                           | `producer_stale`          |
| `producer never swept`                                           | `producer_stale`          |
| `producer status not ok` (`llm_obs.ok` false)                    | `producer_stale`          |
| `token is not instance-wide`                                     | `token_not_instance_wide` |
| `Switchyard did not answer within {n}ms` (timeout)               | `switchyard_unreachable`  |
| `Switchyard request failed` (network)                            | `switchyard_unreachable`  |
| `Switchyard response could not be read in time`                  | `switchyard_unreachable`  |
| `Switchyard answered HTTP {status}` (not 2xx)                    | `switchyard_unreachable`  |
| `Switchyard answered with an oversized body`                     | `switchyard_unreachable`  |
| `Switchyard answered with a body that is not JSON`               | `switchyard_unreachable`  |
| `Switchyard's {thing} did not have the expected shape`           | `switchyard_unreachable`  |
| `healthz unreadable`                                             | `switchyard_unreachable`  |
| `reads disagree`                                                 | `collector_unavailable`   |
| `value out of range`                                             | `collector_unavailable`   |
| `SWITCHYARD_URL is not set`, `SWITCHYARD_TOKEN is not set (...)` | `collector_unavailable`   |
| `Switchyard refused the token (HTTP 401/403)`                    | `collector_unavailable`   |
| `Switchyard redirected; ...`                                     | `collector_unavailable`   |

The last three rows have no sentence in the design (SATL-102 departure): the card shows its generic
Unavailable chip without a cause.

## Samples

Subject `llm` unless stated; all finite and non-negative, all at the run's store-clock time.

| metric                    | value                                                 | notes                                                                                    |
| ------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `llm_calls_today`         | calls since 00:00 UTC                                 | a measured 0 only after the freshness and scope guards                                   |
| `llm_notional_usd_today`  | USD                                                   | API list-price equivalent, a floor when a model is unpriced                              |
| `llm_notional_usd_7d`     | USD                                                   | sum of the 7 daily buckets                                                               |
| `llm_input_tokens_today`  | tokens                                                | real input only; cache tokens are never added (Switchyard SWY-319)                       |
| `llm_output_tokens_today` | tokens                                                |                                                                                          |
| `llm_turn_p95_ms_today`   | ms                                                    | omitted with 0 calls (the source's 0 there is absence)                                   |
| `llm_obs_last_sweep_ts`   | epoch s, `/healthz` `last_sweep_at`                   | the producer hour the card shows                                                         |
| `llm_unpriced_models_7d`  | count of unpriced models                              | 0 is a claim made only past the guards                                                   |
| `llm_model_tokens_7d`     | input plus output over 7 days; subject `model:<name>` | labels `provider`, `unpriced` ("1"), and on `models:other` `folded`, `contains_unpriced` |

**Model fold.** Models are ranked by 7 day tokens; at most 8 subjects are stored, `models:other`
included (so up to 7 named plus the fold, or 8 named when none overflow). An unpriced model is never
folded while the slots allow; unpriced models beyond them fold and label `other` `contains_unpriced`.
A name that is not plainly a model id (not `[A-Za-z0-9._:/@+-]`, over 80 characters, shaped like a
ticket key or containing a UUID) is always folded, so free text cannot become a subject. One name
served by two providers is one subject (provider `multiple`). Shares are tokens over the sum of all
entries; a total of 0 stores no model rows (no split, never 0 percent).

**p95 is approximate**: Switchyard's call-weighted mean of daily-rollup p95 turn times, not a window
percentile, and turn time, not API latency.

## The unpriced rule

No endpoint carries an unpriced flag, and the rollup cannot tell an unpriced row from a $0 one (the
cost view yields NULL with no pricing row, the rollup sums NULL as 0). A (model, provider) is flagged
unpriced when over the 7 UTC days its input plus output tokens are above 0 and its `cost_usd` is exactly 0.
It is wrong in two directions, and the card words the tooltip as hedged:

- **False positive:** a model priced at $0 (a local model whose energy price is 0, or a token price
  of 0) is flagged.
- **False negative:** a model priced for only part of the window (a pricing period that starts
  mid-window leaves earlier rows NULL) has cost above 0 and is not flagged.

Tests use a model-agnostic fixture for both. The honest fix is a Switchyard change: count NULL-cost
rows per (model, provider) in `llm_observations_daily` and expose `unpriced_call_count` on
`/token-spend`. That follow-up SWY ticket is to be named and filed by the operator.

## The error rate

There is no error-rate series: Switchyard's transcript sweep records calls that finished, never ones
that failed, so `error_rate_pct` reads 0% always. The card draws the "Not wired: needs SWY-535" chip.
Nothing flips it automatically: it needs SWY-535 (OpenTelemetry intake) plus a Switchyard signal that
failures are recorded, then a later Satlink ticket.

## Cadence

Switchyard rolls up hourly; Satlink jitters each tick by +-10% (27 to 33 minutes) and marks a
collector stale after 2x its interval. 30 minutes gives every UTC hour at least one run (max gap 33 <
60; a 60 minute interval can skip an hour) and a 60 minute stale cutoff. The worst-case lag of a shown
number is the rollup (up to 60 min) plus the next run (up to 33 min) plus the sweep's own delay, so
"as of HH:00" can overstate the rollup's coverage by up to an hour; a rollup timestamp from
Switchyard is the fix.

## Not verified live

Developed against synthetic fixtures and Switchyard's source (local checkout); no live token was used.
Still unverified: that Satlink's actor is instance-wide, that `/v1/users/me` is readable by the agent
token, that `/healthz` is reachable at `SWITCHYARD_URL` on the running release, that Switchyard's
`Iso8601` query type accepts `Date.toISOString()` output (the unit test pins what is sent), and that
the producer set on the box is only Claude Code.
