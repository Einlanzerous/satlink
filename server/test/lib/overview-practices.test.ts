import { describe, expect, test } from "bun:test";
import type { PracticeState, PracticesResponse } from "@satlink/shared";
import { buildPractices, type TaskRun } from "../../src/practices/build";
import type { Practice } from "../../src/practices/registry";
import { SCAN_INTERVAL_MS, type LatestScan } from "../../src/practices/store";
import { practicesReading } from "../../src/overview/practices";

const NOW = new Date("2026-06-01T12:00:00Z");
const REPOS = [
  { name: "alpha", kind: "service" as const },
  { name: "beta", kind: "service" as const },
];

// Two defined columns and one nobody has decided, so every row kind is held.
const check = (defined: boolean) =>
  (defined
    ? { id: "x", defined: true }
    : { id: "x", defined: false, decidedBy: "SATL-0" }) as unknown as Practice["check"];
const PRACTICES: Practice[] = [
  { id: "pr", column: "PR", fix: { path: "a", wording: "w" }, check: check(true) },
  { id: "runner", column: "Runner", fix: { path: "b", wording: "w" }, check: check(true) },
  { id: "pilot", column: "Pilot", fix: null, check: check(false) },
] as unknown as Practice[];

const scan = (
  state: (repo: string, practice: string) => PracticeState,
  ageMs = 3_600_000,
): LatestScan => {
  const finishedAt = new Date(NOW.getTime() - ageMs);
  return {
    id: 1,
    status: "ok",
    startedAt: finishedAt,
    finishedAt,
    reposTotal: 2,
    reposUnreadable: 0,
    cells: REPOS.flatMap((r) =>
      PRACTICES.map((p) => ({
        repo: r.name,
        practice: p.id,
        state: (p.id as string) === "pilot" ? ("not_defined" as const) : state(r.name, p.id),
        evidence: "e",
        observedAt: finishedAt,
      })),
    ),
  } as unknown as LatestScan;
};

const board = (s: LatestScan | null, task: TaskRun = "ok"): PracticesResponse =>
  buildPractices({ now: NOW, scan: s, snapshots: [], task, repos: REPOS, practices: PRACTICES });

describe("practicesReading", () => {
  test("each column's n/of is the board's own figure for the same scan", () => {
    const res = board(scan((repo, p) => (repo === "beta" && p === "pr" ? "missing" : "present")));
    const reading = practicesReading(res);
    if (res.kind !== "ok" || reading.kind !== "value") throw new Error("expected ok and value");
    expect(reading.value.columns.map((c) => c.id)).toEqual(res.columns.map((c) => c.id));
    for (const col of res.columns) {
      const row = reading.value.columns.find((r) => r.id === col.id)!;
      if (col.state === "defined") {
        expect(row).toMatchObject({
          kind: "value",
          present: col.presentCells,
          of: col.applicableCells,
        });
      }
    }
    expect(reading.value.columns[0]).toMatchObject({ kind: "value", present: 1, of: 2 });
    expect(reading.value.columns[1]).toMatchObject({ kind: "value", present: 2, of: 2 });
    expect(reading).toMatchObject({ source: "practices", asOf: res.scan.scannedAt, stale: false });
  });

  test("a stale cell is applicable but not present", () => {
    const res = board(scan((repo, p) => (repo === "beta" && p === "pr" ? "stale" : "present")));
    expect(practicesReading(res)).toMatchObject({
      value: { columns: [{ present: 1, of: 2 }, { present: 2, of: 2 }, {}] },
    });
  });

  test("an undecided column is not_measured with its ticket, never 0 of 0", () => {
    const reading = practicesReading(board(scan(() => "present")));
    if (reading.kind !== "value") throw new Error("expected value");
    expect(reading.value.columns[2]).toEqual({
      id: "pilot",
      column: "Pilot",
      kind: "not_measured",
      why: "not_defined",
      decidedBy: "SATL-0",
    });
  });

  test("a defined column with no applicable cell says why instead of 0 of 0", () => {
    const reading = practicesReading(
      board(
        scan((_, p) => (p === "pr" ? "unreadable" : p === "runner" ? "not_applicable" : "present")),
      ),
    );
    // runner is not applicable anywhere, pr is unreadable everywhere: nothing is applicable at all.
    expect(reading).toMatchObject({ kind: "unavailable", reason: "no_samples" });
    const some = practicesReading(board(scan((_, p) => (p === "pr" ? "unreadable" : "present"))));
    if (some.kind !== "value") throw new Error("expected value");
    expect(some.value.columns[0]).toMatchObject({
      kind: "not_measured",
      why: "unreadable",
      decidedBy: null,
    });
    const na = practicesReading(board(scan((_, p) => (p === "pr" ? "not_applicable" : "present"))));
    if (na.kind !== "value") throw new Error("expected value");
    expect(na.value.columns[0]).toMatchObject({ kind: "not_measured", why: "not_applicable" });
  });

  test("a real 0 of N is a value when cells were applicable", () => {
    const reading = practicesReading(board(scan(() => "missing")));
    expect(reading).toMatchObject({
      kind: "value",
      value: { columns: [{ kind: "value", present: 0, of: 2 }, { present: 0, of: 2 }, {}] },
    });
  });

  test("unreadable cells in a measured column are carried apart, not counted", () => {
    const reading = practicesReading(
      board(scan((repo, p) => (repo === "beta" && p === "pr" ? "unreadable" : "present"))),
    );
    if (reading.kind !== "value") throw new Error("expected value");
    expect(reading.value.columns[0]).toMatchObject({ present: 1, of: 1, unreadable: 1 });
  });

  test("no scan is unavailable with the class of why, never a number", () => {
    for (const [task, reason] of [
      ["never", "collector_not_run"],
      ["unavailable", "collector_unavailable"],
      ["error", "collector_error"],
    ] as const) {
      const reading = practicesReading(board(null, task));
      expect(reading).toMatchObject({ kind: "unavailable", source: "practices", reason });
      expect(reading).not.toHaveProperty("value");
    }
  });

  test("a failed latest run hides the earlier scan but says when it was good", () => {
    const s = scan(() => "present");
    for (const [task, reason] of [
      ["error", "collector_error"],
      ["unavailable", "collector_unavailable"],
    ] as const) {
      const reading = practicesReading(board(s, task));
      expect(reading).toMatchObject({
        kind: "unavailable",
        reason,
        lastGoodAt: s.finishedAt.toISOString(),
      });
      expect(reading).not.toHaveProperty("value");
    }
  });

  test("an unregistered task is not_wired, and nothing else is", () => {
    expect(practicesReading(board(null, "unregistered"))).toMatchObject({
      kind: "not_wired",
      ticket: "SATL-35",
    });
    expect(practicesReading(board(scan(() => "present"))).kind).toBe("value");
  });

  test("a stale scan is still a value, with its asOf and the stale flag", () => {
    const s = scan(() => "present", 2 * SCAN_INTERVAL_MS + 1);
    expect(practicesReading(board(s))).toMatchObject({
      kind: "value",
      stale: true,
      asOf: s.finishedAt.toISOString(),
    });
  });

  test("a failed read of the store is unavailable", () => {
    expect(practicesReading(null)).toMatchObject({
      kind: "unavailable",
      reason: "collector_error",
    });
  });
});
