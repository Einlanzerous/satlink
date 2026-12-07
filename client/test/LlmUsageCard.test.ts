import { mount } from "@vue/test-utils";
import { describe, expect, test } from "vitest";
import { UNAVAILABLE_REASONS, type LlmUsage } from "@satlink/shared";
import { LLM_SCENARIOS, syntheticLlmUsage, syntheticOverview, type LlmScenario } from "../dev/seed";
import { isOverview } from "../src/api/overview-shape";
import LlmUsageCard from "../src/components/LlmUsageCard.vue";
import { formatTokens, formatUtc } from "../src/lib/format";
import { cardView, REASON_VIEW, slices } from "../src/lib/llm-usage";

const NOW = new Date("2026-12-06T15:20:00Z");
const draw = (s: LlmScenario) =>
  mount(LlmUsageCard, {
    props: { reading: syntheticLlmUsage(s, NOW), generatedAt: NOW.toISOString() },
  });
const text = (s: LlmScenario) => draw(s).text().replace(/\s+/g, " ");
const usageOf = (s: LlmScenario): LlmUsage => {
  const r = syntheticLlmUsage(s, NOW);
  if (r.kind !== "value") throw new Error("not a value");
  return r.value;
};

describe("the LLM usage card: a measured day", () => {
  test("five figures with the design's labels and the model strip", () => {
    const w = draw("value");
    const t = w.text().replace(/\s+/g, " ");
    for (const s of [
      "LLM usage",
      "recorded by Switchyard",
      "UTC day · today so far",
      "hourly rollup · as of 15:00 UTC",
      "Calls today",
      "1,284",
      "since 00:00 UTC",
      "Notional spend",
      "$38.40",
      "7 days $212.75",
      "API list-price equivalent",
      "Tokens today",
      "41.2 M",
      "2.9 M out",
      "p95 turn time (approx.)",
      "time per turn, not API latency",
      "By model, last 7 days",
      "share of tokens · names as recorded",
    ]) {
      expect(t, s).toContain(s);
    }
    const legend = w.find(".legend").text();
    for (const s of ["model-alpha", "54%", "other (2)", "4%"]) expect(legend).toContain(s);
    expect(t).not.toContain("at least");
  });

  test("the error rate is the dashed Not wired chip naming SWY-535, never a number or 0%", () => {
    const w = draw("value");
    const fig = w.find('[data-fig="error-rate"]');
    expect(fig.text()).toContain("Not wired: needs SWY-535");
    expect(fig.find(".big").exists()).toBe(false);
    // the tooltip explains why a rate would read 0%; the chip itself carries no figure
    expect(fig.find("[role=meter]").exists()).toBe(false);
  });

  test("the card links nowhere", () => {
    const w = draw("value");
    expect(w.find("a").exists()).toBe(false);
    expect(w.find("[href]").exists()).toBe(false);
    expect(w.attributes("onclick")).toBeUndefined();
  });

  test("the card is in the Overview response shape and outside kpis", () => {
    const o = syntheticOverview("prod", NOW);
    expect(isOverview(o, "prod")).toBe(true);
    expect(Object.keys(o.kpis)).not.toContain("llmUsage");
    for (const s of LLM_SCENARIOS) {
      expect(
        isOverview(syntheticOverview("prod", NOW, "default", "default", "ok", s), "prod"),
      ).toBe(true);
    }
  });
});

describe("lower bound", () => {
  test("at least is on the figure's own line, the chip says what it excludes, the model is tagged", () => {
    const w = draw("lower_bound");
    const spend = w.find('[data-fig="spend"]').text().replace(/\s+/g, " ");
    expect(spend).toContain("at least $41.95");
    expect(spend).toContain("7 days at least $233.10");
    expect(spend).toContain("excludes unpriced models");
    expect(w.find(".legend").text()).toContain("unpriced");
  });

  test("the tooltip is hedged: it says Switchyard's cost sums to $0, not that no price exists", () => {
    const note = text("lower_bound");
    expect(note).toContain("recorded cost for model-delta sums to $0");
    expect(note).toContain("probably add $0");
    expect(note).not.toContain("has no list price");
  });
});

describe("stale", () => {
  test("keeps the figures, the chip reads to HH:00 from the sweep, the sentence names the run time", () => {
    const w = draw("stale");
    const t = w.text().replace(/\s+/g, " ");
    expect(w.attributes("data-state")).toBe("stale");
    expect(t).toContain("Stale");
    expect(t).toContain("UTC day · to 11:00");
    expect(t).toContain("as of 11:00 UTC · 4 h old");
    expect(t).toContain("hasn't completed a run since");
    expect(t).toContain("since 11:20 UTC");
    expect(t).toContain("702");
    expect(t).toContain("It calls a reading stale after 60 minutes.");
  });
});

describe("unavailable: one sentence per class, no raw text", () => {
  test.each([
    ["unreachable", "Switchyard isn't answering.", "Satlink tries again within about 30 minutes."],
    [
      "producer_stale",
      "Switchyard's rollup is behind.",
      "The tile returns when the sweep catches up.",
    ],
    [
      "token_not_instance_wide",
      "The Switchyard token can't see the whole estate.",
      "needs an instance-wide token",
    ],
  ] as const)("%s", (s, headline, tail) => {
    const w = draw(s);
    const t = w.text().replace(/\s+/g, " ");
    expect(w.attributes("data-state")).toBe("unavailable");
    expect(t).toContain(headline);
    expect(t).toContain(tail);
    expect(t).toContain("Last good data");
    expect(t).toContain("Unavailable");
    // no figure survives, no number from the earlier run, and no raw error text
    expect(w.find(".figures").exists()).toBe(false);
    expect(t).not.toMatch(/\d{2,}\.\d{2}|1,284|refused|ECONN|connection/i);
    expect(t).not.toContain("(previous token)");
  });

  test("a class the design draws no sentence for gets the generic chip and no cause", () => {
    const t = text("generic_unavailable");
    expect(t).toContain("Unavailable");
    expect(t).toContain("Earlier figures are hidden.");
    expect(t).not.toContain("Switchyard isn't answering");
  });

  test("every reason class has a view (a Record over the union)", () => {
    for (const r of UNAVAILABLE_REASONS) expect(REASON_VIEW[r]).toBeDefined();
  });
});

describe("not wired and zero calls", () => {
  test.each(["not_wired", "not_run"] as const)(
    "%s says it is not zero usage and shows no figure",
    (s) => {
      const w = draw(s);
      const t = w.text().replace(/\s+/g, " ");
      expect(t).toContain("Not wired");
      expect(t).toContain("has never completed a run");
      expect(t).toContain("This is not zero usage.");
      expect(w.find(".figures").exists()).toBe(false);
    },
  );

  test("a measured quiet day draws 0, $0.00 and 0 as numbers and the p95 as no calls", () => {
    const w = draw("zero_calls");
    expect(w.find('[data-fig="calls"] .big').text()).toBe("0");
    expect(w.find('[data-fig="spend"] .big').text()).toBe("$0.00");
    expect(w.find('[data-fig="tokens"] .big').text()).toContain("0");
    const p95 = w.find('[data-fig="p95"]');
    expect(p95.text()).toContain("no calls");
    expect(p95.text()).toContain("nothing to time yet today");
    expect(p95.text()).not.toMatch(/\b0\b/);
    expect(w.text()).toContain("7 days $186.10");
  });

  test("a p95 gap that is not a quiet day is unavailable, not 'no calls'", () => {
    const r = syntheticLlmUsage("zero_calls", NOW);
    if (r.kind !== "value") throw new Error();
    const w = mount(LlmUsageCard, {
      props: {
        reading: { ...r, value: { ...r.value, calls: { ...r.value.calls, value: 5 } } },
        generatedAt: NOW.toISOString(),
      },
    });
    expect(w.find('[data-fig="p95"]').text()).toContain("Unavailable");
  });
});

describe("the strip", () => {
  test("shares add up and an unpriced model is never folded away", () => {
    const parts = slices(usageOf("lower_bound").models);
    expect(parts.map((p) => p.name)).toEqual(["model-alpha", "model-beta", "model-delta", "other"]);
    expect(Math.round(parts.reduce((s, p) => s + p.percent, 0))).toBe(100);
    const fold = slices(usageOf("fold").models);
    expect(fold.find((p) => p.unpriced)?.name).toBe("model-g");
    expect(Math.round(fold.reduce((s, p) => s + p.percent, 0))).toBe(100);
  });

  test("no models, or a total of 0, is no split rather than 0 percent", () => {
    expect(slices([])).toEqual([]);
    expect(slices([{ name: "a", provider: "p", tokens: 0, unpriced: false }])).toEqual([]);
  });

  test("the fold keeps the top three named and counts the rest", () => {
    const w = draw("fold");
    const legend = w.find(".legend").text().replace(/\s+/g, " ");
    expect(legend).toContain("model-a");
    expect(legend).toContain("other (");
    expect(w.find("svg").attributes("aria-label")).toContain("Share of tokens by model");
  });
});

describe("formatting", () => {
  test("tokens pick their unit after rounding", () => {
    expect(formatTokens(812)).toBe("812");
    expect(formatTokens(41_200_000)).toBe("41.2 M");
    expect(formatTokens(999_960)).toBe("1 M");
    expect(formatTokens(3_100_000_000)).toBe("3.1 B");
  });
  test("UTC times say UTC and add a date off the UTC day", () => {
    expect(formatUtc("2026-12-06T11:00:00Z", NOW)).toBe("11:00 UTC");
    expect(formatUtc("2026-12-03T14:00:00Z", NOW)).toBe("3 Dec, 14:00 UTC");
  });
  test("cardView decides the not-run class as the not wired frame", () => {
    const v = cardView(
      {
        kind: "unavailable",
        source: "llm-usage",
        reason: "collector_not_run",
        asOf: null,
        stale: false,
      },
      NOW.toISOString(),
    );
    expect(v.state).toBe("not_wired");
  });
});
