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
is a member of `pg_monitor` and has nothing else (`pg_monitor` grants stats and settings reads,
not table data). The owner creates it in SATL-15. Until then the collector is registered and every
run is `unavailable` with the reason "PG_MONITOR_URL is not set".

## What it never reads

The query selects aggregate counts only. It does not select `query`, `usename`, `client_addr` or
`application_name`, and a unit test fails if any of those words appears in the SQL.

## Undercount guard

Without `pg_monitor`, Postgres hides other users' sessions, so counts read through such a role
are too low. The same statement returns `pg_has_role(current_user, 'pg_monitor', 'member')`; when
it is false the run is `unavailable` ("role lacks pg_monitor; counts would be incomplete") and
nothing is stored. `max_connections` is read with `current_setting`, the function form of
`SHOW max_connections`, so it shares the snapshot.

## Connection hygiene

A fresh client per run: `max: 1`, `statement_timeout` and `connect_timeout` set, the query under
`withTimeout` (postgres-js queues a query to an unreachable server instead of rejecting it), and
`end()` in `finally`. Driver error messages are not rethrown, only the SQLSTATE code.

## Verification status

Tested against a throwaway `postgres:16-alpine` only (`server/test/integration/postgres-collector.test.ts`).
It has not been run against any estate Postgres: the credential does not exist yet.
