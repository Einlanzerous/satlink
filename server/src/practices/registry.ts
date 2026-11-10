// The practices the board scores, one entry per column. Data only: the check
// functions arrive with SATL-34 and are looked up by `check.id`.
import type { RepoKind } from "./repo-scope.js";

export const PRACTICE_IDS = [
  "pr",
  "plan",
  "dispatch",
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

// `appliesTo` for the six defined practices is a first guess; SATL-34 owns the
// per-check rules and may narrow it.
export const PRACTICES: readonly Practice[] = [
  {
    id: "pr",
    column: "PR",
    appliesTo: ALL_KINDS,
    check: { defined: true, id: "pr-reviewer" },
    fix: {
      path: ".github/workflows/pr-review.yml",
      wording: "Add a pr-review.yml caller for the reusable PR reviewer workflow.",
    },
  },
  {
    id: "plan",
    column: "Plan",
    appliesTo: ALL_KINDS,
    check: { defined: false, decidedBy: "SATL-33" },
    fix: null,
  },
  {
    id: "dispatch",
    column: "Dispatch",
    appliesTo: ALL_KINDS,
    check: { defined: false, decidedBy: "SATL-33" },
    fix: null,
  },
  {
    id: "runner",
    column: "Runner",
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
    appliesTo: ["service", "host", "library"],
    check: { defined: true, id: "bare-semver" },
    fix: {
      path: "release-please-config.json",
      wording: "Configure release-please and release without a v prefix on the version.",
    },
  },
  {
    id: "base_image",
    column: "Base image",
    appliesTo: ["service"],
    check: { defined: true, id: "base-image" },
    fix: {
      path: "Dockerfile",
      wording: "Move the base image to a version still in support.",
    },
  },
];
