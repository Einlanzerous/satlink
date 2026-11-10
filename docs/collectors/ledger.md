# Delivery-ledger collector (SATL-22)

`ledger`, every 5 minutes. One `GET {SWITCHYARD_URL}/v1/delivery/matrix` with
`Authorization: Bearer {SWITCHYARD_TOKEN}` (a per-actor token, minted in SATL-15). Satlink reads;
registering a service is Switchyard's job.

## Unavailable (writes nothing)

URL or token unset (blank is unset), 401/403, any other non-2xx, timeout (15 s), network failure,
a body that is not JSON, JSON that lacks the fields below. No retry within a run; the next tick is
the retry. Reasons carry a status code or a fixed phrase, never a body or the token. An empty
matrix from a successful call is a real measurement: it writes `delivery_services = 0`.

## Samples

| metric                    | subject       | value                                                     | labels                                                              |
| ------------------------- | ------------- | --------------------------------------------------------- | ------------------------------------------------------------------- |
| `delivery_state`          | `service:env` | code from `DELIVERY_STATE_CODES` (`shared/`), never 0     | `service`, `env`, `version`, `sha` (as reported, omitted when null) |
| `delivery_last_deploy_ts` | service       | epoch s of the newest succeeded _report_                  | `service`; absent when nothing was reported                         |
| `delivery_releases_ahead` | service       | Switchyard's `drift.releases_ahead`, 0 when none          | `service`; only when dev and prod are both observed                 |
| `delivery_ahead_since_ts` | service       | epoch s the oldest un-promoted dev version was first seen | `service`; only when ahead                                          |
| `dev_ahead_of_prod`       | `ledger`      | count of services dev is ahead on                         | `comparable`, `of`                                                  |
| `delivery_services`       | `ledger`      | non-archived services in the matrix                       | none                                                                |

State precedence per pair: a claim that failed or rolled back, a `running` claim (`in_flight`, or
`stopped_reporting` once 90 minutes old from ingest, as in Switchyard), `claimed_not_confirmed`,
then the probe state (`observed`, `unreachable`, `no_version`, `never_observed`, `not_probed`).

Versions are never parsed or repaired. "Ahead" is Switchyard's drift, not a comparison made here.
A service with either environment unobserved is not comparable and never counted ahead. Read-time:
`summarizeAhead` in `server/src/ledger.ts` gives the count and the age of the oldest ahead version.
Dev is the environment keyed `dev`; prod is whichever the matrix flags `is_production`.

## Not verified live

Developed against synthetic fixtures (`server/test/lib/fixtures/ledger/SOURCES.txt`); no token
existed. `/v1/delivery/history` is not read: the matrix's `claimed` is fused identically and
history is per service, so it would cost a call per service for no extra field.
