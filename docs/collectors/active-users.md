# Active-users collectors (SATL-32)

Two collectors, each on its own 60 s timer chain, so one app being down never delays or blanks the
other (CLAUDE.md invariant 12). Each makes one `GET` with `Authorization: Bearer {token}`, no retry
within a run (the next tick is the retry), redirects never followed (a redirect would carry the token
to another origin).

| collector             | source                 | measure                                   | series                                         |
| --------------------- | ---------------------- | ----------------------------------------- | ---------------------------------------------- |
| `active-users-argosy` | `GET /api/v1/sessions` | sessions whose `state` is `playing` (now) | subject `argosy`, metric `active_watching_now` |
| `active-users-lyceum` | `GET /admin/users`     | members with `last_seen_at` within 15 min | subject `lyceum`, metric `active_last_15m`     |

Subjects are the service names, so the Service board finds its own series by name. Samples carry a
count and no labels: no user, device, item or member ids, no names, no emails are stored or served.

## Source endpoints follow SATL-31

The two endpoints above are what the apps expose today. SATL-31 (read-only credentials) may replace
them with count-only endpoints; the fetch is one `readJson` call per collector and the parse is one pure
function (`countPlaying`, `countActive`), so swapping an endpoint is a path, parser and fixture change.
A 503 (for example Lyceum with auth off) is `unavailable`, like any non-2xx.

- **Argosy** answers a bare JSON array of `PlaybackSession` (argosy `internal/library/sessions.go`).
  Only `state` is read. A session is one (user, device, item), so this counts sessions, not distinct
  people. An admin-equivalent credential sees the whole account; a viewer-role credential would see
  only its own sessions, which is why the credential must be the observer role SATL-31 adds.
- **Lyceum** answers a bare JSON array of members (`internal/api/session.go`, `memberJSON`). Only
  `last_seen_at` is read (RFC 3339 or null for never signed in). The `admin:read` credential returns a
  projection with no email addresses, so nothing depends on email, display name or id. Active is
  `now - last_seen_at <= 15 min`, inclusive, with `now` from the store clock (the sample's `ts` is the
  same instant).

## Zero is a measurement, unreachable is not

- An empty session list, or a member list where nobody is recent, is a real **0**: the app answered.
- Everything else is `unavailable` and writes no sample, never 0: URL or token unset (blank is unset),
  401/403, a redirect, any other non-2xx (including 503), timeout (10 s), network failure, a body over
  1 MiB, a body that is not JSON, or JSON that lacks the fields below.
- Parsing is strict so a renamed field cannot read as "nobody": Argosy needs an array of objects each
  with a string `state`; Lyceum needs an array of objects each with a `last_seen_at` KEY that is null or
  a parseable timestamp. A `last_seen_at` more than 5 minutes ahead of the store clock is a skewed clock
  and makes the run unreadable instead of counting it.
- Reasons carry a status code or a fixed phrase, never a body, URL or token.

## Configuration (all optional, blank is unset)

| var                      | meaning                                                                                      |
| ------------------------ | -------------------------------------------------------------------------------------------- |
| `ARGOSY_URL`             | Base URL, no query or fragment. https, or http only to loopback or `ARGOSY_ALLOW_HTTP_HOST`. |
| `ARGOSY_ALLOW_HTTP_HOST` | One bare hostname for which an http `ARGOSY_URL` is accepted (a container on the bridge).    |
| `SATLINK_ARGOSY_TOKEN`   | The read-only credential (SATL-31). Never logged.                                            |
| `LYCEUM_URL`             | As `ARGOSY_URL`.                                                                             |
| `LYCEUM_ALLOW_HTTP_HOST` | As `ARGOSY_ALLOW_HTTP_HOST`.                                                                 |
| `SATLINK_LYCEUM_TOKEN`   | The read-only credential (SATL-31). Never logged.                                            |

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
credentials do not exist yet. Until they are configured both readings are `unavailable`.
