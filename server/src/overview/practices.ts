import type {
  PracticeCoverage,
  PracticeCoverageRow,
  PracticesColumn,
  PracticesResponse,
  PracticesUnavailableReason,
  Reading,
  UnavailableReason,
} from "@satlink/shared";

const SOURCE = "practices";

const REASON: Record<PracticesUnavailableReason, UnavailableReason> = {
  scanner_unavailable: "collector_unavailable",
  scanner_error: "collector_error",
  no_scan_yet: "collector_not_run",
};

/**
 * One panel row from the board's own column figures: the numbers are copied, never recounted. A
 * column with no applicable cell is `not_measured` and says why, so it cannot draw as 0 of 0.
 */
function coverageRow(c: PracticesColumn): PracticeCoverageRow {
  const id = { id: c.id, column: c.column };
  if (c.state !== "defined") {
    return { ...id, kind: "not_measured", why: c.state, decidedBy: c.decidedBy };
  }
  if (c.applicableCells === 0) {
    return {
      ...id,
      kind: "not_measured",
      why: c.unreadableCells > 0 ? "unreadable" : "not_applicable",
      decidedBy: null,
    };
  }
  return {
    ...id,
    kind: "value",
    present: c.presentCells,
    of: c.applicableCells,
    unreadable: c.unreadableCells,
  };
}

/**
 * The Overview's Practice coverage panel, drawn from the board's own answer (`buildPractices`) so
 * the two can never disagree about the same scan: this only decides which reading kind the answer
 * is (invariant 15). `null` is a failed read of the store.
 *
 * A scan whose task has since failed is hidden, like any failing collector's earlier data: the
 * board still shows it, flagged, but the panel must not present last night's figures as current.
 */
export function practicesReading(res: PracticesResponse | null): Reading<PracticeCoverage> {
  if (res === null) {
    return {
      kind: "unavailable",
      source: SOURCE,
      reason: "collector_error",
      asOf: null,
      stale: false,
    };
  }
  if (res.kind === "not_wired") {
    return {
      kind: "not_wired",
      ticket: res.ticket,
      note: "the practices scan task is not registered",
    };
  }
  if (res.kind === "unavailable") {
    return {
      kind: "unavailable",
      source: SOURCE,
      reason: REASON[res.reason],
      asOf: null,
      stale: false,
    };
  }

  const { scan, columns } = res;
  if (scan.latestRun === "unavailable" || scan.latestRun === "error") {
    return {
      kind: "unavailable",
      source: SOURCE,
      reason: scan.latestRun === "error" ? "collector_error" : "collector_unavailable",
      asOf: null,
      lastGoodAt: scan.scannedAt,
      stale: scan.stale,
    };
  }

  // A scan that asked nothing it got an answer to has no figure to show.
  if (columns.every((c) => c.applicableCells === 0)) {
    return {
      kind: "unavailable",
      source: SOURCE,
      reason: "no_samples",
      asOf: scan.scannedAt,
      stale: scan.stale,
    };
  }

  return {
    kind: "value",
    source: SOURCE,
    asOf: scan.scannedAt,
    stale: scan.stale,
    value: {
      columns: columns.map(coverageRow),
      scanStatus: scan.status,
      reposUnreadable: scan.reposUnreadable,
    },
  };
}
