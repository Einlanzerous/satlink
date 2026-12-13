# PR rounds collector (SATL-163)

`pr-rounds`, every 60 minutes (timeout 45 s). The PR reviewer's rounds and tokens per pull request,
as window totals Switchyard computes (SWY-602, `GET /v1/stats/llm/pr-review-rounds`, its
`docs/pr-review-rounds.md`). Satlink holds counts only: no pull request reference, repository,
branch, actor, prompt or transcript. It feeds the Evals board (SATL-37).

## Source and credential

One GET per window, `window=7d` and `window=30d`, through the shared client
(`server/src/lib/switchyard-client.ts`) with Satlink's existing `SWITCHYARD_URL` and
`SWITCHYARD_TOKEN`; no new env var. The ledger and LLM usage collectors hold the same token, so a
leak or revocation hits all three. The actor must be instance-wide: the route answers a scoped
caller with smaller counts and `scope: "restricted"`, which is refused.

Fields read, all required: `window`, `since`, `until`, `covers_from`, `latest_observation_at`,
`scope`, `prs`, `first_pass_converged`, `exhausted`, `passes_1` to `passes_4`, `passes_5plus`,
`tokens_p50`, `tokens_p90`, `tokens_total`, `unattributed_calls`, `unattributed_tokens`. Any other
field is stripped by the parse and never held.

## What the numbers are

The definitions are Switchyard's; these are the ones that change how a figure may be worded.

- **Rounds** (`passes_*`) are distinct review passes recorded for a PR, a lower bound for a PR that
  spans the reviewer's 60-day sidecar sweep.
- **`exhausted`** counts PRs where the reviewer **ran out of turns** (`ci_outcome = exhausted`). It
  is not "failed to converge": the reviewer's verdict is not recorded.
- **`first_pass_converged`** is one round with no exhausted or malfunctioning pass. It is not
  "approved first time".
- **Tokens** are input plus output over rows attributed to a PR, so **tokens per PR is a lower
  bound**. Rows with no PR or pass number are in `unattributed_*` and in no PR's figures. Switchyard
  does that split; Satlink never reassigns or assumes a pass 1.
- **Two bases.** Per-PR figures cover every retained row of a PR that had a row in the window;
  `unattributed_*` are rows inside the window only. The two are not summed.
- **`covers_from`** is later than the window's start when Switchyard's retention is shorter than
  the window. It is stored with the run.

## Freshness and refusal

An answer is believed only when `latest_observation_at` (the newest pr-review row Switchyard holds,
in any window) is not null, not ahead of the store clock, and at most
`LATEST_OBSERVATION_MAX_AGE_MS` (72 h) old. This holds whether or not `prs` is 0, so a stopped sweep
never reads as "no PRs". An idle estate reads `unavailable` too, on purpose.

Either window failing makes the whole run `unavailable`: a reason and zero samples.

| Stored reason                                                   | Cause                                                                                                 |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `route not found`                                               | HTTP 404: a Switchyard without SWY-602                                                                |
| `token is not instance-wide`                                    | `scope` is `restricted`                                                                               |
| `no pr-review observation recorded`                             | `latest_observation_at` is null                                                                       |
| `newest pr-review observation is older than 72h`                | stale feed                                                                                            |
| `newest pr-review observation is ahead of the store clock`      | a future-dated row or a skewed clock                                                                  |
| `counts disagree`                                               | the answer breaks one of the route's invariants                                                       |
| `Switchyard's PR review rounds did not have the expected shape` | missing field, unknown `scope`, other window, negative, fractional or oversize count, non-ISO instant |
| the client's own phrases (`docs/collectors/llm-usage.md`)       | URL or token unset, refused, redirect, other non-2xx, timeout, oversize, not JSON                     |

## Samples

Subject `pr-review:7d` or `pr-review:30d` (a series is `(subject, metric)`, so the window has to be
in the subject), all at the run's store-clock time.

| metric                                      | value                                                       |
| ------------------------------------------- | ----------------------------------------------------------- |
| `prs`                                       | PRs reviewed; labels `covers_from`, `latest_observation_at` |
| `first_pass_converged`, `exhausted`         | counts of those PRs                                         |
| `passes_1` to `passes_4`, `passes_5plus`    | PRs by rounds; they sum to `prs`                            |
| `tokens_p50`, `tokens_p90`                  | nearest-rank per PR; **omitted** when `prs` is 0            |
| `tokens_total`                              | sum over the PRs                                            |
| `unattributed_calls`, `unattributed_tokens` | rows with no usable PR or pass number                       |

**Percentiles are never rolled up.** An hour of `tokens_p90` in the rollup is a mean or a max of
percentiles, which is neither, so readers take the newest raw sample only. The values are
trailing-window gauges: consecutive runs overlap, and a sum of them over time means nothing.

## Shares

`shares.ts` states a percentage only at `MIN_PRS_FOR_SHARE` (5) PRs or more; below that, and at 0,
the counts stand alone with a reason. The denominator always travels with the share.

## Cadence

Ticks are jittered by up to 10% (54 to 66 minutes), so a UTC rollup hour holds 0, 1 or 2 samples of
a series. The collector is stale after two intervals. Each run logs one line per window: the window,
`prs`, the age of `latest_observation_at` and the unattributed counts.

## Not verified live

Developed against the route's contract examples (`server/test/lib/fixtures/pr-rounds`). Unverified
until a deploy: that Satlink's actor is instance-wide, and what the live figures look like.
