import { mount } from "@vue/test-utils";
import { describe, expect, test } from "vitest";
import type { OverviewKpis } from "@satlink/shared";
import { isOverview } from "../src/api/overview-shape";
import OverviewKpisView from "../src/components/OverviewKpis.vue";
import { syntheticOverview, syntheticPractices, type PracticesScenario } from "../dev/seed";

const NOW = new Date("2026-11-10T12:00:00Z");

const tile = (scenario: PracticesScenario) => {
  const kpis: OverviewKpis = syntheticOverview("prod", NOW, "default", "default", scenario).kpis;
  const w = mount(OverviewKpisView, { props: { kpis } });
  const el = w.findAll(".tile").find((t) => t.text().includes("Practices"))!;
  return { kpis, el };
};

describe("the Overview's Practices tile", () => {
  test("shows the board's own coverage count for the same scan", () => {
    const board = syntheticPractices("ok", NOW);
    if (board.kind !== "ok") throw new Error("expected ok");
    const { el } = tile("ok");
    expect(el.get(".big").text()).toBe(String(board.kpis.fullyCovered.count));
    expect(el.text()).toContain(`of ${board.kpis.fullyCovered.of} repos fully covered`);
    expect(el.text()).toContain("+6.3 pts / 30 d");
  });

  test("a trend that is not there yet is said, never drawn as a number", () => {
    const { el } = tile("short_history");
    expect(el.text()).toContain("no trend yet");
    expect(el.text()).not.toContain("pts / 30 d");
  });

  test("a stale scan is a value with its as-of mark", () => {
    const { kpis, el } = tile("stale");
    expect(kpis.practices).toMatchObject({ kind: "value", stale: true });
    expect(el.text()).toContain("stale, as of");
    expect(el.find(".big").exists()).toBe(true);
  });

  test("unavailable and not wired draw no number at all", () => {
    for (const scenario of ["unavailable", "not_wired"] as const) {
      const { el } = tile(scenario);
      expect(el.find(".big").exists()).toBe(false);
      expect(el.text()).not.toMatch(/\d+ of \d+/);
    }
    expect(tile("unavailable").el.text()).toContain("Unavailable");
    expect(tile("not_wired").el.text()).toContain("Not wired");
  });

  test("the seeds pass the structural check, and a lying trend does not", () => {
    for (const s of [
      "ok",
      "short_history",
      "no_baseline",
      "stale",
      "unavailable",
      "not_wired",
    ] as const) {
      expect(isOverview(syntheticOverview("prod", NOW, "default", "default", s), "prod")).toBe(
        true,
      );
    }
    const bad = syntheticOverview("prod", NOW);
    if (bad.kpis.practices.kind !== "value") throw new Error("expected value");
    (bad.kpis.practices.value.coverageTrend as { kind: string }).kind = "bogus";
    expect(isOverview(bad, "prod")).toBe(false);
  });
});
