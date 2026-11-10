// The board's numbers, as pure functions of cells. Nothing here reads a clock or a database, so
// each rule has a known-answer test. A KPI that has no basis says so (`none`,
// `not_enough_history`); none of them falls back to 0.
import {
  APPLICABLE_STATES,
  TREND_WINDOW_DAYS,
  type CoverageTrend,
  type PracticeState,
  type PracticesColumn,
  type PracticesKpis,
} from "@satlink/shared";

export interface CellState {
  repo: string;
  practice: string;
  state: PracticeState;
}

const isApplicable = (s: PracticeState) => (APPLICABLE_STATES as readonly string[]).includes(s);

export interface ScanSummary {
  reposTotal: number;
  /** Repos with at least one unreadable cell. */
  reposUnreadable: number;
  presentCells: number;
  applicableCells: number;
  unreadableCells: number;
}

/**
 * What the scan row stores. `applicableCells` is the trend's denominator: unreadable cells are
 * not in it (they are not known to be gaps), which is why a partial scan is kept out of the trend.
 */
export function summariseScan(cells: readonly CellState[]): ScanSummary {
  const repos = new Set<string>();
  const unreadableRepos = new Set<string>();
  const summary = { presentCells: 0, applicableCells: 0, unreadableCells: 0 };
  for (const c of cells) {
    repos.add(c.repo);
    if (c.state === "present") summary.presentCells++;
    if (isApplicable(c.state)) summary.applicableCells++;
    if (c.state === "unreadable") {
      summary.unreadableCells++;
      unreadableRepos.add(c.repo);
    }
  }
  return { reposTotal: repos.size, reposUnreadable: unreadableRepos.size, ...summary };
}

/**
 * A column nobody defined, or whose check is not written, is `not_defined`/`not_implemented` in
 * every one of its cells. Read from the cells (what the scan observed), falling back to the
 * registry's own word for a column the scan does not have.
 */
export function columnState(
  practice: string,
  cells: readonly CellState[],
  registryDefined: boolean,
): PracticesColumn["state"] {
  const mine = cells.filter((c) => c.practice === practice);
  if (mine.length === 0) return registryDefined ? "defined" : "not_defined";
  if (mine.every((c) => c.state === "not_defined")) return "not_defined";
  if (mine.every((c) => c.state === "not_implemented")) return "not_implemented";
  return "defined";
}

export function computeKpis(
  cells: readonly CellState[],
  columns: readonly Pick<PracticesColumn, "id" | "column" | "state">[],
): Omit<PracticesKpis, "coverageTrend"> {
  const defined = new Set(columns.filter((c) => c.state === "defined").map((c) => c.id));
  const counted = cells.filter((c) => defined.has(c.practice));

  const byRepo = new Map<string, CellState[]>();
  for (const c of cells) byRepo.set(c.repo, [...(byRepo.get(c.repo) ?? []), c]);

  let covered = 0;
  let undetermined = 0;
  for (const repoCells of byRepo.values()) {
    const mine = repoCells.filter((c) => defined.has(c.practice));
    const gap = mine.some((c) => c.state === "missing" || c.state === "stale");
    const unknown = mine.some((c) => c.state === "unreadable");
    if (gap) continue;
    if (unknown) undetermined++;
    else if (mine.some((c) => c.state === "present")) covered++;
  }

  // Argmax of `missing` over the defined columns. A stale cell is its own KPI, not a gap here.
  let biggest: PracticesKpis["biggestGap"] = { kind: "none" };
  for (const col of columns) {
    if (col.state !== "defined") continue;
    const repos = counted.filter((c) => c.practice === col.id && c.state === "missing").length;
    if (repos > 0 && (biggest.kind === "none" || repos > biggest.repos)) {
      biggest = { kind: "gap", practice: col.id, column: col.column, repos };
    }
  }

  return {
    fullyCovered: {
      count: covered,
      of: byRepo.size,
      undetermined,
      excludedColumns: columns.filter((c) => c.state !== "defined").map((c) => c.id),
    },
    biggestGap: biggest,
    staleCells: cells.filter((c) => c.state === "stale").length,
    unreadableCells: cells.filter((c) => c.state === "unreadable").length,
  };
}

export interface DailySnapshot {
  /** UTC date, `YYYY-MM-DD`. */
  day: string;
  presentCells: number;
  applicableCells: number;
}

/** A missed scan day may push the baseline back a little; further than this is too thin to use. */
export const TREND_BASELINE_TOLERANCE_DAYS = 3;

const DAY_MS = 86_400_000;
const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / DAY_MS;
const pct = (s: DailySnapshot) => (s.presentCells / s.applicableCells) * 100;
const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Coverage change over 30 days, from COMPLETE (`ok`) daily snapshots in ascending day order. A
 * partial scan never enters: its unreadable cells are missing from the denominator, so its
 * percentage describes a different set of cells and would read as a swing that never happened.
 *
 * The baseline is the latest snapshot at least 30 days before the newest one and no more than
 * 33 days (a missed night is tolerated). Anything else is `not_enough_history`: the trend is never
 * stretched over a shorter span or taken from a gap.
 */
export function coverageTrend(snapshots: readonly DailySnapshot[]): CoverageTrend {
  const latest = snapshots.at(-1);
  if (!latest) {
    return {
      kind: "not_enough_history",
      reason: "short_history",
      daysOfHistory: 0,
      daysNeeded: TREND_WINDOW_DAYS,
    };
  }
  const span = dayNumber(latest.day) - dayNumber(snapshots[0]!.day);
  const baseline = [...snapshots].reverse().find((s) => {
    const age = dayNumber(latest.day) - dayNumber(s.day);
    return age >= TREND_WINDOW_DAYS && age <= TREND_WINDOW_DAYS + TREND_BASELINE_TOLERANCE_DAYS;
  });
  if (!baseline) {
    return {
      kind: "not_enough_history",
      reason: span >= TREND_WINDOW_DAYS ? "no_baseline_in_window" : "short_history",
      daysOfHistory: span,
      daysNeeded: TREND_WINDOW_DAYS,
    };
  }
  return {
    kind: "value",
    deltaPoints: round1(pct(latest) - pct(baseline)),
    from: { day: baseline.day, coveragePct: round1(pct(baseline)) },
    to: { day: latest.day, coveragePct: round1(pct(latest)) },
  };
}
