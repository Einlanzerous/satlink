// One scan: every repo against every practice. Shared by the scheduled task and `scan-all.ts`.
import type { PracticeState } from "@satlink/shared";

import { CHECKS } from "./checks/index.js";
import type { GithubReader } from "./github.js";
import { PRACTICES } from "./registry.js";
import type { RepoEntry } from "./repo-scope.js";
import { scanCell, type CheckFn } from "./scan.js";

export interface ScannedCell {
  repo: string;
  practice: string;
  state: PracticeState;
  evidence: string;
  observedAt: Date;
}

export interface ScanDeps {
  reader: GithubReader;
  checks?: Readonly<Record<string, CheckFn>>;
  /** Fires on the scan's deadline or on shutdown; checked before every cell. */
  signal?: AbortSignal;
  now?: () => Date;
}

/**
 * Repos run in parallel and each repo's practices in turn: the reader paces itself per read, and
 * one repo's cells share its visibility check. A throwing check is already an `unreadable` cell
 * (`scanCell`), so the only way this rejects is the signal.
 */
export async function scanRepos(
  repos: readonly RepoEntry[],
  deps: ScanDeps,
): Promise<ScannedCell[]> {
  const checks = deps.checks ?? CHECKS;
  const now = deps.now ?? (() => new Date());
  const perRepo = await Promise.all(
    repos.map(async (repo) => {
      const cells: ScannedCell[] = [];
      for (const practice of PRACTICES) {
        deps.signal?.throwIfAborted();
        const result = await scanCell(repo, practice, { reader: deps.reader, checks });
        cells.push({ repo: repo.name, practice: practice.id, ...result, observedAt: now() });
      }
      return cells;
    }),
  );
  return perRepo.flat();
}
