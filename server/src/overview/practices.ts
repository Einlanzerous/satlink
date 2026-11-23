import type {
  PracticesResponse,
  PracticesTile,
  PracticesUnavailableReason,
  Reading,
  UnavailableReason,
} from "@satlink/shared";
import { summariseScan, type CellState } from "../practices/kpi.js";

const SOURCE = "practices";

const REASON: Record<PracticesUnavailableReason, UnavailableReason> = {
  scanner_unavailable: "collector_unavailable",
  scanner_error: "collector_error",
  no_scan_yet: "collector_not_run",
};

/**
 * The Overview's Practices tile, drawn from the board's own answer (`buildPractices`) so the two
 * can never disagree about the same scan: nothing here recomputes a figure, it only decides which
 * reading kind the answer is (invariant 15). `null` is a failed read of the store.
 *
 * A scan whose task has since failed is hidden, like any failing collector's earlier data: the
 * board still shows it, flagged, but a tile must not present last night's number as current.
 */
export function practicesReading(res: PracticesResponse | null): Reading<PracticesTile> {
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

  const { scan, kpis } = res;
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

  // `0 of N covered` is a claim only when the scan asked at least one question and got an answer.
  // A scan of nothing but undefined or unreadable cells has no applicable cell: not a measurement.
  const cells: CellState[] = res.rows.flatMap((row) =>
    Object.entries(row.cells).map(([practice, c]) => ({
      repo: row.repo,
      practice,
      state: c.state,
    })),
  );
  if (summariseScan(cells).applicableCells === 0) {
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
      fullyCovered: kpis.fullyCovered,
      coverageTrend: kpis.coverageTrend,
      scanStatus: scan.status,
      reposUnreadable: scan.reposUnreadable,
    },
  };
}
