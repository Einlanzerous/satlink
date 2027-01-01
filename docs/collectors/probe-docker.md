# Probe and Docker-state collectors (SATL-19)

Code: `server/src/collector/collectors/probe-docker/`. Two collectors, `probe` and `docker`, each every
60 s with a 15 s run deadline, registered by one line in `collector/registry.ts`.

## Probe

`GET <url>` per target with a 3 s timeout, redirects not followed, body capped at 64 KiB. Subject is
the service name.

| state         | stored as `probe_state` | when                                                                                                                                                                                     |
| ------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unprobed`    | 1                       | target registered with `url: null` (no `/healthz` declared); nothing is requested                                                                                                        |
| `unreachable` | 2                       | connect error, timeout, redirect, non-JSON or markup body, JSON without the contract, other status                                                                                       |
| `unhealthy`   | 3                       | contract body (`status`, `version`, `sha`) with a non-ok status on 200, or any 4xx/5xx status (identity on the failure path is the part most worth reading); version and sha labels kept |
| `healthy`     | 4                       | 200, JSON content type, contract body, `status: "ok"`                                                                                                                                    |

The codes live in `shared/` (`PROBE_STATE_CODES`); none is 0 because zero is a claim, and the order
means nothing. `probe_latency_ms` is written only when an HTTP response arrived (so also for a
redirect or HTML body, never for a timeout or refusal). Labels on `probe_state`: `version` and `sha`
exactly as the service sent them (a `v` prefix stays; a `null` sha is simply absent; one holding
U+0000 or an unpaired surrogate, which jsonb refuses, is left out rather than rewritten and changes
nothing else, SATL-150; a body that is not valid UTF-8 still classifies as it otherwise would, but a
`version`, `sha` or `latest` holding U+FFFD, which is what an invalid byte decodes to, is left out the
same way, SATL-174), and `cause` on a non-healthy state
(`timeout`, `connect-error`, `redirect`, `not-json`, `not-contract`, `status-200`,
`status-503`, `http-<n>`, `body-too-large`).

### Self-reported start and migrations (SATL-129)

A contract body (healthy or unhealthy) may also carry the optional `started_at` and `migrations`
fields of PRINCIPLES section 4. Each becomes a sample on the same subject and timestamp as the state;
neither can change the state, and an `unreachable` or `unprobed` target writes neither.

| metric                     | value                                            | written only when                                                                                     |
| -------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `probe_started_at_s`       | `started_at` as Unix seconds, fraction truncated | a real RFC 3339 instant in UTC (`Z` or `+00:00`), after the epoch                                     |
| `probe_migrations_applied` | `migrations.applied`, label `latest`             | `applied` is an integer from 0 to 1e15; a 0 is a reading. `latest` labels it only when usable (below) |

An absent, `null` or malformed value writes no sample, never 0. `latest` is stored when it is a string of
1 to 200 characters with no control characters or unpaired surrogates (jsonb refuses some of those, which
would fail the whole insert); otherwise, including the `null` that goes with `applied: 0`, the count is
stored without the label. No board reads these series yet.

### Watched optional features (SATL-199)

A service can be up and still say that an optional feature is misconfigured (Switchyard's
`subsystems.drydock`, `warn: true`, while `status` stays `ok`). `server/src/alerts/features.json`
lists the features read: one entry of `service`, `feature` and `settingPrefix`, today
`switchyard` / `drydock` / `DRYDOCK_`. Nothing else in `subsystems` is read, and an empty list reads
nothing. An entry whose service is not in the active target list (a `PROBE_TARGETS` override) is
not read, and neither the probe nor boot fails; a unit test checks that every entry names a service
in the checked-in `targets.json`.

In the request it already makes, the probe reads `subsystems.<feature>` from a **healthy** contract
body and writes one more sample on the same subject and timestamp, `probe_feature_<feature>`:

| value | meaning                               | label                                                  |
| ----- | ------------------------------------- | ------------------------------------------------------ |
| 1     | `ok`: the service said `warn: false`  | `feature`                                              |
| 2     | `warn`: the service said `warn: true` | `feature`, `problems` (`[{setting, problem}]`), `more` |

The codes are `FEATURE_STATE_CODES` in `shared/`; none is 0.

**Unknown rule.** No sample is written, and nothing else changes, when `subsystems` or the feature is
missing or not an object, when `warn` is not a boolean (`"true"`, `1`, `null`, missing), or when the
target is unreachable, unhealthy or not the contract. A service that does not say is never `ok`, so a
later reader treats a gap as unknown: it neither opens nor resolves a warning. A feature that never
reports (renamed field, wrong target) is therefore silent in the data; the alerts page lists each
watched feature with its last reading or "never reported" (SATL-201).

**Filter.** The label holds no free text from the body. A problem is kept only if `setting` starts
with the entry's `settingPrefix` and matches `^[A-Z0-9_]+$` at no more than 64 characters (so
`^DRYDOCK_[A-Z0-9_]{1,56}$`), and `problem` is one of `missing`, `malformed`, `unreachable`,
`token_refused`. Repeats are folded, at most 8 are kept, and everything dropped or beyond the cap is
counted in `more`. A value, URL or secret a service wrongly put in `setting` fails the shape and
reaches no sample, log or alert. The feature reading never changes `probe_state`, latency or the
self-report samples.

### Target list

`targets.json` is generated: `bun server/src/collector/collectors/probe-docker/derive-targets.ts`
reads `~/construct-server/docker-compose.yml` and `docker-compose.dev.yml` (the dev variants exist
there as `*-dev` services). A service is a target when its image's repo is in
`server/src/practices/repos.json` (first-party, the same list as the practices board) and it is not
a one-shot (`restart: "no"`). The URL is `http://<service>:<port>/healthz`, unless the service
carries a `construct.unprobed` label (below). A
`construct.healthz-port` label (mapping form, a literal port, SATL-128) names that port: such a service is
probed without a live check (basis `port from construct.healthz-port label, not verified at derivation`),
and the label wins over any other port. Without it the port is the one the service's own compose
healthcheck dials for exactly `/healthz` (a URL or the bash `/dev/tcp` form). A first-party service with an HTTP port but neither is checked live at derivation: one bounded, read-only `GET /healthz` on its host-published loopback port, judged by the probe's own contract check; it is probed when it answers the contract. A service sharing no compose network with the `satlink` block is `url: null` with basis `shares no Docker network with satlink`, whatever its healthcheck says (SATL-115): a URL Satlink cannot dial would read `unreachable` forever. With no `satlink` block on a network, derivation fails. Everything else is `url: null` (registered, `unprobed`). Each target records `basis`, why it is probed or not (no HTTP port in compose, no published port to verify, did not answer the contract, unreachable at derivation). Unreachable at derivation means unprobed, so re-derive when a service gains the contract or was down. `hostPort` is the
host-published port for that container port (null if none) and is read only by `evidence.ts`.
Review the diff when regenerating: a service that adds a `/healthz` healthcheck moves to probed.
A first-party service is a target only once its repo is in `repos.json`: a new one needs `practices/derive-repos.ts` first,
then this, then `alerts/derive-watch.ts`. The daily `compose-drift.yml` run reports a service that skipped a step.

**`construct.unprobed` (SATL-135).** A service's owner states why it is not probed with this compose
label, the same one construct-server's healthcheck-coverage script reads. A labelled target is
`url: null` with the reason, trimmed, as its `basis`. The label wins over every port source,
including the `construct.healthz-port` label, the self row and the wiki row, and over the network
check; no live check runs. It is stored as `unprobed` like any `url: null` target, never healthy.
A blank reason is no label. The reason is read from a quoted one-line value with no `$`, in mapping
form (`construct.unprobed: "<reason>"`) or list form (`- "construct.unprobed=<reason>"`); the
label on a target in any other form stops derivation, naming the service. It makes no service a
target: third-party images and one-shots stay out whatever they are labelled.

**The self row.** Satlink's own compose block has no healthcheck (the image's `HEALTHCHECK` checks the
body, and an override would not) and no published port, so the generic rules cannot probe it. One named
exception, keyed to `SELF_REPO = "satlink"` in `targets.ts` and not a general rule: the candidate is
marked `self`, its port is the `PORT=` entry of its compose `environment:`, and it is not verified at
derivation (basis `self: port from compose PORT, not verified at derivation`). With no `PORT=` it is
`unprobed` (`self: no PORT in compose`), never a guessed port. It is an ordinary probed target with no
new reading kind, so it follows invariants 4, 15 and 16. Honest copy: the self row proves the contract
answered at `asOf`, not liveness, because a process cannot vouch for itself; liveness comes from the
delivery reconciler once satlink is registered in Switchyard's inventory.

**The wiki row (SATL-98, SATL-100).** The estate wiki is a third-party `nginx` image, so no first-party
rule reaches it, and its compose block has no port or healthcheck. A second named exception in
`targets.ts` (`WIKI_SERVICE`, `WIKI_IMAGE`, `WIKI_PORT`), needing both the `nginx` image and the service
name `wiki` and evaluated before the first-party filter, supplies port 80 and `/healthz` itself (basis
`wiki: port and path fixed in derive code, not verified at derivation`); any other nginx or postgres
service stays a non-candidate. Its `/healthz` answers the PRINCIPLES section 4 JSON (construct-server
SERV-343): 200 `ok` is healthy, 503 is unhealthy (`http-503`), and `version` is the literal `static`, not
semver, which the probe stores as sent. The probe is unchanged, so an HTML 200 or an oversize body is
`unreachable` for the wiki as for every other target. The hard-coded port and name are checked against
compose and the mounted nginx conf by `bun run verify:router-aliases [routers.yml] [docker-compose.yml]`
(the daily host timer reads the deploy root; by hand before merging a construct-server PR that touches
the wiki block or `config/wiki/`).

`PROBE_TARGETS` (JSON array of `{name, url|null}`) replaces the list. Malformed or empty is
`unavailable` with a reason, not a boot failure.

## Docker

Reads `GET /containers/json?all=true` and `GET /containers/{id}/json` and nothing else (the path is
checked against an allowlist before any request; ids must be hex). `DOCKER_API_BASE` is a socket path,
`unix://` path, or the http URL of a GET-only socket proxy (SATL-16 recommends one; direct socket
access is not assumed). Unset, malformed or unreadable is `unavailable` with a reason and no samples.

An inspect body contains every environment variable of the container, secrets included. `extractContainer`
keeps seven fields (name, id, `org.opencontainers.image.revision` label, `State.StartedAt`,
`RestartCount`, `State.Health.Status`, `State.Status`) and the body is garbage after that; JSON parse errors are
replaced by a fixed message because a parser's text can quote the input. A test feeds a fixture with
fake secrets and asserts they appear in no sample, label, reason or log.

Subject is the container name. Samples: `container_started_at_s` (Unix seconds), `container_restart_count`,
`container_health` (`DOCKER_HEALTH_CODES`: none 1, starting 2, healthy 3, unhealthy 4; `none` is a
container with no healthcheck). Every sample is labelled with `container_id` (and `image_revision`
when present). Compose recreating a container resets the restart count, so a count that
fell under a new `container_id` is a recreate, and a `0` under a new id says nothing about earlier runs of the old container. `container_state` (SATL-181; `CONTAINER_STATE_CODES`: running 1, restarting 2, paused 3, created 4,
exited 5, dead 6, removing 7, absent 8) is the seventh field's sample, read by the alerts only, which is why it is
not in `DOCKER_METRIC` (other readers take the newest of those). `absent` (labelled `state: absent`, no container
id) is written for each watched container missing from an export that is known complete, see "Running state
and absence" below. A field Docker did not give (never-started container, non-integer count) gets no
sample. If no container yields any sample the run is `unavailable`.

## State-file mode: the host exporter (SATL-57)

`DOCKER_STATE_FILE` (optional, no default, an absolute path; blank is unset) makes the collector read a
file instead of a Docker API. It is a separate setting because `parseDockerBase` treats any value
starting with `/` as a unix socket, and **boot fails when it and `DOCKER_API_BASE` are both set**: one
source at a time. Neither set keeps the collector `unavailable` ("DOCKER_API_BASE is not set").

The file is written on the host by a systemd **user** unit (no sudo, no socket mount in the container,
and satlink never sees an environment variable). `server/src/host/docker-state-export.ts` runs
`docker ps -aq --no-trunc` and `docker inspect` (nothing else), projects each body through the
collector's own `extractContainer` (`container-state.ts`, one copy) and writes
`{ "generatedAt": <ISO>, "containers": [<the six fields>] }` atomically with mode 0644. On any failure it
exits non-zero and leaves the old file, which then ages out.

The collector reports `unavailable`, with a fixed reason and no samples, when the file is missing,
unreadable (or over 1 MiB), truncated or malformed, has no readable `generatedAt`, is **older than 90 s**
(`STATE_STALE_MS`) or dated more than 5 s ahead, or holds no usable container. Each container is
validated again on read (hex id, Docker's name rule, 40-hex revision, integer counts, a known health
state; extra keys are never copied).

Host install (`host/docker-state/`): `SATLINK_TAG=<tag construct-server pins> host/docker-state/install.sh`,
run as the host user from a satlink checkout **at that tag** (`X.Y.Z` is `vX.Y.Z`; `X.Y` is the highest
`vX.Y.*`; anything else is refused), so the projection and the collector come from one release. It
bundles the exporter into one file under `~/.local/share/satlink-docker-state/`, creates the output
directory `~/.local/share/satlink-docker-state/state/` (0755; the file is `docker-state.json`), renders
`satlink-docker-state.service` and `.timer` into `~/.config/systemd/user` and enables the timer.
The timer fires every 30 s with `AccuracySec=1s`; the service is a oneshot with
`TimeoutStartSec=25s`, under the interval, so a hung `docker inspect` cannot pile runs up. `--no-enable`
renders without touching systemd. The user needs lingering (`loginctl show-user $USER -p Linger`); the
script warns and never runs sudo. There is no auto-update: re-run the script after a release that changes
the projection. The compose bind source is the output directory (read-only, long syntax with
`create_host_path: false`, in the construct-server PR, not here).

## Running state and absence (SATL-181)

The exporter adds one field per container, `status` (Docker's `State.Status`, one of the known words,
nothing else) and one top-level boolean, `complete` (every listed container was projected). Nothing sensitive
is added. Rollout order does not matter:

- **Old file, new Satlink:** no `status`, no `complete`. Every container reads `status: null` (unknown), no
  `container_state` sample is written and no absence is claimed, so nothing alerts until the exporter is
  re-installed.
- **New file, old Satlink:** extra keys are never copied, so it reads exactly as before.
- A `status` this build does not know is null, and the container is kept.

Telling "gone" from "unknown": the collector writes `absent` only when it has just read a file that is under
90 s old, whose `complete` is true and whose entries all read back valid and distinct (with the API source:
every listed container inspected). Otherwise it writes no `container_state` sample for anything not listed,
and the run is `unavailable` if the file is stale or unreadable, so the alerts see an ageing series, which is
unknown after two minutes. A watched container is one whose watch entry has the `container` source
(`alerts/watch.json`).

Limits: a container in a restart loop alternates `restarting` and `running`, which say nothing; the alerts
see it through `container_restart_count` (SATL-196, `docs/design.md` "Alerts"): 3 separate restarts in 15 minutes
post a DOWN, and a loop of 9 minutes or more between crashes posts nothing. A `starting` health that never
settles has no rule of its own. Postgres fully down cannot post, as Satlink's own state is on it.

## Container memory (SATL-45)

Collector `container-memory` (every 60 s, 15 s deadline; `container-memory-collector.ts`,
`container-memory.ts`). **Design change from the ticket.** The ticket (written before 0.2.0) reads
`GET /containers/{id}/stats` through `DOCKER_API_BASE`. Since 0.2.0 the container holds no Docker access at all, so
the stats read lives in the host exporter and Satlink reads the same state file: no socket in the container,
no second source setting, one freshness rule. It needs `DOCKER_STATE_FILE`; without it, or with only
`DOCKER_API_BASE`, it is `unavailable` ("DOCKER_STATE_FILE is not set").

Exporter side (`server/src/host/docker-state-export.ts`). After `docker ps` and `docker inspect` it calls
`GET /containers/{id}/stats?stream=false&one-shot=true` on the local Docker socket (`/var/run/docker.sock`,
`SATLINK_DOCKER_SOCKET` overrides) for each **running** container only, six at a time, 4 s per call, and the whole
phase at most 10 s and never past 20 s from the run's start (the unit's `TimeoutStartSec` is 25 s, the timer
30 s). `one-shot` returns at once instead of sampling for a second per container. Two numbers are kept from each
body and the body is dropped; the container's environment is never read (stats bodies have none, and inspect
goes through the same projection as before).

- **Usage** is what `docker stats` shows: `memory_stats.usage` minus `stats.inactive_file` (cgroup v2) or
  `stats.total_inactive_file` (v1); with neither, the raw usage stands; a cache larger than usage is not
  subtracted.
- **Limit** is inspect's `HostConfig.Memory`, not the stats body: with no limit Docker reports the host's total
  memory as `memory_stats.limit`, which would be a made-up limit. `0` is no limit and stores no limit sample.

State file: `containers` is unchanged (the six fields), and a new optional top-level `memory` adds
`{ "containers": [{ id, name, state, usageBytes, limitBytes }] }`, `state` being `sampled`, `stopped` (not
running: no sample) or `failed` (running, but the call failed, timed out, or the body had no usable
`memory_stats.usage`: no sample, never 0; `limitBytes` is `null` or a positive integer and only on `sampled`).
Compatibility both ways: an older Satlink ignores `memory`; a file from an older exporter has no `memory`,
and the collector reports it `unavailable` ("exporter predates it"), not zero. A malformed section reads
as absent. A failed stats phase never fails the export: the health fields do not depend on it.

Samples (subject is the container name, label `container_id`): `container_mem_usage_bytes`, and
`container_mem_limit_bytes` only for a container that has a limit. The run is `unavailable` when no running
container yielded a sample (all stopped, or every read failed). When some failed, the rest are written and the
failed ones are a missing series (as in Partial reads below), which the card stops listing after two
intervals. A host that has `docker` but whose user cannot reach the socket path gets `failed` for every
container.

Rolling it out is an owner step: a new exporter must be installed on the host (`SATLINK_TAG=<tag>
host/docker-state/install.sh` from a checkout at the release tag) before the collector has anything to read;
until then the Container memory item reads `unavailable`.

## Real run

`bun server/src/collector/collectors/probe-docker/evidence.ts [socket]` runs each collector once and
prints counts only. From the host, Docker DNS names do not resolve, so it rewrites each probed target to
`127.0.0.1:<hostPort>` and counts the targets with no published port as not probable.

## Partial reads

If some containers cannot be inspected (a failed or oversized inspect, a name or Id that fails
validation) the run is still `ok` with the samples that were read: `CollectResult` has no note field,
so the dropped containers are visible only as missing series. Stored strings are bounded: the
container id is the one the request was validated with, the name must match Docker's own rule, and
`image_revision` is stored only when it is a 40-hex commit; a restart count beyond 1e15 gets no sample.
