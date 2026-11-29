import { describe, expect, test } from "bun:test";

import { buildPractices, type PracticesInput } from "../../src/practices/build";
import { PRACTICES, type Practice, type PracticeId } from "../../src/practices/registry";
import { SCAN_INTERVAL_MS, type LatestScan } from "../../src/practices/store";

// A made-up undecided practice: the not_defined branch is tested on it, not on a real practice
// whose status changes as tickets land.
const PILOT: Practice = {
  id: "pilot" as PracticeId,
  column: "Pilot",
  appliesTo: ["service", "host", "site", "library"],
  check: { defined: false, decidedBy: "SATL-0" },
  fix: null,
};
// Without the real Plan, whose status is not this test's business.
const DEFINED = PRACTICES.filter((p) => p.id !== "plan");
const WITH_PILOT = [DEFINED[0]!, PILOT, ...DEFINED.slice(1)];

const NOW = new Date("2026-06-10T12:00:00Z");
const REPOS = [
  { name: "alpha", kind: "service" as const },
  { name: "beta", kind: "host" as const },
];

function scan(
  over: Partial<LatestScan> = {},
  finishedAt = new Date(NOW.getTime() - 3_600_000),
  practices: readonly Practice[] = PRACTICES,
) {
  const cells: LatestScan["cells"] = [];
  for (const repo of REPOS) {
    for (const p of practices) {
      const state = !p.check.defined
        ? "not_defined"
        : repo.name === "alpha"
          ? "present"
          : "missing";
      cells.push({ repo: repo.name, practice: p.id, state, evidence: "e", observedAt: finishedAt });
    }
  }
  return {
    id: 1,
    startedAt: finishedAt,
    finishedAt,
    status: "ok" as const,
    reposTotal: 2,
    reposUnreadable: 0,
    cells,
    ...over,
  };
}

const input = (over: Partial<PracticesInput> = {}): PracticesInput => ({
  now: NOW,
  scan: scan(),
  snapshots: [],
  task: "ok",
  repos: REPOS,
  ...over,
});

describe("buildPractices", () => {
  test("no scan is unavailable with a fixed reason class and no matrix or KPI", () => {
    for (const [task, reason] of [
      ["unavailable", "scanner_unavailable"],
      ["error", "scanner_error"],
      ["never", "no_scan_yet"],
    ] as const) {
      const r = buildPractices(input({ scan: null, task }));
      expect(r).toEqual({ kind: "unavailable", generatedAt: NOW.toISOString(), reason });
    }
  });

  test("a task that is not registered is not_wired", () => {
    expect(buildPractices(input({ scan: null, task: "unregistered" })).kind).toBe("not_wired");
  });

  test("columns carry the registry's fix and say which are not defined", () => {
    const r = buildPractices(
      input({ scan: scan({}, undefined, WITH_PILOT), practices: WITH_PILOT }),
    );
    if (r.kind !== "ok") throw new Error("expected ok");
    expect(r.columns.map((c) => [c.id, c.state])).toEqual([
      ["pr", "defined"],
      ["pilot", "not_defined"],
      ["runner", "defined"],
      ["wiki", "defined"],
      ["portfolio", "defined"],
      ["semver", "defined"],
      ["base_image", "defined"],
    ]);
    expect(r.columns[0]!.fix?.path).toBe(".github/workflows/pr-review.yml");
    expect(r.columns[1]).toMatchObject({ fix: null, decidedBy: "SATL-0" });
    expect(r.kpis.fullyCovered.excludedColumns).toEqual(["pilot"]);
  });

  test("a stored scan from before the Dispatch cut still builds: its cells are rows, never a column", () => {
    const finishedAt = new Date(NOW.getTime() - 3_600_000);
    const earlier = scan();
    for (const repo of REPOS) {
      earlier.cells.push({
        repo: repo.name,
        practice: "dispatch",
        state: "not_defined",
        evidence: "Dispatch is undecided (SATL-33)",
        observedAt: finishedAt,
      });
    }
    const r = buildPractices(input({ scan: earlier }));
    const without = buildPractices(input());
    if (r.kind !== "ok" || without.kind !== "ok") throw new Error("expected ok");
    expect(r.columns.map((c) => c.id)).not.toContain("dispatch");
    expect(r.rows[0]!.cells.dispatch).toMatchObject({ state: "not_defined" });
    // The orphan cells change nothing a client counts.
    expect(r.columns).toEqual(without.columns);
    expect(r.kpis).toEqual(without.kpis);
  });

  test("rows follow the repo list and carry kind and cells", () => {
    const r = buildPractices(input());
    if (r.kind !== "ok") throw new Error("expected ok");
    expect(r.rows.map((x) => [x.repo, x.kind])).toEqual([
      ["alpha", "service"],
      ["beta", "host"],
    ]);
    expect(r.rows[0]!.cells.pr).toMatchObject({ state: "present" });
    expect(r.rows[1]!.cells.pr).toMatchObject({ state: "missing", evidence: "e" });
  });

  test("a row names the compose services its repo's derivation records, and no others", () => {
    const repos = [
      {
        ...REPOS[0]!,
        derivation: [
          "compose service asr runs ghcr.io/einlanzerous/estate-asr",
          "compose service alpha-web runs ghcr.io/einlanzerous/alpha/web",
        ],
      },
      { ...REPOS[1]!, derivation: ["extra: a host daemon deployed outside compose"] },
    ];
    const r = buildPractices(input({ repos }));
    if (r.kind !== "ok") throw new Error("expected ok");
    expect(r.rows.map((x) => x.composeServices)).toEqual([["asr", "alpha-web"], []]);
  });

  test("a repo that left the list keeps its row with a null kind", () => {
    const r = buildPractices(input({ repos: [REPOS[0]!] }));
    if (r.kind !== "ok") throw new Error("expected ok");
    expect(r.rows.find((x) => x.repo === "beta")?.kind).toBeNull();
  });

  test("staleness is more than 2x the scan interval, and the scan is still shown", () => {
    const edge = new Date(NOW.getTime() - 2 * SCAN_INTERVAL_MS);
    const at = buildPractices(input({ scan: scan({}, edge) }));
    const past = buildPractices(input({ scan: scan({}, new Date(edge.getTime() - 1)) }));
    if (at.kind !== "ok" || past.kind !== "ok") throw new Error("expected ok");
    expect(at.scan.stale).toBe(false);
    expect(past.scan.stale).toBe(true);
    expect(past.rows).toHaveLength(2);
  });

  test("the KPIs come from the scan; the trend says not_enough_history without history", () => {
    const r = buildPractices(input());
    if (r.kind !== "ok") throw new Error("expected ok");
    expect(r.kpis.fullyCovered).toMatchObject({ count: 1, of: 2 });
    expect(r.kpis.biggestGap.kind).toBe("gap");
    expect(r.kpis.coverageTrend).toEqual({
      kind: "not_enough_history",
      reason: "short_history",
      daysOfHistory: 0,
      daysNeeded: 30,
    });
  });

  test("a partial scan reports its status and keeps unreadable apart from missing", () => {
    const s = scan({ status: "partial", reposUnreadable: 1 });
    s.cells[3] = { ...s.cells[3]!, state: "unreadable" };
    const r = buildPractices(input({ scan: s }));
    if (r.kind !== "ok") throw new Error("expected ok");
    expect(r.scan).toMatchObject({ status: "partial", reposUnreadable: 1 });
    expect(r.kpis.unreadableCells).toBe(1);
  });

  test("a scan dated ahead of the clock is stale and says so, never fresh", () => {
    const r = buildPractices(input({ scan: scan({}, new Date(NOW.getTime() + 40 * 86_400_000)) }));
    if (r.kind !== "ok") throw new Error("expected ok");
    expect(r.scan).toMatchObject({ stale: true, datedInFuture: true });
    const past = buildPractices(input());
    if (past.kind !== "ok") throw new Error("expected ok");
    expect(past.scan.datedInFuture).toBe(false);
  });

  test("columns count their missing and unreadable cells apart, for the board", () => {
    const s = scan({}, undefined, WITH_PILOT);
    // alpha is all present and beta all missing; make one of beta's runner cells unreadable
    const i = s.cells.findIndex((c) => c.repo === "beta" && c.practice === "runner");
    s.cells[i] = { ...s.cells[i]!, state: "unreadable" };
    const r = buildPractices(input({ scan: s, practices: WITH_PILOT }));
    if (r.kind !== "ok") throw new Error("expected ok");
    const col = (id: string) => r.columns.find((c) => c.id === id)!;
    expect(col("pr")).toMatchObject({ missingCells: 1, unreadableCells: 0 });
    expect(col("runner")).toMatchObject({ missingCells: 0, unreadableCells: 1 });
    expect(col("pilot")).toMatchObject({ missingCells: 0, unreadableCells: 0 });
  });

  test("the latest run is reported beside a stored scan", () => {
    const r = buildPractices(input({ task: "error" }));
    if (r.kind !== "ok") throw new Error("expected ok");
    expect(r.scan.latestRun).toBe("error");
  });
});
