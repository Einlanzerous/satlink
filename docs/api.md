# API

Everything under `/api` sits behind the fail-closed bearer gate (`routes/auth.ts`, CLAUDE.md
invariant 11): no `API_TOKEN` configured, a missing token or a wrong one is `401`. `/healthz` is the
one open route. A new route goes under `/api` and inherits the gate.

## `GET /api/collectors`

Each registered collector's latest run and whether it is stale. See `docs/design.md`.

## `GET /api/overview?env=prod|dev|both` (SATL-28)

The Overview board's one read. `env` defaults to `prod`; anything else is `400`, and so is a repeated `env` or an `env[]`. A store failure or a
read past 8 s is `503 {"error":"overview unavailable"}` with no cause. Types:
`shared/src/overview.ts` (`OverviewResponse`), used by the server and the client.

**Caching.** Concurrent requests for one `env` share one in-flight build, and a finished build is served
again for 10 s (`OVERVIEW_CACHE_TTL_MS`); `generatedAt` is the build time, so a cached response says how
old it is. The cache is keyed by `env` alone and sits behind the bearer gate (an unauthenticated request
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
`unrecognised_value` (a stored code newer than this reader). A collector whose latest run failed
reports `unavailable` for everything it feeds, even if it wrote samples earlier; on a failing run
(`collector_unavailable`, `collector_error`) the reading carries `lastGoodAt`, the sample time of the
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
  un-promoted version), and `openAlerts`, `mtta`, `activeUsers`, `practices`, `evals` as `not_wired`
  naming SATL-9, SATL-32, SATL-35 and SATL-37. The Users column and Users-online KPI of the design
  are cut.
- `services`: one row per service, attention first (unreachable, unhealthy, no data, unprobed,
  healthy), then by name. Per requested env (`prod`, `dev`): `status`, `identity` (`version` and
  `sha` exactly as reported: a `v` prefix stays, nothing is repaired, an unsent field is null),
  `restarts` and `startedAt` (Docker), `p95` and `requestRate` (Traefik), `coverage` and `series24h`
  (24 hourly cells, oldest first, the last is the current partial hour; an hour with no probe is a
  gap cell, never green). `devChip` is the ledger's and is present whatever `env` is.
- `box`: `disks` (per configured mount: used, total, `usedFraction`, `forecast`), `memory`, `gpu`
  (cards), `backup` (per destination: result name, last success, age), `containerMemory`
  (`not_wired`, SATL-45).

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
docs/collectors/traefik.md), and only the exact name joins: a variant router of a service (a `-public` or
`-auth` router) or a router that is no service is attributed to no row. Against a real access log 8 of 20
routers matched a target and 12 matched none, 7 of them name variants of a service; an explicit alias
table would attribute them and is a follow-up, not guessed from prefixes.

A service present in one source and missing from another keeps its row; the missing sections are
`unavailable` with `not_in_source` (no container, router or ledger entry), or `not_comparable` for a
ledger service whose dev and prod are not both observed. A container, router or ledger service that
matches no probe target is not a row. Container names are compose service names only where compose
does not rename them; a deployment whose container names differ shows `not_in_source` on every
Docker section, which is the join telling the truth.

## `GET /api/services/{name}?env=prod|dev|both` (SATL-30)

The Service board's one read (the board is SATL-47). Types: `shared/src/services.ts`
(`ServiceResponse`). It uses the Overview's reading union and every rule above ("no data is never a
number", `stale`, `lastGoodAt`, fixed `reason` classes). `env` is validated as on the Overview (default
`prod`; junk, repeated or `env[]` is `400`). Errors: `401` from the gate; `404 {"error":"not found"}`
for a name that is not a registered service (fixed body, the input is never echoed; a dev face such
as `alpha-dev` is not a name); `503 {"error":"service unavailable"}` for a store failure or a read
past 8 s, with no cause. A path under `/api/services/` that names no service (`/api/services/`, a second
segment) gets the same fixed `404` body.

**Names and caching.** The registered services are the probe's target list with the `-dev` suffix
stripped (as in "Service identity and the joins"). The name is looked up in that list first, so an
unknown one costs a set lookup: it reaches neither the cache nor the store, and the store reads take
only the registered target names, as bound parameters, never the request text. Builds are coalesced
per `(env, name)` and served for 15 s (`SERVICE_CACHE_TTL_MS`, `generatedAt` is the build time); the cache holds at
most one entry per registered service and env (oldest out), a failed build is never cached, and it sits behind the gate.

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
- `traffic`: `p95` and `requestRate` as on the Overview (the last hour of data); `series24h`, 24
  hourly points oldest first, the last the current partial hour, each with `p95` (worst per-minute p95
  of the hour), `requestRate` (mean per minute, summed across the service's routers), `minutes`
  (samples) and `errors5xx` (the hour's 5xx count; the collector writes `errors_5xx` only for a
  minute with a request, so an idle hour is a gap, a busy hour with none a measured 0). An hour with no sample is `{kind: "unavailable", reason: "no_samples"}`, never 0; an idle
  hour is a measured `perMinute: 0` with a p95 gap. `errorRate` is 5xx over requests for the 24 h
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
- `deploys`: markers for the 24 h, `{reportedAt, basis: "reported_claim"}`, from the ledger's
  `delivery_last_reported_deploy_ts` (the caller-supplied `deployed_at` of a succeeded report, never an
  observation; one value per service, not per environment). Only while the ledger collector is
  available (otherwise its `collector_*` reading), and `no_samples` while the ledger has none for the
  service in 24 h; a time in the future is not a marker.
- `comparison`: prod beside dev (`health`, `version`, `sha` as each service reported them,
  `imageRevision` the Docker image's OCI label per side, and `lastReportedDeploy`, one claim for the
  service because the ledger does not split it by environment, `scope: "service"`). It is
  `unavailable` / `not_comparable` unless both sides have a probe state (no `-dev` target, no sample, or
  `unprobed` is not observed). Present whatever `env` is.
- `delivery`: the ledger's states per environment (`environments`, by key: the ledger's own state
  name, version and sha as reported) and `drift` (Switchyard's `releases_ahead` / `ahead_since`, as the
  Overview's dev chip, `not_comparable` unless both ends are observed). Present whatever `env` is.
- `people`: `not_wired`, SATL-32. Cut, not built: route, errors and via columns, migrations, the
  Bindery key and the Access AUD rows (config checks, not metrics).
