import { describe, expect, test } from "bun:test";
import type { PracticeState, PracticesResponse } from "@satlink/shared";
import { buildPractices, type TaskRun } from "../../src/practices/build";
import { SCAN_INTERVAL_MS, type LatestScan } from "../../src/practices/store";
import { practicesReading } from "../../src/overview/practices";

const NOW = new Date("2026-06-01T12:00:00Z");
const REPOS = [
  { name: "alpha", kind: "service" as const },
  { name: "beta", kind: "service" as const },
];

const scan = (state: (repo: string, practice: string) => PracticeState, ageMs = 3_600_000) => {
  const finishedAt = new Date(NOW.getTime() - ageMs);
  return {
    id: 1,
    status: "ok",
    startedAt: finishedAt,
    finishedAt,
    reposTotal: 2,
    reposUnreadable: 0,
    cells: REPOS.flatMap((r) =>
      ["pr", "runner"].map((practice) => ({
        repo: r.name,
        practice,
        state: state(r.name, practice),
        evidence: "e",
        observedAt: finishedAt,
      })),
    ),
  } as unknown as LatestScan;
};

const board = (s: LatestScan | null, task: TaskRun = "ok"): PracticesResponse =>
  buildPractices({ now: NOW, scan: s, snapshots: [], task, repos: REPOS });

describe("practicesReading", () => {
  test("a scan is a value that carries the board's own figures, not a recomputation", () => {
    const res = board(scan((repo, p) => (repo === "beta" && p === "pr" ? "missing" : "present")));
    const reading = practicesReading(res);
    if (res.kind !== "ok" || reading.kind !== "value") throw new Error("expected ok and value");
    expect(res.kpis.fullyCovered.count).toBe(1);
    expect(reading.value.fullyCovered).toBe(res.kpis.fullyCovered);
    expect(reading.value.coverageTrend).toBe(res.kpis.coverageTrend);
    expect(reading).toMatchObject({ source: "practices", asOf: res.scan.scannedAt, stale: false });
  });

  test("a real 0 covered is a value when cells were applicable", () => {
    const res = board(scan(() => "missing"));
    expect(practicesReading(res)).toMatchObject({
      kind: "value",
      value: { fullyCovered: { count: 0, of: 2 } },
    });
  });

  test("0 covered with no applicable cell is not a measurement", () => {
    for (const state of ["unreadable", "not_applicable"] as const) {
      const reading = practicesReading(board(scan(() => state)));
      expect(reading).toMatchObject({ kind: "unavailable", reason: "no_samples" });
      expect(reading).not.toHaveProperty("value");
    }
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
