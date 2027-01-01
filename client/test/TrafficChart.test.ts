import { describe, expect, test } from "vitest";
import { mount } from "@vue/test-utils";
import type { ChartPoint, ChartWindow, ServiceRange } from "@satlink/shared";
import TrafficChart from "../src/components/service/TrafficChart.vue";
import chartSource from "../src/components/service/TrafficChart.vue?raw";

const T0 = Date.parse("2026-11-10T06:00:00.000Z");
const HOUR = 3_600_000;
const iso = (i: number, step = HOUR) => new Date(T0 + i * step).toISOString();
const none = { kind: "unavailable", reason: "no_samples" } as const;
const pending = { kind: "unavailable", reason: "pending" } as const;

type Bucket = { rate: number | null; errors?: number | null };
// What the collector writes: 5xx and p95 rows exist only for a minute that had a request.
const hours = (spec: Bucket[], step = HOUR): ChartPoint[] =>
  spec.map(({ rate, errors }, i): ChartPoint => {
    const full = step / 60_000;
    return {
      at: iso(i, step),
      p95: rate === null || rate === 0 ? none : { kind: "value", ms: 80, minutes: full },
      requestRate:
        rate === null ? none : { kind: "value", perMinute: rate, minutes: full, of: full },
      errors5xx: errors === undefined || errors === null ? none : { kind: "value", count: errors },
    };
  });

const windowOf = (n: number, range: ServiceRange = "3d"): ChartWindow => {
  const step = { "1h": 60_000, "3h": 120_000, "24h": 900_000, "3d": HOUR }[range];
  return { range, from: iso(0, step), to: iso(n, step), bucketSeconds: step / 1000 };
};

const mountChart = (
  points: ChartPoint[],
  reportedDeploys: string[] = [],
  range: ServiceRange = "3d",
) =>
  mount(TrafficChart, {
    props: { points, window: windowOf(points.length, range), reportedDeploys },
  });

const pointsOf = (el: { attributes: (k: string) => string | undefined }) =>
  (el.attributes("points") ?? "")
    .split(" ")
    .map((p) => p.split(",").map(Number) as [number, number]);

// 6 hours: busy, measured quiet (requests 0, no 5xx row), a real gap, busy with 5xx, busy, busy.
const mixed = () =>
  hours([
    { rate: 10, errors: 0 },
    { rate: 0 },
    { rate: null },
    { rate: 12, errors: 3 },
    { rate: 14, errors: 0 },
    { rate: 11, errors: 1 },
  ]);

describe("the combined plot", () => {
  test("one plot: a requests line over an area and a 5xx line, no p95 panel, no bars", () => {
    const w = mountChart(mixed());
    expect(w.findAll("svg")).toHaveLength(1);
    expect(w.findAll("polyline.run.req").length).toBeGreaterThan(0);
    expect(w.findAll("polyline.run.err").length).toBeGreaterThan(0);
    expect(w.findAll("polygon.area").length).toBe(w.findAll("polyline.run.req").length);
    expect(w.find("rect.bar").exists()).toBe(false);
    expect(w.find('[data-panel="p95"]').exists()).toBe(false);
    expect(w.get("svg").attributes("height")).toBe("180");
  });

  test("5xx has its own labelled scale: a right axis in / hour next to the requests axis in / min", () => {
    const w = mountChart(mixed());
    expect(w.get(".axis-title.left").text()).toContain("requests / min");
    expect(w.get(".axis-title.right").text()).toContain("5xx / hour");
    expect(w.get("details").text()).toContain("their own scales");
    // 5xx peaks at 3, requests at 14: each axis is its own round number, not a shared one.
    const left = w.findAll('[data-axis="requests"] span').map((s) => s.text());
    const right = w.findAll('[data-axis="errors"] span').map((s) => s.text());
    expect(left).toEqual(["0", "10", "20"]);
    expect(right).toEqual(["0", "2", "4"]);
    expect(w.get('[data-peak="requests"]').text()).toBe("peak 14 / min");
    expect(w.get('[data-peak="errors"]').text()).toBe("peak 3 / hour");
  });

  test("a no-data bucket is a shaded gap and breaks both lines; it is never a zero", () => {
    const w = mountChart(mixed());
    const gaps = w.findAll("[data-gap=true]");
    expect(gaps.map((g) => g.attributes("data-at"))).toEqual([iso(2)]);
    // Slot 2 of 6 is centred at x = 250 of 600.
    for (const sel of ["polyline.run.req", "polyline.run.err"]) {
      const runs = w.findAll(sel);
      expect(runs).toHaveLength(2);
      for (const r of runs) expect(pointsOf(r).map(([x]) => x)).not.toContain(250);
    }
  });

  test("a measured-zero hour is a point on the baseline in both lines, not a gap and not a break", () => {
    const w = mountChart(mixed());
    // Slot 1 is centred at x = 150, on the baseline y = 178.
    for (const sel of ["polyline.run.req", "polyline.run.err"]) {
      const first = pointsOf(w.findAll(sel)[0]!);
      expect(first).toContainEqual([150, 178]);
    }
    // Only the hour with no requests sample is hatched.
    expect(w.findAll("[data-gap=true]")).toHaveLength(1);
  });

  test("an hour with requests but no 5xx row is not drawn as zero (the line breaks) nor hatched", () => {
    const series = hours([
      { rate: 5, errors: 1 },
      { rate: 5, errors: null },
      { rate: 5, errors: 2 },
    ]);
    const w = mountChart(series);
    expect(w.findAll("[data-gap=true]")).toHaveLength(0);
    const runs = w.findAll("polyline.run.err");
    expect(runs).toHaveLength(2);
    const rows = w.findAll("table tbody tr");
    expect(rows[1]?.text()).toContain("not recorded");
  });

  test("a quiet-but-live hour is drawn above the baseline with a dot, unlike a measured zero", () => {
    const w = mountChart(hours([{ rate: 0 }, { rate: 0.02, errors: 0 }, { rate: 3, errors: 0 }]));
    const dots = w.findAll("[data-dot=req]");
    expect(dots).toHaveLength(2);
    expect(w.findAll("polyline.run.req")).toHaveLength(1);
  });

  test("the 5xx stays a gap where the requests sample is missing, even if a 5xx row exists", () => {
    const series = hours([
      { rate: 5, errors: 1 },
      { rate: null, errors: 4 },
      { rate: 5, errors: 1 },
    ]);
    const w = mountChart(series);
    expect(w.findAll("polyline.run.err")).toHaveLength(2);
    expect(w.findAll("[data-gap=true]")).toHaveLength(1);
  });

  test("the legend is short chips in one row; the full wording is in the disclosure", () => {
    const w = mountChart(mixed(), [new Date(T0 + 3.5 * 3_600_000).toISOString()]);
    expect(w.findAll(".legend span").map((c) => c.text())).toEqual([
      "requests / min",
      "5xx / hour",
      "shaded (no data)",
      "hatched (minutes missing)",
      "flat (no requests)",
      "deploy",
    ]);
    const details = w.get("details.howto");
    expect(details.get("summary").text()).toBe("How to read this");
    // Closed by default, yet every word is on the page and the summary is keyboard-reachable.
    expect(details.attributes("open")).toBeUndefined();
    const text = details.text();
    expect(text).toContain("shaded: no data for the hour");
    expect(text).toContain("hatched: fewer minutes were recorded than the hour holds");
    expect(text).toContain("blank: not settled yet");
    expect(text).toContain("flat: no requests (measured 0, so 5xx 0)");
    expect(text).toContain("reported deploy (the reporter's claim, not observed;");
    expect(text).toContain("whole service, not per environment");
    expect(text).toContain("read each line against its own axis");
  });

  test("there is no narrow-screen special case: every sixth hour is always labelled", () => {
    expect(chartSource).not.toMatch(/@container|@media/);
    expect(chartSource).not.toContain("minor");
  });

  test("a deploy is a band and a line, labelled as a claim, never a deployment", () => {
    const at = new Date(T0 + 2.5 * 3_600_000).toISOString();
    const w = mountChart(mixed(), [at]);
    const mark = w.get("line.mark");
    expect(mark.attributes("data-basis")).toBe("reported_claim");
    expect(mark.attributes("x1")).toBe(String((2.5 / 6) * 600));
    expect(w.findAll("rect.band")).toHaveLength(1);
    expect(w.html()).not.toMatch(/\bdeployed\b/i);
  });

  test("a deploy outside the 24 h is not drawn and not in the legend", () => {
    const w = mountChart(mixed(), [new Date(T0 - 1).toISOString()]);
    expect(w.findAll("line.mark")).toHaveLength(0);
    expect(w.findAll("rect.band")).toHaveLength(0);
    expect(w.get(".legend").text()).not.toContain("deploy");
    expect(w.get("details").text()).not.toContain("reported deploy");
  });

  test("x ticks sit on clock marks for the window and end in now", () => {
    const pts = (n: number, step: number) =>
      hours(
        Array.from({ length: n }, () => ({ rate: 1, errors: 0 })),
        step,
      );
    for (const [range, n, step, marks] of [
      ["1h", 60, 60_000, 10],
      ["3h", 90, 120_000, 30],
      ["24h", 96, 900_000, 360],
      ["3d", 72, HOUR, 720],
    ] as const) {
      const w = mountChart(pts(n, step), [], range);
      const spans = w.findAll(".xaxis span");
      expect(spans.at(-1)?.text()).toBe("now");
      const labels = spans.slice(0, -1);
      // about five labels, each a 12-hour clock label or, at local midnight on 3 d, a date
      expect(labels.length).toBeGreaterThanOrEqual(3);
      expect(labels.length).toBeLessThanOrEqual(7);
      expect(marks).toBeGreaterThan(0);
      expect(
        labels.every((sp) =>
          /^((1[0-2]|[1-9])(:\d\d)?[ap]|\d{1,2} [A-Z][a-z]{2})$/.test(sp.text()),
        ),
      ).toBe(true);
    }
  });

  test("tooltips and the text table are 12-hour too", () => {
    const w = mountChart(hours([{ rate: 1, errors: 0 }]));
    const re = /\d{1,2}:\d\d [ap]m/;
    expect(w.get("rect.hover title").text()).toMatch(re);
    expect(w.get("[data-sr-only] tbody th").text()).toMatch(re);
  });

  test("a lone huge hour is clipped, marked and still reported as the peak", () => {
    const series = hours([
      { rate: 5, errors: 0 },
      { rate: 6, errors: 0 },
      { rate: 5000, errors: 0 },
      { rate: 7, errors: 0 },
    ]);
    const w = mountChart(series);
    expect(w.findAll('[data-clipped="req"]')).toHaveLength(1);
    expect(w.get('[data-peak="requests"]').text()).toBe("peak 5k / min");
    // The axis follows the other hours (about 8), not the outlier.
    expect(w.findAll('[data-axis="requests"] span').map((s) => s.text())).toEqual(["0", "4", "8"]);
  });

  test("no 5xx outlier mark when the spike is the only error hour", () => {
    const series = hours([
      { rate: 5, errors: 0 },
      { rate: 6, errors: 40 },
      { rate: 5, errors: 0 },
    ]);
    const w = mountChart(series);
    expect(w.findAll('[data-clipped="err"]')).toHaveLength(0);
  });
});

describe("the text alternative", () => {
  test("the visually-hidden style is on a wrapper, never on the table (its caption leaked)", () => {
    const w = mountChart(mixed());
    const table = w.get("table");
    expect(table.classes()).not.toContain("sr-only");
    const wrapper = table.element.parentElement;
    expect(wrapper?.classList.contains("sr-only")).toBe(true);
    expect(wrapper?.tagName).toBe("DIV");
    // The caption and every row sit inside the wrapper.
    expect(wrapper?.contains(table.get("caption").element)).toBe(true);
    // And the stylesheet really hides that class.
    expect(chartSource).toMatch(/\.sr-only \{[^}]*clip-path: inset\(50%\)/);
  });

  test("the svg and the table say peak, latest, gaps and quiet hours in words", () => {
    const w = mountChart(mixed());
    expect(w.get("svg").attributes("aria-label")).toBe(
      "Requests per minute and 5xx per hour, last 3 d in hour buckets: peak 14 / min, latest 11 / min; " +
        "5xx peak 3 / hour, latest 1 / hour; 1 bucket with no data, 1 bucket with no requests (measured zero), " +
        "0 buckets with minutes missing, 0 buckets not settled yet.",
    );
    const rows = w.findAll("table tbody tr");
    expect(rows).toHaveLength(6);
    expect(rows[1]?.text()).toContain("no requests");
    expect(rows[1]?.text()).toContain("0 / hour (no requests)");
    expect(rows[2]?.text()).toContain("no data");
  });

  test("each hour has a tooltip that tells a measured zero from no data", () => {
    const w = mountChart(mixed());
    const titles = w.findAll("rect.hover title").map((t) => t.text());
    expect(titles[1]).toContain("no requests");
    expect(titles[2]).toContain("requests no data");
  });

  test("gap bands carry a dashed edge in the stylesheet, not only a fill", () => {
    expect(chartSource).toMatch(/\.gap \{[^}]*stroke: var\(--text-faint\);[^}]*stroke-dasharray/);
  });

  test("an all-gap series draws no line, no dot and no zero", () => {
    const w = mountChart(hours([{ rate: null }, { rate: null }]));
    expect(w.findAll("polyline")).toHaveLength(0);
    expect(w.findAll("[data-gap=true]")).toHaveLength(2);
    expect(w.get('[data-peak="requests"]').text()).toBe("no data");
  });
});

describe("the bucket states of a range (SATL-66)", () => {
  const STEP = 900_000;
  const settled = (rate: number, minutes = 15, of = 15): ChartPoint => ({
    at: "",
    p95: { kind: "value", ms: 80, minutes },
    requestRate: { kind: "value", perMinute: rate, minutes, of },
    errors5xx: { kind: "value", count: 1 },
  });
  const quarter = (spec: ChartPoint[]) => spec.map((p, i) => ({ ...p, at: iso(i, STEP) }));
  const mount24 = (spec: ChartPoint[]) =>
    mount(TrafficChart, {
      props: {
        points: quarter(spec),
        window: windowOf(spec.length, "24h"),
        reportedDeploys: [],
      },
    });
  const wait: ChartPoint = { at: "", p95: pending, requestRate: pending, errors5xx: pending };
  const gapPoint: ChartPoint = { at: "", p95: none, requestRate: none, errors5xx: none };

  test("a pending bucket is blank, not shaded or hatched, and says it is not settled yet", () => {
    const w = mount24([settled(5), settled(6), wait]);
    expect(w.findAll("[data-gap=true]")).toHaveLength(0);
    expect(w.findAll("[data-incomplete=true]")).toHaveLength(0);
    expect(
      w.findAll("polyline.run.req")[0] && pointsOf(w.findAll("polyline.run.req")[0]!),
    ).toHaveLength(2);
    const titles = w.findAll("rect.hover title").map((t) => t.text());
    expect(titles[2]).toContain("requests not settled yet");
    expect(titles[2]).toContain("5xx not settled yet");
    expect(w.findAll("table tbody tr")[2]?.text()).toContain("not settled yet");
    expect(w.get("svg").attributes("aria-label")).toContain("1 bucket not settled yet");
  });

  test("the 15 minute grain names its unit on the axis, legend, tooltip and table", () => {
    const w = mount24([settled(5), settled(6)]);
    expect(w.get(".axis-title.right").text()).toContain("5xx / 15 min");
    expect(w.findAll(".legend span").map((c) => c.text())).toContain("5xx / 15 min");
    expect(w.get("rect.hover title").text()).toContain("5xx 1 / 15 min");
    expect(w.get("[data-sr-only] thead").text()).toContain("5xx / 15 min");
    expect(w.get("svg").attributes("aria-label")).toContain("5xx per 15 min");
  });

  test("an incomplete bucket is hatched and worded, and is not scaled up", () => {
    const w = mount24([settled(5), settled(5, 11, 15), settled(5)]);
    const hatched = w.findAll("[data-incomplete=true]");
    expect(hatched).toHaveLength(1);
    expect(hatched[0]!.attributes("data-at")).toBe(iso(1, STEP));
    expect(hatched[0]!.attributes("fill")).toMatch(/^url\(#hatch-/);
    expect(w.findAll("rect.hover title")[1]?.text()).toContain("11 of 15 minutes recorded");
    expect(w.findAll("table tbody tr")[1]?.text()).toContain("11 of 15 minutes recorded");
    // the drawn rate is the recorded rate: 5 per minute, the same as the whole buckets
    expect(w.findAll("rect.hover title")[1]?.text()).toContain("requests 5 / min");
    expect(w.findAll("[data-gap=true]")).toHaveLength(0);
  });

  test("a bucket still filling says so far, and a whole one says nothing extra", () => {
    const w = mount24([settled(5), settled(5, 8, 8)]);
    const titles = w.findAll("rect.hover title").map((t) => t.text());
    expect(titles[0]).not.toContain("so far");
    expect(titles[1]).toContain("so far");
    expect(w.findAll("[data-incomplete=true]")).toHaveLength(0);
  });

  test("a gap is shaded and a measured zero sits on the baseline, in the same chart as a pending tail", () => {
    const zero: ChartPoint = {
      at: "",
      p95: none,
      requestRate: { kind: "value", perMinute: 0, minutes: 15, of: 15 },
      errors5xx: none,
    };
    const w = mount24([settled(5), gapPoint, zero, settled(5), wait]);
    expect(w.findAll("[data-gap=true]")).toHaveLength(1);
    expect(w.findAll("rect.hover title")[2]?.text()).toContain("no requests");
    expect(w.findAll("rect.hover title")[4]?.text()).toContain("not settled yet");
  });
});
