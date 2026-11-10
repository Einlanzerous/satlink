# Satlink size budget

The store (SATL-17) keeps raw per-minute samples for 30 days and hourly rollups
forever. The ticket's budget was "near 1.2 GB raw per year and about 20 MB after
rollups" for 18 services x 8 metrics. This file does the arithmetic, then checks
it against generated data. **The two figures do not hold as stated; the measured
ones are below.**

## Arithmetic

Series = 18 services x 8 metrics = **144**.

| quantity                    | calculation         | rows       |
| --------------------------- | ------------------- | ---------- |
| raw samples per day         | 144 x 1,440 minutes | 207,360    |
| raw samples, 30 days (kept) | 207,360 x 30        | 6,220,800  |
| raw samples, 1 year         | 207,360 x 365       | 75,686,400 |
| hourly rollups per year     | 144 x 8,760 hours   | 1,261,440  |

The ticket's numbers are what you get from **16 bytes per row** (an 8-byte
timestamp plus an 8-byte double) and nothing else: 75.7 M x 16 B = 1.2 GB, and
1.26 M x 16 B = 20 MB. A Postgres row also carries a 24-byte tuple header, a
4-byte line pointer, the text `subject` and `metric` on every row, alignment, and
a primary-key index that repeats those texts. The 16 B figure counts only the
payload.

## Measurement

Generated with `server/test/size-budget.ts` into a throwaway `postgres:16-alpine`
(database `satlink_test`, nothing else touched), at **full scale, not
extrapolated**: 30 days of per-minute raw samples for all 144 series (6,220,800
rows), the real `rollupHour` run over each of those 720 hours (103,680 rollup
rows), plus synthetic rollup rows for the other 335 days, so the rollup table
holds one full year (1,261,440 rows). Subject names are 10 characters
(`service-07`), metric names about 11 (`latency_p95_ms`), `labels` null. After
`VACUUM ANALYZE`, sizes from `pg_total_relation_size` (heap + indexes + TOAST):

| table            | rows      | heap   | indexes | total (bytes) | total  |
| ---------------- | --------- | ------ | ------- | ------------- | ------ |
| `samples`        | 6,220,800 | 418 MB | 555 MB  | 1,021,026,304 | 974 MB |
| `hourly_rollups` | 1,261,440 | 124 MB | 112 MB  | 247,406,592   | 236 MB |
| `collector_runs` | tens      | 0      | 16 kB   | 24 kB         | 24 kB  |

(MB here is MiB, as `pg_size_pretty` prints.) Per row: samples about 67 B of heap
plus 89 B of primary-key entry; rollups about 98 B heap plus 89 B index. The BRIN
index on `samples.ts` is 32 kB.

## Do the claims hold?

- **"About 1.2 GB raw per year": no, by a factor of about 10.** Unpruned, a year
  of raw would be 974 MB x 365/30, about **11.6 GB**. That is the number the 30-day
  retention exists to avoid: pruned, raw is a steady **~1 GB**, flat, whatever the
  age of the install. (Space freed by retention is reused by new rows, not
  returned to the OS, so the files sit at the high-water mark of about 31 days.)
- **"About 20 MB after rollups": no, about 12x.** One year of rollups is
  **236 MB**, and it grows about that much every year, indefinitely: roughly
  0.5 GB after two years, 1.2 GB after five.
- **Steady state, year one:** 974 MB + 236 MB, about **1.2 GB in total**. The
  total happens to land near the ticket's figure, but for different reasons.
  That is small for a Postgres on this box; none of it is a problem. The
  correction is to the documented numbers, not to the design.

## Timings at that size

On the same run (the estate server, stock postgres:16-alpine, no tuning): `latestSample` 4 ms;
`rollupHour` median 15 ms per hour (max ~1 s, the first call before caches warm;
this is the cost of one hourly job); `applyRetention` 6 ms when nothing is due
and 0.9 s when a day of raw (207,360 rows, all rolled up) falls out of the
window. The BRIN index on `ts` is what keeps the time-only scans of rollup and
retention off a full-table read.

## What I would change, and why I have not

A `series` dictionary table (`series_id int` in place of the two text columns)
would roughly halve both tables. Measured ad hoc with the same row counts:
`samples` 505 MB (vs 974), `hourly_rollups` 143 MB (vs 236), about 650 MB where
the store is 1.2 GB. I left it out: it saves under 600 MB at this scale, adds a
lookup and an insert-if-missing to every write and a join to every read, and the
readers and writers named in SATL-18 to SATL-28 are simpler against
`(subject, metric)`. Revisit if the cardinality grows by an order of magnitude
(for example per-container or per-path series) or the disk becomes tight.

Two cheaper levers, if needed: keep raw for 14 days instead of 30 (halves the
raw ~1 GB), and rollup rows older than a few years can be dropped or coarsened
to daily (a separate, deliberate ticket: this store keeps rollups forever).

## Reproduce

```sh
docker run -d --rm --name size-pg -e POSTGRES_HOST_AUTH_METHOD=trust \
  -e POSTGRES_DB=satlink_test -p 127.0.0.1::5432 postgres:16-alpine
cd server && DATABASE_URL_TEST=postgres://postgres@127.0.0.1:<port>/satlink_test \
  bun --preload ./test/db-guard.ts test/size-budget.ts
docker rm -f size-pg
```

Takes about two minutes. Timings vary by machine; sizes do not.
