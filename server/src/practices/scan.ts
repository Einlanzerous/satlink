// One cell of the board: a repo scored against a practice. SATL-34 supplies the
// check functions; this decides everything around them so no check can turn an
// unread repo into a gap.
import type { PracticeCellState } from "@satlink/shared";

import type { GithubReader } from "./github.js";
import type { Practice } from "./registry.js";
import type { RepoEntry } from "./repo-scope.js";

// `not_defined` and `not_implemented` are not stored cell states: they say the
// scanner had no question to ask. They are deliberately not `missing`.
export type ScanState = PracticeCellState | "not_defined" | "not_implemented";

export interface CellResult {
  state: ScanState;
  evidence: string;
}

export type CheckFn = (
  repo: RepoEntry,
  reader: GithubReader,
) => Promise<{ state: PracticeCellState; evidence: string }>;

export async function scanCell(
  repo: RepoEntry,
  practice: Practice,
  deps: { reader: GithubReader; checks: Readonly<Record<string, CheckFn>> },
): Promise<CellResult> {
  if (!practice.check.defined) {
    return {
      state: "not_defined",
      evidence: `${practice.column} is undecided (${practice.check.decidedBy})`,
    };
  }
  if (!practice.appliesTo.includes(repo.kind)) {
    return {
      state: "not_applicable",
      evidence: `${practice.column} does not apply to a ${repo.kind}`,
    };
  }
  const check = deps.checks[practice.check.id];
  if (!check) {
    return { state: "not_implemented", evidence: `check ${practice.check.id} is not written yet` };
  }
  try {
    return await check(repo, deps.reader);
  } catch (err) {
    // A throwing check read nothing conclusive; it must not read as a gap.
    return {
      state: "unreadable",
      evidence: `check ${practice.check.id} failed: ${err instanceof Error ? err.message : "unknown error"}`,
    };
  }
}
