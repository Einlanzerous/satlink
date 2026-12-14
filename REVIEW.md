# Review instructions

Review-only guidance, higher priority than `CLAUDE.md`. `CLAUDE.md` describes
how this repo works; this file says what a review of it is for.

Everything up to **Reviewing a plan** (the last section) is about a PR. That
section is for the adversarial plan pass, which reads a Switchyard plan on a
SATL ticket against this checkout before any PR exists.

## What CI already proves

Do not spend the review re-proving these.

| job            | proves                                                                                 |
| -------------- | -------------------------------------------------------------------------------------- |
| `check`        | `format:check`, `lint` (`--max-warnings 0`), `typecheck` (strict, every package)       |
| `unit`         | `server/test/lib`, `shared`, `client` tests, with no database and no env               |
| `integration`  | `server/test/integration` against a throwaway Postgres 16 with `DATABASE_URL_TEST` set |
| `client-build` | `vue-tsc` then `vite build`                                                            |

A suite running is not a suite asserting: check that a new test pins the
behaviour the ticket asked for, not that it merely passes.

## Ticket fidelity, first

When a Switchyard ticket is linked, read its description and `Done when` before
the diff and say whether the change satisfies them or only the easy subset. A
clean diff that does the wrong thing is Important. No linked ticket: say so in
one line and review the diff on its own terms.

## Severity

- **Important**: breaks running behaviour, risks data loss, writes a false value
  into the store, or does not do what the ticket asked.
- **Nit**: conventions, clarity, a comment that will mislead. Never blocking.
- **Pre-existing**: real, not introduced here. At most two.

## What to look for that CI cannot see

- **A collector that writes zero for an unreadable source.** Absence is a value;
  zero is a claim (`docs/design.md`). Blocking on sight.
- **A test that falls back to `DATABASE_URL`**, or an integration test placed in
  `server/test/lib`, or a unit test that needs a database. The directory is the
  tier.
- **A shipping change typed `chore:`**, a PR title with a bare ticket-key prefix,
  or a branch not named `{type}/{slug}-{key}`. These silently skip a release.
- **A credential shared across consumers** rather than minted per actor.
- **A Python file**, or a dependency with a `^`/`~` range or released inside the
  last two weeks.
- **A renamed CI job** without the matching `protect-main` ruleset edit, a CI job
  that binds a fixed host port (the estate Postgres owns 5432) or a `DATABASE_URL_TEST`
  that is not loopback and `_test`, or a registry login that does not isolate
  `DOCKER_CONFIG` (the runner shares `$HOME`).
- **A visible change described in prose with no image.** A Nit: the fix is one
  Trestle upload.

## Frontend (diffs touching `.vue` / `.css`)

Firefox is the primary browser (CLAUDE.md, "Browser target"). Flag:

- motion not gated on `prefers-reduced-motion`
- a modal that is not a `<dialog>` opened with `showModal()` (the phone nav is a non-modal
  overlay that makes the page `inert`; a real modal still uses `<dialog>`)
- an Enter handler that does not guard `isComposing`
- `outline: none` without a `:focus-visible` ring
- a CSS feature Firefox 160 lacks, outside `@supports`
- a `::-webkit-` rule without its standard property

## Reviewing a plan

Everything above is about a PR. This section is about the document that comes
before one: a Switchyard **plan** on a SATL `decision` ticket, read by the
adversarial plan pass before a person is asked for their read. The standard it
follows is PRINCIPLES.md section 5, "Plans are reviewed by a machine first".
This repo is a scaffold, so most checks name what must exist rather than what
does; a path the plan cites that is not here yet is checked against the plan's
own work breakdown.

### What you hold

On disk you have `plan.json` (sections, criteria with their `method`,
`rulings[]` with `options[]`, `recommended_position`, `chosen_option_id`,
`required`, the work breakdown, prior `reviews` and `threads`, the revision's
`diff`), `plan-context.json`, `ticket.json`, and a read-only checkout of this
repository's default branch. You have no Switchyard access: other tickets'
states and neighbouring repositories are not on disk.

### Checks

Each is decidable from the checkout plus the plan JSON. A claim about a
neighbouring repository (construct-server, Switchyard, Signet, Trestle) is
**unverified**, naming what would verify it, never **false**.

1. **Cited paths, symbols and line numbers exist here.** A stale line number is
   advisory; a symbol that does not exist, or a mechanism described as the
   opposite of what the code does, is blocking when the recommended path rests
   on it. A claim about a dependency is checked against the exact version in
   `package.json` and `bun.lock`.
2. **Ruling premises hold against the schema and migrations.** Once
   `server/drizzle/` exists, a column, constraint or trigger a ruling leans on
   either appears in a migration or does not. Before it exists, a plan that
   cites a table says which ticket creates it. Blocking when the recommended
   option depends on it.
3. **Invariants are blocking checks, named** (`CLAUDE.md` Invariants):
   - a plan that adds a collector says what it writes when the source is
     unreadable, and it must not be zero (invariant 4);
   - a plan that adds tests says which tier each lands in and keeps
     `test:integration` refusing without `DATABASE_URL_TEST` (invariants 1, 2);
   - a plan that adds or renames a CI job names the ruleset edit (invariant 3);
   - a plan that adds a writer to the API says which per-actor token it uses
     (`docs/design.md`, per-actor tokens);
   - a plan that adds a workflow runs it on a hosted runner, and reads the host
     from a host timer instead (invariant 5).
4. **Numbers copied from another service carry that service's constraints.** A
   TTL, interval, timeout or cap inherited from elsewhere says what bounds it
   here, and the arithmetic is checked against this repo's own constants (the
   collector schedule against the hourly rollup grain, a source timeout against
   the schedule interval). Blocking when it fails on the recommended path.
5. **Every criterion has a non-null `method` and is dischargeable by this
   ticket**, or names the ticket that does. `method` null, or a method nobody
   can run (`manual` with no actor and no moment), is blocking. Every
   recommended option has at least one criterion that fails if it is not
   implemented. Prose that refers to criteria by number is checked against the
   list.
6. **Routes and the health contract.** A new HTTP path is checked for overlap
   with existing routes, and a service-level plan keeps `/healthz` unauthenticated,
   JSON, with `version` bare semver and `sha` 40 characters or `null`
   (PRINCIPLES.md section 4).
7. **Release typing.** A plan that names its commit or PR type is checked
   against PRINCIPLES.md section 3: a shipping change is `feat` or `fix`, never
   `chore`.
8. **Stated against the default branch.** A section that says a thing is not yet
   built, or is out of scope because unbuilt, is checked against the tree.
   Blocking when the recommended path depends on it.

### Your standing

Advisory on a passing check. Blocking only for a hole a person would bounce the
revision for: a false premise on the recommended path, a criterion that cannot
be run or is not this ticket's, a genuine either/or argued in prose with no
ruling attached, a collector that writes zero for an unreadable source, a
missing invariant statement the plan needs. Style, ordering and everything about
a non-recommended option is advisory.

Scrutiny goes to the option at `recommended_position` and the criteria, sections
and work breakdown written for it. A non-recommended option gets an honesty
check only: is its description false, or written to make the recommendation look
better? You never pick a ruling, never supersede one, never write that an option
"is rejected", and never approve a plan that carries a human-only ruling.
`section_anchor` must name a section in this revision or the thread is dropped.

### Ready for a human

The exit condition an automatic loop reads. All of:

- no blocking finding on the recommended path;
- every either/or the plan argues has a ruling, and every ruling has one
  `recommended_position` that its own option text does not contradict;
- every criterion has a non-null `method` and is dischargeable by this ticket,
  or names the ticket that discharges it;
- every cited path and symbol in this repository exists, and every
  neighbouring-repository claim is marked unverified rather than false;
- if the plan adds a collector, a writer or a test, the matching invariant
  statement from check 3 is present.

Reaching it means **a person is now owed the rulings**: the plan is ready to be
read, not approved. Not reaching it means one `changes_requested` carrying the
blocking findings.

### Re-reviews

A revision spends a person's budget, so later rounds are shorter. Report new
blocking findings only and note in a line what got folded. Read the revision's
`diff` against the prior `threads`: a revision that dropped an earlier fold is a
finding. Do not re-raise what the author declined with a reason.
