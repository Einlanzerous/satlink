// The practices the board scores, one entry per column. Data only: the check
// functions live in `checks/` and are looked up by `check.id`.
import type { RepoKind } from "./repo-scope.js";

export const PRACTICE_IDS = [
  "pr",
  "plan",
  "runner",
  "wiki",
  "portfolio",
  "semver",
  "base_image",
] as const;
export type PracticeId = (typeof PRACTICE_IDS)[number];

// A practice whose meaning is not decided has no check at all. It is not a
// check that happens to return `missing`: scoring repos against a definition
// nobody has agreed on would put an invented verdict on the board.
export type PracticeCheck = { defined: true; id: string } | { defined: false; decidedBy: string };

export interface Practice {
  id: PracticeId;
  /** The column heading on the board. */
  column: string;
  /** Repo kinds the practice is scored for; every other kind is `not_applicable`. */
  appliesTo: readonly RepoKind[];
  check: PracticeCheck;
  /** The gap panel's fix; null while the practice is undefined, since there is nothing to fix yet. */
  fix: { path: string; wording: string } | null;
}

const ALL_KINDS: readonly RepoKind[] = ["service", "host", "site", "library"];

// `appliesTo`, as settled by writing the checks (SATL-34). A kind is listed only where
// the practice can be met and the check has something to read; where a check can tell
// for itself that it does not apply (no Dockerfile), the kind is not excluded here.
export const PRACTICES: readonly Practice[] = [
  {
    id: "pr",
    column: "PR",
    appliesTo: ALL_KINDS,
    check: { defined: true, id: "pr-reviewer" },
    fix: {
      path: ".github/workflows/pr-review.yml",
      wording:
        "Add or repair the pr-review.yml caller of the reusable PR reviewer workflow (docs/pr-reviewer.md in construct-server).",
    },
  },
  {
    id: "plan",
    // Named for what it reads: `present` says the doctrine section exists, not that plans are
    // reviewed (SATL-33). Every repo is scored, the four with no Switchyard project included.
    column: "Plan doctrine",
    appliesTo: ALL_KINDS,
    check: { defined: true, id: "plan" },
    fix: {
      path: "REVIEW.md",
      wording: 'Add a "## Reviewing a plan" section to REVIEW.md (PRINCIPLES.md section 5).',
    },
  },
  {
    id: "runner",
    column: "Runner",
    // Every kind: the shared PR reviewer runs on the self-hosted runner, so any repo
    // that calls it needs one registered.
    appliesTo: ALL_KINDS,
    check: { defined: true, id: "runner" },
    fix: {
      path: "~/runners/<repo>",
      wording: "Onboard a self-hosted runner for the repo and register it.",
    },
  },
  {
    id: "wiki",
    column: "Wiki",
    appliesTo: ALL_KINDS,
    check: { defined: true, id: "wiki-map" },
    fix: {
      path: "docs/architecture.archify.json",
      wording: "Commit a valid architecture map so the repo has a page on the estate wiki.",
    },
  },
  {
    id: "portfolio",
    column: "Portfolio",
    // Kept: the portfolio lists systems, and a site (the portfolio itself) or a library
    // is not one. Hosts are listed (Construct Server, Signet).
    appliesTo: ["service", "host"],
    check: { defined: true, id: "portfolio-entry" },
    fix: {
      path: "portfolio: systems.ts",
      wording: "Add the repo to the systems list in the portfolio site.",
    },
  },
  {
    id: "semver",
    column: "Semver",
    // Widened to sites: the portfolio site releases through release-please too, and a
    // version without a v prefix means the same for any repo that cuts releases.
    appliesTo: ALL_KINDS,
    check: { defined: true, id: "bare-semver" },
    fix: {
      path: "release-please-config.json",
      wording: "Configure release-please and release without a v prefix on the version.",
    },
  },
  {
    id: "base_image",
    column: "Base image",
    // Widened from services: hosts and sites can ship a Dockerfile too, and the check
    // answers not_applicable itself when a repo has none.
    appliesTo: ALL_KINDS,
    check: { defined: true, id: "base-image" },
    fix: {
      path: "Dockerfile",
      wording: "Move the base image to a version still in support.",
    },
  },
];
