# Traefik access-log rollup (SATL-21)

`server/src/collector/collectors/traefik/`. Collector `traefik-rollup`, every 60 s. It
reads Traefik's JSON access log and writes per-router, per-minute samples. Subject is the
router name (`RouterName`, e.g. `argosy@file`). Nothing else from a line is kept: no path,
host, client address, user agent or identity header is ever stored, labelled or logged.

## Configuration

- `TRAEFIK_ACCESS_LOG_PATH`: the log as the server sees it (a read-only mount of the
  `traefik_access_logs` volume in production). Unset: the collector is registered and
  reports `unavailable` with that reason.
- `TRAEFIK_ACCESS_LOG_ROTATED_PATH`: the newest rotation, default `<path>.1`.

A missing or unreadable file is `unavailable` with the reason, writes nothing and does not
move the saved position.

## Metrics

| metric           | meaning                                                                 |
| ---------------- | ----------------------------------------------------------------------- |
| `requests`       | non-WebSocket requests in the minute (the weight of `latency_p50_ms`)   |
| `errors_5xx`     | of those, `DownstreamStatus` 500-599; written with every `requests` > 0 |
| `latency_p50_ms` | median `Duration` (ns to ms), non-WebSocket requests only               |
| `latency_p95_ms` | 95th percentile, same set; hourly this reads as the worst minute's p95  |
| `ws_upgrades`    | WebSocket upgrades in the minute; written only when there was one       |

Percentiles are nearest-rank over the minute's own durations. Requests with no router (an
unmatched 404) have nothing to attribute them to and are counted in the run log only.

`collector:traefik-rollup` / `lag_seconds` is the collector's own series: seconds from the
end of the newest written minute to now. It is the backlog during a backfill and about 120-180 s
in steady state, and it keeps a tick with nothing new from being an empty (error) run.

## WebSocket upgrades

Traefik logs a hijacked connection (every Catenary socket in the real log) with
`DownstreamStatus` 0, not 101, and its `Duration` is the connection's lifetime. A line is an
upgrade if its status is 0 or 101, or a logged `request_Upgrade` header is `websocket`. It is
counted in `ws_upgrades` and excluded from `requests` and latency, so `requests` always
equals the population the latency percentiles describe.

## Which minute, and when it is written

A line belongs to the minute of its `time` (the moment it was logged, when the request
finished; the file is therefore in time order). A minute is complete, and written, once the log
has been read at least one minute past its end: minute M is written when the newest line read,
or at the end of the file the store clock, reaches M + 2 minutes. So data lags by 2 to 3
minutes. A partial minute is never written. A late line for a minute already written is
dropped and counted.

## The zero question

An hour where a router had no requests: `requests = 0` is a measurement, not an absence, when
the read covered those minutes. So an explicit `0` is written only for a router that has
appeared before (in this log's history, from its first line on) and only for a minute that is
complete. A router never seen gets no sample; neither does a minute not yet covered, nor any
minute while the file is unreadable. Idle minutes carry `requests = 0` only: no `errors_5xx`
and no latency (latency exists only for minutes with at least one non-WebSocket request).
The cost is a dense `requests` series, 1,440 rows per router per day, which the size budget
(`docs/size-budget.md`) already assumes. If Traefik itself were down the log is quiet and the
zeros are still true: no request was routed.

## Reading and resuming

State is in `collector_state` (`access-log-position`): inode, byte offset, a hash of the
file's first 256 bytes, the last minute written and the routers seen. The file is streamed in
1 MiB chunks; memory does not depend on its size. Only whole lines are consumed, so a line
being written is picked up on a later run. The offset saved is the start of the earliest minute
still open, so an open minute is rebuilt whole next run, and minutes already written are never
re-emitted.

The position is committed by the NEXT run, and only if the run history shows the previous run
ended `ok` (`collect()` cannot know the write succeeded). If it did not, the chunk is read
again; the store ignores a repeated sample, so a re-read cannot double count or lose.

Backfill is resumable, a bounded chunk per run: at most 256 MiB scanned, 8 MiB of lines parsed,
30 s and 1,440 minutes emitted. Lines older than the store's 29-day horizon are skipped
without parsing (the time is read from the end of the line) and counted. The first run on the
real 700 MB log takes about 35 runs.

## Rotation (SATL-24)

If the inode at the path differs from the saved one, the old file is read once to its end before
the new one from byte 0: `<rotated>` if it is the same inode (plain, `delaycompress`), else
`<rotated>.gz` or `<path>.2.gz` (gunzipped with `node:zlib`). It is identified by its first
bytes, so an unrelated older rotation is never read as ours; if it cannot be found the run log
says `ROTATED FILE LOST` and the new file is read from its start. A live file smaller than the
saved offset (copytruncate) also restarts at 0. A rotated file's unterminated last line counts
as a line; a live file's does not.

## Run log

One line per run, counts only: lines read, skipped older than the horizon, malformed, unrouted,
late, oversized names, minutes emitted. Lines read counts re-reads of open minutes and of
chunks that hit the minute cap. Samples refused as stale are reported by the runtime in the run
note.

## Known limits

- Backfill starts at the live file; a rotated file present at first start is not read.
- A router name over 255 characters is skipped and counted (it would exceed the primary-key
  index row limit and fail the whole batch).
- Only `time` placement is assumed for the fast skip; a line without it is parsed in full.
