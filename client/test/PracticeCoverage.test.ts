import { mount, RouterLinkStub } from "@vue/test-utils";
import { describe, expect, test } from "vitest";
import type { OverviewPanels as Panels, PracticeCoverageRow } from "@satlink/shared";
import { isOverview } from "../src/api/overview-shape";
import OverviewKpisView from "../src/components/OverviewKpis.vue";
import OverviewPanelsView from "../src/components/OverviewPanels.vue";
import { coverageView } from "../src/lib/coverage";
import { syntheticOverview, syntheticPractices, type PracticesScenario } from "../dev/seed";

const NOW = new Date("2026-11-10T12:00:00Z");

const overview = (scenario: PracticesScenario) =>
  syntheticOverview("prod", NOW, "default", "default", scenario);
const panel = (panels: Panels) =>
  mount(OverviewPanelsView, {
    props: { panels },
    global: { stubs: { RouterLink: RouterLinkStub } },
  });

describe("the KPI row", () => {
  test("is the design's four tiles: no Practices and no Evals", () => {
    const w = mount(OverviewKpisView, { props: { kpis: overview("ok").kpis } });
    const labels = w.findAll(".tile").map((t) => t.attributes("aria-label"));
    expect(labels).toEqual([
      "Services healthy",
      "Active users",
      "Open alerts",
      "Dev ahead of prod",
    ]);
  });
});

describe("the Practice coverage panel", () => {
  test("each column's n/of is the board's figure for the same scan", () => {
    const board = syntheticPractices("ok", NOW);
    if (board.kind !== "ok") throw new Error("expected ok");
    const w = panel(overview("ok").panels);
    const rows = w.findAll(".row");
    expect(rows).toHaveLength(board.columns.length);
    for (const col of board.columns) {
      const row = w.get(`.row[data-column='${col.id}']`);
      expect(row.get(".label").text()).toBe(col.column);
      expect(row.get(".n").text()).toBe(`${col.presentCells}/${col.applicableCells}`);
    }
  });

  test("links to the Practices matrix and the Evals page", () => {
    const links = panel(overview("ok").panels).findAllComponents(RouterLinkStub);
    expect(links.map((l) => [l.text(), (l.props("to") as { name: string }).name])).toEqual([
      ["Matrix →", "practices"],
      ["All harnesses →", "evals"],
    ]);
  });

  test("bar colour follows the design: green when complete, blue above 70%, else warn", () => {
    const tone = (present: number, of: number) =>
      coverageView({ id: "x", column: "X", kind: "value", present, of, unreadable: 0 }).bar!.tone;
    expect(tone(14, 14)).toBe("ok");
    expect(tone(12, 14)).toBe("info");
    expect(tone(10, 14)).toBe("info");
    expect(tone(9, 14)).toBe("warn");
    expect(tone(0, 3)).toBe("warn");
  });

  test("a column with no figure draws words and no bar, never 0/0", () => {
    const w = panel(overview("undecided").panels);
    const row = w.get(".row[data-column='base_image']");
    expect(row.attributes("data-kind")).toBe("not_measured");
    expect(row.find(".track").exists()).toBe(false);
    expect(row.text()).toContain("not defined");
    expect(row.text()).toContain("decided by SATL-33");
    expect(row.text()).not.toMatch(/\d+\/\d+/);
  });

  test("every not_measured reason has its words and none is a number", () => {
    for (const why of ["not_defined", "not_implemented", "unreadable", "not_applicable"] as const) {
      const row: PracticeCoverageRow = {
        id: "x",
        column: "X",
        kind: "not_measured",
        why,
        decidedBy: null,
      };
      const v = coverageView(row);
      expect(v.bar).toBeNull();
      expect(v.text).not.toMatch(/\d/);
    }
  });

  test("a stale scan keeps its figures with an as-of mark", () => {
    const w = panel(overview("stale").panels);
    expect(w.findAll(".n").length).toBeGreaterThan(0);
    expect(w.text()).toContain("stale, as of");
  });

  test("unavailable and not wired draw no row at all", () => {
    for (const [scenario, word] of [
      ["unavailable", "Unavailable"],
      ["not_wired", "Not wired"],
    ] as const) {
      const w = panel(overview(scenario).panels);
      expect(w.findAll(".row")).toHaveLength(0);
      expect(w.text()).toContain(word);
      expect(w.text()).not.toMatch(/\d+\/\d+/);
    }
  });

  test("the Evals panel reads not wired with its ticket", () => {
    const w = panel(overview("ok").panels);
    expect(w.get("section[aria-label='Evals, latest run']").text()).toContain("Wired by SATL-37");
  });

  test("the seeds pass the structural check, and a lying row does not", () => {
    for (const s of ["ok", "undecided", "stale", "unavailable", "not_wired"] as const) {
      expect(isOverview(overview(s), "prod")).toBe(true);
    }
    const bad = overview("ok");
    if (bad.panels.practiceCoverage.kind !== "value") throw new Error("expected value");
    (bad.panels.practiceCoverage.value.columns[0] as { of: number }).of = 0;
    expect(isOverview(bad, "prod")).toBe(false);
  });
});
