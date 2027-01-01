import { describe, expect, test } from "vitest";
import type { ChartPoint, ChartWindow } from "@satlink/shared";
import {
  answersRange,
  bucketTraffic,
  bucketUnit,
  chartState,
  deployBand,
  errorsValue,
  markerFraction,
  serviceRangeOf,
} from "../src/lib/service";
import { scaleLatency } from "../src/lib/format";
import { syntheticService } from "../dev/seed-service";

const none = { kind: "unavailable", reason: "no_samples" } as const;
const pending = { kind: "unavailable", reason: "pending" } as const;
const window15: ChartWindow = {
  range: "24h",
  from: "2026-11-10T06:00:00.000Z",
  to: "2026-11-10T06:30:00.000Z",
  bucketSeconds: 900,
};
const point = (
  requestRate: ChartPoint["requestRate"],
  errors5xx: ChartPoint["errors5xx"],
): ChartPoint => ({ at: "2026-11-10T06:00:00.000Z", p95: none, requestRate, errors5xx });
const rate = (perMinute: number, minutes = 15, of = 15) =>
  ({ kind: "value", perMinute, minutes, of }) as const;
const bucket = (p: ChartPoint) => bucketTraffic([p], window15)[0]!;

describe("bucketTraffic", () => {
  test("requests sampled and all zero: 5xx is a provable zero, not a gap", () => {
    const h = bucket(point(rate(0), none));
    expect(h.requests).toEqual({ kind: "value", perMinute: 0, minutes: 15, of: 15 });
    expect(h.errors).toEqual({ kind: "none_no_requests" });
    expect(errorsValue(h.errors)).toBe(0);
  });

  test("no requests sample: a gap for both, never a zero", () => {
    const h = bucket(point(none, none));
    expect(h.requests).toEqual({ kind: "gap" });
    expect(h.errors).toEqual({ kind: "no_data" });
    expect(errorsValue(h.errors)).toBeNull();
  });

  test("not settled yet is its own kind for both, never a gap or a zero", () => {
    const h = bucket(point(pending, pending));
    expect(h.requests).toEqual({ kind: "pending" });
    expect(h.errors).toEqual({ kind: "pending" });
    expect(errorsValue(h.errors)).toBeNull();
  });

  test("requests above zero with no 5xx row proves nothing: not a zero", () => {
    const h = bucket(point(rate(3), none));
    expect(h.errors).toEqual({ kind: "not_recorded" });
    expect(errorsValue(h.errors)).toBeNull();
  });

  test("a 5xx row without a requests sample is still no data", () => {
    expect(bucket(point(none, { kind: "value", count: 4 })).errors).toEqual({ kind: "no_data" });
  });

  test("a 5xx row is the count, including a measured zero", () => {
    const hs = bucketTraffic(
      [point(rate(3), { kind: "value", count: 0 }), point(rate(3), { kind: "value", count: 7 })],
      window15,
    );
    expect(hs.map((h) => errorsValue(h.errors))).toEqual([0, 7]);
  });

  test("a bucket holds its window's minutes, so 'of' below it reads as still filling", () => {
    expect(bucket(point(rate(3, 5, 5), none)).full).toBe(15);
    expect(bucketTraffic([point(rate(3), none)], { ...window15, bucketSeconds: 60 })[0]!.full).toBe(
      1,
    );
  });

  test("the unit names the bucket", () => {
    expect([60, 120, 900, 3600].map(bucketUnit)).toEqual(["min", "2 min", "15 min", "hour"]);
  });
});

describe("markerFraction", () => {
  test("is the fraction of the chart's window, not of a count of hours", () => {
    expect(markerFraction("2026-11-10T06:15:00.000Z", window15)).toBe(0.5);
    expect(markerFraction("2026-11-10T06:00:00.000Z", window15)).toBe(0);
    expect(markerFraction("2026-11-10T06:30:00.000Z", window15)).toBe(1);
    expect(markerFraction("2026-11-10T05:59:59.000Z", window15)).toBeNull();
    expect(markerFraction("2026-11-10T06:30:01.000Z", window15)).toBeNull();
    expect(markerFraction("not a time", window15)).toBeNull();
  });
});

describe("the range", () => {
  test("a URL value is one of the four or the default 24 h", () => {
    expect(["1h", "3h", "24h", "3d"].map(serviceRangeOf)).toEqual(["1h", "3h", "24h", "3d"]);
    for (const bad of ["7d", "", "custom", "24H", undefined, null, ["1h"], 3]) {
      expect(serviceRangeOf(bad)).toBe("24h");
    }
  });

  test("the plot is drawn only for an answer of the selected range, and the words follow the notice", () => {
    const data = syntheticService(
      "svc-alpha",
      "prod",
      new Date("2026-11-10T12:30:00Z"),
      "default",
      "24h",
    )!;
    expect(answersRange(data, "24h")).toBe(true);
    expect(answersRange(data, "3h")).toBe(false);
    expect(chartState(data, "24h", true)).toBe("ready");
    expect(chartState(data, "3h", false)).toBe("loading");
    expect(chartState(data, "3h", true)).toBe("not_loaded");
  });
});

describe("deployBand", () => {
  const at = "2026-11-10T06:10:00.000Z";
  const base = { source: "ledger", asOf: at, stale: false } as const;
  test("a value with markers draws them; a value with none names the range; every other kind is its reading", () => {
    expect(
      deployBand(
        {
          kind: "value",
          ...base,
          value: { markers: [{ reportedAt: at, basis: "reported_claim" }] },
        },
        "3d",
      ),
    ).toEqual({
      kind: "markers",
      reportedAt: [at],
    });
    expect(deployBand({ kind: "value", ...base, value: { markers: [] } }, "3d")).toEqual({
      kind: "none",
      text: "No reported deploy in the last 3 d.",
    });
    expect(deployBand({ kind: "not_wired", ticket: "SATL-22", note: "x" }, "3d")).toEqual({
      kind: "reading",
    });
    for (const reason of ["no_samples", "not_in_source", "collector_error"] as const) {
      expect(
        deployBand(
          { kind: "unavailable", source: "ledger", reason, asOf: null, stale: false },
          "3d",
        ),
      ).toEqual({ kind: "reading" });
    }
  });
});

describe("scaleLatency", () => {
  test("reads in ms, s or min, never a raw six-digit millisecond figure", () => {
    expect(scaleLatency(61.4)).toEqual({ value: "61", unit: "ms" });
    expect(scaleLatency(999)).toEqual({ value: "999", unit: "ms" });
    expect(scaleLatency(2400)).toEqual({ value: "2.4", unit: "s" });
    expect(scaleLatency(999.6)).toEqual({ value: "1", unit: "s" });
    expect(scaleLatency(59_990)).toEqual({ value: "1", unit: "min" });
    expect(scaleLatency(780_178.8)).toEqual({ value: "13", unit: "min" });
  });
});
