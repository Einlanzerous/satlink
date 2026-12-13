import { mount } from "@vue/test-utils";
import { describe, expect, test } from "vitest";
import { EVALS_SCENARIOS, syntheticEvalsReading, syntheticOverview } from "../dev/seed";
import { isOverview } from "../src/api/overview-shape";
import EvalsPanel from "../src/components/EvalsPanel.vue";
import { shareLine } from "../src/lib/evals";

const NOW = new Date("2026-12-06T16:30:00.000Z");
const panel = (scenario: (typeof EVALS_SCENARIOS)[number]) =>
  mount(EvalsPanel, { props: { reading: syntheticEvalsReading(scenario, NOW) } });

describe("Evals panel", () => {
  test("the PR reviewer's figures, each percentage beside its count", () => {
    const text = panel("value").text();
    expect(text).toContain("Pull requests reviewed21");
    expect(text).toContain("48% (10 of 21)");
    expect(text).toContain("5% (1 of 21)");
    expect(text).toContain("attributed rows only384 k");
    expect(text).toContain("41 reviewer calls (236 k tokens) carried no PR");
  });

  test("too few PRs and no PRs state counts in words, never a percentage", () => {
    expect(panel("few").text()).toContain("1 of 3, too few for a percentage");
    expect(panel("few").text()).not.toContain("%");
    const empty = panel("empty").text();
    expect(empty).toContain("no PRs in window");
    expect(empty).not.toContain("%");
    expect(empty).toContain("attributed rows onlyno PRs");
  });

  test("an unreadable or unwired source draws no figure", () => {
    for (const scenario of ["unavailable", "not_wired"] as const) {
      const w = panel(scenario);
      expect(w.find("dl").exists()).toBe(false);
      expect(w.text()).not.toMatch(/\d+%| of \d/);
    }
    expect(panel("not_wired").text()).toContain("SWY-602");
  });

  test("stale figures say as of when", () => {
    expect(panel("stale").text()).toContain("stale, as of");
  });

  test("a share with a percentage keeps its count", () => {
    expect(shareLine({ n: 6, of: 14, share: 6 / 14, reason: null })).toBe("43% (6 of 14)");
  });

  test("every seeded state passes the boundary check, and a share without a count does not", () => {
    for (const s of EVALS_SCENARIOS) {
      const body = syntheticOverview("prod", NOW, "default", "default", "ok", "value", s);
      expect(isOverview(body, "prod")).toBe(true);
    }
    const body = syntheticOverview("prod", NOW);
    const evals = body.panels.evals as unknown as {
      value: { windows: Record<string, { exhausted: Record<string, unknown> }> };
    };
    delete evals.value.windows["7d"]!.exhausted.of;
    expect(isOverview(body, "prod")).toBe(false);
  });
});
