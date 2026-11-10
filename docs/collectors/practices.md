# Practices scan (SATL-35)

`practices:scan`, once a day (24 h, jittered +-10 %), plus `maintenance:practices-retention`, daily.
It is a scheduler `Task` and not a `Collector`: that contract returns samples, and a scan's output
is a matrix with its own store (`practice_scans`, `practice_cells`, migration 0003). It is built
by `practicesTasks` in `server/src/collector/collectors/practices/` and added to the task list in
`index.ts`; it appears in `GET /api/collectors` and `/healthz` like any other task.

What it does: scans every repo of `server/src/practices/repos.json` against the eight practices
(six checks; Plan and Dispatch are `not_defined` until SATL-33) with `scanRepos`, and stores the
result as one scan.

## Token

`PRACTICES_GITHUB_TOKEN`: a fine-grained read-only token for this consumer alone, recorded in
Signet by the owner (SATL-15/16). Blank is unset. Unset: the run is `unavailable`
("PRACTICES_GITHUB_TOKEN is not set") and **writes nothing**. The runners check needs repo admin
read; a token without it makes the Runner column `unreadable`, which makes the scan `partial`.

## One scan is one atomic unit

`writeScan` inserts the `practice_scans` row and every cell in ONE transaction. A scan is
readable only once it committed, so a crash or a killed connection mid-write leaves no scan and no
cells (tested by terminating the writer's backend mid-transaction). There is no "in progress" row
and no flag to forget to check.

| Outcome of a run                                                   | Stored                                             | Run status                      |
| ------------------------------------------------------------------ | -------------------------------------------------- | ------------------------------- |
| every checked cell readable                                        | scan `ok`                                          | `ok`                            |
| some cells `unreadable`                                            | scan `partial`, those cells stored as `unreadable` | `ok`, the note counts the repos |
| no cell readable (every repo unreadable, wrong token, GitHub down) | nothing                                            | `unavailable`, counts only      |
| token unset                                                        | nothing                                            | `unavailable`                   |
| scan deadline (10 min) or shutdown while reading                   | nothing                                            | `error`                         |
| another run stored a scan while this one was reading               | nothing                                            | `ok`, "skipped" note            |
| the last stored scan is under 12 h old                             | nothing (no GitHub reads)                          | `ok`, "skipped" note            |

A scan with nothing readable is never stored: 21 `unreadable` rows would read as data. "Readable"
means a cell in `present`, `stale` or `missing`; `not_applicable`, `not_defined` and
`not_implemented` are not reads. The 12 h guard exists because the scheduler runs the first tick
within a jitter window of every boot, and a restart loop must not add a scan row (and spend
GitHub's rate limit) each time. A scan dated in the future (age below 0) is not recent, so a
skewed clock never blocks scanning for the length of the skew. The age is checked again inside the
write transaction under `pg_try_advisory_xact_lock`, so two concurrent runs (a manual run beside the
schedule, a rolling deploy) write one scan. `unreadable` is never written as `missing`, and
`status = partial` is tied to `repos_unreadable > 0` by a CHECK.

## Write hardening

`writeScan` refuses a scan finished more than an hour ahead of the store clock (`FUTURE_TOLERANCE_MS`),
clamps a finish before the start to the start (a clock stepped back during the scan must not lose it
to the `finished_at >= started_at` CHECK), and strips NUL from evidence (Postgres rejects it in
text, which would fail the whole scan) before cutting it to 300 characters.

## Timeouts (CLAUDE.md invariant 12)

`SCAN_TIMEOUT_MS` (10 min) bounds the reading: at the deadline the scan's signal fires, the run is
an `error` and nothing is written. The task's scheduler deadline is that plus `WRITE_DEADLINE_MS`,
and the task holds its slot until it settles, so the one transaction is never overlapped by the
next run and is not abandoned half-timed. The GitHub reader keeps its own per-read deadlines.

## Retention

`pruneScans`, daily, one transaction:

- cells are kept for the newest 30 scans (`FINE_SCANS_KEPT`) only;
- a scan row (with `present_cells` and `applicable_cells`, the trend's input) is kept forever if it
  is its UTC day's best: a complete scan over a partial one, then the later. Every other scan older
  than the fine window is deleted.

So "daily snapshots indefinitely" means the daily coverage counts, not a daily copy of the matrix:
a year of per-day matrices with evidence is about 9 MB, which would break the 5 MB budget on its
own. Measured size is in `docs/size-budget.md`.

## Unreadable and partial in the read side

A partial scan is the latest scan and is shown (its unreadable cells say so); it is not used as a
trend point (`docs/api.md`, the trend rule).
