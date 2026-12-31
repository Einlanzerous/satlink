import { describe, expect, spyOn, test } from "bun:test";
import {
  FEATURE_STATE_CODES,
  PROBE_METRIC,
  PROBE_STATE_CODES,
  featureMetric,
} from "@satlink/shared";

import featuresJson from "../../src/alerts/features.json";
import {
  readFeature,
  type FeatureEntry,
} from "../../src/collector/collectors/probe-docker/feature";
import {
  classifyResponse,
  createProbeCollector,
} from "../../src/collector/collectors/probe-docker/probe";
import targetsJson from "../../src/collector/collectors/probe-docker/targets.json";

const JSON_CT = "application/json";
const ENTRY: FeatureEntry = {
  service: "switchyard",
  feature: "drydock",
  settingPrefix: "DRYDOCK_",
};
const SWY = "http://switchyard:4002/healthz";
const body = (extra: Record<string, unknown>, status = "ok") =>
  JSON.stringify({ status, version: "5.1.1", sha: "abc", ...extra });
const drydock = (d: unknown) => body({ subsystems: { drydock: d } });
const ctx = () => ({ signal: new AbortController().signal });

async function collect(
  text: string,
  httpStatus = 200,
  targets = JSON.stringify([{ name: "switchyard", url: SWY }]),
) {
  const c = createProbeCollector(
    { PROBE_TARGETS: targets },
    {
      fetch: async () =>
        new Response(text, { status: httpStatus, headers: { "content-type": JSON_CT } }),
    },
  );
  const r = await c.collect(ctx());
  if (!("samples" in r)) throw new Error("expected samples");
  return r.samples;
}
const featureSamples = <T extends { metric: string }>(s: T[]) =>
  s.filter((x) => x.metric === featureMetric("drydock"));

describe("probe_feature_drydock", () => {
  test("warn: true yields a healthy verdict and one warn sample carrying the filtered problems", async () => {
    const problems = [
      { setting: "DRYDOCK_BASE_URL", problem: "unreachable" },
      { setting: "DRYDOCK_READ_TOKEN", problem: "token_refused" },
    ];
    const withField = await collect(drydock({ state: "on", warn: true, problems }));
    const without = await collect(body({}));
    const f = featureSamples(withField);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      subject: "switchyard",
      value: FEATURE_STATE_CODES.warn,
      labels: { feature: "drydock", problems, more: 0 },
    });
    expect(f[0]!.value).toBe(2);
    // Everything but the feature sample is what the same body without `subsystems` gives.
    const rest = (s: typeof withField) =>
      s
        .filter((x) => x.metric !== featureMetric("drydock"))
        .map(({ ts: _ts, value, ...x }) => ({
          ...x,
          value: x.metric === PROBE_METRIC.latencyMs ? 0 : value,
        }));
    expect(rest(withField)).toEqual(rest(without));
    expect(withField.find((x) => x.metric === PROBE_METRIC.state)!.value).toBe(
      PROBE_STATE_CODES.healthy,
    );
  });

  test("warn: false yields an ok sample", async () => {
    const f = featureSamples(await collect(drydock({ state: "on", warn: false, problems: [] })));
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ value: FEATURE_STATE_CODES.ok, labels: { feature: "drydock" } });
    expect(f[0]!.value).toBe(1);
  });

  test("a body that does not say writes no feature sample and changes no verdict", async () => {
    const cases: [string, string, number][] = [
      ["no subsystems", body({}), 200],
      ["no drydock", body({ subsystems: { plans: { warn: true } } }), 200],
      ["subsystems an array", body({ subsystems: [] }), 200],
      ["drydock a string", drydock("warn"), 200],
      ["drydock null", drydock(null), 200],
      ["drydock an array", drydock([]), 200],
      ["warn a string", drydock({ warn: "true" }), 200],
      ["warn 1", drydock({ warn: 1 }), 200],
      ["warn 0", drydock({ warn: 0 }), 200],
      ["warn null", drydock({ warn: null }), 200],
      ["warn missing", drydock({ problems: [] }), 200],
      ["unhealthy target", body({ subsystems: { drydock: { warn: true } } }, "degraded"), 503],
      ["status not ok on 200", body({ subsystems: { drydock: { warn: true } } }, "degraded"), 200],
      ["non-contract body", JSON.stringify({ subsystems: { drydock: { warn: true } } }), 200],
      ["not json", "<html>", 200],
    ];
    for (const [name, text, status] of cases) {
      const s = await collect(text, status);
      expect(featureSamples(s), name).toEqual([]);
      expect(
        s.some((x) => x.metric.startsWith("probe_feature_") && x.value === 0),
        name,
      ).toBe(false);
    }
    const v = classifyResponse(200, JSON_CT, drydock({ warn: "true" }), ENTRY);
    expect(v).toEqual({ state: "healthy", version: "5.1.1", sha: "abc" });
  });

  test("an unreachable target writes no feature sample", async () => {
    const c = createProbeCollector(
      { PROBE_TARGETS: JSON.stringify([{ name: "switchyard", url: SWY }]) },
      { fetch: () => Promise.reject(new Error("ECONNREFUSED")) },
    );
    const r = await c.collect(ctx());
    if (!("samples" in r)) throw new Error("expected samples");
    expect(featureSamples(r.samples)).toEqual([]);
  });

  test("hostile problems are dropped or capped, and a canary reaches no label or log", async () => {
    const canary = "DRYDOCK_READ_TOKEN=canary-secret-value";
    const logs = [
      spyOn(console, "log"),
      spyOn(console, "warn"),
      spyOn(console, "error"),
      spyOn(console, "info"),
    ];
    const good = Array.from({ length: 12 }, (_, i) => ({
      setting: `DRYDOCK_S${i}`,
      problem: "missing",
    }));
    const hostile = [
      { setting: canary, problem: "malformed" },
      { setting: "OTHER_SETTING", problem: "missing" },
      { setting: "drydock_lower", problem: "missing" },
      { setting: "DRYDOCK_", problem: "missing" },
      { setting: "DRYDOCK_OK", problem: "free text with canary-secret-value" },
      { setting: "DRYDOCK_CTL\u0007", problem: "missing" },
      { setting: "DRYDOCK_\ud800", problem: "missing" },
      { setting: `DRYDOCK_${"A".repeat(10_000)}`, problem: "missing" },
      { setting: `DRYDOCK_${"A".repeat(57)}`, problem: "missing" },
      { setting: 5, problem: "missing" },
      "string",
      null,
    ];
    const s = featureSamples(
      await collect(drydock({ warn: true, problems: [...hostile, ...good] })),
    );
    const labels = s[0]!.labels as { problems: { setting: string }[]; more: number };
    expect(labels.problems).toHaveLength(8);
    expect(labels.problems.map((p) => p.setting)).toEqual(good.slice(0, 8).map((p) => p.setting));
    expect(labels.more).toBe(hostile.length + good.length - 8);
    expect(JSON.stringify(s)).not.toContain("canary");
    for (const l of logs) expect(l).not.toHaveBeenCalled();
    for (const l of logs) l.mockRestore();
  });

  test("the longest allowed setting passes, one longer does not", () => {
    const at = (n: number) => `DRYDOCK_${"A".repeat(n)}`;
    const r = readFeature(
      {
        subsystems: {
          drydock: {
            warn: true,
            problems: [
              { setting: at(56), problem: "missing" },
              { setting: at(57), problem: "missing" },
            ],
          },
        },
      },
      ENTRY,
    );
    expect(r).toEqual({
      state: "warn",
      problems: [{ setting: at(56), problem: "missing" }],
      more: 1,
    });
  });

  test("warn: true with no usable problem list keeps an empty list and a count, for the evaluator to word", () => {
    for (const problems of [undefined, "x", {}, [], [{ setting: "X", problem: "missing" }]]) {
      const r = readFeature({ subsystems: { drydock: { warn: true, problems } } }, ENTRY);
      expect(r?.state).toBe("warn");
      expect(r?.problems).toEqual([]);
    }
  });

  test("the feature list names only checked-in targets", () => {
    const names = new Set(targetsJson.map((t) => t.name));
    for (const e of featuresJson) {
      expect(names.has(e.service), e.service).toBe(true);
      expect(e.settingPrefix).toMatch(/^[A-Z0-9_]+$/);
      expect(featureMetric(e.feature)).toMatch(/^probe_feature_[a-z0-9_]+$/);
    }
    expect(featureMetric("drydock")).toBe("probe_feature_drydock");
  });

  test("an override without switchyard reads no feature and does not fail", async () => {
    const s = await collect(
      drydock({ warn: true, problems: [] }),
      200,
      JSON.stringify([{ name: "other", url: "http://other:1/healthz" }]),
    );
    expect(s.length).toBeGreaterThan(0);
    expect(featureSamples(s)).toEqual([]);
  });
});
