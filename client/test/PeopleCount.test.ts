import { mount } from "@vue/test-utils";
import { describe, expect, test } from "vitest";
import { PEOPLE_MEASURES } from "@satlink/shared";
import { syntheticActiveUsers, syntheticOverview } from "../dev/seed";
import { syntheticService } from "../dev/seed-service";
import { isOverview } from "../src/api/overview-shape";
import { isService } from "../src/api/service-shape";
import OverviewKpis from "../src/components/OverviewKpis.vue";
import PeopleCount from "../src/components/PeopleCount.vue";
import PeopleCard from "../src/components/service/PeopleCard.vue";
import { MEASURE_LABEL } from "../src/lib/people";

const NOW = new Date("2026-11-10T12:00:00Z");
const tile = (scenario: Parameters<typeof syntheticActiveUsers>[0]) => {
  const kpis = syntheticOverview("prod", NOW, "default", scenario).kpis;
  const w = mount(OverviewKpis, { props: { kpis } });
  return w.find('[aria-label="Active users"]');
};

describe("the Active users tile", () => {
  test("each number is labelled with what it means, and nothing is summed", () => {
    const t = tile("default");
    const argosy = t.find('[data-measure="watching_now"]');
    const lyceum = t.find('[data-measure="active_last_15m"]');
    expect(argosy.find(".big").text()).toBe("3");
    expect(argosy.text()).toContain("watching now");
    expect(lyceum.find(".big").text()).toBe("2");
    expect(lyceum.text()).toContain("active in the last 15 minutes");
    expect(t.findAll(".big")).toHaveLength(2);
  });

  test("every measure has a label", () => {
    for (const m of PEOPLE_MEASURES) expect(MEASURE_LABEL[m].length).toBeGreaterThan(0);
  });

  test("a measured zero is drawn as 0, with its label", () => {
    const t = tile("zero");
    expect(t.findAll(".big").map((n) => n.text())).toEqual(["0", "0"]);
    expect(t.text()).not.toContain("Unavailable");
  });

  test("unavailable draws no number at all, and keeps the label of what it would measure", () => {
    const t = tile("unavailable");
    expect(t.findAll(".big")).toHaveLength(0);
    expect(t.text()).toContain("Unavailable");
    expect(t.text()).toContain("watching now");
    expect(t.text()).not.toMatch(/\b0\b/);
  });

  test("not_wired draws no number and names the ticket", () => {
    const t = tile("not_wired");
    expect(t.findAll(".big")).toHaveLength(0);
    expect(t.text()).toContain("Not wired");
    expect(t.text()).toContain("SATL-32");
  });

  test("the tile holds no names or emails", () => {
    for (const s of ["default", "zero", "unavailable", "not_wired"] as const) {
      expect(JSON.stringify(syntheticActiveUsers(s, NOW))).not.toMatch(/@|name|email/i);
    }
  });

  test("the seeds pass the board's structural check", () => {
    for (const s of ["default", "zero", "unavailable", "not_wired"] as const) {
      expect(isOverview(syntheticOverview("prod", NOW, "default", s), "prod")).toBe(true);
      expect(isService(syntheticService("argosy", "prod", NOW, s), "argosy", "prod")).toBe(true);
    }
    const bad = syntheticOverview("prod", NOW);
    (bad.kpis.activeUsers.argosy as { value: { count: unknown } }).value.count = "3";
    expect(isOverview(bad, "prod")).toBe(false);
  });
});

describe("the Service People card", () => {
  const card = (service: string, scenario: Parameters<typeof syntheticActiveUsers>[0]) =>
    mount(PeopleCard, {
      props: { service, people: syntheticService(service, "prod", NOW, scenario)!.people },
    });

  test("argosy shows watching now, lyceum shows active in the last 15 minutes", () => {
    expect(card("argosy", "default").text()).toContain("watching now");
    expect(card("argosy", "default").find(".big").text()).toBe("3");
    expect(card("lyceum", "default").text()).toContain("active in the last 15 minutes");
    expect(card("lyceum", "default").find(".big").text()).toBe("2");
  });

  test("zero is a number, unavailable is not", () => {
    expect(card("argosy", "zero").find(".big").text()).toBe("0");
    const down = card("lyceum", "unavailable");
    expect(down.find(".big").exists()).toBe(false);
    expect(down.text()).toContain("Unavailable");
  });

  test("a service with no people source says so and draws no number", () => {
    const w = card("svc-alpha", "default");
    expect(w.find(".big").exists()).toBe(false);
    expect(w.text()).toContain("The source has nothing for this service.");
  });
});

describe("PeopleCount", () => {
  test("a value is the count only", () => {
    const w = mount(PeopleCount, {
      props: {
        measure: "watching_now",
        reading: {
          kind: "value",
          source: "x",
          asOf: NOW.toISOString(),
          stale: false,
          value: { measure: "watching_now", count: 7 },
        },
      },
    });
    expect(w.find(".big").text()).toBe("7");
  });
});

describe("PeopleCount layout", () => {
  test("a value keeps the caption beside the number; an absence puts it first", () => {
    const value = mount(PeopleCount, {
      props: {
        measure: "watching_now",
        reading: {
          kind: "value",
          source: "x",
          asOf: NOW.toISOString(),
          stale: false,
          value: { measure: "watching_now", count: 7 },
        },
      },
    });
    expect(value.classes()).not.toContain("absent");
    const down = mount(PeopleCount, {
      props: {
        measure: "watching_now",
        reading: {
          kind: "unavailable",
          source: "x",
          reason: "collector_unavailable",
          asOf: null,
          stale: false,
        },
      },
    });
    expect(down.classes()).toContain("absent");
    expect(down.find(".caption").text()).toContain("watching now");
  });
});
