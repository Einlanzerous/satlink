# CLAUDE.md — Satlink

An estate health dashboard for the Construct estate: one place to see whether
the services, their deliveries and their evals are healthy. TypeScript end to
end: a Bun + Hono + Drizzle (Postgres) backend with scheduled collectors, and a
Vue 3 + Vite frontend. Tracked in Switchyard under the **SATL** project.

Cross-repo standards are in `~/construct-server/PRINCIPLES.md`; this file
outranks it where they disagree. Architecture decisions are in `docs/design.md`;
per-collector contracts in `docs/collectors/`, the API in `docs/api.md`, the UI
in `docs/ui.md`. Commands are the scripts in `package.json`.

## Conventions

- **TypeScript only.** No Python, in the repo or in CI.
- **Dependencies are pinned exactly** (no `^`, no `~`), and nothing released in
  the last two weeks.
- Conventional Commits with scope and key per PRINCIPLES §3, e.g.
  `feat(scope): subject (SATL-12)`; branches `{type}/{slug}-{key}`. Squash merge
  only; `main` is protected by the `protect-main` ruleset.
- Comments say why, not what. No half-finished features, no compat shims.

## Browser target

Firefox is the primary browser. Floor: Firefox 160 (the Firefox release when this was set; the quarterly `frontend-audit` run raises it). Anything newer is progressive enhancement behind `@supports` or feature detection. `client/vite.config.ts` `build.target` carries the floor; `client/e2e` smokes the built bundle in Playwright's bundled Firefox, a primary-browser check and not a proof of the 160 floor (`bun run test:e2e` in `client/`, run by the `client-build` job).

## Invariants

Numbers are cited from code, docs and `REVIEW.md`; do not renumber.

1. **Tests refuse to run without `DATABASE_URL_TEST`.** `server/test/db-guard.ts`
   throws when it is unset or equal to `DATABASE_URL`; there is no fallback.
   These tests truncate tables.
2. **The directory is the tier.** `server/test/lib/` runs with no DB and no env;
   `server/test/integration/` gets one. Put a test where its needs are, not where
   its subject is.
3. **CI job names are API.** `check`, `unit`, `integration` and `client-build`
   are the ruleset's required checks; rename one and the ruleset changes in the
   same step.
4. **A collector never writes zero when a source is unreadable** (see
   `docs/design.md`). Absence is a value; zero is a claim. `insertSamples` rejects NaN/Infinity and
   out-of-range values, an `unavailable` run records a reason and zero samples, and no store
   function coalesces missing data to 0. Raw samples are append-only; a rollup is
   never overwritten by a smaller recomputation; the store clock, not a caller,
   supplies "now".
5. **CI runs on GitHub-hosted runners; nothing runs a workflow on the estate host (SATL-188).** The
   repo is public, and a runner there shares `$HOME` and the Docker daemon with production: no
   workflow uses `self-hosted`, and none is added. Work that has to read the host runs from a
   user timer installed there (`host/router-check/`, `host/docker-state/`). Hosted jobs
   name `ubuntu-24.04`, not `ubuntu-latest`. `pr-review.yml` is not added: the shared reviewer needs a
   self-hosted runner.
6. **/healthz is the PRINCIPLES §4 contract**, unauthenticated for exactly
   `GET /healthz`: `{status, version, sha}` plus a `collectors` summary, same
   shape on 200 and 503. `lib/build-identity.ts` reports `dev` for anything that
   is not bare semver, never a repaired guess, and `sha` is the full commit it was given or null,
   with a release or without. The Dockerfile ARGs have no default
   (an unpassed ARG is a blank linked over any default); pass `VERSION` only on a
   release build.
7. **Every database probe has a deadline** (`withTimeout`): postgres-js queues a
   query against an unreachable server instead of rejecting it. The watchdog
   exits the process on sustained failure because Bun never re-resolves a
   hostname; `restart: unless-stopped` recovers it.
8. **Env vars take one of three shapes** (`lib/env-blank.ts`): default
   (`blankAsDefault`), optional (`blankAsUnset`), required (a blank fails boot).
   `SWITCHYARD_URL` over cleartext http is accepted only for loopback or the one
   host in `SWITCHYARD_ALLOW_HTTP_HOST`; never widen it to a list or wildcard.
9. **Migrations follow switchyard's five rules** (`docs/migrations.md` there);
   `CONCURRENTLY` indexes cannot live in a drizzle migration.
10. **Unreadable is never missing.** A practices cell is `missing` only after a
    404 from a repo the token was first shown to see; network errors, 5xx, rate
    limits, 401/403, redirects, oversize bodies and a throwing check are
    `unreadable`. A check it cannot decide (an endpoint that 404s for a
    permission, an undecidable base-image tag) is `unreadable`, not judged. Scan
    output is aggregate counts only, never per-repo values.
11. **Every route but `GET /healthz` fails closed behind the Access assertion**
    (`lib/access.ts`, `docs/design.md` "Access and credentials"). One middleware,
    registered first in `createApp`, verifies the `Cf-Access-Jwt-Assertion` JWT;
    anything else is a bare 403. Who is admitted is the Access application's
    policy: no identity claim is read (SATL-173). A new route inherits the gate and no non-GET route exists under `/api`.
    `/healthz` carries counts only and a failing collector never makes it 503.
    There is no bearer token: `API_TOKEN` is retired.
12. **One collector never affects another** (own timer chain, no self-overlap,
    late results dropped, a collector returns `{ samples }` or
    `{ unavailable }` and nothing else). Detail: `docs/design.md`.
13. **Maintenance obeys the store's scheduler contract**
    (`collector/maintenance.ts`): always roll `skippedHours` before pruning, and
    stuck hours or a store clock ahead of the data are an `error` run. Detail:
    `docs/design.md`.
14. (retired: `release.yml`'s own header documents the skip without bot secrets.)
15. **The Overview never turns absence into a number.** Every reading in
    `GET /api/overview` is `value`, `unprobed`, `not_wired` or `unavailable`.
    `unprobed` is never counted healthy, a failed collector hides what it wrote
    earlier, a stale value shows its `asOf`, and a numeric 0 is a measurement a
    test names. The cache sits behind the auth gate and never caches a failed
    build.
16. **The client never draws absence as a value.** Each reading kind is
    interpreted in one exhaustive place (`ReadingView`, `DayCells`, `trendPoints`,
    `StatusBanner`, `BoxCard`, `lib/service.ts`), ending in a `never` check or a
    `Record` over the union, so a new kind is a compile error. `unprobed` is never
    green, a gap hour is never a good one, and a failed refresh keeps the last good
    data. Failed reads retry after 2, 5, 10 and then every 30 s; once flagged (4
    consecutive failures, or at once when the data is older than the poll interval
    plus 5 minutes) it is marked in words with its time, never dimmed. A 403 draws
    "Access required" at once, never data; a refused API base and a failed render
    are also said at once. A second redirected read in a row says the sign-in
    appears to have ended, with one limited automatic reload. A shown state is
    lowered only by a successful read or a key change. Detail: `docs/ui.md`
    "Connection loss". PR screenshots
    come from `client/dev/seed.ts` (synthetic), never a real server: Trestle is
    public.
17. **A practices scan is atomic, and a scan with nothing readable is not a
    scan** (one transaction; never `missing` for unreadable). Detail:
    `docs/design.md`.
18. **The Service drill-down obeys invariant 15**: the name is checked against
    the registered targets before anything else and a miss is a fixed 404; no
    percentage without enough history or coverage. Detail: `docs/design.md`,
    `docs/api.md`.
