// One cell of the board: a repo scored against a practice. SATL-34 supplies the
// check functions; this decides everything around them so no check can turn an
// unread repo into a gap.
import { PRACTICE_CELL_STATES, type PracticeCellState } from "@satlink/shared";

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
  } catch {
    // A throwing check read nothing conclusive; it must not read as a gap. Its
    // message stays out of evidence: a later check could put a secret in it.
    return {
      state: "unreadable",
      evidence: `check ${practice.check.id} threw; its message is not recorded`,
    };
  }
}

export const SCAN_STATES = [
  ...PRACTICE_CELL_STATES,
  "not_defined",
  "not_implemented",
] as const satisfies readonly ScanState[];

// Every state is its own bucket, so a later sum cannot fold not_defined or
// not_implemented into missing.
export function countsByState(cells: readonly { state: ScanState }[]): Record<ScanState, number> {
  const counts = Object.fromEntries(SCAN_STATES.map((s) => [s, 0])) as Record<ScanState, number>;
  for (const { state } of cells) counts[state]++;
  return counts;
}
