# Delivery-ledger collector (SATL-22)

`ledger`, every 5 minutes. One `GET {SWITCHYARD_URL}/v1/delivery/matrix` with
`Authorization: Bearer {SWITCHYARD_TOKEN}` (a per-actor token, minted in SATL-15). Satlink reads;
registering a service is Switchyard's job. The HTTP read (bearer token, no redirects, body cap,
status-to-reason mapping) is the shared client in `server/src/lib/switchyard-client.ts`, which any
collector that reads Switchyard uses; this collector owns only the matrix shape and its samples.

## Unavailable (writes nothing)

URL or token unset (blank is unset), 401/403, a redirect (a Cloudflare Access login or a moved
endpoint; never followed, so the token is not forwarded), any other non-2xx, timeout (15 s),
network failure, a body over 4 MiB, a body that is not JSON, and JSON that lacks the fields below.
No retry within a run; the next tick is the retry. Reasons carry a status code or a fixed phrase,
never a body or the token.

Two answers that parse are refused too. A matrix with no services or no environments is
`unavailable` ("matrix has no services"): Switchyard answers `rows: []` for a reset or
misconfigured ledger, so writing zero services would be a claim about a ledger that has some. A
matrix with no `is_production` environment is `unavailable`: nothing could be compared.

Parsing is strict on enums (`probe_state`, a claim `status`) and on the envelope: a new value or a
new response shape makes every service unavailable until the reader is updated. That is
deliberate (fail closed), not a bug. Unknown extra fields are ignored.

`SWITCHYARD_URL` must be https, or http only for localhost, 127.0.0.1 or ::1 (the bearer token
must not cross a network in cleartext), with no query or fragment. One named exception (SATL-49):
`SWITCHYARD_ALLOW_HTTP_HOST`, a single bare hostname (no scheme, port, path, wildcard or list;
blank is unset). An http URL is then accepted when its parsed hostname equals that value exactly,
case-insensitively, so `http://switchyard:4002` works on the Docker bridge (`construct_net`), where
the token never leaves the host. Deploy sets it to `switchyard` (SATL-15). Lookalikes
(`switchyard.evil.example`, `switchyard-x`, `http://switchyard@evil/`) are refused, and unset
means loopback-only as before.

## Samples

| metric                             | subject       | value                                                     | labels                                                              |
| ---------------------------------- | ------------- | --------------------------------------------------------- | ------------------------------------------------------------------- |
| `delivery_state`                   | `service:env` | code from `DELIVERY_STATE_CODES` (`shared/`), never 0     | `service`, `env`, `version`, `sha` (as reported, omitted when null) |
| `delivery_last_reported_deploy_ts` | service       | epoch s of the newest succeeded _report_ (a claim)        | `service`; absent when nothing was reported                         |
| `delivery_releases_ahead`          | service       | Switchyard's `drift.releases_ahead`, 0 when none          | `service`; only when dev and prod are both observed                 |
| `delivery_ahead_since_ts`          | service       | epoch s the oldest un-promoted dev version was first seen | `service`; only when ahead                                          |
| `dev_ahead_of_prod`                | `ledger`      | count of services dev is ahead on                         | `comparable`, `of`                                                  |
| `delivery_services`                | `ledger`      | services in the matrix                                    | none                                                                |

State precedence per pair: a claim that failed or rolled back, a `running` claim (`in_flight`, or
`stopped_reporting` once 90 minutes old from ingest, as in Switchyard), `claimed_not_confirmed`,
then the probe state (`observed`, `unreachable`, `no_version`, `never_observed`, `not_probed`).

`delivery_last_reported_deploy_ts` is a claim: a report's stored `deployed_at` (the reporter's time when it sent
one, the ingest time when it omitted it), whether or not an observation corroborated it. The matrix's `claimed` is only the newest deploy of each pair, so
while that newest deploy is running or failed there is no sample, and the series gaps even when an
older success exists. That is the accepted limit of not reading `/v1/delivery/history`.

Versions are never parsed or repaired. "Ahead" is Switchyard's drift, not a comparison made here.
A service with either environment unobserved is not comparable and never counted ahead. Switchyard
names one leading non-production environment per service (`drift.ahead_env`); its drift is used for
dev only when that is `dev`. When another tier leads, dev is not comparable. Read-time:
`summarizeAhead` in `server/src/ledger.ts` gives the count and the age of the oldest ahead version.
Dev is the environment keyed `dev`; prod is whichever the matrix flags `is_production`.

## Not verified live

Developed against synthetic fixtures (`server/test/lib/fixtures/ledger/SOURCES.txt`); no token
existed. `/v1/delivery/history` is not read: the matrix's `claimed` is fused identically and
history is per service, so it would cost a call per service for no extra field (see the limit above).
