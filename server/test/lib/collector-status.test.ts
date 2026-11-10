import { describe, expect, test } from "bun:test";
import { createCollectorStatus } from "../../src/collector/status";
import type { StoredRun } from "../../src/store/runs";

const NOW = new Date("2026-06-01T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const run = (collector: string, status: StoredRun["status"], finishedAgoMs: number): StoredRun => ({
  collector,
  status,
  reason: status === "ok" ? null : "why",
  samplesWritten: status === "ok" ? 3 : 0,
  startedAt: ago(finishedAgoMs + 100),
  finishedAt: ago(finishedAgoMs),
});
const task = (name: string, intervalMs = 60_000) => ({
  name,
  kind: name.startsWith("maintenance:") ? ("maintenance" as const) : ("collector" as const),
  intervalMs,
  running: false,
  skippedTicks: 0,
  lastSkippedAt: null,
});

function source(runs: StoredRun[], names: string[], startedAt = ago(3_600_000)) {
  return createCollectorStatus({
    scheduler: { status: () => names.map((n) => task(n)) },
    latestRuns: async () => runs,
    now: () => NOW,
    startedAt,
  });
}

describe("collector status", () => {
  test("stale means no run finished within 2x the interval", async () => {
    const s = source([run("fresh", "ok", 119_000), run("old", "ok", 121_000)], ["fresh", "old"]);
    const list = await s.list();
    expect(list.map((c) => [c.name, c.stale])).toEqual([
      ["fresh", false],
      ["old", true],
    ]);
  });

  test("a registered collector that has never run is listed; stale only after 2 intervals from start", async () => {
    const young = await source([], ["new"], ago(30_000)).list();
    expect(young[0]).toMatchObject({ name: "new", lastRun: null, stale: false });
    const old = await source([], ["new"], ago(121_000)).list();
    expect(old[0]).toMatchObject({ lastRun: null, stale: true });
  });

  test("history of a collector no longer registered is not listed", async () => {
    const list = await source([run("gone", "ok", 1000)], ["here"]).list();
    expect(list.map((c) => c.name)).toEqual(["here"]);
  });

  test("the summary counts last statuses, and stale separately", async () => {
    const s = source(
      [run("a", "ok", 1000), run("b", "unavailable", 1000), run("c", "error", 500_000)],
      ["a", "b", "c", "d"],
      ago(10_000),
    );
    expect(await s.summary()).toEqual({ total: 4, ok: 1, unavailable: 1, error: 1, stale: 1 });
  });

  test("maintenance tasks are labelled as such", async () => {
    const list = await source([], ["maintenance:rollup", "probe"]).list();
    expect(list.map((c) => c.kind)).toEqual(["maintenance", "collector"]);
  });
});
