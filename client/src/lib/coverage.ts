import type { PracticeCoverageRow } from "@satlink/shared";
import { assertNever } from "./reading";

export type BarTone = "ok" | "info" | "warn";

export interface CoverageView {
  /** Null when there is no figure: nothing is drawn as an empty bar. */
  bar: { fraction: number; tone: BarTone } | null;
  /** The right-hand cell: `n/of`, or the words for why there is no figure. */
  text: string;
  note: string | null;
}

const WHY: Record<Extract<PracticeCoverageRow, { kind: "not_measured" }>["why"], string> = {
  not_defined: "not defined",
  not_implemented: "no check yet",
  unreadable: "unreadable",
  not_applicable: "n/a",
};

/**
 * The design's bar colour: green when every applicable repo has it, blue above 70%, otherwise
 * warn. The one place a coverage row is interpreted, so a new kind fails to compile here.
 */
export function coverageView(row: PracticeCoverageRow): CoverageView {
  switch (row.kind) {
    case "value": {
      const fraction = row.present / row.of;
      const tone: BarTone = row.present === row.of ? "ok" : fraction > 0.7 ? "info" : "warn";
      return {
        bar: { fraction, tone },
        text: `${row.present}/${row.of}`,
        note: row.unreadable > 0 ? `${row.unreadable} unreadable, not counted` : null,
      };
    }
    case "not_measured":
      return {
        bar: null,
        text: WHY[row.why],
        note: row.decidedBy === null ? null : `decided by ${row.decidedBy}`,
      };
    default:
      return assertNever(row);
  }
}
