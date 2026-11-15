# Traefik access-log rollup (SATL-21)

`server/src/collector/collectors/traefik/`. Collector `traefik-rollup`, every 60 s. It
reads Traefik's JSON access log and writes per-router, per-minute samples. Subject is the
router name (`RouterName`, e.g. `argosy@file`). Nothing else from a line is kept: no path,
host, client address, user agent or identity header is ever stored, labelled or logged.

## Configuration

- `TRAEFIK_ACCESS_LOG_PATH`: the log as the server sees it (a read-only mount of the
  `traefik_access_logs` volume in production). Unset: the collector is registered and
  reports `unavailable` with that reason.
- `TRAEFIK_ACCESS_LOG_ROTATED_PATH`: the newest rotation, default `<path>.1`. Older
  generations are derived from it (`<stem>.2.gz`, `<stem>.3.gz`, ...).

A missing or unreadable file is `unavailable` with the reason, writes nothing and does not
move the saved position.

## Metrics

| metric           | meaning                                                                 |
| ---------------- | ----------------------------------------------------------------------- |
| `requests`       | non-WebSocket requests in the minute (the weight of `latency_p50_ms`)   |
| `errors_5xx`     | of those, `DownstreamStatus` 500-599; written with every `requests` > 0 |
| `latency_p50_ms` | median `Duration` (ns to ms), non-WebSocket, non-aborted requests       |
| `latency_p95_ms` | 95th percentile, same set; hourly this reads as the worst minute's p95  |
| `ws_upgrades`    | WebSocket upgrades in the minute; written only when there was one       |

Percentiles are nearest-rank over the minute's own durations. Requests with no router (an
unmatched 404) have nothing to attribute them to and are counted in the run log only.

`collector:traefik-rollup` / `lag_seconds` is the collector's own series: seconds from the
end of the newest written minute to now. It is the backlog during a backfill and about 120-180 s
in steady state, and it keeps a tick with nothing new from being an empty (error) run. It
grows while the log is silent or a gap is open, which is the honest reading.

## WebSocket upgrades and aborted requests

Traefik logs a hijacked connection (every Catenary socket in the real log) with
`DownstreamStatus` 0, not 101, and its `Duration` is the connection's lifetime. A line is an
upgrade if:

1. a `request_Upgrade` header is logged (the edge logs it once SATL-24 is rolled out): it is authoritative, `websocket`
   is an upgrade and any other value is not; else
2. its status is 101; or its status is 0 and `Duration` is at least 1 s.

Status 0 under 1 s is a client that left before an answer (an aborted handshake; in the real log
7 of 852 status-0 lines). It is NOT a WebSocket: it stays in `requests`, is not a 5xx and gets
no latency (there is no answer to time). Upgrades are counted in `ws_upgrades` and excluded
from `requests` and latency, so `requests` is the population the percentiles describe (plus
aborted requests, which only add to the count). The 1 s threshold is `WEBSOCKET_MIN_MS`
in `parse.ts`; the real log's long status-0 lines are 833 of 852 over a minute.

## Header fields the edge logs (SATL-24)

Once SATL-24 is rolled out the edge keeps exactly three request headers in the access log (`fields.headers`, default
mode `drop`, so nothing else lands): `request_Upgrade`, `request_User-Agent` and one opaque
subject header, the Cloudflare Access `sub` emitted by cf-access-guard (written here as
`request_X-Access-Subject`; the real name is fixed by the construct-server guard change). The
subject is absent on public routers and on any request the guard did not accept.

| field                      | read by Satlink                                 |
| -------------------------- | ----------------------------------------------- |
| `request_Upgrade`          | yes: authoritative WebSocket signal (see above) |
| `request_User-Agent`       | no: never read, stored, labelled or logged      |
| `request_X-Access-Subject` | no: never read, stored, labelled or logged      |

`Cf-Access-Authenticated-User-Email` and `Cf-Access-Jwt-Assertion` are not logged by the edge
and would be ignored like any other `request_*` key if they were. The parser reads only
`time`, `DownstreamStatus`, `Duration`, `RouterName` and `request_Upgrade`, so extra keys
change no sample; `traefik-rollup.test.ts` pins that with a line carrying the full field set
(identical samples to the same line without it), a rotation test with the fields in `.2.gz`,
`.1` and the live file, and a never-stored check over samples and the run log.

## Which minute, and when it is written

A line belongs to the minute of its `time`, the moment it was LOGGED, which is when the request
finished. In the real log that is monotone in file order (`StartUTC`, the start, is not: a
long request logs after later short ones), which is what lets a minute close. A minute is
complete, and written, once the log has been read at least one minute past its end: minute M
is written when the newest line read reaches M + 2 minutes, or at the end of the file when the
store clock does (bounded below). So data lags 2 to 3 minutes. A partial minute is never
written. A line for a minute already written (or inside a gap) is dropped and counted as late.

The assumption: the file never lags the wall clock by more than about 60 s. Traefik writes
each line unbuffered, so it does not today. At a 90 s lag minutes would close by the clock before
their lines arrive and those lines would be dropped as late (visible in the run log).

## The zero question

An hour where a router had no requests: `requests = 0` is a measurement, not an absence, when
the read covered those minutes AND the log was alive around them. So an explicit `0` is written
only for a router that has appeared before and only for a complete, observed minute. A router
never seen gets no sample; neither does a minute not yet covered, nor any minute while the file
is unreadable. Idle minutes carry `requests = 0` only: no `errors_5xx` and no latency (latency
exists only for minutes with at least one non-WebSocket request). The cost is a dense
`requests` series, 1,440 rows per active router per day, which the size budget
(`docs/size-budget.md`) already assumes.

Two bounds keep a zero from being a false claim:

- **The clock closes idle minutes for 10 minutes only** (`IDLE_CLOSE_MS`). At the end of the file
  the clock stands in for "a later line" for 10 minutes after the newest line; beyond that, a
  silent log could be a dead Traefik or a log written somewhere else, and the minutes are a GAP:
  no samples. When lines resume, the minutes within 10 minutes of the resumed traffic are zeros
  again and the middle of the silence stays a gap (`idleGaps` in the run log). The price: a router
  with no traffic for longer than 10 minutes while the whole file is also idle shows a gap rather
  than zeros. That is the right trade because a gap says "not observed" and a zero says "observed
  nothing", and only the first is true when the writer may be down. While the edge is busy, a
  quiet router gets zeros as usual, because other routers' lines show the log is alive.
- **A quiet live file while the newest rotation grows** means Traefik kept writing to the renamed
  file (a missed reopen after logrotate). The run is `unavailable: log not being written at the
live path`; nothing advances and no zeros are written.

A router with no line for 7 days (`ROUTER_FORGET_MS`) is forgotten and stops getting zeros, so
a renamed or one-off router does not emit 1,440 rows a day for ever; if it returns it is a
never-seen router again. At most 500 distinct routers are tracked (`MAX_ROUTERS`); lines for
more are dropped and counted in the run log (router names come from Traefik config, so more is a
runaway, and every router costs a row per minute).

## Reading and resuming

State is in `collector_state` (`access-log-position`): inode, byte offset, a hash of the
file's first 256 bytes, the last minute written, the newest line time, the routers seen with
their last-seen minute, any open gaps and the size of the newest rotation. The file is streamed
in 1 MiB chunks; memory does not depend on its size. Only whole lines are consumed, so a line
being written is picked up on a later run. The offset saved is the start of the earliest minute
still open, so an open minute is rebuilt whole next run, and minutes already written are never
re-emitted.

The position is committed by the NEXT run, and only if the run history shows the previous run
ended `ok` (`collect()` cannot know the write succeeded; the check proves some ok run finished
since, which with the scheduler's no-overlap guarantee is that run). If it did not, the chunk
is read again; the store ignores a repeated sample, so a re-read cannot double count or lose. A
chunk that produced no samples but consumed lines (only malformed ones) is committed without
that check, so a long run of garbage cannot hold the position.

Backfill is resumable, a bounded chunk per run: at most 256 MiB scanned, 8 MiB of lines parsed,
30 s and 1,440 minutes emitted. Lines older than the store's 29-day horizon are skipped
without parsing (the time is read from the end of the line) and counted. The first run on the
real 700 MB log takes about 35 runs. A single line over 8 MiB is not a log line: the run is an
`error` (visible in the run history) until it is rotated away.

## Rotation (SATL-24)

Once SATL-24 is rolled out the host rotates the log with logrotate: daily plus a size cap, 14 rotations, `compress` with
`delaycompress` (so `access.log.1` is plain and `.2.gz` to `.14.gz` are gzipped), rename rather
than copytruncate, and SIGUSR1 to Traefik to reopen. That is the naming the collector looks for.

If the inode at the path differs from the saved one, the file the position points into is found
among the rotations (`<rotated>` plain under `delaycompress`, `<rotated>.gz`, `<stem>.2.gz`
..., up to 14) by its first bytes, so an unrelated older rotation is never read as ours. It is read
from the saved offset, then EVERY newer rotation in order, then the live file from byte 0
(gzip via `node:zlib`). So a second rotation while the collector was down loses nothing.

- A rotation missing between ours and the live file (deleted, or never created) is not an
  error and never blocks: the minutes it would have covered are a recorded GAP (no samples,
  never zeros), the run carries on with the next file that exists and then the live file.
- If our own file is gone from every generation, the oldest rotation that exists is read first
  (then the rest, then the live file) and the history before it is a gap, the same way.
- A rotated file that cannot be read to its end (corrupt or truncated gzip) is the same: lost
  once, its minutes a gap, the run continues. A gzip modified in the last 5 minutes is assumed
  to be mid-compression and waited for (`unavailable`, the only rotation case that is).
- Every loss is logged once as `ROTATED FILE LOST (n)` (a count, no names) and the gap itself is
  kept in the saved state (`gaps`, minute ranges) until the minutes after it are written, so it is
  visible in the run log and in `collector_state`, and the collector keeps advancing.
- A live file smaller than the saved offset (copytruncate) is lost history in the same way and
  restarts at 0.
- A rotated file's unterminated last line counts as a line; a live file's does not.

## Run log

One line per run, counts only: lines read, skipped older than the horizon, malformed, unrouted,
late, oversized names, router-cap drops, idle gaps, minutes emitted. Lines read counts re-reads
of open minutes and of chunks that hit the minute cap. Samples refused as stale are reported by
the runtime in the run note.

## Known limits

- Backfill starts at the live file; a rotated file present at first start is not read.
- A router name over 255 characters is skipped and counted (it would exceed the primary-key
  index row limit and fail the whole batch).
- A few lines written to the rotated file after the collector moved on to the new live file are
  not read.
- Only `time` placement is assumed for the fast skip; a line without it is parsed in full.
