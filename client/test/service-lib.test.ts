import { describe, expect, test } from "vitest";
import type { TrafficPoint } from "@satlink/shared";
import { errorsValue, hourlyTraffic } from "../src/lib/service";
import { scaleLatency } from "../src/lib/format";

const none = { kind: "unavailable", reason: "no_samples" } as const;
const point = (
  requestRate: TrafficPoint["requestRate"],
  errors5xx: TrafficPoint["errors5xx"],
): TrafficPoint => ({ hour: "2026-11-10T06:00:00.000Z", p95: none, requestRate, errors5xx });
const rate = (perMinute: number) => ({ kind: "value", perMinute, minutes: 60 }) as const;

describe("hourlyTraffic", () => {
  test("requests sampled and all zero: 5xx is a provable zero, not a gap", () => {
    const [h] = hourlyTraffic([point(rate(0), none)]);
    expect(h?.requests).toBe(0);
    expect(h?.errors).toEqual({ kind: "none_no_requests" });
    expect(errorsValue(h!.errors)).toBe(0);
  });

  test("no requests sample: a gap for both, never a zero", () => {
    const [h] = hourlyTraffic([point(none, none)]);
    expect(h?.requests).toBeNull();
    expect(h?.errors).toEqual({ kind: "no_data" });
    expect(errorsValue(h!.errors)).toBeNull();
  });

  test("requests above zero with no 5xx row proves nothing: not a zero", () => {
    const [h] = hourlyTraffic([point(rate(3), none)]);
    expect(h?.errors).toEqual({ kind: "not_recorded" });
    expect(errorsValue(h!.errors)).toBeNull();
  });

  test("a 5xx row without a requests sample is still no data", () => {
    const [h] = hourlyTraffic([point(none, { kind: "value", count: 4 })]);
    expect(h?.errors).toEqual({ kind: "no_data" });
  });

  test("a 5xx row is the count, including a measured zero", () => {
    const hs = hourlyTraffic([
      point(rate(3), { kind: "value", count: 0 }),
      point(rate(3), { kind: "value", count: 7 }),
    ]);
    expect(hs.map((h) => errorsValue(h.errors))).toEqual([0, 7]);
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
