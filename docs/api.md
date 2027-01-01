# API

Everything except `GET /healthz` sits behind the fail-closed Cloudflare Access check
(`lib/access.ts`, CLAUDE.md invariant 11, `docs/design.md` "Access and credentials"): a missing or
invalid assertion is `403` with no detail. `GET /healthz` is the
one open route. A new route goes under `/api` and inherits the gate.

## `GET /api/version` (SATL-87)

`{ "version": "<string>" }`: the running build's version, from the same `resolveBuildIdentity` as
`/healthz` (set at image build, CLAUDE.md invariant 6), so the two always agree. Behind the Access gate like
every `/api` route. An unstamped or non-semver build reports `"dev"`, never a repaired or guessed value. The
sha is not here; it stays on `/healthz`.

## `GET /api/collectors`

Each registered collector's latest run and whether it is stale. See `docs/design.md`.

## `GET /api/practices` (SATL-35)

The Practices board's one read: the matrix from the latest stored scan, the KPIs computed from it
at read time, and the scan's metadata. No parameters; filters (has a gap, services only) are the
client's. Types: `shared/src/practices.ts` (`PracticesResponse`). A store failure or a read past 8 s
is `503 {"error":"practices unavailable"}`. Built once per 10 s (`PRACTICES_CACHE_TTL_MS`),
concurrent requests share the build, a failure is never cached; `generatedAt` is the build time.

`kind` is one of:

- `ok`: `scan`, `columns`, `rows`, `kpis`.
- `unavailable` with `reason`: no scan is stored. `scanner_unavailable` (the task's latest run was
  `unavailable`: no token, or nothing readable), `scanner_error`, `no_scan_yet`. A fixed class, never the
  task's own reason text. There is no matrix and no KPI key: an empty board is never drawn as zeros.
- `not_wired`: the scan task is not registered in this build.

**`scan`**: `scannedAt`, `status` (`ok` | `partial`), `reposTotal`, `reposUnreadable` (repos with at
least one unreadable cell), `stale` (the scan is older than 2x the 24 h scan interval, or is dated in the
future; it is still shown, with its date), `datedInFuture` (the scan's date is ahead of this server's
clock: a skewed clock wrote it, so say that on the board and not "scanned just now") and `latestRun` (the task's newest run: `ok`, `unavailable`, `error`, `never`, so a
board can say the newest attempt failed while an older scan is shown).

**`columns`**: the registry's seven, in board order: `id`, `column`, `state` (`defined` | `not_defined` |
`not_implemented`, read from the scan's cells), `presentCells` and `applicableCells` (present, and present + stale + missing: the Overview's coverage row is
`n/of`; unreadable cells are in neither), `missingCells` and `unreadableCells` (counts in that
column: `biggestGap` ranks by known `missing` cells alone, so a mostly-unreadable column can lose it;
show the unreadable count beside it), the registry's `fix` ({`path`, `wording`}, null while
undefined) and `decidedBy`. Plan's column is "Plan doctrine". A scan stored before the Dispatch column was cut (SATL-52) still carries a `dispatch` cell in each row; no `columns` entry matches it and clients draw nothing for it.

**`rows`**: one per repo, in the repo list's order: `repo`, `kind` (null once the repo has left the
list), `composeServices` (SATL-140: the compose services the repo list records as running a first-party
image built from the repo, read from `repos.json`'s derivation, so `asr` is under `chronicle`; empty for a
repo with no such record or one that left the list), and `cells` keyed by practice id: `state` (`present`, `stale`, `missing`, `not_applicable`,
`unreadable`, `not_defined`, `not_implemented`), `evidence` (at most 300 characters) and `observedAt`. A
practice with no entry in a row was not in that scan: show it as unknown.

**`kpis`** (a partial scan is the latest scan and its KPIs are computed from it):

- `fullyCovered`: `count` of `of` repos have every APPLICABLE practice `present`. `not_defined` and
  `not_implemented` columns are excluded from the rule (`excludedColumns` names them) and
  `not_applicable` cells are not applicable; a repo with only such cells is not covered by vacuity.
  `undetermined` repos have an unreadable cell and no known gap: neither covered nor a gap.
- `biggestGap`: the argmax of `missing` cells over the defined columns, `{kind: "gap", practice, column,
repos}`; a tie goes to the earlier column; `{kind: "none"}` when nothing is missing. Stale is its
  own KPI, not a gap here.
- `staleCells`, `unreadableCells`: counts of those states.
- `coverageTrend`: `{kind: "value", deltaPoints, from, to}` or `{kind: "not_enough_history",
reason, daysOfHistory, daysNeeded: 30}`. `reason` is `short_history` (fewer than 30 days of complete
  snapshots exist) or `no_baseline_in_window` (the history is long enough, so `daysOfHistory` can be above
  `daysNeeded`, but no complete snapshot sits 30 to 33 days before the newest: word it as a gap in the
  history, not as "wait"). Coverage is `present / (present + stale + missing)` of a scan's
  cells, in percent. The trend is the latest complete daily snapshot minus the latest one at least 30
  and at most 33 days before it (a missed night is tolerated; a longer gap is not). Anything shorter
  is `not_enough_history`, never a number from thin data. **Partial scans are excluded** from the
  snapshots: their unreadable cells drop out of the denominator, so their percentage describes a
  different set of cells and would read as a swing that did not happen. Snapshots are one complete
  scan per UTC day (the day's last).

## `GET /api/evals` (SATL-164)

The Evals board's one read. No parameters. Types: `shared/src/evals.ts` (`EvalsResponse`). A store
failure or a read past 8 s is `503 {"error":"evals unavailable"}`; built once per 10 s, a failure is
never cached.

`{asOf?, cards}`, where `cards` is in a fixed order and each is `{id, title, reading}`. `asOf` is the
PR reviewer figures' and is absent without them.

| `id`             | `reading`                                                                                 |
| ---------------- | ----------------------------------------------------------------------------------------- |
| `pr_reviewer`    | `value`, `unavailable` or `not_wired` (the type also has `unprobed`, which is never sent) |
| `plan_reviewer`  | `not_wired`, `SATL-38`: no rubric harness                                                 |
| `verifier`       | `not_wired`, `ticket: null`: no verification totals route in Switchyard                   |
| `dispatch_agent` | `not_wired`, `ticket: null`: no measure defined                                           |
| `eidolon`        | `not_wired`, `ticket: null`: Eidolon publishes no results                                 |

The `pr_reviewer` value is `{windows: {"7d", "30d"}}`, each `{window, prs, firstPassConverged,
exhausted, passes: {one, two, three, four, fivePlus}, tokensPerPr: {p50, p90, basis}, tokensTotal,
unattributed: {calls, tokens}, coversFrom, latestObservationAt}`. `firstPassConverged` and
`exhausted` are `{n, of, share, reason}`: `share` is null with `no_prs` or `too_few_prs` (under 5).
`exhausted` means the reviewer ran out of turns. `tokensPerPr` covers attributed rows only (a lower
bound; `basis` says so) and both percentiles are null only with no PRs. Definitions and sources:
`docs/collectors/pr-rounds.md`. `asOf` and `stale` (older than 2 hours) are on the reading.

`unavailable` while the collector's latest run fails (earlier figures hidden, `lastGoodAt` named):
`token_not_instance_wide`, `producer_stale` (no or old pr-review observation),
`switchyard_unreachable` or the generic classes; `collector_not_run` before the first run.
`not_wired` with `SWY-602` when Switchyard answers 404 to the route, `SATL-163` when the collector is
not registered. Only aggregates are ever in the response: no pull request, repository or actor.

## `GET /api/box?range=24h|7d|30d` (SATL-142)

What The box board reads, `server/src/box/`, types in `shared/src/box.ts`. `range` defaults to `7d`; another,
repeated or bracketed `range` is 400, a failed read 503 with a fixed body. Built at most once per range per 15 s.
The rule of the Overview applies: every current figure is a Reading, and no absence is a number.

- `now`: `cpuPercent`, `load`, `uptime` (with `bootedAt`, the sample's time less the uptime), `gpuBusyPercent`,
  `gpuPowerW`, `gpuFanRpm` (the first card), `hottest` (the highest current temperature over both sensor
  groups; a stale sensor counts only when none is current) and `drive` (the first NVMe by address).
- `memory`, `gpu`, `backup`, `disks`: the Overview's `box` readings, built by the same code
  (`overview/box-card.ts`).
- `diskGrowth` (by mount): `{kind: "value", bytes, from}`, used bytes now less the hourly mean of the oldest
  rollup within 30 days; `unavailable` when there is none at least a day old.
- `charts`: `cpu`, `memory`, `gpu` (per card) and `temps` (CPU package, GPU junction, NVMe 1), each a Reading
  of `{points, since}`. Buckets are 10 min (24 h, 144), 1 h (7 d, 168) or 4 h (30 d, 180), each with
  the `mean` and `max` of its samples (7 d and 30 d read them from hourly rollups, `docs/design.md`);
  a bucket with no sample is `{kind: "unavailable"}`. `since` is the series' first stored
  sample when that falls inside the range, else null. A failing collector hides its history too, and a range
  with no sample is `unavailable`. `from` and `to` bound the buckets.
- `containers`: the Overview's container list with `change7d` (now less the hourly mean seven days ago, taken
  from the first rollup within three hours of that moment; else `unavailable`) and `trend` (28 six-hour means
  from hourly rollups; a gap is null). The newest hour appears once it is rolled up.
- `sensors`: `board` (`host-temps`) and `gpu` (`host-gpu`), each a Reading of rows `{label, source, celsius,
asOf, stale, max24h}`. Labels come from the stored chip and sensor names (`box/sensors.ts`); NVMe drives are
  numbered by address.
- `network`, `diskIo`, `storageUse`: `not_wired`, SATL-176.

## `GET /api/delivery` (SATL-143)

The Delivery board's one read. No parameters. Types: `shared/src/delivery.ts` (`DeliveryResponse`). A store
failure or a read past 8 s is `503 {"error":"delivery unavailable"}`; built once per 10 s, a failure is
never cached.

`{generatedAt, board}`, where `board` is a reading of the newest ledger run, read from stored `ledger`
samples only (`docs/collectors/ledger.md`): `value` (with `asOf` and `stale`), `not_wired` while the
collector is not registered, or `unavailable` (the collector's latest run failed, hiding the stored run and
naming `lastGoodAt`; `no_samples` with no run in 24 h; `unrecognised_value` for a state code this build does
not know or a run with no environment keyed `prod`).

**Value:** `services`, `comparable`, `ahead`, `undatedAhead` (ahead with no first-seen date), `longestWait`
(`{service, devVersion, since}` or null), `attention` and `rows`.

- **Environments.** The samples carry an environment key and no production flag, so `prod` is the key `prod`
  and `dev` the key `dev`. A third environment is not a version column, but its pairs can be in `attention`.
- **`rows`**: one per service in the run: `service`, `prod` and `dev` (`{kind: "state", state, version}` or
  `{kind: "no_record"}`; `version` is the last confirmed one), `drift` (`ahead` with `releases` and `since`,
  `in_step`, or `not_comparable`) and `lastDeploy` (`reported` with `at`, `future`, or `none`). A deploy is the
  newest succeeded REPORT in any environment, a claim; `none` also covers each environment's newest deploy
  being running or failed. Order: attention state (as below), then the longest wait, then name.
- **`attention`**: every pair that is `failed`, `rolled_back`, `unreachable`, `stopped_reporting` or
  `claimed_not_confirmed`, in that order, longest standing first: `service`, `env`, `state`, `version` and
  `since: {at, exact}`.
- **`since`** is worked out from the stored `delivery_state` samples of that pair (raw, 30 days): `at` is the
  first sample of the unbroken run of the current state. A different state or a hole longer than 3 collector
  intervals breaks a run. `exact` is true only when a different state was sampled within that gap just
  before; otherwise the pair has been so for at least that long.

## `GET /api/alerts` (SATL-185)

The Alerts board's one read. No parameters, behind the Access gate like every route, and the only alerts route:
nothing acknowledges, silences or tests a post. Types: `shared/src/alerts.ts` (`AlertsResponse`). A store failure
or a read past 8 s is `503 {"error":"alerts unavailable"}`; built once per 10 s, a failure is never cached.

- `evaluator`: a reading of `{open}`, the count of unresolved outages (a feature warning, signal `feature:*`, is not an outage and is not counted; SATL-200), gated on the `alerts-evaluate` run as
  above (a stopped evaluator leaves incidents it cannot close, so no count is said).
- `channels`: `catenary` is `{kind: "not_configured"}` (the URL, token or handle is unset: incidents are recorded and
  nothing is sent) or `{kind: "configured", lastPostOkAt, poster}`, where `lastPostOkAt` is the newest successful post
  or null (never posted) and `poster` is a reading of `{owed}` (events not yet delivered) from the `alerts-post`
  run. `directPush`, `offBoxHeartbeat` and `switchyardFiling` are `not_wired` with their tickets. The destination is a
  direct conversation. Nothing that identifies it (internal URL, token, handle, message id or a bare conversation id) is ever in the response. The one exception (SATL-221) is `threadUrl` on a `posted` event, described under `incidents`.
- `rules`: only the rules in force (today one, `err`), worded from the evaluator's own constants. A list, so a second
  group is another entry.
- `incidents`: outages only (warnings are in `warnings`), at most 30, open first and then the most recent, each `{id, subject, signal, state: open|resolved,
openedAt, resolvedAt, events}`. `signal` is the stored reading name as a string (`probe`, `reach`, `container`,
  `state`, `migrated`): the client names a value it does not know in words. `events` are the `detected` and `resolved`
  events, oldest first, each with `text` (the message) and `post`: `posted {at, threadUrl}`, `owed {failures, lastFailedAt}` (not
  delivered yet, retrying or unconfigured) or `gave_up {at}` (the 24 hour window ended). Dedup keys are not exposed. `threadUrl` (SATL-221) is `<CATENARY_PUBLIC_URL>/#/c/<conversation id>`, Catenary's only deep link, or null: it is null when `CATENARY_PUBLIC_URL` is unset or the post was recorded before the conversation id was kept (older rows stay null and get no link). It opens the thread, not the message: Catenary has no per-message link. It is the only place a conversation id appears, inside a finished URL at the public origin; the internal `CATENARY_URL`, the handle, the token and the message id never do, and the id is in no log line or error text. It is on `posted` only.
  `moreIncidents` is true when older ones exist.
- `summary` (SATL-215): what the summary strip needs that the list cannot say. `watched` is how many services the
  evaluator watches, `recoveryChecks` the good checks in a row an open incident waits for, and `week` is
  `{since, spans, truncated}`: every outage open at any time in the 7 days before `generatedAt`, newest first, each
  `{openedAt, resolvedAt|null}` (warnings are never in it), at most 500 with `truncated` true when there were more.
  The board counts the spans, adds their minutes and buckets them into its local days, and says "at least" when
  truncated.
- `warnings` (SATL-201): `{incidents, more, watched}`, for a service that is up with an optional feature reporting a
  problem. Never counted in `evaluator.open`. `incidents` (at most 10, open first) are `{id, service, feature, state,
openedAt, resolvedAt, ending, reading, events}`: `ending` is `fixed` or `retired` once resolved (a retired watch,
  removed from `alerts/features.json`, is not a fix; the store flags it, nothing parses the message) and null while open;
  `reading` is null once resolved and, while open, `{kind: "reading", asOf, stale, state, problems, more}` from the
  newest stored feature sample (`stale` past 5 minutes; problems are setting names and four fixed words, re-filtered
  on the way out) or `{kind: "no_reading"}` when no sample is stored (the problems are then only in the `detected`
  event's `text`). `watched` is one entry per listed feature with `last`: `reported {asOf, stale, state}` or
  `never_reported`, so a watch that never reports is visible.

## `GET /api/overview?env=prod|dev|both` (SATL-28)

The Overview board's one read. `env` defaults to `prod`; anything else is `400`, and so is a repeated `env` or an `env[]`. A store failure or a
read past 8 s is `503 {"error":"overview unavailable"}` with no cause. Types:
`shared/src/overview.ts` (`OverviewResponse`), used by the server and the client.

**Caching.** Concurrent requests for one `env` share one in-flight build, and a finished build is served
again for 10 s (`OVERVIEW_CACHE_TTL_MS`); `generatedAt` is the build time, so a cached response says how
old it is. The cache is keyed by `env` alone and sits behind the access gate (an unauthenticated request
never reaches it). A failed or timed-out build is never cached; the queries cannot be cancelled, so the
slot stays taken until they settle and a hung database costs one build per `env`, not one per request.

### The rule: no data is never a number

Every reading is a discriminated union on `kind`:

| kind          | meaning                                                                        | carries                             |
| ------------- | ------------------------------------------------------------------------------ | ----------------------------------- |
| `value`       | a measurement                                                                  | `source`, `asOf`, `stale`, `value`  |
| `unprobed`    | the service is registered with no health endpoint (status only); never healthy | `source`, `asOf`, `stale`           |
| `not_wired`   | nothing measures this yet, or the collector is not registered                  | `ticket`, `note`                    |
| `unavailable` | the source cannot be read, or has nothing for this series                      | `source`, `reason`, `asOf`, `stale` |

`source` is the collector name. `asOf` is the sample time the value stands for (for `unavailable`,
when the failing run ended, or `null`). `stale` is true when the collector has not finished a run
within 2x its interval or the sample itself is older than that; a stale value is still shown with its
`asOf`. A zero in the response is always a measurement (`restarts: 0` from a Docker sample, an idle
router's `perMinute: 0`, `releasesAhead: 0` for a service in sync); a test walks the response and
names every one.

`reason` is a fixed string, never a collector's own text (which can carry detail from the source):
`collector_unavailable`, `collector_error`, `collector_not_run` (the collector's latest run, or none),
`no_samples` (collector fine, no sample in the last 24 h), `not_in_source` (collector fine, the
source has nothing for this service), `not_comparable` (dev and prod not both observed),
`unrecognised_value` (a stored code newer than this reader), `collector_stale` (an alert task whose latest run
is older than twice its interval: it has stopped, so its last answer is not current) and `source_unreadable`
(the store could not be read for that figure). Three more are only ever the `llm-usage`
card's (SATL-102): `switchyard_unreachable` (Switchyard gave no usable answer), `producer_stale`
(Switchyard's transcript sweep is stale, never ran or is not ok) and `token_not_instance_wide` (Satlink's
token cannot see the whole estate); `docs/collectors/llm-usage.md` lists which stored reason is which
class, and an unknown phrase stays `collector_unavailable`. A collector whose latest run failed
reports `unavailable` for everything it feeds, even if it wrote samples earlier; on a failing run
(`collector_unavailable`, `collector_error` and those three) the reading carries `lastGoodAt`, the sample time of the
newest good sample in the 24 h window (absent when there is none), so a client can say "last good 12
min ago" without being handed a value. `series24h` and the trend are HISTORY: they are not gated by
the latest run, so a row whose `status` is `unavailable` can still show its earlier cells.

### Sections

- `banner`: counts of the services in `env` by probe state (`healthy`, `unhealthy`, `unreachable`,
  `unprobed`, `noData`, and `probed` = the first three) and `text`: "N of M probed healthy, K
  unprobed" (plus ", J with no data" and ", S stale" when J or S > 0). Unprobed is never counted
  healthy; a stale healthy sample still counts, and `counts.stale` says how many of the counted
  services read from a stale sample or collector. `env=prod` counts the prod targets, `dev` the `-dev`
  targets, `both` all. `severity` is derived here so the board does not invent a tone: `down` if any
  service is unreachable; else `degraded` if any is unhealthy; else `unknown` if nothing is probed, any
  counted service is stale or any has no data; else `ok`. So it is never `ok` while a probed service
  fails, a service is unseen or the data is stale; unprobed services alone do not change it (they are
  in the text). `worst` names the service the headline refers to (the first unreachable, else the
  first unhealthy, by name) and is absent for `ok` and `unknown`. The design's incident link and
  cause are `not_wired`.
- `kpis`: `servicesHealthy` (the counts and a 10-point hourly trend: healthy of probed services that
  hour, taking the worst state of the hour per service; an hour with no probe is `unavailable`),
  `devAhead` (ledger `summarizeAhead`: services ahead, services comparable, age of the oldest
  un-promoted version), `activeUsers` (SATL-32: `{argosy, lyceum}`, two readings of `{measure, count}`, `watching_now` and `active_last_15m`, never summed; see `docs/collectors/active-users.md`; `not_wired` only while a collector is not registered, a measured 0 is a `value`), `openAlerts` (SATL-185: `{open}`, the open incidents, the Alerts board's own `evaluator` reading, so a `value`
  only while `alerts-evaluate` has finished a successful run within twice its interval, else `unavailable` with
  `collector_not_run`, `collector_error` or `collector_stale`, and `source_unreadable` when the incident log cannot be
  read: never a 0 made up; a measured 0 is a `value`) and `mtta` as `not_wired` naming SATL-9 (there is no acknowledgement
  to measure). The row is the design's four tiles; Practices and Evals are not KPI tiles but `panels`. The per-service Users column of the design
  is cut.
- `panels.llmUsage` (SATL-102): `Reading<LlmUsage>`, the full-width LLM usage card; it is not in `kpis`.
  `LlmUsage` is `{calls, notionalUsd: {today, sevenDay, floor}, inputTokens, outputTokens, turnP95Ms,
models, producerSweepAt, lastRunAt, errorRate}`. Each figure is its own `Reading<number>`: a window
  with no calls has a `turnP95Ms` of `unavailable` / `no_samples`, never 0, while a measured quiet day
  has `calls`, spend and tokens of a real `value` 0. `notionalUsd` is the API list-price equivalent, not
  money paid; `floor` is true when any model is unpriced, so both figures are a lower bound. `models` is
  the 7 day share of tokens (input plus output), biggest first, at most 8 entries with `other` (and its
  `folded` count) last; shares are `tokens` over the sum of the entries and `models` is empty when that is 0. `unpriced` on a model is an inference (docs/collectors/llm-usage.md). `producerSweepAt` is the hour
  the figures run to and `lastRunAt` is the collector's last completed run. `errorRate` is always
  `not_wired` with ticket `SWY-535`: it is never a number. The reading is `unavailable` with one of
  `switchyard_unreachable`, `producer_stale`, `token_not_instance_wide` (or the generic classes) while the
  latest run fails, hiding earlier figures; a `value` with `stale: true` keeps them when the collector
  has not completed a run for 60 minutes after an `ok` run. No ticket, project, actor or session is ever
  in the response.
- `panels` (SATL-110): `practiceCoverage`, `evals` and (SATL-102, above) `llmUsage`. `practiceCoverage` is the Practices board's own
  per-column figures for the latest scan (`columns[].presentCells` and `applicableCells` of `GET /api/practices`),
  copied, never recounted: `{columns, scanStatus, reposUnreadable}`, one row per board column in board order.
  A row is `value` (`present`, `of` >= 1, `unreadable` counted apart) or `not_measured` with `why`
  (`not_defined` with its `decidedBy` ticket, `not_implemented`, `unreadable` or `not_applicable` when the
  defined column has no applicable cell): a column is never 0 of 0. The reading is `value` with the scan's
  `asOf` and `stale` (older than two scan intervals); `unavailable` when there is no scan yet, the task's
  latest run failed (the earlier scan is hidden, named in `lastGoodAt`), no column has an applicable cell, or
  the practices read failed (that costs the panel, not the response); `not_wired` only when the scan task is
  not registered. `evals` is the `pr_reviewer` reading of
  `GET /api/evals` below (SATL-164), from the same function, copied and never recounted: `value`,
  `unavailable` or `not_wired` (`SWY-602` when Switchyard lacks the route, `SATL-163` when the collector is
  not registered). A failed evals read is `unavailable` and costs that panel only.
- `traffic`: `{routers, unattributed, intentional}`, the distinct Traefik routers with samples in the
  24 h read window; how many feed no target and nobody declared why (`unattributed`, the number that
  should read 0); and how many feed no target by declaration (`intentional`; see "Service identity
  and the joins"). `unattributed` narrows its earlier meaning (it used to be every router feeding no
  target) and `intentional` is additive. Counts only, never router names. A `value`; `unavailable`
  with no router samples or a failing collector, `not_wired` when the collector is not registered
  (SATL-21).
- `services`: one row per service, attention first (unreachable, unhealthy, no data, unprobed,
  healthy), then by name. Per requested env (`prod`, `dev`): `status`, `identity` (`version` and
  `sha` exactly as reported: a `v` prefix stays, nothing is repaired, an unsent field is null),
  `restarts` and `startedAt` (Docker), `p95` and `requestRate` (Traefik), `coverage` and `series24h`
  (24 hourly cells, oldest first, the last is the current partial hour; an hour with no probe is a
  gap cell, never green). `devChip` is the ledger's and is present whatever `env` is.
- `box`: `disks` (per configured mount: used, total, `usedFraction`, `deviceId`, `forecast`), `memory`, `gpu`
  (cards), `backup` (per destination: result name, last success, age), `containerMemory`
  (SATL-45: `{ containers: [{ name, usedBytes, limitBytes }] }`, biggest first). `usedBytes` is usage minus
  page cache. `limitBytes` is `null` for a container with no memory limit: never the host total, never 0.
  Only series within two collector intervals of the newest are listed, so a stopped container leaves the
  card. `not_wired` while the `container-memory` collector is not registered; `unavailable`
  (`collector_unavailable`) when its source cannot be read, including a state file from an exporter that
  predates it.

### Definitions

- **p95** is the worst per-minute p95 over the hour of data ending at the series' newest sample
  (percentiles do not compose, so no hourly p95 is claimed); **requestRate** is the mean `requests`
  per minute over the same hour. The window ends at the series' own newest sample, so a collector
  that stopped still shows its last hour, `stale`. A router of the service that is gone or renamed keeps
  its last hour for up to a day: while any router of the service is current (newest sample within 2
  collector intervals) only the current routers are summed (rate) or maxed (p95); when none is
  current all are kept and the reading is stale, `asOf` the newest. WebSocket upgrades are in neither (the collector
  counts them separately). `coverage` is "Traefik-routed traffic only; LAN and tailnet hits are not
  counted. WebSocket upgrades are excluded."
- **Disk forecast** is `forecastDiskFull` over a daily series built from hourly rollups (the day's
  last rolled hour), so it reaches back past the 30-day raw retention. `not_enough_history`,
  `not_filling` and `not_forecastable` are values, not errors. `usedFraction` is used / total, a few
  points under `df` on a disk with a root reserve.
- **`deviceId`** is the mount's `st_dev` from the host-disk collector's `disk_device_id` sample, or `null` when
  there is none (an older sample, a path the collector could not `stat`). Two paths with the same id are one
  filesystem; `null` is "not known", never a guess, and the client merges nothing it cannot match (SATL-62).
- **Reads** take the newest sample per series in the last 24 h (`READ_WINDOW_MS`); a series silent
  for longer is `no_samples`.

### Service identity and the joins

The service list is the probe's target list (`targets.json`, or `PROBE_TARGETS` when set), so a row
exists for every registered service whatever else knows it. A target ending in `-dev` is the dev face
of the service before it (compose's dev variants are probed as `<service>-dev`); the service name is
the target without that suffix. Joins are by exact string equality:

| source  | key                                                                                                                                  |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| probe   | the target name (`probe_state` subject)                                                                                              |
| Docker  | the container name equals the target name (`container_*` subject)                                                                    |
| Traefik | the router name before `@` equals the target name (`alpha@docker` joins `alpha`); routers of one name combine (max p95, summed rate) |
| ledger  | the matrix service name equals the service name (the prod target's name; the `dev` environment is its dev face)                      |

Traefik subjects are the router name exactly as logged, `@provider` suffix included (`traefik-rollup`,
docs/collectors/traefik.md). A router joins a target by exact name, or through the alias table
(SATL-48): `server/src/overview/router-aliases.json`, checked in, rows of `{router, service, reason}`.
`router` is the name before `@` (any provider), `service` is a probe target name, `reason` is required.
An aliased router is combined with the target's own routers (max p95, summed rate), on the Overview and
on the Service drill-down alike. Nothing else is attributed: a router in neither the table nor the
target list (a variant nobody listed, a router that is no service) feeds no row and is never folded
into one by prefix. The table is edited by pull request, like `targets.json`.

A router that deliberately feeds no target has an intentional row in the same file,
`{router, intentional, reason}`: `intentional` names the config backend the router must forward to (a
deny/blackhole backend, or a real backend nobody probes) and is never a probe target (that is an alias,
not an exemption); a row carrying both `service` and `intentional` is refused. Intentional rows are
kept in their own map and never attribute traffic to a target: the Overview and the Service drill-down
ignore them. Provider `internal` (the last `@` segment of the subject; Traefik's own dashboard and API
router) is also `intentional`, by a rule in code that sits below both attribution steps, so it never
changes an attribution. Classification is per subject; counting is per router name, and when one name
spans providers the stricter result wins (unmapped, then intentional, then attributed).

This changes the reading: `unattributed` narrows (it used to be every router feeding no target; it is now
those that feed no target and are not declared intentional) and `intentional` is additive (a new field).

`GET /api/overview` reports those routers as `traffic`, a reading of `{routers, unattributed,
intentional}`: the distinct routers with samples in the 24 h read window, how many feed no target and
are not declared (so a new router is visible), and how many are declared intentional. `routers`
equals attributed plus `intentional` plus `unattributed`; `attributed` is not returned.
`unattributed: 0` is a measurement (routers were observed, each attributed or intentional); with no
router samples the reading is `unavailable`, and a failing or unregistered Traefik collector hides it
like every other reading. `intentional` mixes declared rows (checked against the edge by the verifier)
with the `internal` provider rule (which nothing verifies). The counts are numbers only; router names,
backend names and reasons are not returned. A router removed or renamed at the edge ages out of the
reading only after the rollup forgets it (`ROUTER_FORGET_MS`, 7 days) plus the 24 h window, about 8
days, so for that long it still counts, as unmapped when its row is gone.

The table cannot drift silently: `bun run verify:router-aliases` (in `server/`) reads the edge's
file-provider router config (default `~/construct-server/config/traefik/dynamic/routers.yml`, or the
path given) and exits 1 when a row of either kind names a router the config no longer has, when a row
declares a service or backend other than the one the router forwards to (a router with no `service:`
line included), when a config router is neither an exact target, mapped nor intentional, or when the wiki's
hard-coded service name, image or port differs from the compose block and nginx conf it mounts (the
compose file is the optional second argument, else the one three directories above the routers file; unreadable fails). It speaks
for the file provider only. A systemd user timer on the host runs it daily (03:17, SATL-188) against main's
table and the deploy-root file `/opt/construct-server/config/traefik/dynamic/routers.yml`; by hand, pass that
path, since the default is the dev checkout.

**The daily run.** Install on the host, from a checkout of main: `host/router-check/install.sh`. It uses
that user's `gh` login (to fetch main and write issues) and no other credential. A failed run leaves
`satlink-router-check.service` failed (`systemctl --user --failed`) and opens, or comments on, the issue
labelled `router-alias-drift`; a clean run closes it. `router-alias-notify.yml` comments on a newly opened
one, which is what notifies the owner: GitHub says nothing to a user about an issue their own login opened.
So one notification per episode, not one per day. The issue names the failing step only, since the repo is
public; the routers are in `journalctl --user -u satlink-router-check`. Force a red run with
`ROUTERS_FILE=/nonexistent bun ~/.local/share/satlink-router-check/router-check.js ~/.local/share/satlink-router-check`.
No run means unknown, not no drift: a stopped timer, or a `gh` login that has expired, raises no issue.
Check with `systemctl --user list-timers satlink-router-check.timer`.

The unit tier pins the table's own shape (no alias or
intentional row shadows an exact-name router, an intentional backend is not a target, no duplicates, a
reason on every row). Residual conflict: after a router is removed or renamed the verifier demands its
row be deleted at once, while the reading keeps counting that router (unmapped) for about 8 days.

A service present in one source and missing from another keeps its row; the missing sections are
`unavailable` with `not_in_source` (no container, router or ledger entry), or `not_comparable` for a
ledger service whose dev and prod are not both observed. A container, router or ledger service that
matches no probe target is not a row. Container names are compose service names only where compose
does not rename them; a deployment whose container names differ shows `not_in_source` on every
Docker section, which is the join telling the truth.

## `GET /api/services/{name}?env=prod|dev|both&range=1h|3h|24h|3d` (SATL-30)

The Service board's one read (the board is SATL-47). Types: `shared/src/services.ts`
(`ServiceResponse`). It uses the Overview's reading union and every rule above ("no data is never a
number", `stale`, `lastGoodAt`, fixed `reason` classes). `env` is validated as on the Overview (default
`prod`; junk, repeated or `env[]` is `400`). `range` (SATL-217) is one of `1h`, `3h`, `24h`, `3d`, default `24h`, and it sets only the chart and its deploy band: the tiles, the 24 h figures and the WebSocket count do not follow it. A repeated, bracketed or unknown `range` is `400` with a fixed body that does not echo the input; `from` and `to` in any form are `400 {"error":"from and to are not accepted"}` (a custom range is SATL-218). Errors: `403` from the gate; `404 {"error":"not found"}`
for a name that is not a registered service (fixed body, the input is never echoed; a dev face such
as `alpha-dev` is not a name); `503 {"error":"service unavailable"}` for a store failure or a read
past 8 s, with no cause. A path under `/api/services/` that names no service (`/api/services/`, a second
segment) gets the same fixed `404` body.

**Names and caching.** The registered services are the probe's target list with the `-dev` suffix
stripped (as in "Service identity and the joins"). The name is looked up in that list first, so an
unknown one costs a set lookup: it reaches neither the cache nor the store, and the store reads take
only the registered target names, as bound parameters, never the request text. Builds are coalesced
per `(env, range, name)` and served for 15 s (`SERVICE_CACHE_TTL_MS`, `generatedAt` is the build time); the cache holds at
most one entry per registered service, env and range (oldest out), a failed build is never cached, and it sits behind the gate.

### Sections

- `prod` / `dev`: one block per requested `env` that has a probe target (a service with no `-dev`
  target has no `dev` block, asked for or not). Each block: `target`; `status` and `identity` (version
  and sha exactly as reported, a `v` prefix kept); `availability`; `traffic`; `restarts`; `uptime`.
- `availability.h24`, `.d7` and `.d30`: from raw probe samples (an hourly rollup keeps only min,
  max and sum of the state codes, which cannot say how many minutes were healthy). Raw is kept 30
  days (`retention.ts`), exactly the longest window; writes are refused past 29 days, so a series
  longer than that was only ever kept, never extended, and `d30` reads `insufficient_history` until
  a collector has run that long. A window read is the primary-key range of one service's two
  series: measured 13 ms for 43k rows of 6.2M (144 series x 30 days). `value.result` is one of:
  `percent` (`percent` = healthy / probed * 100; unhealthy and unreachable count as down;
  `probedSamples`; `expectedSamples` = window / the probe's interval; `coverage` = probed /
  expected, at most 1); `insufficient_history` (`daysAvailable`, `windowDays`: less history exists
  than the window asks for); or `insufficient_coverage` (`coverage`, `probedSamples`,
  `expectedSamples`, no percentage: the history is long enough but probed samples cover less than
  half of the window, `AVAILABILITY_MIN_COVERAGE`; exactly half is enough). The half is the line
  between "most of the window was observed" and a few minutes of it: without it, 3 healthy minutes
  in a week read as 100%. `unprobed` samples are in neither count: a service that is only unprobed
  reads `unprobed`, never 100%. Samples dated after now are in no window. History is not gated by
  the probe's latest run (as the Overview's `series24h`) but is stale when that run failed.
- `traffic`: `p95` and `requestRate` as on the Overview (the last hour of data); `chart`, the buckets of
  the selected range oldest first (1 h: 60 of 60 s; 3 h: 90 of 120 s; 24 h: 96 of 15 min; 3 d: 72 of an
  hour), the last the one still filling. Each point is `{at, p95, requestRate, errors5xx}`: `p95` is the
  worst per-minute p95 of its settled minutes; `requestRate` is `{kind: "value", perMinute, minutes, of}`,
  the sum of requests over `minutes` (the largest `requests` sample count over the service's routers), with
  `of` the settled minutes in the bucket (a minute is settled five minutes after it ends); `errors5xx` is
  the count (the collector writes `errors_5xx` only for a minute with a request, so a bucket with no such
  row is a gap, not a 0). A bucket with no settled minute is `{kind: "unavailable", reason: "pending"}`;
  with none observed, `no_samples`. Never 0 for either. The reading's `asOf`/`stale` are the retained
  24 h read's, as every traffic figure of the page. `errorRate` is 5xx over requests for the 24 h
  (`percent`, `errors`, `requests`): `unavailable` when there were no requests or no `errors_5xx`
  samples, never 0%. `wsUpgrades` is the 24 h count of WebSocket upgrades, which are in neither p95
  nor the rate; the collector writes them only for a minute that had one, so for a minute whose
  requests were observed no sample is none. The count is over the observed minutes only:
  `coveredMinutes` of `windowMinutes` say how many, so a collector gap makes it a lower bound.
  Raw samples, not rollups, because a rollup of the current hour does not exist yet. `coverage` is
  TRAFFIC_COVERAGE.
- `restarts` (`{count, scope: "since_recreate"}`) and `uptime` (`{seconds, startedAt}`, to the
  sample's time) from the Docker collector. A start after the sample that reports it is a skewed clock:
  `uptime` is `unavailable` / `unrecognised_value`, not 0 s. A recreate resets Docker's counter, so `0` after a new
  container says nothing of earlier ones; the board must say "since recreate".
- `chartWindow` (`{range, from, to, bucketSeconds}`) names the window the chart answers, so a client draws a
  plot only for the range it asked. `chartDeploys` is `Reading<{markers}>`, its own reading over the chart
  window (`unavailable` keeps the plot and says the band is unavailable).
- `deploys`: markers for the 24 h, `{reportedAt, basis: "reported_claim"}`, from the ledger's
  `delivery_last_reported_deploy_ts` (the stored `deployed_at` of a succeeded report: the reporter's
  time when it sent one, the ingest time when it omitted it; never an observation; one value per
  service, not per environment). Only while the ledger collector is available (otherwise its
  `collector_*` reading), and `no_samples` while the ledger has none for the service in 24 h; a time
  in the future is not a marker.
- `comparison`: prod beside dev (`health`, `version`, `sha` as each service reported them,
  `imageRevision` the Docker image's OCI label per side, and `lastReportedDeploy`, one claim for the
  service because the ledger does not split it by environment, `scope: "service"`). It is
  `unavailable` / `not_comparable` unless both sides have a probe state (no `-dev` target, no sample, or
  `unprobed` is not observed). Present whatever `env` is.
- `delivery`: the ledger's states per environment (`environments`, by key: the ledger's own state
  name, version and sha as reported) and `drift` (Switchyard's `releases_ahead` / `ahead_since`, as the
  Overview's dev chip, `not_comparable` unless both ends are observed). Present whatever `env` is.
- `people` (SATL-32): `Reading<{measure, count}>`. On `argosy` it is `watching_now` from `active-users-argosy`, on `lyceum` `active_last_15m` from `active-users-lyceum`, gated by that collector like the Overview (a failing collector hides the earlier count). Any other service has no source: `unavailable` / `not_in_source`, never 0. Cut, not built: route, errors and via columns, migrations, the
  Bindery key and the Access AUD rows (config checks, not metrics).
