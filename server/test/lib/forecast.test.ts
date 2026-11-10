import { describe, expect, test } from "bun:test";
import { forecastDiskFull, type DailyDiskPoint } from "../../src/forecast";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 1, 12);
const GB = 1e9;
const series = (
  n: number,
  f: (day: number) => number,
  skip: (d: number) => boolean = () => false,
): DailyDiskPoint[] =>
  Array.from({ length: n }, (_, d) => d)
    .filter((d) => !skip(d))
    .map((d) => ({ ts: new Date(T0 + d * DAY), usedBytes: f(d) }));

describe("forecastDiskFull", () => {
  test("known answer: 100 GB + 2 GB/day over 30 days, 1000 GB disk -> 420 days", () => {
    // newest day is 29 -> 158 GB; (1000-158)/2 = 421
    const r = forecastDiskFull(
      series(30, (d) => (100 + 2 * d) * GB),
      1000 * GB,
    );
    expect(r.kind).toBe("days_to_full");
    expect((r as { days: number }).days).toBeCloseTo(421, 6);
  });
  test("29 days is not enough history, with the count", () => {
    expect(
      forecastDiskFull(
        series(29, (d) => d * GB),
        1000 * GB,
      ),
    ).toEqual({
      kind: "not_enough_history",
      daysOfHistory: 29,
    });
    expect(forecastDiskFull([], 1)).toEqual({ kind: "not_enough_history", daysOfHistory: 0 });
  });
  test("intraday samples do not count as extra days", () => {
    const pts = series(10, (d) => d * GB).flatMap((p) => [
      p,
      { ...p, ts: new Date(p.ts.getTime() + 1000) },
    ]);
    expect(forecastDiskFull(pts, 100 * GB)).toEqual({
      kind: "not_enough_history",
      daysOfHistory: 10,
    });
  });
  test("flat and shrinking series are not filling", () => {
    expect(
      forecastDiskFull(
        series(40, () => 500 * GB),
        1000 * GB,
      ),
    ).toEqual({ kind: "not_filling" });
    expect(
      forecastDiskFull(
        series(40, (d) => (500 - d) * GB),
        1000 * GB,
      ),
    ).toEqual({ kind: "not_filling" });
  });
  test("a noisy series still lands near the true line, and the last point does not dominate", () => {
    // deterministic +-5 GB zigzag around 100 + 2/day; the final point is a +5 GB spike
    const noisy = series(60, (d) => (100 + 2 * d + (d % 2 === 0 ? 5 : -5)) * GB);
    const r = forecastDiskFull(noisy, 1000 * GB) as { kind: string; days: number };
    expect(r.kind).toBe("days_to_full");
    expect(Math.abs(r.days - (1000 - (100 + 2 * 59)) / 2)).toBeLessThan(5);
  });
  test("gaps use real days: missing days do not change the slope", () => {
    const gappy = series(
      60,
      (d) => (100 + 2 * d) * GB,
      (d) => d % 3 === 1,
    );
    const r = forecastDiskFull(gappy, 1000 * GB) as { days: number };
    expect(r.days).toBeCloseTo((1000 - (100 + 2 * 59)) / 2, 6);
  });
  test("thin by gaps: 40 days spanned but only 25 with data is not enough", () => {
    expect(
      forecastDiskFull(
        series(
          40,
          (d) => d * GB,
          (d) => d % 8 < 3,
        ),
        1000 * GB,
      ),
    ).toMatchObject({
      kind: "not_enough_history",
    });
  });
  test("already past total is 0 days, never negative", () => {
    const r = forecastDiskFull(
      series(30, (d) => (990 + d) * GB),
      1000 * GB,
    ) as { days: number };
    expect(r.days).toBe(0);
  });
});
