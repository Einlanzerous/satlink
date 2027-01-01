# Satlink design: decisions so far

Status: skeleton, the store and the collector runtime (SATL-12, SATL-13, SATL-17, SATL-18). These are the decisions the repo is built around.
Each says what was decided and why; later tickets refine, and a change to one
belongs in the PR that makes it, in this file.

## One repo, one process

Server, client and shared types live in one repo as Bun workspaces
(`server/`, `client/`, `shared/`). The estate's rule for a full-stack web app is
TypeScript on both sides with types shared across the boundary, and a monorepo
makes a boundary change one PR instead of two that must land in order.

One server process hosts both the HTTP API and the scheduled collectors. There
is no separate worker service and no queue. At estate scale a collector is a
timer that reads a source and writes rows, and a second deployable would add an
image, a release, a registration and a failure mode for no throughput we need.
The cost is that a slow collector shares a process with the API, so collectors
run on their own schedule off the request path and each is bounded by a timeout.
If that stops being true, splitting is a deliberate ticket, not drift.

## Postgres store with hourly rollups

State lives in the estate's shared Postgres (one database for this service),
accessed through Drizzle. Collectors write raw observations; a rollup keeps one
row per series per hour so dashboards read a bounded number of rows whatever the
window, and raw rows can be pruned on a schedule without losing the trend.
Hourly is the grain because the collectors run at minute granularity at most and
the questions the dashboard answers ("what changed since yesterday") are not
finer than that.

### The store's shape

Three tables (`server/src/schema.ts`, functions in `server/src/store/`):

- `samples (subject, metric, ts, value, labels)`: narrow, append-only. `(subject, metric)`
  is one series; `labels` describes a sample and is not part of the key. The primary
  key `(subject, metric, ts)` serves "latest and range of a series" and makes a
  retried write a no-op. A BRIN index on `ts` serves the time-only scans of rollup
  and retention. `value` is CHECKed finite, and `insertSamples` rejects NaN and
  Infinity before any write.
- `collector_runs`: one row per run (`ok`, `unavailable`, `error`), trimmed to the
  latest 500 per collector. Not-ok carries a reason; `unavailable` carries zero
  samples (both CHECKs).
- `hourly_rollups`: one row per series per UTC hour, unique on
  `(subject, metric, hour_start)`, kept forever.

**What an hourly rollup of latency means.** Percentiles do not compose: no function
of sixty per-minute p95s is the hour's p95, so there is no hourly p50 or p95 column
and none is faked. Every series gets `n, min, max, sum` (mean is `sum / n`). From
those, a `latency_p95_ms` series reads as its worst minute's p95 (`max_value`), and
`latency_p50_ms` additionally gets `weighted_sum` and `weight_sum`: the minute p50s
weighted by that minute's `requests` sample, so a quiet minute does not count like a
busy one (`weighted_sum / weight_sum`, null when there are no request counts). The
metric names are the contract with the Traefik collector (SATL-21), listed in
`store/types.ts`. A collector with a different kind of weighted value adds one entry
to `WEIGHTED_BY`.

**Retention.** `applyRetention` deletes raw samples whose hour ended more than 30
days ago (cutoff floored to a UTC hour, so an hour goes whole), only where the
series-hour has a rollup row counting exactly the raw rows still present. Rollups
are never deleted; run history is trimmed to the latest 500 per collector. A weighted
series also has to agree on its weight pairs (`weight_n`), and `requests` is kept while
a `latency_p50_ms` raw row in the same hour is not being deleted with it.

**The invariant.** A rollup is only ever written from a complete set of raw rows for
its hour, and raw is only deleted when exactly those rows were rolled. It holds
because of five rules, each enforced in code and tested:

1. Raw is append-only until retention deletes a series-hour whole, so inside the
   window a rollup whose `n` equals the raw count was computed from that very set of
   rows (a count can only match if nothing was added).
2. `rollupHour` overwrites an existing row only if the recomputed `n` and `weight_n`
   are at least the stored ones. A re-run over a pruned remainder (60 minutes down to
   one row) is a no-op, never a silent loss.
3. **Late samples.** `insertSamples` refuses a sample older than the write horizon
   (29 days, hour-floored) and returns it in `rejectedStale` instead of storing it; a
   sample more than an hour in the future is refused as `rejectedFuture`, so a skewed
   collector clock cannot park a row as the "latest" reading. Retention only touches
   hours older than 30 days, so no write can ever target an hour that is being or has
   been pruned: a pruned hour cannot grow new raw rows, and count equality cannot be
   fooled by a different set of rows of the same size. The one-day gap is also the
   tolerance for clock skew between inserting and pruning. Samples are never merged
   into an already-pruned hour. The collector runtime must put `rejectedStale` and
   `rejectedFuture` in the run's `reason` (an `ok` run may carry a note), so dropped
   data is visible.
4. **One clock.** The write horizon and the retention cutoff read the same store
   clock (`clock.now` in `store/types.ts`); neither function takes a caller-supplied
   "now". A backdated time to insert, or a future one to retention, would each break
   rule 3. Only tests replace the clock, and restore it.
5. On a primary-key conflict the first value wins: a retry that carries a different
   value for the same (subject, metric, ts) does not rewrite history.

**Scheduler contract (SATL-18).**

- Roll hour H no earlier than H + 1 hour + the collector interval + the collector's
  maximum run time, so the last minute of H has landed. Rolling earlier is safe (a
  re-roll heals) but wasteful.
- `insertSamples` returns `touchedHours`, the hours of the rows it really inserted.
  Re-roll every touched hour that is already rolled (a minute that lands after its
  hour's roll, or a backfill), within the write horizon.
- `applyRetention()` returns `skippedHours`: hours past the cutoff that still hold raw
  rows (never rolled, or a count or `weight_n` mismatch). These are stuck, not
  finished: raw stays and the table grows until each is rolled. Run `rollupHour` for
  every one of them, then retention again. Re-rolling a stuck hour is allowed at any
  age, because its raw rows are complete.
- Run retention daily. It is independent of the rollup job.
- `rollupHour` is idempotent and safe at any time. For a series-hour whose raw has
  already been pruned it is a no-op (the recomputation is empty or smaller than the
  stored row), so never expect it to rebuild pruned history.
- If the scheduler was down, roll the missed hours when it returns: a series with no
  row yet is rolled even for an old hour, and retention keeps unrolled raw.
- Values are bounded to +-1e15 (so an hour's `sum()` cannot overflow) and `requests`
  must be non-negative; both are refused at insert and CHECKed in the table.
- Readers: use `worstMinuteP95` and `requestWeightedP50`, whose names say what they
  are, rather than reading `max_value` off a p95 series. Size figures and what they
  mean for the budget: `docs/size-budget.md`.

The probe and Docker-state collectors (SATL-19) are described in `docs/collectors/probe-docker.md`.

## The collector runtime (SATL-18)

`server/src/collector/`. A `Collector` is `{ name, intervalMs, timeoutMs, collect(ctx) }` and
returns `{ samples }` or `{ unavailable: reason }`, nothing else. The runtime wraps it as a task
(`run.ts`): a result with both or neither shape, an empty `samples`, or an `unavailable` without a
reason is an `error` run that wrote nothing; `insertSamples` refuses non-finite values. So the
"never zero" rule is structural, not a convention a collector can forget.

**Scheduler.** One timer chain per task. The next tick is scheduled before the run starts, so a
tick that finds the previous run in flight is counted (`skippedTicks`, in memory, visible in the
status API) and dropped: queueing behind a hung source would fire a burst of stale reads on
recovery. Ticks drift by up to +-10% of the interval, and the first run lands within the first
10%. A collector's `timeoutMs` bounds the read, `collect()`, and nothing else: at the deadline its
`AbortSignal` fires, the run is recorded `error` with a reason and the slot is freed; whatever the
abandoned promise later returns is dropped and its rejection is handled. A collector that ignores
the signal can therefore leave one lingering promise per interval, but cannot stall itself
forever or take the process down. The write that follows is one transaction and is not
abortable, so it is NOT under that deadline and the slot stays held until it finishes: recording
`error` while rows are still landing, or starting a second run beside it, would both be lies
about the database. A write stuck for `WRITE_DEADLINE_MS` (2 minutes) is recorded `error` on
time but still holds the slot until it settles; a truly dead write is ended by the pool's own
limits and, for a dead database, the watchdog exiting the process. Maintenance tasks keep a
whole-run deadline (they check the signal between hours). `stop` clears the timers and waits for in-flight runs up to a
deadline, then aborts and names the rest. Clock and timers are injected; tests never sleep.

**Maintenance as tasks.** The scheduler contract above is implemented in `maintenance.ts` as two
tasks on the same machinery, recorded in `collector_runs` like any collector so a stuck job shows
in the status API. `maintenance:rollup` (every 5 minutes) rolls each hour once
`H + 1h + max(collector interval + timeout)` has passed, resuming from the newest rolled hour (or
the write horizon on an empty store) and advancing only after each success; hours touched by
inserts after their roll are re-rolled from an in-memory set. `maintenance:retention` (daily)
runs `applyRetention`, rolls every `skippedHours` entry, runs it again, and records `error` if
hours are still stuck. It first refuses (an `error` run) if the store clock is ahead of the data, meaning the cutoff is
newer than the newest sample minus a day: a clock 60 days fast for one tick would otherwise roll
and prune the current hour, whose later samples could then never be rolled in. The price is that
a store whose newest sample is itself older than 30 days is not pruned until data resumes. The set is lost on a crash, which is safe: retention's count check keeps
that hour's raw and the skipped-hours pass re-rolls it. Hours older than the newest rolled hour
that were never rolled (a gap) are likewise found by retention, not by the rollup job.

Collectors keep their own read position in `collector_state` (SATL-21); the Traefik rollup is specified in `docs/collectors/traefik.md`.

**Run status and the API.** `GET /api/collectors` lists each registered task with its latest run
(`latestRuns`) and `stale` (no run finished within 2x the interval; a never-run task counts from
scheduler start). `/healthz` carries only counts (`total, ok, unavailable, error, stale`; `stale`
overlaps the status counts) and never changes its status for them. The whole `/api` surface sits
behind one middleware that verifies the Cloudflare Access assertion and fails closed (see
_Access and credentials_); a request without a valid one is `403`. Timers are monotonic but `startedAt`, `finishedAt` and staleness use the wall clock,
so a forward clock jump marks everything stale until each collector's next run. Scheduler
intervals and timeouts are capped at 2^31-1 ms, because Bun clamps a larger timer to 1 ms.
Error runs are logged by name and status (never the reason) so a collector failing every tick
shows in `docker logs`.

## The box read (SATL-142, SATL-178)

`server/src/box/`, the response in `docs/api.md`. It has 8 s. Ranges whose buckets are whole hours
(7 d, 30 d) read `hourly_rollups`, then raw samples for each series from the end of its newest rollup
(and always for the running hour), so the numbers are those of the raw samples. 24 h has ten minute
buckets and reads raw. Rows arrive in time order, so one series' raw rows are one to a heap page: 30
days of them is about 43,000 pages per series, which from a cold cache is most of the deadline.

This relies on the rollup job rolling hours in order (**Scheduler contract** above). An hour older than a
series' newest rollup that has raw rows and no rollup draws as a gap until retention rolls it, and a
late sample shows once its hour is re-rolled. If the job stops, the raw tail grows and the read slows,
but stays complete.

Measured 2026-12-13 on the estate server (busy: load 5 to 6), throwaway stock `postgres:16.15-alpine`:
508 series, each a sample a minute for 30 days (21.9M raw rows, 4.5 GiB; 67 containers), and 1.45M
rollups. Seconds for `createBox`; cold is the first read after a restart with the database's files
dropped from the page cache, warm the reads after it; the spread is over three cold runs.

| range | raw only: cold | raw only: warm | with rollups: cold | with rollups: warm |
| ----- | -------------- | -------------- | ------------------ | ------------------ |
| 30 d  | 4.98 to 6.98   | 1.06 to 1.50   | 0.66 to 0.77       | 0.30 to 0.56       |
| 7 d   | 1.37 to 1.52   | 0.33 to 0.58   | 0.66 to 0.80       | 0.32 to 0.51       |
| 24 h  | 0.64 to 0.68   | 0.31 to 0.51   | 0.64 to 0.75       | 0.29 to 0.38       |

## The service chart read (SATL-66 row 1, SATL-217)

`GET /api/services/{name}?range=1h|3h|24h|3d` draws the Traffic card's plot. One table,
`SERVICE_RANGE_SPECS` in `shared/src/services.ts`, gives each preset its grain: 1 h is 60 buckets of
60 s, 3 h 90 of 120 s, 24 h 96 of 15 min, 3 d 72 of an hour. The window is counted back from now on the
epoch grid (`first = floor(now / bucket) - buckets + 1`), so the last bucket is the one still filling.
A 1 h, 3 h or 24 h read is one raw read of the chart window. 3 d reads `hourly_rollups` and then raw
samples from the end of each series' newest rollup, as the box does, because its buckets are whole hours.

**The settle line.** A minute is settled when `minuteStart + 5 min <= now`
(`SERVICE_CHART_SETTLE_MS`), so the collector has had its chance to write it. A bucket's `of` is its
settled minutes, a bucket with none is _pending_ (drawn blank, not a gap and not a zero), and `minutes`
is the largest `requests` sample count over the service's routers. The rate is the sum of requests over
`minutes`, so a bucket missing minutes is _incomplete_ (`minutes < of`, hatched) and says so, and a bucket
that is not full yet says "so far" (`of` below the bucket's minutes). A bucket with no `requests`
sample is a gap (`no_samples`); a measured zero is a zero the collector wrote.

**What the chart can miss.** The traefik collector writes zeros for a silence only once the silence ends.
After a longer silence (over 20 minutes) the resuming run also writes zeros for the head of the silence:
the gap starts at `ceilMinute(watermark + IDLE_CLOSE_MS)` and emission restarts at `lastCompleteMinute + 1`,
so those zeros can land in an hour older than the previous one, possibly already rolled. That hour reads
short until the job re-rolls it (an hour older than a series' newest rollup that has raw rows and no
rollup draws as a gap; see the scheduler contract). Until then the chart says less, not more.

**The deploy band** is the ledger's own reading over the chart's window (`chartDeploys`, its own
availability): the claims are read from the earlier of the window start and 24 h ago, and the 24 h
`deploys` and `lastReportedDeploy` use only claims seen in the last 24 h, so a longer chart cannot move
them. The cache is per `(env, range, name)`, at most services x envs x 4 entries.

Measured with `server/scripts/bench-traffic.ts` against a throwaway stock `postgres:16.15-alpine` on the
estate server, 2027-01-01: 20.25M raw rows (509 series, 200 of them traffic series for 40 routers, a
sample a minute for 30 days, 4.2 GiB on disk) and the hourly rollups. Milliseconds for the 3 d chart read,
the retained 24 h traffic read and the claim read, run together as the request runs them. Cold is the
first read after restarting the database and evicting only its own data files from the page cache
(`dd iflag=nocache`, never the host's whole cache); warm are five reads after it. Load average during the
runs was 7 to 14 (the server runs production and other agents); the limits are 3 s warm and 8 s cold.

| run    | load (1 min) | cold, together | warm 1 to 5, together | whole `get(..., "3d")`, warm |
| ------ | ------------ | -------------- | --------------------- | ---------------------------- |
| cold 1 | 11.4         | 304            | 123 to 134            | 126 to 170                   |
| cold 2 | 7.7          | 470            | 122 to 130            | 122 to 152                   |
| cold 3 | 7.0          | 362            | 122 to 182            | 121 to 224                   |

## The Overview API (SATL-28)

`GET /api/overview` (`server/src/overview/`, contract in `docs/api.md`, types in `shared/src/overview.ts`)
is the read side of the "absence is a value" rule. Every reading is a discriminated union
(`value` | `unprobed` | `not_wired` | `unavailable` with a fixed reason class), so a client
cannot draw a missing number as a zero without a type error. It reads the store only (newest sample
per series, probe history, hourly rollups for the disk forecast, the ledger run as one timestamp)
plus the collectors' run status; no migration was added. `read.ts` does the queries, `build.ts` is a
pure function of a `Snapshot` (so known answers are unit-testable), `gate.ts` decides whether a
collector may be read at all: a latest run of `unavailable` or `error` hides what it wrote earlier
and reports the class, never its reason text; an unregistered collector is `not_wired`. Staleness is
2x the collector interval from the run status, applied to the collector and to the sample. Rows are
keyed by the probe target; the join keys and what a half-present service looks like are in
`docs/api.md`. Each request is a handful of queries bounded by the BRIN index on `ts` (24 h window);
concurrent requests per `env` share one in-flight build and a finished build is served for 10 s (a 6-million-row store made 50 parallel uncached requests take 8 s), never across an `env`, never a failure.

### Traffic attribution (SATL-90)

`traffic` is `{routers, unattributed, intentional}` so a new unmapped router moves `unattributed`
from 0 to 1. A router that deliberately feeds no target (a deny/blackhole backend, a real backend
nobody probes) has an intentional row in `router-aliases.json`, kept in its own map so the alias map
and the drill-down joins are untouched. `intentional` names the backend the edge config forwards the
router to, so the claim is checkable: `bun run verify:router-aliases` exits 1 on a stale row, a
wrong declared service or backend, and any file-provider router that is neither a target, mapped nor
intentional. Classification is per subject (`classifyRouter`: exact target, mapped alias, provider
`internal`, intentional row, else unmapped; the provider is the last `@` segment), counting is per
name with the stricter result winning. `unattributed` narrows what it meant; `intentional` is
additive and mixes declared rows with the `internal` provider rule, which nothing verifies.
Residual risks: the verifier runs daily (`host/router-check/`, SATL-188) against the deploy-root file, so between runs an edge change is
unseen; a declared backend is checked by name only; the verifier covers the file provider only; and
a removed or renamed router stays in the reading for `ROUTER_FORGET_MS` (7 days) plus the 24 h
window, about 8 days, while the verifier demands its row be deleted at once.

## Collectors never write zero when a source is unreadable

A source that cannot be read produces **no observation**, plus a recorded
failure, never a `0`. Zero is a claim ("there are no open alerts", "the service
served no errors"); an unreachable source supports no claim. Writing zero would
turn an outage of the thing being watched into a healthy-looking flat line, the
worst possible failure for a health dashboard. The UI renders the gap and its
age, so stale reads as stale.

A collector whose source can be partially visible has a second case: the Postgres sampler
(`docs/collectors/postgres.md`) returns `unavailable` rather than store an undercount.

## Access and credentials

Decision of record: the approved plan on SATL-16 (revision 6), except who may read the dashboard,
which SATL-173 changed. This section states what holds now; the plan holds the reasoning, the full
credentials table and the alternatives.

**One host, one process, one gate.** The Satlink server serves the built client and the API (under
`/api`) from the same process, so there is one hostname and one origin check. Cloudflare Access
(the edge) admits the purser members group and alone decides who may read the dashboard (SATL-173).
Satlink verifies the assertion itself, so a container on `construct_net` that reaches `satlink:4018`
directly is refused (`server/src/lib/access.ts`).

- **What is checked, on every request except `GET /healthz`:** the bare JWT in `Cf-Access-Jwt-Assertion`
  (a `Bearer` prefix is refused). RS256 only, through Hono's `verifyWithJwks` with the key set passed
  as `keys`; issuer `https://<CF_ACCESS_TEAM_DOMAIN>`; `aud` must contain `CF_ACCESS_AUD`. Hono's own
  time checks are off (no leeway, and an absent `exp` passes), so Satlink checks `exp` (required, no
  leeway), `nbf` and `iat` (60 s leeway) against an injectable clock. No identity claim is read: an
  assertion validly signed for this application's AUD is admitted whether it names a person or a
  service token, so the Access policy is the whole list of who gets in. A failure is a bare `403`;
  refusal counts per class are logged once a minute, never the assertion.
- **Keys.** Fetched from the team domain's certs endpoint with a 3 s deadline, `redirect: "error"` and a
  capped body, by one coalesced request. Cached keys are refreshed after `REFRESH_AFTER_MS` (1 h) and
  stop verifying `HARD_EXPIRE_MS` (24 h) after the last successful fetch, so a certs blip does not take
  the dashboard down. At most one fetch attempt a minute, an unknown `kid` included, and a cold cache
  whose first fetch fails refuses until the minute passes (fail closed).
- **`/healthz`** is the one open route and only as `GET /healthz` exactly (PRINCIPLES.md section 4).
- **The bearer gate is replaced.** `API_TOKEN` and the client's sessionStorage token are gone, and
  `SATLINK_API_TOKEN` is retired: Signet cannot delete a value, so the key stays in the vault,
  unreferenced. There is no other path to the API. The client's one use of `sessionStorage` now is
  the record that limits the sign-in reload (`client/src/lib/signin-reload.ts`, a time and API paths,
  no credential; `docs/ui.md` "Connection loss"), and a test lets no other source name it.
- **Required variables** (a blank fails boot): `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`.
  `ACCESS_ALLOWED_EMAILS` is retired and ignored if still set.
- **Docker state** reaches the collector as a file written by a host timer (`DOCKER_STATE_FILE`),
  never a socket mount, so Satlink never sees a container's environment.

**Credentials.** Eight are held or planned (database role, Postgres monitor role, Switchyard dashboard
token, GitHub PAT, the retired bearer, and three future readers); the plan's table gives each its
principal, scope and Signet key. Satlink writes to exactly two places: its own database and one
Catenary conversation ("Alerts").

The Switchyard dashboard token (`SWITCHYARD_TOKEN`) is read-only and shared by three collectors
inside this one consumer: the delivery ledger, LLM usage and PR rounds (`docs/collectors/pr-rounds.md`),
so a leak or revocation affects all three.

**Expiry.** Exactly one credential expires: the GitHub fine-grained PAT (`SATLINK_PRACTICES_GH_TOKEN`,
expiry 2027-02-10 per `signet status`, unverified from this checkout). The owner renews it at least 14
days before that date and repeats the repository-list step. `SIGNET_PAT`, which Signet uses when a
repository is added to the PAT's list (not a Satlink credential), expires earlier, on 2027-01-14, so
the owner's renewal starts by checking it. Every other credential has no expiry because it is minted
by Signet or by a service the owner runs and revoked at its source, with no expiry mechanism chosen:
each is rotated when a leak is suspected or its holder changes (the database roles by `ALTER ROLE`,
a new Signet value and a restart; the Switchyard token and the Catenary bot token by revoke and
re-mint).

## Alerts (SATL-39, SATL-40)

Satlink posts to Catenary when a service goes down and when it recovers. Uptime Kuma is retired (SERV-473), so
there is one bot (`satlink`), one token (`SATLINK_CATENARY_BOT_TOKEN`) and one reader: the bot's direct
conversation with the person named by `CATENARY_ALERT_HANDLE`. Nothing pages. Catenary's own push (CANT-409)
wakes a phone for a new message, so a post reaches it as a Catenary notification (which says only "New message").

- **Watched** (SATL-183, `alerts/watch.json`): every long-running service of construct-server's
  production compose, never a `-dev` one, by its container healthcheck, plus its `/healthz` probe or
  reachability check where it has one. Regenerate with `bun server/src/alerts/derive-watch.ts` after
  compose or `targets.json` changes; a new service is unwatched until then. `compose-drift.yml`
  (SATL-195) checks daily, on a hosted runner and never on a pull request, that `watch.json` and
  `repos.json` match construct-server's `main` compose, and opens one issue naming what is missing.
  A service is down when any of these readings is, and recovered only when all that apply are
  healthy. The container source is two readings (SATL-181): the healthcheck (`unhealthy` is down) and the running state
  (`container_state`, from Docker's `State.Status`): `exited`, `dead`, `created` and `absent` are
  down, `running` is up, and `restarting`, `paused` and `removing` say nothing. A container looping
  in `starting` or `restarting` posts nothing (SATL-196).
- **Absent is a measurement only from a complete, fresh export.** `absent` (a watched container the
  export does not list: removed) is written by the `docker` collector in the same run that read the
  file, and only when the file passed the freshness rule (`generatedAt` under 90 s old) and the
  exporter's `complete: true` (every listed container projected; the collector re-checks that each
  entry read back valid and distinct). A stale, missing, malformed or older-format file (no
  `complete`, no `status`) writes no state sample at all, so the series goes stale and the judge
  sees unknown, never stopped. A container that was never observed (no health sample ever, such as
  the compose `identity` profile) is not judged by absence.
- **Reachability checks** (the `reach` collector): `amber`'s `/readyz` (SATL-192: 200 is good, any other answer is bad; its `/healthz` answers 200 whatever capture is doing; the one 503 that writes no sample is the cold-archive `no successful ingest has ever been recorded`, a first pass of about 5 minutes that compose gives a 15 minute start period, so a first deploy is neither up nor down, and a restart on a warm index is ready at once; a cold archive that never finishes is left to the container healthcheck), `ollama` (200 and `Ollama is running`),
  `open-webui` (2xx) and `copyparty` (anything below 500), by container name, so each must share a
  Docker network with `satlink`. A timeout or refused connection is a failed check. They feed the
  alerts only, not the boards.
- **What cannot be reported.** Satlink's own state and Catenary's messages are on the shared Postgres,
  so a Postgres that is fully down posts nothing, and a stopped `postgres` container is not seen
  as down either: the samples that would say so cannot be written. That is a documented limit, not worked around. A Catenary outage is reported once it is back.
- **Thresholds.** 3 failing samples in a row are down and 2 healthy ones are recovered, so a deploy's
  restart posts nothing. A stale sample, a hole over 2 minutes, `unprobed` or a failed source collector
  is unknown and changes nothing: absence is never down and never recovered.
- **Two tasks, one log** (SATL-40). `alerts-evaluate` (every 60 s) judges each watched service from its stored
  samples and opens or resolves an incident; `alerts-post` (every 30 s) sends what the log says is owed. They
  share only the database, so a hung Catenary never delays detection, and neither is a collector (invariant 12).
- **Incidents.** `incidents` has one row per outage (`subject`, `signal` = the reading that opened it,
  `state`, `opened_at` = its first bad sample, `resolved_at`). A partial unique index allows one unresolved
  incident per subject, so a restart or a second evaluator cannot open a duplicate; the streak is read from
  stored sample timestamps and the open row is the only memory, so re-evaluating the same samples changes
  nothing. `state` admits the five values of SATL-40 but only `detected` and `resolved` are written.
- **Events.** `incident_events` is append-only: `detected`, `resolved`, and for each attempt to post one of
  those, `post_ok` or `post_failed`. `ts` is the store clock. Opening or resolving writes the incident and its
  event in one transaction. `client_id` is a UUID derived from the incident id and the event kind
  (`clientIdFor`), stored on the event and repeated on its post events, so what is owed is a `detected` or
  `resolved` event with no `post_ok` for its `client_id`, and a retry always sends the same id, across restarts.
  `detail` is the exact message for `detected`/`resolved` and a fixed phrase with at most an HTTP status for
  `post_failed`, never a response body.
- **Retry** (SATL-184). A failed post is recorded as `post_failed` (HTTP status or "no answer", never a body)
  and the event stays owed. It is tried again with the same `client_id` after 30 s, doubling per failure up to
  15 min, so a day of outage is about 100 rows per event. 24 hours after the event a final `post_failed`
  ("gave up") ends it: Catenary being down for a day loses nothing, longer loses the oldest. Within one
  incident the recovery never overtakes its down post. A tick ends at the first failure that says nothing about
  one event (no answer, 5xx, 401/403, 408/429) because each try can cost its full 5 s timeout; the poster is
  its own task, so evaluation is never delayed by it.
- **Unconfigured** (no `CATENARY_URL`, token or handle) incidents are still recorded and `alerts-post` reports
  `unavailable` with the reason, so what is owed, and under 24 h old, posts when Catenary is wired up.
- **The thread link** (SATL-221): `post_ok` also stores `conversation_id`, the direct conversation `openDirect` returned on that run (null on rows written earlier; they get no link). With the optional `CATENARY_PUBLIC_URL` (the origin a browser reaches Catenary at, an origin only, https or loopback http, never `CATENARY_URL`, which is the internal address the bot token goes to) the Alerts page links each posted chip to `<origin>/#/c/<conversation id>`. Unset, the chip stays plain text.
- **For the Alerts page** (SATL-185, `alerts/read.ts`): `recentIncidents` (open first), `eventLog` (each event with the
  outcome of its post, aggregated in the database), `lastPostOk` (the Catenary channel's last successful post) and the
  `alerts-evaluate` and `alerts-post` runs in the collector status. The open-alerts figure is only said while the
  evaluator has finished a successful run within twice its interval: a stopped evaluator leaves open incidents it cannot
  close, so the answer is `unavailable`, never a 0. The same reading feeds the Overview's `openAlerts`.
- **Cutover from SATL-39.** Migration 0005 copies `alert_state` (one row per service) into the new tables in the
  same transaction: a service down and posted becomes an open incident with a `post_ok`; down and unposted an
  open incident whose `detected` event is owed under its old `client_id` (so a post that did get through is
  deduplicated by Catenary); a recovery still owed a resolved incident with the `resolved` event owed; a row
  that only says "fine" nothing. `alert_state` is not read or written any more but is kept for one release so
  the previous image runs after a rollback (migration rule 2); a rolled-back image resumes from the table as of
  the migration, so it may repeat a post made since. A follow-up drops it.
- **Feature warnings** (SATL-193, SATL-199, SATL-200). A service can be up and say that an optional feature is
  misconfigured (Switchyard's `subsystems.drydock`). The probe stores that as its own series,
  `probe_feature_<feature>` (`alerts/features.json` lists what is read; `docs/collectors/probe-docker.md`), and the
  evaluator judges it with the outage thresholds, 3 `warn` samples in a row open and 2 `ok` resolve. A warning is
  **its own incident**: subject `<service>/<feature>` (`switchyard/drydock`), `signal` `feature:<feature>`, in the
  same two tables, so it can be open while the service goes DOWN and RECOVERED and the two never replace each
  other (the one-open-per-subject index is on the subject). A service that is up with a warning open is healthy
  everywhere else: `probe_state`, the Overview, the Services board and uptime never read the series. No sample (a
  build without the field, a stale or missing reading, a hole over 2 minutes) is unknown and neither opens nor
  resolves, as for an outage.
  The message words are fixed and carry only allowlisted setting names and the four problem words, read back
  through the probe's filter (SATL-214, plain text, local time): `🟡 switchyard drydock warning` then
  `DRYDOCK_BASE_URL unreachable · since Dec 31 14:27` (more than 8 or dropped problems end `, and N more not named`;
  `warn` with nothing nameable reads `a problem it did not name`), `🟢 switchyard drydock cleared · warned N min` then
  `Dec 31 14:27 → 14:38`, and `CLOSED: ... warning is no longer watched; it was not confirmed fixed.` (unchanged:
  the store recognizes a retirement by that prefix). Never 🔴 or `RECOVERED`.
  **Retiring a watch:** removing an entry from `features.json` closes its open warning on the next tick with a
  `resolved` event whose text starts `CLOSED:` (`RETIRED_PREFIX`), because no route writes and the log is
  append-only. A `CLOSED` is not a recovery: the store sets `retired` on that event (`eventLog`), and any reader
  that counts recoveries or times a fix must skip it; nobody should parse the message to tell.
  **Warnings are not outages in the reads.** The store splits unresolved incidents by signal prefix
  (`openIncidentGroups`, `recentIncidents(limit, group)`); the open-alerts count (`evaluator.open`, and so the
  Overview's `openAlerts`) is the outages only (ruling 4 of the SATL-193 plan), and `GET /api/alerts` lists outages
  only until the warnings group of SATL-201. The evaluator reads `openIncidents()` (both).
- **Not here:** acknowledging, test posts and quiet hours (no non-GET route exists), direct push and the off-box
  heartbeat (SATL-11), and a shared `/healthz` warning contract for every service (SATL-193, not yet).

## Per-actor tokens

Every caller that writes to Satlink authenticates with its own bearer token, one
per actor (a collector, an agent, a human), never shared. This is the estate's
standard (PRINCIPLES.md §5): the audit trail relies on one process, one bearer,
one actor, and a leaked or expired credential is then one revocation rather than
an incident across consumers. Satlink's own credentials for reading other
services are likewise minted per consumer and recorded in Signet.

## Testing tiers

`server/test/lib` is the unit tier (no database, no env); `server/test/integration`
is the integration tier and requires `DATABASE_URL_TEST`, refusing to run without
it. The directory is the tier, mirroring Switchyard, so CI's two jobs are glob
runs with nothing to keep in sync.

## Health and build identity

`GET /healthz` is the estate's version-reporting contract (PRINCIPLES.md section 4); it also carries the collector summary, which never affects its status. The database probe behind it runs on its own
reserved connection with a deadline: a pool query against an unreachable server
queues rather than rejects, and sharing the pool would let busy-but-alive read as
dead. Sustained probe failure exits the process, because Bun never re-resolves a
database hostname and a restart is the only way to pick up a moved address. A
build with no release version reports `dev`. `sha` is the full commit whenever the image was given one, a merge build included, and `null` otherwise.

## Migrations

Drizzle migrations are committed under `server/drizzle/migrations` and applied
by the process itself before it listens, so there is no separate migrate step to
forget. They follow the five rules in switchyard's `docs/migrations.md`:
additive on hot tables; destructive change as a two-PR ladder across a release;
backfills over ~1000 rows in 500-row batches outside the migration; no CHECK
constraints with subqueries; indexes on populated tables `CONCURRENTLY` (which a
drizzle migration cannot hold, since drizzle wraps it in a transaction, so such
indexes need their own non-transactional file, added when the first one is).

## Practices scanner core

The practices board (SATL-6) scores each repo against seven practices read from its default
branch. `server/src/practices/` holds the parts every check shares.

**Repo list.** Derived, not typed: every compose service whose image is under
`ghcr.io/einlanzerous/` names its repo by the first path segment (`estate-asr` is aliased to
`chronicle`, as in the construct-server wiki generator), plus a short extras list for repos with
no image in compose (construct-server, signet, satlink, portfolio). Worktrees, rewrite backups,
archives and one-off branches that sit in ~/projects are not repos (name patterns in
`repo-scope.ts`). The derivation is a script that also confirms each repo exists and is not
archived; its output, with the evidence per repo, is checked in as `repos.json`. Kind is
`service` for compose-derived repos and set by hand for extras.

**Fail closed.** GitHub returns 404 both for a missing file and for a private repo the token
cannot see, so a 404 is only `missing` once `GET /repos/{owner}/{repo}` has shown the repo
visible with the same token. Anything else that stops a read (network error, timeout, 5xx, rate
limit, 401, 403) is `unreadable`, and so is a check that throws. This is the collectors'
"absence is a value" rule applied to cells. Retries cover network, 5xx and rate limits only,
inside a per-read deadline; a rate limit that resets after the deadline is not waited out. The
reader takes a token minted for the scanner alone, never follows a redirect (the next hop would
receive it), caps a response at 1 MiB, and treats a directory, symlink or submodule where a file is
expected as `unreadable`: a misconfiguration is neither a present file nor an absent one. A failed
visibility check is not cached, so one bad call cannot decide a repo's other cells.

**The checks (SATL-34; Plan is the seventh, SATL-53, below).** Each is `(repo, reader) -> {state, evidence}` in
`server/src/practices/checks/`, registered by `check.id` in `checks/index.ts`. `readApi` is the reader's
second method (a JSON GET under the same fail-closed rules) for the runners API and the git tree.

| Column     | `present`                                                                                                                                                                                                                                                                               | `stale`                                                                                                                                                                                                                                                                                                                   | `missing`                              | Source                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR         | a job in `.github/workflows/pr-review.yml` has `uses:` Einlanzerous/construct-server `pr-review-reusable.yml`                                                                                                                                                                           | the file exists and no job uses it: a **local copy of the reviewer logic is `stale`**, as are malformed YAML, an empty file and `jobs` that is not a mapping. construct-server, which owns the workflow, calls it by `./.github/workflows/pr-review-reusable.yml`; that form is `present` there and `stale` anywhere else | no file                                | YAML parsed with `Bun.YAML` (no dependency; a duplicate top-level `jobs` key is last-wins there while GitHub rejects the file). A drifted caller is `stale` too: rules S1 to S5 (_Practice definitions_)                                                                                                                                                                                                                                                 |
| Wiki       | `docs/architecture.archify.json` parses and passes the file-only rules of construct-server's `architecture-map-check.sh` (pin url and 40-hex revision for this repo, component ids, at most 3 well-formed sources, line numbers up to 999999999, at least one component citing sources) | exists but archify would refuse it                                                                                                                                                                                                                                                                                        | no file                                | Whether cited paths exist at the pinned commit needs a checkout, so it is not read here; that script's CI conclusion (the "Check the architecture map" check run) is a later, stronger signal. These rules are a port of a rule another repo owns; SATL-44 replaces them with the owners' results                                                                                                                                                        |
| Portfolio  | a system for the repo in the portfolio's `src/data/systems.ts`                                                                                                                                                                                                                          | listed with `pending: true`                                                                                                                                                                                                                                                                                               | not listed                             | The file is scanned (strings, comments and nesting tracked), never executed. Repo to system name is an explicit table in `portfolio.ts` for the names that differ (`construct-server`, `project-eidolon`, `cta-watch`, `cook_book`). The ticket's "`status: pending`" is `pending: true` in the real file                                                                                                                                                |
| Semver     | `release-please-config.json` and `.release-please-manifest.json`, every manifest version bare semver                                                                                                                                                                                    | one file without the other, bad JSON, or a `v` prefix                                                                                                                                                                                                                                                                     | neither file                           | **The v-prefix test is close to vacuous**: a release-please manifest never carries one, so this is mostly "both files exist" until the observed version from Switchyard's delivery matrix (SATL-22) arrives; nothing here calls Switchyard                                                                                                                                                                                                               |
| Base image | every `FROM` names a cycle the check's small table proves (`alpine:3.23`, `node:24-alpine`)                                                                                                                                                                                             | a floating tag decidable from the table: no tag, `latest`, a known alias (`alpine`, `slim`), a bare major (`alpine:3`)                                                                                                                                                                                                    | n/a: no Dockerfile is `not_applicable` | Dockerfiles from the recursive git tree with construct-server's path pattern. Everything the table cannot decide is `unreadable` ("undecidable here; check-base-images.sh owns the rule"): `ubuntu:noble`, `node:jod-alpine`, a digest with no cycle, `node:99`, an unknown image, an unresolved `FROM ${VAR}`. **End-of-life is not evaluated.** A git-tree body over the reader's 1 MiB cap makes that repo's cell `unreadable` for good (fail closed) |
| Runner     | at least one runner registered to the repo is online                                                                                                                                                                                                                                    | registered, all offline                                                                                                                                                                                                                                                                                                   | the API lists none                     | `GET /repos/{owner}/{repo}/actions/runners` needs admin: 403, and 404 (a permission answer here, not an absence), are `unreadable`. Repo-level runners only                                                                                                                                                                                                                                                                                              |

Follow-ups, not done: SERV-294 (a `--json` mode on `check-base-images.sh` in construct-server) and
SATL-44 (replace the ported Base image and Wiki rules with the owners' results, EOL and warn window
included, which the ticket maps to `stale`; the cycle table goes away).

`not_applicable` is unreachable for Wiki, Runner and Semver after the `appliesTo` widening below, so
only Portfolio and Base image can return it and only they have a test for it.

`appliesTo` was revisited against what each check needs. Semver now covers every kind (the portfolio
site releases through release-please). Base image now covers every kind (any repo can ship a
Dockerfile; the check answers `not_applicable` itself). Portfolio stays service and host (a site or
library is not a portfolio system); PR, Wiki and Runner stay all kinds (the shared reviewer runs on
the self-hosted runner, so any repo that calls it needs one).

`scan-all.ts` scans `repos.json` once with `GITHUB_TOKEN` taken from the environment and prints
counts per state per column through `countsByState`, never per-repo values.

**Undecided practices.** A practice with no definition reports `not_defined`, and a defined one whose
check is not written yet reports `not_implemented`. Neither is `missing`, so the board never shows a
gap nobody defined. None is undecided today: Plan is defined and Dispatch is cut (_Practice definitions_).

## Practice definitions (SATL-33)

SATL-33's approved plan is the decision of record for what Plan, Dispatch and a stale reviewer
config mean as practices; this section states what was settled and repeats none of the reasoning.
Each subtask adds its part.

**Plan (SATL-53): the column is "Plan doctrine".** One cell per repo in `repos.json` (every kind, no
Switchyard read). `present` when `REVIEW.md` on the default branch has a `## Reviewing a plan`
section that Switchyard's `doctrine.sh` would report `found` (`checks/plan.ts` is a TypeScript port,
checked against recordings of the real script in `test/lib/fixtures/practices/doctrine-corpus/`,
`bun test/record-doctrine.ts <switchyard checkout>` re-records them): the exact heading line, up to
the next `## ` or the end, an empty or blank-only body is `missing`, and a one-paragraph body with one
repo-relative `.md` link is followed once (an absent target is `missing`; an absolute or URL target is
not followed and reads as inline; a `..` target is `unreadable`). `missing` only on a 404 from a repo
the token was shown to see; every failed read is `unreadable`. `stale` and `not_applicable` are unused.

The cell reads the repository, not Switchyard's rule. `present` therefore says the section exists,
**not** that plans are reviewed: the project may be absent from the plan-review rule's list, the rule
may be off, and the pass's token reads only public repos and switchyard's own. The last is carried as a
separate fact that leads the evidence and never changes the state: `CI reads (public)`,
`CI reads (switchyard)`, `CI skips: private` or `CI reach unknown` (from `GET /repos/{owner}/{repo}`,
`GithubReader.readRepo`). It is in the `GET /api/practices` payload; the board does not draw it on a
`present` cell. The three phrases copy a Switchyard fact and go stale if the pass's token is widened.
Repos with no Switchyard project (they owe nothing under PRINCIPLES.md section 5) are scored anyway and
read `missing`, so they cannot be fully covered. Plan entering the applicable cells steps the coverage
trend on the day it lands: a definition change, not a regression. Evidence is built within 300
characters (the store slices silently), the phrase or the failing call first.

**Dispatch (SATL-52): there is no Dispatch column.** The registry has no `dispatch` entry, so the
matrix has seven columns. Eligibility today is a constant in Switchyard's dispatcher and arming is
a host file, so a per-repo cell would read `missing` for every repo but one and tell nothing. A new
SATL ticket brings the column back once Switchyard holds a dispatch project list to read. Scans
stored before the cut hold a `not_defined` `dispatch` cell per repo; they still build (the row
carries the cell, no column draws it, no KPI counts it) and retention removes them with the scans.

What another project needs to become dispatch-eligible is Switchyard work, recorded in the plan: a
project list in place of `DISPATCH_PROJECT_KEY` (`frontier.ts`) and the `DISPATCH_REPO_URL` default
(`dispatch.ts`), a per-repo local gate in place of `verify:fast` (`session.ts`), clone naming
and a push login not tied to `switchyard-<KEY>` (`paths.ts`), and a working PR reviewer in the
joining repo.

**Stale config (SATL-54): folded into the PR column.** There is no extra column. On the PR check's
success path (a job calls the shared reviewer) `checks/pr-config.ts` judges **each caller job** on
its own `with:` block, and a job that is not a caller (amber's audit job) is ignored. Any fired rule
makes the PR cell `stale`, the evidence leads with the rule ids, then the jobs, then values, all within
300 characters. An undecidable input (non-string `prompt_ref`, `prompt_repo` or `sensitive_paths`,
a pattern outside the evaluated set) is `unreadable`, never `stale` or `present`; a fired rule outranks
an unreadable one. A ref compares case-sensitively and `refs/heads/` is stripped, so `refs/heads/main`
is `main`. construct-server's own `./` call compares against `main`, so S2 and S5 never apply to it.

| Rule | Fires when                                                                                                                                                                                                                    |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1   | `prompt_ref` differs from the `uses:` ref (any `${{ }}` expression counts), or `prompt_repo` is not `Einlanzerous/construct-server`                                                                                           |
| S2   | the `uses:` ref is not `main` and `prompt_ref` is unset                                                                                                                                                                       |
| S3   | a repo other than construct-server holds `.github/workflows/pr-review-reusable.yml` or `.github/review-prompt.md` (two fixed-path reads, no tree read)                                                                        |
| S4   | `sensitive_paths` is absent or empty, misses `.github/workflows/pr-review.yml` or `REVIEW.md`, or matches `satlink-probe/unmatched.txt`                                                                                       |
| S5   | `uses:` and `prompt_ref` name the same non-`main` ref and the workflow or the prompt blob there differs from main's, or the ref does not exist on construct-server (a pin that matches and is identical to main is `present`) |

S4's evaluator on the runner is GNU `grep -E`; Satlink evaluates a JavaScript `RegExp`, and the
dialects differ, so a pre-scan evaluates only a whitelist (literals, a backslash before punctuation, `.`,
`^`, `$`, `|`, plain groups, `* + ?` and `{n}` `{n,}` `{n,m}` once after an atom, bracket expressions
of literals and ranges) and names anything else `unreadable` (a leading `-` (the runner calls `grep -qE` without `--`), backslash-letter, `\<`, POSIX classes,
`(?`, lazy quantifiers, a newline, a leading `]`, a `[` or backslash inside a bracket, and so on). It does
not shell out to grep. Requiring both probes is this plan's policy, not a workflow rule. The stale
count today is expected to be zero: the rules are a tripwire, not a backlog. S5 reads construct-server
through `readApi` at `contents/<path>?ref=<url-encoded ref>`.

## The practices snapshot and trend (SATL-35)

The scan (`docs/collectors/practices.md`) stores each run as one `practice_scans` row plus its
`practice_cells` in a single transaction, so a half-written scan cannot be read as a snapshot: it
does not exist until it commits. A scan with nothing readable is never stored (the task is
`unavailable`), and a partial one is stored with its unreadable cells as `unreadable`. The KPIs are
pure functions of cells (`practices/kpi.ts`) evaluated at read time; only the trend's input (two
counts per scan) is stored, because cells are pruned to the newest 30 scans while the daily counts
are kept forever. The trend says `not_enough_history` until a complete snapshot 30 days back
exists, and partial scans are excluded from it (rule and reason in `docs/api.md`). The read
side mirrors the Overview's honesty (`unavailable` with a fixed class, `not_wired`, `stale`).

## Harnesses on the Evals board that are not wired (SATL-37)

Plan reviewer and seeded-bug scoring (SATL-38), post-deploy verifier (Switchyard has no verification
totals route and there is no ticket for one; agreement with a human also needs a recorded verdict),
dispatch-agent (no measure defined) and Eidolon (publishes no results). Model bakeoff is not drawn.

## Not decided yet

The app shell and design tokens
(SATL-14), secrets and runner onboarding (SATL-15), and the list of collectors.

Collector docs live in `docs/collectors/` (the delivery ledger reader: `docs/collectors/ledger.md`).
The active-users readers (Argosy watching now, Lyceum active in 15 minutes): `docs/collectors/active-users.md`.

Host collectors (disk, memory, CPU and uptime, temperatures, GPU, backup status) and the disk fill forecast: `docs/collectors/host.md`.

## Invariant detail moved from CLAUDE.md (SERV-317)

Spec-level detail that used to sit in `CLAUDE.md` invariants 12, 13, 17 and 18.
The rule stays in `CLAUDE.md`; the points below were not recorded elsewhere in
this file.

**Collector runtime (invariant 12).** Collector names must not start with
`maintenance:`; timers are capped at 2^31-1 ms. A collector's `timeoutMs` bounds
`collect()` only: at the deadline the signal fires and the run is an `error`.
The store write after it is one transaction and cannot be aborted, so the slot
stays held until it settles (no overlap at the database); a write stuck past
`WRITE_DEADLINE_MS` is recorded `error` but still holds the slot (the pool and
the DB watchdog end a dead one). A collector returns `{ samples }` (non-empty)
or `{ unavailable: reason }` (non-empty reason) and nothing else; anything else
is an `error` run that wrote nothing.

**Practices scan (invariant 17).** The scan row and all its cells are written in
one transaction (`practices/store.ts`) and nothing reads a scan that did not
commit. The task writes nothing without `PRACTICES_GITHUB_TOKEN` or when no
cell was readable; a partial scan is stored `partial` with `unreadable` cells,
never `missing`. The CHECK lists mirror `PRACTICE_STATES` and
`PRACTICE_SCAN_STATUSES`: an integration test and the CI `check` job
(`db:generate` must leave no diff) fail a state added without its migration.
`practices` is a required `createApp` dependency, since a forgotten one would
404 quietly behind the gate. A scan dated ahead of the clock is refused at
write, never blocks scanning, and reads as stale.

**The Overview's Practice coverage panel (SATL-110, invariant 15).**
`createOverview` takes the same `PracticesSource` as the route, so the panel
is the board's own answer (`overview/practices.ts` only picks the reading kind
and copies each column's `presentCells` / `applicableCells`; it recounts
nothing) and the two cannot disagree about a scan. The design has no Practices
or Evals KPI tile: they are `panels`, next to the Alerts panel that is not
built. A scan whose task's latest run failed is hidden like any failing
collector's data, with `lastGoodAt`. A column with no applicable cell is
`not_measured` and says why (never 0 of 0), and a scan with no applicable
column is `unavailable`. A failed practices read costs the panel only.

**Service drill-down (invariant 18).** The name is checked against the probe's
target list (the service name is the target without `-dev`) before anything
else: an unknown one is a fixed `404` that never echoes it and never reaches
the cache or the store; store reads take only registered target names, as bound
parameters. The cache (`SERVICE_CACHE_TTL_MS`, 15 s, per `(env, name)`) holds at
most one entry per registered service and env. A future-dated reported deploy is
no marker and no last deploy; a start after its own sample is no uptime.
`restarts` always says `since_recreate`. Route, errors, via, migrations, the
Bindery key and Access AUD are cut and must not be added as numbers.
