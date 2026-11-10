import { describe, expect, test } from "bun:test";
import { forecastDiskFull, type DailyDiskPoint } from "../../src/forecast";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 1, 12);
const GB = 1e9;
// "now" is the day after the newest point unless a test is about staleness.
const fc = (s: readonly DailyDiskPoint[], total: number, now?: Date) =>
  forecastDiskFull(s, total, now ?? new Date(Math.max(T0, ...s.map((p) => p.ts.getTime())) + DAY));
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
    const r = fc(
      series(30, (d) => (100 + 2 * d) * GB),
      1000 * GB,
    );
    expect(r.kind).toBe("days_to_full");
    expect((r as { days: number }).days).toBeCloseTo(421, 6);
  });
  test("29 days is not enough history, with the count", () => {
    expect(
      fc(
        series(29, (d) => d * GB),
        1000 * GB,
      ),
    ).toEqual({
      kind: "not_enough_history",
      daysOfHistory: 29,
    });
    expect(fc([], 1)).toEqual({ kind: "not_enough_history", daysOfHistory: 0 });
  });
  test("intraday samples do not count as extra days", () => {
    const pts = series(10, (d) => d * GB).flatMap((p) => [
      p,
      { ...p, ts: new Date(p.ts.getTime() + 1000) },
    ]);
    expect(fc(pts, 100 * GB)).toEqual({
      kind: "not_enough_history",
      daysOfHistory: 10,
    });
  });
  test("flat and shrinking series are not filling", () => {
    expect(
      fc(
        series(40, () => 500 * GB),
        1000 * GB,
      ),
    ).toEqual({ kind: "not_filling" });
    expect(
      fc(
        series(40, (d) => (500 - d) * GB),
        1000 * GB,
      ),
    ).toEqual({ kind: "not_filling" });
  });
  test("a noisy series still lands near the true line, and the last point does not dominate", () => {
    // deterministic +-5 GB zigzag around 100 + 2/day; the final point is a +5 GB spike
    const noisy = series(60, (d) => (100 + 2 * d + (d % 2 === 0 ? 5 : -5)) * GB);
    const r = fc(noisy, 1000 * GB) as { kind: string; days: number };
    expect(r.kind).toBe("days_to_full");
    expect(Math.abs(r.days - (1000 - (100 + 2 * 59)) / 2)).toBeLessThan(5);
  });
  test("gaps use real days: missing days do not change the slope", () => {
    const gappy = series(
      60,
      (d) => (100 + 2 * d) * GB,
      (d) => d % 3 === 1,
    );
    const r = fc(gappy, 1000 * GB) as { days: number };
    expect(r.days).toBeCloseTo((1000 - (100 + 2 * 59)) / 2, 6);
  });
  test("thin by gaps: 40 days spanned but only 25 with data is not enough", () => {
    expect(
      fc(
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
    const r = fc(
      series(30, (d) => (990 + d) * GB),
      1000 * GB,
    ) as { days: number };
    expect(r.days).toBe(0);
  });

  test("a cleanup ends the fitted segment: +3 GB/day, a 200 GB delete, +3 GB/day still fills", () => {
    const s = series(80, (d) => (d < 30 ? 300 + 3 * d : 300 + 3 * d - 200) * GB);
    const r = fc(s, 1000 * GB) as { kind: string; days: number };
    expect(r.kind).toBe("days_to_full");
    // segment is days 30..79; newest used = 300 + 3*79 - 200 = 337 GB
    expect(r.days).toBeCloseTo((1000 - 337) / 3, 6);
  });
  test("regrowth after a cleanup shorter than 30 days is not a number", () => {
    const s = series(60, (d) => (d < 40 ? 300 + 3 * d : 300 + 3 * d - 200) * GB);
    expect(fc(s, 1000 * GB)).toEqual({ kind: "not_enough_history", daysOfHistory: 20 });
  });
  test("a stale newest point is not_enough_history", () => {
    const s = series(40, (d) => (100 + d) * GB);
    const stale = new Date(T0 + 39 * DAY + 5 * DAY);
    expect(fc(s, 1000 * GB, stale)).toMatchObject({ kind: "not_enough_history" });
    const fresh = new Date(T0 + 39 * DAY + 2 * DAY);
    expect(fc(s, 1000 * GB, fresh).kind).toBe("days_to_full");
  });
  test("NaN or non-positive inputs are not forecastable, never NaN days or not_filling", () => {
    const good = series(40, (d) => (100 + d) * GB);
    expect(fc(good, NaN)).toEqual({ kind: "not_forecastable" });
    expect(fc(good, 0)).toEqual({ kind: "not_forecastable" });
    const bad = series(40, (d) => (d === 10 ? NaN : (100 + d) * GB));
    expect(fc(bad, 1000 * GB)).toEqual({ kind: "not_forecastable" });
  });
  test("a few bytes of drift is not_filling, not a fill date a trillion days out", () => {
    expect(
      fc(
        series(40, (d) => 500 * GB + d * 3),
        1000 * GB,
      ),
    ).toEqual({ kind: "not_filling" });
  });
});
