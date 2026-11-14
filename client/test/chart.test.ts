import { describe, expect, test } from "vitest";
import { axisScale, formatAmount, niceCeil, polylineRuns, slotX, yOf } from "../src/lib/chart";

const box = { w: 100, h: 50, min: 0, max: 10 };

describe("slotX", () => {
  test("uncentered spans edge to edge; centered puts a point mid-slot", () => {
    expect(slotX(0, 5, { w: 100 })).toBe(0);
    expect(slotX(4, 5, { w: 100 })).toBe(100);
    expect(slotX(0, 4, { w: 100, centered: true })).toBe(12.5);
    expect(slotX(3, 4, { w: 100, centered: true })).toBe(87.5);
  });

  test("a single uncentered point sits at 0, never NaN", () => {
    expect(slotX(0, 1, { w: 100 })).toBe(0);
    expect(slotX(0, 1, { w: 100, centered: true })).toBe(50);
  });
});

describe("yOf", () => {
  test("min is the bottom and max the top, each inside a 2 px margin", () => {
    expect(yOf(0, box)).toBe(48);
    expect(yOf(10, box)).toBe(2);
  });

  test("equal values (range 0) land on a finite line, not NaN or Infinity", () => {
    const y = yOf(5, { h: 50, min: 5, max: 5 });
    expect(Number.isFinite(y)).toBe(true);
    expect(y).toBe(48);
  });
});

describe("polylineRuns", () => {
  test("an empty series has no runs", () => {
    expect(polylineRuns([], box)).toEqual([]);
  });

  test("all gaps have no runs: nothing is drawn at the baseline", () => {
    expect(polylineRuns([null, null, null], box)).toEqual([]);
  });

  test("a single point becomes a zero-length segment so it is visible", () => {
    expect(polylineRuns([4], box)).toEqual(["0.0,29.6 0.0,29.6"]);
  });

  test("a null breaks the line into runs and is never bridged or zeroed", () => {
    const runs = polylineRuns([1, 2, null, 3, null, null, 4, 5], box);
    expect(runs).toHaveLength(3);
    expect(runs[1]?.split(" ")).toHaveLength(2);
    // The x of every gap slot (2, 4, 5 of 8) appears in no run.
    const xs = runs.flatMap((r) => r.split(" ").map((p) => Number(p.split(",")[0])));
    for (const i of [2, 4, 5]) expect(xs).not.toContain(Number(slotX(i, 8, box).toFixed(1)));
  });

  test("centered and uncentered place the same series at different x", () => {
    const flat = polylineRuns([1, 2], box);
    const centered = polylineRuns([1, 2], { ...box, centered: true });
    expect(flat[0]?.startsWith("0.0,")).toBe(true);
    expect(centered[0]?.startsWith("25.0,")).toBe(true);
  });

  test("equal values draw a flat finite line", () => {
    const [run] = polylineRuns([3, 3, 3], { w: 100, h: 50, min: 3, max: 3 });
    expect(run).toBe("0.0,48.0 50.0,48.0 100.0,48.0");
  });
});

describe("niceCeil", () => {
  test("rounds up to 1, 2, 4, 6, 8 or 10 times a power of ten, never below the floor", () => {
    expect(niceCeil(0, 4)).toBe(4);
    expect(niceCeil(3, 4)).toBe(4);
    expect(niceCeil(4.2, 4)).toBe(6);
    expect(niceCeil(11, 4)).toBe(20);
    expect(niceCeil(120.5, 4)).toBe(200);
    expect(niceCeil(0.03, 0.04)).toBe(0.04);
  });

  test("never NaN or Infinity", () => {
    expect(niceCeil(Number.NaN, 4)).toBe(4);
    expect(niceCeil(Infinity, 4)).toBe(4);
  });
});

describe("axisScale", () => {
  test("no known value: the floor, no peak, nothing clipped", () => {
    expect(axisScale([null, null], 4)).toEqual({ max: 4, clipped: [], peak: null });
    expect(axisScale([], 4)).toEqual({ max: 4, clipped: [], peak: null });
  });

  test("spiky but real values set the scale: a spike under ten times the next is not clipped", () => {
    const s = axisScale([10, 12, 90, 11, null], 4);
    expect(s.max).toBe(100);
    expect(s.clipped).toEqual([]);
    expect(s.peak).toBe(90);
  });

  test("one outlier cannot set the scale: it is clipped, reported and still the peak", () => {
    const s = axisScale([60, 80, 780_000, 90, 70], 4);
    expect(s.max).toBe(100);
    expect(s.clipped).toEqual([2]);
    expect(s.peak).toBe(780_000);
  });

  test("a lone non-zero value among zeros is never an outlier", () => {
    const s = axisScale([0, 0, 40, 0], 4);
    expect(s.max).toBe(40);
    expect(s.clipped).toEqual([]);
  });

  test("two equal huge values are a real level, not outliers", () => {
    expect(axisScale([5, 900, 900], 4).clipped).toEqual([]);
  });
});

describe("formatAmount", () => {
  test("at most one decimal, thousands as k", () => {
    expect(formatAmount(0)).toBe("0");
    expect(formatAmount(120.5)).toBe("120.5");
    expect(formatAmount(12.04)).toBe("12");
    expect(formatAmount(1200)).toBe("1.2k");
    expect(formatAmount(5000)).toBe("5k");
    expect(formatAmount(2_500_000)).toBe("2.5M");
  });
});
