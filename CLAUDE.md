# CLAUDE.md — Satlink

An estate health dashboard for the Construct estate: one place to see whether
the services, their deliveries and their evals are healthy. TypeScript end to
end — a Bun + Hono + Drizzle (Postgres) backend with scheduled collectors, and a
Vue 3 + Vite frontend. Tracked in Switchyard under the **SATL** project.

Cross-repo standards are in `~/construct-server/PRINCIPLES.md`; this file
outranks it where they disagree. Architecture decisions are in `docs/design.md`.

**Status: scaffold.** The three packages compile and each has one trivial test.
No routes, collectors, schema or components exist yet; later SATL tickets add
them (`/healthz` is SATL-13, the app shell SATL-14, secrets fan-out SATL-15).

## Layout

- `server/` — `@satlink/server`. `src/` is the backend. `test/lib/` is the unit
  tier (no database, no env); `test/integration/` is the integration tier (a
  database). `test/db-guard.ts` is preloaded by the integration script only.
- `client/` — `@satlink/client`. Vue 3 + Vite, Composition API. `src/styles/tokens.css`
  holds the light and dark tokens (`data-theme` override, else the OS preference);
  tests are vitest + happy-dom (`bun run test:unit` runs them from the root).
- `shared/` — `@satlink/shared`. Types and constants used by both sides; a
  change here is a two-consumer change.
- `docs/design.md` — architecture decisions so far.
- `.github/workflows/` — `ci.yml` (`check`, `unit`, `integration`,
  `client-build`) and `release.yml` (release-please).

## Commands

Run from the repo root with Bun (pinned in `packageManager`).

```sh
bun install --frozen-lockfile
bun run format          # prettier --write
bun run format:check
bun run lint            # eslint --max-warnings 0
bun run typecheck       # tsc / vue-tsc, strict, every package
bun run test:unit       # no database, no env
DATABASE_URL_TEST=postgres://localhost:5432/satlink_test bun run test:integration
bun run test            # unit, then integration
bun run build           # client build
```

## Conventions

- **TypeScript only.** No Python, in the repo or in CI. Shell is fine for glue
  that only drives other commands.
- **Dependencies are pinned exactly** (no `^`, no `~`), and nothing released in
  the last two weeks.
- **Conventional Commits with a scope and the ticket key.** PR title is
  `feat(scope): subject (SATL-12)`, never `SATL-12: subject` (release-please
  would not recognise it and the release would silently not cut). Type every
  commit as if it will land alone. `chore:` does not release: use it for docs
  and minor CI only. Sub-feature polish is `fix:`.
- **Branches** are `{type}/{slug}-{key}`, e.g. `feat/repo-scaffold-satl-12`.
- **Squash merge only**; branches delete on merge. `main` is protected by the
  `protect-main` ruleset (pull request, the four CI checks, linear history).
- **release-please owns `CHANGELOG.md` and versions.** Never hand-edit either.
- **A visible change carries an image** in the PR (Trestle, per PRINCIPLES.md §5).
- Comments say why, not what. No half-finished features, no compat shims.

## Invariants

1. **Tests refuse to run without `DATABASE_URL_TEST`.** `test:integration`
   preloads `server/test/db-guard.ts`, which throws when it is unset or equal to
   `DATABASE_URL`, and there is no fallback to `DATABASE_URL`. These tests will
   truncate tables; a quiet fall-through would do it to a real database.
2. **The directory is the tier.** `server/test/lib/` runs with no DB and no env;
   `server/test/integration/` gets one. Put a test where its needs are, not where
   its subject is. `test:unit` and `test:integration` are directory globs, so a
   new file runs from the moment it lands.
3. **CI job names are API.** `check`, `unit`, `integration` and `client-build`
   are the ruleset's required checks. Rename one and the ruleset must change in
   the same step.
4. **A collector never writes zero when a source is unreadable** (see
   `docs/design.md`). Absence is a value; zero is a claim.
5. **No self-hosted runner jobs yet.** CI runs on `ubuntu-latest`. Do not add
   `pr-review.yml` or any `self-hosted` job until the runner is onboarded.
6. `release.yml` skips cleanly while `RELEASE_BOT_APP_ID` and
   `RELEASE_BOT_PRIVATE_KEY` are absent (Signet fans them out in SATL-15).
