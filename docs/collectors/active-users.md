# Active-users collectors (SATL-32, SATL-107)

Two collectors, each on its own 60 s timer chain, so one app being down never delays or blanks the
other (CLAUDE.md invariant 12). Each makes one `GET` with `Authorization: Bearer {token}`, no retry
within a run (the next tick is the retry), redirects never followed (a redirect would carry the token
to another origin).

| collector             | source                         | measure                                     | series                                         |
| --------------------- | ------------------------------ | ------------------------------------------- | ---------------------------------------------- |
| `active-users-argosy` | `GET /api/v1/sessions/summary` | `watchingNow`: sessions playing now         | subject `argosy`, metric `active_watching_now` |
| `active-users-lyceum` | `GET /admin/users/active`      | `active`: members active in the last 15 min | subject `lyceum`, metric `active_last_15m`     |

Subjects are the service names, so the Service board finds its own series by name. Samples carry a
count and no labels: no user, device, item or member ids, no names, no emails are stored or served.

## Source endpoints are count-only (SATL-31 rev 2, SATL-107)

Each app computes its own count, so no session, user, device, member or email reaches Satlink. The
response must have exactly these keys; one fewer, one more or a wrong type is unreadable, never a count.

- **Argosy** `GET /api/v1/sessions/summary` answers `{watchingNow, asOf}`, `watchingNow` an integer
  at least 0, across all accounts. A **404** is unavailable: the route exists only when Argosy has a
  presence registry.
- **Lyceum** `GET /admin/users/active` (no query) answers `{active, window_seconds, asOf}`, `active` an
  integer at least 0. `window_seconds` must be **900**: a changed window is unreadable, so it is never
  presented as "last 15 min". A **503** is unavailable: `LYCEUM_AUTH` is off, or Lyceum could not run the count (database unreachable), so there is no count.
- `asOf` must be a non-empty string but is not used: the sample's `ts` is the store clock.

## Zero is a measurement, unreachable is not

- `watchingNow: 0` or `active: 0` is a real **0**: the app answered.
- Everything else is `unavailable` and writes no sample, never 0: URL or token unset (blank is unset),
  401/403, a redirect, any other non-2xx (a 404 from Argosy and a 503 from Lyceum, for either cause, say why), timeout
  (10 s), network failure, a body over 1 MiB, a body that is not JSON, or JSON that is not exactly the
  shape above.
- Reasons carry a status code or a fixed phrase, never a body, URL or token.

## Configuration (all optional, blank is unset)

| var                      | meaning                                                                                      |
| ------------------------ | -------------------------------------------------------------------------------------------- |
| `ARGOSY_URL`             | Base URL, no query or fragment. https, or http only to loopback or `ARGOSY_ALLOW_HTTP_HOST`. |
| `ARGOSY_ALLOW_HTTP_HOST` | One bare hostname for which an http `ARGOSY_URL` is accepted (a container on the bridge).    |
| `SATLINK_ARGOSY_TOKEN`   | The service token (SATL-31). Never logged.                                                   |
| `LYCEUM_URL`             | As `ARGOSY_URL`.                                                                             |
| `LYCEUM_ALLOW_HTTP_HOST` | As `ARGOSY_ALLOW_HTTP_HOST`.                                                                 |
| `SATLINK_LYCEUM_TOKEN`   | The service token (SATL-31). Never logged.                                                   |

A collector with its URL or token unset is still registered and reports `unavailable`; the Overview
then shows that reading as `unavailable` / `collector_unavailable` (the collector exists but cannot
read), not a number.

## On the boards

Overview `kpis.activeUsers` is `{argosy, lyceum}`, each a reading of `{measure, count}`; the Service
board's `people` carries the same reading for the `argosy` and `lyceum` services and `not_in_source`
for any other. A failing collector hides its earlier count (with `lastGoodAt`); an old sample is shown
with its `asOf` and marked stale. See `docs/api.md`.

## Not verified live

Developed against synthetic fixtures (`server/test/lib/fixtures/active-users/SOURCES.txt`); the
routes ship with ARGY-325 and LYCM-140 and the tokens with SERV-347. Until then the routes answer
404 or 401, and both readings are `unavailable`.
