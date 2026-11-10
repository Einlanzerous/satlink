import { describe, expect, test } from "bun:test";
import type { PracticeState } from "@satlink/shared";

import {
  columnState,
  computeKpis,
  coverageTrend,
  summariseScan,
  type CellState,
  type DailySnapshot,
} from "../../src/practices/kpi";

const cell = (repo: string, practice: string, state: PracticeState): CellState => ({
  repo,
  practice,
  state,
});

const COLUMNS = [
  { id: "pr", column: "PR", state: "defined" },
  { id: "plan", column: "Plan", state: "not_defined" },
  { id: "runner", column: "Runner", state: "defined" },
] as const;

// Four repos, each known by hand:
//   a: every applicable practice present                      -> fully covered
//   b: PR missing, runner present                             -> a gap on PR
//   c: PR missing, runner stale                               -> gaps on PR and runner
//   d: PR present, runner unreadable                          -> not knowable
const CELLS: CellState[] = [
  cell("a", "pr", "present"),
  cell("a", "plan", "not_defined"),
  cell("a", "runner", "present"),
  cell("b", "pr", "missing"),
  cell("b", "plan", "not_defined"),
  cell("b", "runner", "present"),
  cell("c", "pr", "missing"),
  cell("c", "plan", "not_defined"),
  cell("c", "runner", "stale"),
  cell("d", "pr", "present"),
  cell("d", "plan", "not_defined"),
  cell("d", "runner", "unreadable"),
];

describe("computeKpis", () => {
  test("known answer", () => {
    expect(computeKpis(CELLS, COLUMNS)).toEqual({
      fullyCovered: { count: 1, of: 4, undetermined: 1, excludedColumns: ["plan"] },
      biggestGap: { kind: "gap", practice: "pr", column: "PR", repos: 2 },
      staleCells: 1,
      unreadableCells: 1,
    });
  });

  test("biggest gap is computed: changing the data moves it", () => {
    const moved = CELLS.map((c) =>
      c.practice === "runner" && c.repo !== "a" ? { ...c, state: "missing" as const } : c,
    );
    // runner now has 3 missing (b, c, d) against PR's 2
    expect(computeKpis(moved, COLUMNS).biggestGap).toEqual({
      kind: "gap",
      practice: "runner",
      column: "Runner",
      repos: 3,
    });
  });

  test("a tie goes to the earlier column, deterministically", () => {
    const tied = [cell("a", "pr", "missing"), cell("a", "runner", "missing")];
    expect(computeKpis(tied, COLUMNS).biggestGap).toMatchObject({ practice: "pr" });
  });

  test("an undefined column is never the biggest gap, whatever it holds", () => {
    const cells = [cell("a", "plan", "missing"), cell("a", "pr", "present")];
    // a bogus `missing` in a not_defined column must not win or count
    expect(computeKpis(cells, COLUMNS).biggestGap).toEqual({ kind: "none" });
  });

  test("no missing cell anywhere is `none`, not a gap of 0", () => {
    const clean = CELLS.filter((c) => c.state !== "missing");
    expect(computeKpis(clean, COLUMNS).biggestGap).toEqual({ kind: "none" });
  });

  test("not_defined and not_implemented columns are excluded from the covered rule", () => {
    const cols = [
      { id: "pr", column: "PR", state: "defined" },
      { id: "plan", column: "Plan", state: "not_defined" },
      { id: "x", column: "X", state: "not_implemented" },
    ] as const;
    const cells = [
      cell("a", "pr", "present"),
      cell("a", "plan", "not_defined"),
      cell("a", "x", "not_implemented"),
    ];
    expect(computeKpis(cells, cols).fullyCovered).toEqual({
      count: 1,
      of: 1,
      undetermined: 0,
      excludedColumns: ["plan", "x"],
    });
  });

  test("a repo with only not_applicable cells is not fully covered by vacuity", () => {
    const cells = [cell("a", "pr", "not_applicable"), cell("a", "runner", "not_applicable")];
    expect(computeKpis(cells, COLUMNS).fullyCovered.count).toBe(0);
  });

  test("a known gap beats an unreadable cell: that repo is not undetermined", () => {
    const cells = [cell("a", "pr", "missing"), cell("a", "runner", "unreadable")];
    expect(computeKpis(cells, COLUMNS).fullyCovered).toMatchObject({ count: 0, undetermined: 0 });
  });
});

describe("columnState", () => {
  test("is read from the cells, with the registry as the fallback", () => {
    expect(columnState("plan", CELLS, true)).toBe("not_defined");
    expect(columnState("pr", CELLS, true)).toBe("defined");
    expect(columnState("x", [cell("a", "x", "not_implemented")], true)).toBe("not_implemented");
    expect(columnState("new", CELLS, false)).toBe("not_defined");
  });
});

describe("summariseScan", () => {
  test("counts present, applicable and unreadable; unreadable is not applicable", () => {
    expect(summariseScan(CELLS)).toEqual({
      reposTotal: 4,
      reposUnreadable: 1,
      presentCells: 4,
      applicableCells: 7,
      unreadableCells: 1,
    });
  });
});

// A synthetic series: day i has 100+i of 200 applicable cells present, so coverage is 50 + 0.5i %.
const day = (i: number) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
const series = (days: number[]): DailySnapshot[] =>
  days.map((i) => ({ day: day(i), presentCells: 100 + i, applicableCells: 200 }));
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe("coverageTrend", () => {
  test("a 31-day series (day 0 to day 30) gives the known trend: 50% to 65% is +15 points", () => {
    expect(coverageTrend(series(range(0, 30)))).toEqual({
      kind: "value",
      deltaPoints: 15,
      from: { day: "2026-01-01", coveragePct: 50 },
      to: { day: "2026-01-31", coveragePct: 65 },
    });
  });

  test("30 snapshots (29 days of span) say not_enough_history, with how many days exist", () => {
    expect(coverageTrend(series(range(0, 29)))).toEqual({
      kind: "not_enough_history",
      reason: "short_history",
      daysOfHistory: 29,
      daysNeeded: 30,
    });
  });

  test("no snapshot at all is not_enough_history with 0 days, never a number", () => {
    expect(coverageTrend([])).toEqual({
      kind: "not_enough_history",
      reason: "short_history",
      daysOfHistory: 0,
      daysNeeded: 30,
    });
  });

  test("one snapshot is not_enough_history", () => {
    expect(coverageTrend(series([0]))).toMatchObject({
      kind: "not_enough_history",
      reason: "short_history",
      daysOfHistory: 0,
    });
  });

  test("the baseline is the latest snapshot at least 30 days back", () => {
    // days 0..33: latest is 33, so day 3 (age 30) is the baseline: 51.5% -> 66.5%
    expect(coverageTrend(series(range(0, 33)))).toMatchObject({
      kind: "value",
      deltaPoints: 15,
      from: { day: day(3) },
    });
  });

  test("a missed night is tolerated up to 3 days, no further", () => {
    expect(coverageTrend(series([0, 33]))).toMatchObject({ kind: "value", from: { day: day(0) } });
    // day 0 is 34 days before day 34: too thin to call a 30-day trend
    expect(coverageTrend(series([0, 34]))).toMatchObject({
      kind: "not_enough_history",
      reason: "no_baseline_in_window",
      daysOfHistory: 34,
    });
  });

  test("a long history with a hole where the baseline should be says so, with days above 30", () => {
    // days 0-2 and 40-50: the latest is day 50, its baseline window is days 17-20, which are absent
    expect(coverageTrend(series([0, 1, 2, ...range(40, 50)]))).toEqual({
      kind: "not_enough_history",
      reason: "no_baseline_in_window",
      daysOfHistory: 50,
      daysNeeded: 30,
    });
  });

  test("coverage can fall: the delta is signed", () => {
    const falling: DailySnapshot[] = [
      { day: day(0), presentCells: 150, applicableCells: 200 },
      { day: day(30), presentCells: 120, applicableCells: 200 },
    ];
    expect(coverageTrend(falling)).toMatchObject({ kind: "value", deltaPoints: -15 });
  });
});
