import type {
  CoverageTrend,
  PracticesColumn,
  PracticesResponse,
  PracticesRow,
  PracticesUnavailableReason,
} from "@satlink/shared";
import { assertNever } from "./reading";
import type { CellState } from "./state-spec";

export type PracticesOk = Extract<PracticesResponse, { kind: "ok" }>;

/** The scan is daily, so the board polls slowly. */
export const PRACTICES_POLL_MS = 300_000;

export type RowFilter = "all" | "gap" | "services";

/**
 * What a cell is drawn as. An undefined or unimplemented column is that, whatever a row stored in
 * it, and a practice the row has no entry for is "not in this scan": neither is ever a gap.
 */
export function cellState(row: PracticesRow, column: PracticesColumn): CellState {
  if (column.state !== "defined") return column.state;
  return row.cells[column.id]?.state ?? "not_in_scan";
}

/** A gap is a known absence or a known stale config: `missing` or `stale`, never unreadable. */
export function gapColumns(row: PracticesRow, columns: PracticesColumn[]): PracticesColumn[] {
  return columns.filter((c) => {
    const s = cellState(row, c);
    return s === "missing" || s === "stale";
  });
}

export function matches(row: PracticesRow, columns: PracticesColumn[], filter: RowFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "gap":
      return gapColumns(row, columns).length > 0;
    case "services":
      return row.kind === "service";
    default:
      return assertNever(filter);
  }
}

export function filterCounts(
  rows: PracticesRow[],
  columns: PracticesColumn[],
): Record<RowFilter, number> {
  const n = (f: RowFilter) => rows.filter((r) => matches(r, columns, f)).length;
  return { all: n("all"), gap: n("gap"), services: n("services") };
}

/** Present out of the applicable cells (present, stale, missing) of the defined columns. */
export function rowCoverage(row: PracticesRow, columns: PracticesColumn[]) {
  const states = columns.map((c) => cellState(row, c));
  const applicable = states.filter((s) => s === "present" || s === "stale" || s === "missing");
  return { present: applicable.filter((s) => s === "present").length, of: applicable.length };
}

/** Cells the detail panel lists: everything that is not present, not applicable or not defined. */
export function detailCells(
  row: PracticesRow,
  columns: PracticesColumn[],
): Array<{ column: PracticesColumn; state: CellState; evidence: string }> {
  return columns.flatMap((column) => {
    const state = cellState(row, column);
    const listed =
      state === "missing" || state === "stale" || state === "unreadable" || state === "not_in_scan";
    return listed ? [{ column, state, evidence: row.cells[column.id]?.evidence ?? "" }] : [];
  });
}

export interface TrendView {
  /** The number, or null when there is none: the honest reason is in `note` then. */
  value: string | null;
  note: string;
}

export function trendView(trend: CoverageTrend): TrendView {
  if (trend.kind === "value") {
    const sign = trend.deltaPoints > 0 ? "+" : "";
    return {
      value: `${sign}${trend.deltaPoints.toFixed(1)}`,
      note: `${trend.from.coveragePct}% on ${trend.from.day} to ${trend.to.coveragePct}% on ${trend.to.day}`,
    };
  }
  switch (trend.reason) {
    case "short_history":
      return { value: null, note: `${trend.daysOfHistory} of ${trend.daysNeeded} days of history` };
    case "no_baseline_in_window":
      return { value: null, note: "history has a hole where the 30-day baseline should be" };
    default:
      return assertNever(trend.reason);
  }
}

export const UNAVAILABLE_TEXT: Record<PracticesUnavailableReason, string> = {
  no_scan_yet: "No practices scan has finished yet.",
  scanner_unavailable:
    "The practices scanner is unavailable: it has no access, or could read nothing.",
  scanner_error:
    "The practices scanner's latest run ended in an error, and no earlier scan is stored.",
};
