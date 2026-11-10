# Satlink design: decisions so far

Status: skeleton (SATL-12, SATL-13). These are the decisions the repo is built around.
Each says what was decided and why; later tickets refine, and a change to one
belongs in the PR that makes it, in this file.

## One repo, one process

Server, client and shared types live in one repo as Bun workspaces
(`server/`, `client/`, `shared/`). The estate's rule for a full-stack web app is
TypeScript on both sides with types shared across the boundary, and a monorepo
makes a boundary change one PR instead of two that must land in order.

One server process hosts both the HTTP API and the scheduled collectors. There
is no separate worker service and no queue. At estate scale a collector is a
timer that reads a source and writes rows, and a second deployable would add an
image, a release, a registration and a failure mode for no throughput we need.
The cost is that a slow collector shares a process with the API, so collectors
run on their own schedule off the request path and each is bounded by a timeout.
If that stops being true, splitting is a deliberate ticket, not drift.

## Postgres store with hourly rollups

State lives in the estate's shared Postgres (one database for this service),
accessed through Drizzle. Collectors write raw observations; a rollup keeps one
row per series per hour so dashboards read a bounded number of rows whatever the
window, and raw rows can be pruned on a schedule without losing the trend.
Hourly is the grain because the collectors run at minute granularity at most and
the questions the dashboard answers ("what changed since yesterday") are not
finer than that.

## Collectors never write zero when a source is unreadable

A source that cannot be read produces **no observation**, plus a recorded
failure, never a `0`. Zero is a claim ("there are no open alerts", "the service
served no errors"); an unreachable source supports no claim. Writing zero would
turn an outage of the thing being watched into a healthy-looking flat line, the
worst possible failure for a health dashboard. The UI renders the gap and its
age, so stale reads as stale.

## Per-actor tokens

Every caller that writes to Satlink authenticates with its own bearer token, one
per actor (a collector, an agent, a human), never shared. This is the estate's
standard (PRINCIPLES.md §5): the audit trail relies on one process, one bearer,
one actor, and a leaked or expired credential is then one revocation rather than
an incident across consumers. Satlink's own credentials for reading other
services are likewise minted per consumer and recorded in Signet.

## Testing tiers

`server/test/lib` is the unit tier (no database, no env); `server/test/integration`
is the integration tier and requires `DATABASE_URL_TEST`, refusing to run without
it. The directory is the tier, mirroring Switchyard, so CI's two jobs are glob
runs with nothing to keep in sync.

## Health and build identity

`GET /healthz` is the estate's version-reporting contract (PRINCIPLES.md section 4) and is the only route so far. The database probe behind it runs on its own
reserved connection with a deadline: a pool query against an unreachable server
queues rather than rejects, and sharing the pool would let busy-but-alive read as
dead. Sustained probe failure exits the process, because Bun never re-resolves a
database hostname and a restart is the only way to pick up a moved address. A
build with no release version reports `dev` and `sha: null`; a sha is only reported alongside a real release version.

## Migrations

Drizzle migrations are committed under `server/drizzle/migrations` and applied
by the process itself before it listens, so there is no separate migrate step to
forget. They follow the five rules in switchyard's `docs/migrations.md`:
additive on hot tables; destructive change as a two-PR ladder across a release;
backfills over ~1000 rows in 500-row batches outside the migration; no CHECK
constraints with subqueries; indexes on populated tables `CONCURRENTLY` (which a
drizzle migration cannot hold, since drizzle wraps it in a transaction, so such
indexes need their own non-transactional file, added when the first one is).

## Not decided yet

The app shell and design tokens
(SATL-14), secrets and runner onboarding (SATL-15), the schema, and the list of
collectors.
