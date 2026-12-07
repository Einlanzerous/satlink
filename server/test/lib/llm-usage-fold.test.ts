import { describe, expect, test } from "bun:test";
import {
  foldModels,
  isUnpriced,
  type ModelRow,
} from "../../src/collector/collectors/llm-usage/fold";
import { llmUsageReasonClass, LLM_REASON } from "../../src/collector/collectors/llm-usage/reasons";

const row = (model: string, tokens: number, costUsd: number, provider = "prov"): ModelRow => ({
  model,
  provider,
  tokens,
  costUsd,
});

describe("model fold", () => {
  const twelve = Array.from({ length: 12 }, (_, i) => row(`model-${i}`, (12 - i) * 100, 1));

  test("12 models: at most 8 subjects, the rest in one other with a folded count", () => {
    const f = foldModels(twelve);
    expect(f.models).toHaveLength(8);
    const other = f.models.at(-1)!;
    expect(other.name).toBe("other");
    expect(other.folded).toBe(12 - 7);
    expect(f.models.slice(0, 7).map((m) => m.name)).toEqual(
      Array.from({ length: 7 }, (_, i) => `model-${i}`),
    );
  });

  test("shares sum to the whole 7 day token total", () => {
    const f = foldModels(twelve);
    const sum = f.models.reduce((s, m) => s + m.tokens, 0);
    expect(sum).toBe(f.totalTokens);
    expect(sum).toBe(twelve.reduce((s, r) => s + r.tokens, 0));
  });

  test("8 or fewer models are not folded", () => {
    expect(foldModels(twelve.slice(0, 8)).models.some((m) => m.name === "other")).toBe(false);
  });

  test("an unpriced model survives the fold while the cap allows", () => {
    const rows = twelve.map((r) => (r.model === "model-11" ? { ...r, costUsd: 0 } : r));
    const f = foldModels(rows);
    const kept = f.models.find((m) => m.name === "model-11");
    expect(kept?.unpriced).toBe(true);
    expect(f.models).toHaveLength(8);
    expect(f.models.at(-1)!.containsUnpriced).toBeUndefined();
  });

  test("unpriced models beyond the slots fold and label the fold", () => {
    const rows = Array.from({ length: 10 }, (_, i) => row(`m${i}`, 100 - i, 0));
    const f = foldModels(rows);
    expect(f.models).toHaveLength(8);
    expect(f.models.at(-1)).toMatchObject({ name: "other", folded: 3, containsUnpriced: true });
    expect(f.unpricedCount).toBe(10);
  });

  test("a total of 0 yields no split, never 0 percent", () => {
    const f = foldModels([row("a", 0, 0), row("b", 0, 0)]);
    expect(f.models).toEqual([]);
    expect(f.totalTokens).toBe(0);
    expect(f.unpricedCount).toBe(0);
  });

  test("a name that is not plainly a model id is folded, never stored", () => {
    const f = foldModels([row("model-a", 10, 1), row("SATL-12", 5, 1), row("has space", 5, 1)]);
    expect(f.models.map((m) => m.name)).toEqual(["model-a", "other"]);
    expect(f.models[1]).toMatchObject({ folded: 2, tokens: 10 });
  });

  test("one name across providers is one subject", () => {
    const f = foldModels([row("m", 10, 1, "p1"), row("m", 5, 0, "p2")]);
    expect(f.models).toEqual([{ name: "m", provider: "multiple", tokens: 15, unpriced: true }]);
  });
});

describe("the unpriced rule (docs/collectors/llm-usage.md)", () => {
  test("tokens above 0 and cost exactly 0 is flagged; cost above 0 is not; 0 tokens is not", () => {
    expect(isUnpriced(1000, 0)).toBe(true);
    expect(isUnpriced(1000, 0.0001)).toBe(false);
    expect(isUnpriced(0, 0)).toBe(false);
  });
  test("known false positive: a model genuinely priced at $0 is flagged", () => {
    expect(foldModels([row("local-model", 500, 0)]).models[0]!.unpriced).toBe(true);
  });
  test("known false negative: a model priced for only part of the window is not flagged", () => {
    // Earlier days summed NULL as 0; the window's cost is above 0, so the rule cannot see them.
    expect(foldModels([row("half-priced", 500, 0.4)]).models[0]!.unpriced).toBe(false);
  });
});

describe("reason classes", () => {
  test("the closed table and the client's phrases map to their classes", () => {
    expect(llmUsageReasonClass(LLM_REASON.producerStale)).toBe("producer_stale");
    expect(llmUsageReasonClass(LLM_REASON.producerNeverSwept)).toBe("producer_stale");
    expect(llmUsageReasonClass(LLM_REASON.notInstanceWide)).toBe("token_not_instance_wide");
    expect(llmUsageReasonClass("Switchyard answered HTTP 502")).toBe("switchyard_unreachable");
    expect(llmUsageReasonClass("Switchyard did not answer within 10000ms")).toBe(
      "switchyard_unreachable",
    );
    expect(llmUsageReasonClass("Switchyard request failed")).toBe("switchyard_unreachable");
    expect(llmUsageReasonClass(LLM_REASON.healthzUnreadable)).toBe("switchyard_unreachable");
  });
  test("configuration, refusal, redirect, an unknown phrase and null stay generic", () => {
    for (const r of [
      "SWITCHYARD_URL is not set",
      "Switchyard refused the token (HTTP 401)",
      "Switchyard redirected; the endpoint answers with a login redirect or has moved",
      LLM_REASON.readsDisagree,
      "something nobody wrote",
      null,
    ]) {
      expect(llmUsageReasonClass(r)).toBe("collector_unavailable");
    }
  });
});
