import { describe, expect, test } from "vitest";
import {
  axisScale,
  formatAmount,
  niceCeil,
  polylineRuns,
  slotX,
  timeTicks,
  yOf,
} from "../src/lib/chart";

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

describe("timeTicks", () => {
  // Built from local-clock parts so the answer does not depend on the machine's zone.
  const local = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m);
  const ticks = (range: "1h" | "3h" | "24h" | "3d", from: Date, to: Date) =>
    timeTicks(range, from.toISOString(), to.toISOString());
  const minutesOf = (t: { at: number }) => {
    const d = new Date(t.at);
    return d.getHours() * 60 + d.getMinutes();
  };

  test("1 h: every 10 minutes on the clock", () => {
    const t = ticks("1h", local(10, 13, 6), local(10, 14, 6));
    expect(t.map((x) => minutesOf(x))).toEqual([
      13 * 60 + 10,
      13 * 60 + 20,
      13 * 60 + 30,
      13 * 60 + 40,
      13 * 60 + 50,
      14 * 60,
    ]);
    expect(t.map((x) => x.text)).toEqual(["1:10p", "1:20p", "1:30p", "1:40p", "1:50p", "2p"]);
  });

  test("3 h: every 30 minutes, 24 h: every 6 hours, 3 d: every 12 hours, each on a multiple of its step", () => {
    const three = ticks("3h", local(10, 13, 2), local(10, 16, 2));
    expect(three.map((x) => minutesOf(x) % 30)).toEqual(three.map(() => 0));
    // 16:00 would sit on the end, which is labelled now
    expect(three).toHaveLength(5);
    const day = ticks("24h", local(10, 7, 45), local(11, 7, 45));
    expect(day.map((x) => minutesOf(x))).toEqual([12 * 60, 18 * 60, 0, 6 * 60]);
    expect(day.map((x) => x.text)).toEqual(["12p", "6p", "12a", "6a"]);
    const days = ticks("3d", local(8, 9, 0), local(11, 9, 0));
    expect(days.map((x) => minutesOf(x) % 720)).toEqual(days.map(() => 0));
    expect(days.length).toBeGreaterThanOrEqual(5);
  });

  test("3 d puts the date where a tick falls on local midnight, and no other range does", () => {
    const days = ticks("3d", local(8, 9, 0), local(11, 9, 0));
    expect(days.filter((x) => /^\d{1,2} [A-Z][a-z]{2}$/.test(x.text)).map((x) => x.text)).toEqual([
      "9 Nov",
      "10 Nov",
      "11 Nov",
    ]);
    const day = ticks("24h", local(10, 7, 45), local(11, 7, 45));
    expect(day.some((x) => /[A-Z][a-z]{2}/.test(x.text))).toBe(false);
  });

  test("about five labels at every preset, and none on top of the end (labelled now)", () => {
    const cases = [
      ticks("1h", local(10, 13, 6), local(10, 14, 6)),
      ticks("3h", local(10, 13, 2), local(10, 16, 2)),
      ticks("24h", local(10, 7, 45), local(11, 7, 45)),
      ticks("3d", local(8, 9, 0), local(11, 9, 0)),
    ];
    for (const t of cases) {
      expect(t.length).toBeGreaterThanOrEqual(4);
      expect(t.length).toBeLessThanOrEqual(7);
      expect(t.every((x) => x.fraction >= 0 && x.fraction <= 0.93)).toBe(true);
    }
  });

  test("a window that is not a span has no ticks", () => {
    expect(timeTicks("1h", "x", "y")).toEqual([]);
    expect(timeTicks("1h", "2026-11-10T10:00:00Z", "2026-11-10T10:00:00Z")).toEqual([]);
  });
});
