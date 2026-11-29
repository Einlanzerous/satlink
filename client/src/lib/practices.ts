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

export type RowFilter = "all" | "gap" | "unreadable" | "services";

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

/**
 * A defined cell the scan could not read. Such a row is neither covered nor a gap (it is
 * "undetermined"), so it needs a way to be found that is not "Has a gap".
 */
export function hasUnreadable(row: PracticesRow, columns: PracticesColumn[]): boolean {
  return columns.some((c) => cellState(row, c) === "unreadable");
}

export function matches(row: PracticesRow, columns: PracticesColumn[], filter: RowFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "gap":
      return gapColumns(row, columns).length > 0;
    case "unreadable":
      return hasUnreadable(row, columns);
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
  return { all: n("all"), gap: n("gap"), unreadable: n("unreadable"), services: n("services") };
}

/**
 * Present out of every defined, applicable practice. Unreadable and not-in-scan cells stay in the
 * total and are counted as `unknown`: dropping them would read "7 of 7" for a repo with one
 * practice nobody could see.
 */
export function rowCoverage(row: PracticesRow, columns: PracticesColumn[]) {
  const states = columns.map((c) => cellState(row, c));
  const known = states.filter((s) => s === "present" || s === "stale" || s === "missing");
  const unknown = states.filter((s) => s === "unreadable" || s === "not_in_scan").length;
  return {
    present: known.filter((s) => s === "present").length,
    of: known.length + unknown,
    unknown,
  };
}

/** The panel's count line, saying what is not known instead of leaving it out of the total. */
export function coverageText(c: ReturnType<typeof rowCoverage>): string {
  if (c.of === 0) return "No applicable practices";
  if (c.unknown === c.of) return "Nothing could be read for this repo";
  return c.unknown > 0
    ? `${c.present} of ${c.of} present, ${c.unknown} not known`
    : `${c.present} of ${c.of} applicable practices present`;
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

/**
 * The repo a service is built from, or null when there is no confident answer: exactly one row must
 * record the service among its compose services. Names are never compared (`asr` is built from
 * `chronicle`, and a repo that shares a service's name proves nothing by itself).
 */
export function rowForService(rows: PracticesRow[], service: string): PracticesRow | null {
  const hits = rows.filter((r) => r.composeServices.includes(service));
  return hits.length === 1 ? (hits[0] ?? null) : null;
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
