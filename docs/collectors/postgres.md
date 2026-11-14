# Postgres connection-count sampler (SATL-23)

Code: `server/src/collector/collectors/postgres/`. Collector name `postgres`, every 60 s.

## What it writes

| subject       | metric                    | meaning                              |
| ------------- | ------------------------- | ------------------------------------ |
| `pg:<dbname>` | `pg_connections`          | client connections to that database  |
| `pg:<dbname>` | `pg_connections_non_idle` | the subset whose state is not `idle` |
| `pg`          | `pg_max_connections`      | the server's `max_connections`       |

One database per row of `pg_database` that accepts connections (`template0` is skipped). A
database nobody is connected to is a real `0`, but only because the query succeeded: a failed
or timed-out query is an `error` run and writes nothing. The sampler's own session is counted
on the database in `PG_MONITOR_URL`; it is real load and is one connection.

## Credential

`PG_MONITOR_URL` (blank is unset) is a **separate** credential from `DATABASE_URL`: a role that
is a member of `pg_read_all_stats` and has nothing else (the narrowest role the collector's own
check accepts: `pg_monitor` adds `pg_read_all_settings` and `pg_stat_scan_tables`, and is acceptable
only with a recorded reason; neither grants table data). Note that `pg_read_all_stats` lets the holder read
every session's query text; the sampler never selects it, but that is a code rule, not a credential
boundary. The owner creates the role (SATL-16). Until then the collector is registered and every
run is `unavailable` with the reason "PG_MONITOR_URL is not set".

## What the numbers are not

Do not derive "near the limit" from `pg_connections` against `pg_max_connections`:

- `max_connections` includes `superuser_reserved_connections`, slots ordinary roles cannot use.
- Only client backends are counted (`backend_type = 'client backend'`); walsenders, autovacuum and
  other server processes are not, and a test pins that a walsender on a database is not counted.
- The sampler's own session is counted.
- Not verified: whether walsenders consume `max_connections` slots in PG16. I did not test it, so
  treat the headroom figure as approximate.

## What it never reads

The query selects aggregate counts only. It does not select `query`, `usename`, `client_addr` or
`application_name`, and a unit test fails if any of those words appears in the SQL.

## Undercount guard

Without the right privilege, Postgres hides other users' sessions, so counts read through such a
role are too low. Two independent guards, both in the same statement as the counts:

1. `pg_has_role(current_user, 'pg_read_all_stats', 'usage')`. Visibility follows _inherited_
   privileges, so `'member'` is the wrong test: a `NOINHERIT` member of `pg_monitor` passes it and
   sees nothing. `USAGE` respects inheritance. A role holding only `pg_read_all_stats` sees everything
   and is accepted. False means `unavailable` ("role lacks pg_read_all_stats; counts would be incomplete").
2. Hidden rows seen by the query itself. A session the role may not inspect comes back with
   `backend_type` NULL and a non-null `datid` (measured on postgres:16). Any such row means
   `unavailable` ("pg_stat_activity shows hidden rows; counts would be incomplete").

Either one stores nothing. `max_connections` is read with `current_setting`, the function form of
`SHOW max_connections`, so it shares the snapshot.

## Connection hygiene

A fresh client per run: `max: 1`, `statement_timeout` and `connect_timeout` set, the query under
`withTimeout` (postgres-js queues a query to an unreachable server instead of rejecting it), and
`end()` in `finally`. Driver error messages are not rethrown, only the SQLSTATE code.

## Verification status

Tested against a throwaway `postgres:16-alpine` only (`server/test/integration/postgres-collector.test.ts`).
It has not been run against any estate Postgres: the credential does not exist yet.
