// The response of `GET /api/practices` (SATL-35), shared by the server that builds it and the
// Practices board (SATL-36) that draws it. Docs: docs/api.md.
//
// The rule is the Overview's: a value with no data is never a number. A KPI that cannot be
// computed says so (`not_enough_history`, `none`), and a cell the scanner could not read is
// `unreadable`, never `missing`.

import type { PracticeCellState } from "./index";

export type PracticeState = PracticeCellState | "not_defined" | "not_implemented";

/**
 * Every state a stored cell can hold. `not_defined` and `not_implemented` are not gaps. Spelled
 * out (not spread from PRACTICE_CELL_STATES) because index.ts re-exports this file, and the
 * `satisfies` below fails to compile if a state is missing here.
 */
export const PRACTICE_STATES = [
  "present",
  "stale",
  "missing",
  "not_applicable",
  "unreadable",
  "not_defined",
  "not_implemented",
] as const satisfies readonly PracticeState[];
const _everyStateListed: Exclude<PracticeState, (typeof PRACTICE_STATES)[number]> extends never
  ? true
  : never = true;
void _everyStateListed;

/** Stored scan statuses. A scan with nothing readable is never stored, so there is no error status. */
export const PRACTICE_SCAN_STATUSES = ["ok", "partial"] as const;

/** States that are a question the scanner asked and got an answer to. Only these count anywhere. */
export const APPLICABLE_STATES = ["present", "stale", "missing"] as const;

export const PRACTICE_REPO_KINDS = ["service", "host", "site", "library"] as const;
export type PracticeRepoKind = (typeof PRACTICE_REPO_KINDS)[number];

/** Days of history the coverage trend needs: a daily snapshot this far behind the latest one. */
export const TREND_WINDOW_DAYS = 30;

/**
 * Why there is no board. Fixed classes: a scan task's own reason text can name a token variable
 * or carry a GitHub error, so the API reports the class and never the text.
 */
export const PRACTICES_UNAVAILABLE_REASONS = [
  /** No scan is stored and the task's latest run was `unavailable` (no token, or nothing readable). */
  "scanner_unavailable",
  /** No scan is stored and the task's latest run ended in `error`. */
  "scanner_error",
  /** No scan is stored and the task has not finished a run yet. */
  "no_scan_yet",
] as const;
export type PracticesUnavailableReason = (typeof PRACTICES_UNAVAILABLE_REASONS)[number];

export interface PracticesColumn {
  id: string;
  /** The board heading. */
  column: string;
  /** `not_defined` and `not_implemented` columns are excluded from every KPI. */
  state: "defined" | "not_defined" | "not_implemented";
  /** The registry's fix; null while the practice is undefined. */
  fix: { path: string; wording: string } | null;
  /** The ticket that decides an undefined practice. */
  decidedBy: string | null;
  /**
   * Known gaps and unknowns in this column. `biggestGap` ranks columns by `missingCells` alone, so
   * a column that is mostly unreadable can lose it: show `unreadableCells` beside it.
   */
  missingCells: number;
  unreadableCells: number;
  /** Cells `present`: the numerator of this column's coverage. */
  presentCells: number;
  /** Cells that are a question with an answer (present, stale, missing): the denominator. */
  applicableCells: number;
}

export interface PracticesCell {
  state: PracticeState;
  /** Bounded to 300 characters at write time. */
  evidence: string;
  observedAt: string;
}

export interface PracticesRow {
  repo: string;
  /** Null when the repo has left the scanned list since this scan. */
  kind: PracticeRepoKind | null;
  /**
   * The compose services recorded as running a first-party image built from this repo (the repo
   * list's derivation). Empty when there is no such record, or the repo has left the list. It is
   * the only join from a service to its repo: names are not compared.
   */
  composeServices: string[];
  /**
   * By practice id. A practice with no entry was not in the scan that stored this row (a column
   * added to the registry since); the board shows it as unknown, never as a gap.
   */
  cells: Record<string, PracticesCell>;
}

export type CoverageTrend =
  | {
      kind: "value";
      /** Percentage points: latest minus baseline, one decimal. */
      deltaPoints: number;
      from: { day: string; coveragePct: number };
      to: { day: string; coveragePct: number };
    }
  | {
      kind: "not_enough_history";
      /**
       * `short_history`: fewer than 30 days of complete snapshots exist. `no_baseline_in_window`: the
       * history is long enough but has no complete snapshot 30 to 33 days before the newest (a
       * hole), so `daysOfHistory` can be above `daysNeeded`: word it as a gap, not as "wait".
       */
      reason: "short_history" | "no_baseline_in_window";
      /** Days between the first and the latest complete daily snapshot (0 with one). */
      daysOfHistory: number;
      daysNeeded: typeof TREND_WINDOW_DAYS;
    };

export interface PracticesKpis {
  fullyCovered: {
    /** Repos whose every applicable practice is `present`. */
    count: number;
    /** Repos in the scan. */
    of: number;
    /** Repos with an unreadable applicable cell: neither covered nor a gap, not knowable. */
    undetermined: number;
    /** Columns left out of the rule because nobody defined them or no check exists yet. */
    excludedColumns: string[];
  };
  /** Argmax of `missing` over the defined columns; ties go to the earlier column. */
  biggestGap: { kind: "gap"; practice: string; column: string; repos: number } | { kind: "none" };
  staleCells: number;
  unreadableCells: number;
  coverageTrend: CoverageTrend;
}

export interface PracticesScanMeta {
  scannedAt: string;
  /** `partial`: some cells were unreadable and are stored as such. */
  status: (typeof PRACTICE_SCAN_STATUSES)[number];
  reposTotal: number;
  /** Repos with at least one unreadable cell. */
  reposUnreadable: number;
  /** Older than 2x the scan interval, or dated in the future. The scan is still shown, with its date. */
  stale: boolean;
  /** The scan's date is ahead of this server's clock (a skewed clock wrote it): it cannot be trusted as fresh. */
  datedInFuture: boolean;
  /** The scan task's latest run, so a board can say the newest attempt failed. */
  latestRun: "ok" | "unavailable" | "error" | "never";
}

export type PracticesResponse =
  | {
      kind: "ok";
      generatedAt: string;
      scan: PracticesScanMeta;
      columns: PracticesColumn[];
      rows: PracticesRow[];
      kpis: PracticesKpis;
    }
  | { kind: "unavailable"; generatedAt: string; reason: PracticesUnavailableReason }
  /** The scan task is not registered in this build. */
  | { kind: "not_wired"; generatedAt: string; ticket: "SATL-35" };
