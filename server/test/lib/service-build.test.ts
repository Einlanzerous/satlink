import { describe, expect, test } from "bun:test";
import {
  PROBE_STATE_CODES,
  SERVICE_CHART_SETTLE_MS,
  SERVICE_RANGES,
  SERVICE_RANGE_SPECS,
  type ChartPoint,
  type ServiceRange,
} from "@satlink/shared";
import { JITTER_FRACTION } from "../../src/collector/scheduler";
import { traefikCollector } from "../../src/collector/collectors/traefik/index";
import { COMPLETE_LAG_MS, IDLE_CLOSE_MS } from "../../src/collector/collectors/traefik/rollup";
import type { RollupStore } from "../../src/collector/collectors/traefik/state";
import { latestKey } from "../../src/overview/shape";
import { buildService } from "../../src/services/build";
import { chartGrid, settleLine } from "../../src/services/chart";
import type { ChartRow, ServiceSnapshot, TrafficHour } from "../../src/services/types";
import { collectorStatus } from "../support";

const NOW = new Date("2026-06-01T12:30:00Z");
const FRESH = new Date(NOW.getTime() - 30_000);
const DAY = 86_400_000;

const statuses = (...names: string[]) =>
  new Map(
    names.map((n) => [n, collectorStatus(n, { intervalMs: n === "ledger" ? 300_000 : 60_000 })]),
  );

const snap = (over: Partial<ServiceSnapshot> = {}): ServiceSnapshot => ({
  now: NOW,
  statuses: statuses("probe", "docker", "ledger", "traefik-rollup"),
  name: "alpha",
  targets: { prod: "alpha" },
  latest: new Map([
    [
      latestKey("alpha", "probe_state"),
      {
        subject: "alpha",
        metric: "probe_state",
        ts: FRESH,
        value: PROBE_STATE_CODES.healthy,
        labels: { version: "v1", sha: "c".repeat(40) },
      },
    ],
  ]),
  probeHistory: new Map(),
  traffic: [],
  routerAliases: new Map(),
  trafficHours: [],
  range: "24h",
  chartRows: [],
  ledger: null,
  reportedDeploys: [],
  ...over,
});

const history = (daysOld: number, n24: [number, number][], n7: [number, number][]) => ({
  oldest: new Date(NOW.getTime() - daysOld * DAY),
  newest: FRESH,
  h24: new Map(n24),
  d7: new Map(n7),
  d30: new Map(n7),
});

describe("buildService availability", () => {
  const H = PROBE_STATE_CODES.healthy;
  const U = PROBE_STATE_CODES.unprobed;
  const X = PROBE_STATE_CODES.unreachable;

  test("percent is healthy over probed; coverage is probed over expected; unprobed is neither", () => {
    const r = buildService(
      snap({
        probeHistory: new Map([
          [
            "alpha",
            history(
              8,
              [
                [H, 720],
                [X, 240],
                [U, 100],
              ],
              [
                [H, 720],
                [X, 240],
                [U, 100],
              ],
            ),
          ],
        ]),
      }),
      "prod",
    );
    expect(r.prod!.availability.h24).toMatchObject({
      kind: "value",
      value: {
        result: "percent",
        percent: 75,
        probedSamples: 960,
        expectedSamples: 1440,
        coverage: 960 / 1440,
      },
    });
  });

  test("below half coverage there is no percentage; exactly half has one", () => {
    const at = buildService(
      snap({ probeHistory: new Map([["alpha", history(8, [[H, 720]], [[H, 720]])]]) }),
      "prod",
    );
    expect(at.prod!.availability.h24).toMatchObject({
      value: { result: "percent", coverage: 0.5 },
    });
    const under = buildService(
      snap({ probeHistory: new Map([["alpha", history(8, [[H, 719]], [[H, 719]])]]) }),
      "prod",
    );
    expect(under.prod!.availability.h24).toMatchObject({
      value: { result: "insufficient_coverage", probedSamples: 719, expectedSamples: 1440 },
    });
    expect(JSON.stringify(under.prod!.availability.h24)).not.toContain("percent");
  });

  test("coverage never exceeds 1", () => {
    const r = buildService(
      snap({ probeHistory: new Map([["alpha", history(8, [[H, 5000]], [[H, 5000]])]]) }),
      "prod",
    );
    expect(r.prod!.availability.h24).toMatchObject({ value: { coverage: 1 } });
  });

  test("a code this build does not know is neither up nor down", () => {
    const r = buildService(
      snap({
        probeHistory: new Map([
          [
            "alpha",
            history(
              8,
              [
                [H, 800],
                [99, 9],
              ],
              [[H, 1]],
            ),
          ],
        ]),
      }),
      "prod",
    );
    expect(r.prod!.availability.h24).toMatchObject({ value: { percent: 100, probedSamples: 800 } });
  });

  test("a window with only unknown codes has nothing to count", () => {
    const r = buildService(
      snap({ probeHistory: new Map([["alpha", history(8, [[99, 9]], [[99, 9]])]]) }),
      "prod",
    );
    expect(r.prod!.availability.h24).toMatchObject({ kind: "unavailable", reason: "no_samples" });
  });

  test("a probe that is not registered is not wired, not an empty history", () => {
    const r = buildService(snap({ statuses: statuses("docker") }), "prod");
    expect(r.prod!.availability.h24).toMatchObject({ kind: "not_wired", ticket: "SATL-19" });
    expect(r.comparison.kind).toBe("not_wired");
  });
});

describe("buildService with a collector that cannot read", () => {
  test("no stored history is the collector's failure, not an absence in the source", () => {
    const failing = new Map([
      ["probe", collectorStatus("probe", { run: "unavailable" })],
      ["traefik-rollup", collectorStatus("traefik-rollup", { run: "error" })],
    ]);
    const r = buildService(snap({ statuses: failing, latest: new Map() }), "prod");
    expect(r.prod!.availability.h24).toMatchObject({
      kind: "unavailable",
      reason: "collector_unavailable",
    });
    expect(r.prod!.traffic.chart).toMatchObject({
      kind: "unavailable",
      reason: "collector_error",
    });
    expect(r.prod!.traffic.wsUpgrades).toMatchObject({
      kind: "unavailable",
      reason: "collector_error",
    });
  });
});

describe("buildService sections", () => {
  test("a name with no dev face has no dev block, whatever env asks", () => {
    const r = buildService(snap(), "both");
    expect(r.dev).toBeUndefined();
    expect(r.prod!.target).toBe("alpha");
  });

  test("a stored delivery code from a newer collector is unrecognised, not guessed", () => {
    const ts = new Date(NOW.getTime() - 60_000);
    const r = buildService(
      snap({
        ledger: {
          ts,
          rows: [
            {
              subject: "alpha:prod",
              metric: "delivery_state",
              value: 99,
              labels: { service: "alpha", env: "prod" },
            },
          ],
        },
      }),
      "prod",
    );
    expect(r.delivery).toMatchObject({ kind: "unavailable", reason: "unrecognised_value" });
  });

  test("a start after the sample that reports it is a skewed clock, not an uptime of 0", () => {
    const smp = (metric: string, value: number) =>
      [
        latestKey("alpha", metric),
        { subject: "alpha", metric, ts: FRESH, value, labels: null },
      ] as const;
    const skew = buildService(
      snap({ latest: new Map([smp("container_started_at_s", FRESH.getTime() / 1000 + 600)]) }),
      "prod",
    );
    expect(skew.prod!.uptime).toMatchObject({ kind: "unavailable", reason: "unrecognised_value" });
    const exact = buildService(
      snap({ latest: new Map([smp("container_started_at_s", FRESH.getTime() / 1000)]) }),
      "prod",
    );
    expect(exact.prod!.uptime).toMatchObject({ kind: "value", value: { seconds: 0 } });
  });

  test("a future-dated claim is not the last reported deploy either", () => {
    const ts = new Date(NOW.getTime() - 60_000);
    const past = Math.floor(NOW.getTime() / 1000) - 7200;
    const r = buildService(
      snap({
        ledger: {
          ts,
          rows: [
            {
              subject: "alpha:prod",
              metric: "delivery_state",
              value: 1,
              labels: { service: "alpha", env: "prod" },
            },
          ],
        },
        reportedDeploys: [
          { reportedAtS: past, seen: ts },
          { reportedAtS: Math.floor(NOW.getTime() / 1000) + 3600, seen: ts },
        ],
      }),
      "prod",
    );
    expect(r.deploys).toMatchObject({
      value: { markers: [{ reportedAt: new Date(past * 1000).toISOString() }] },
    });
    const only = buildService(
      snap({
        ledger: {
          ts,
          rows: [
            {
              subject: "alpha:prod",
              metric: "delivery_state",
              value: 1,
              labels: { service: "alpha", env: "prod" },
            },
          ],
        },
        reportedDeploys: [{ reportedAtS: Math.floor(NOW.getTime() / 1000) + 3600, seen: ts }],
      }),
      "prod",
    );
    expect(only.deploys).toMatchObject({ kind: "value", value: { markers: [] } });
  });

  test("a future-dated reported deploy is not a marker, and an impossible date is dropped", () => {
    const ts = new Date(NOW.getTime() - 60_000);
    const r = buildService(
      snap({
        ledger: {
          ts,
          rows: [
            {
              subject: "alpha:prod",
              metric: "delivery_state",
              value: 1,
              labels: { service: "alpha", env: "prod" },
            },
          ],
        },
        reportedDeploys: [
          { reportedAtS: 1e15, seen: ts },
          { reportedAtS: Math.floor(NOW.getTime() / 1000) + 3600, seen: ts },
        ],
      }),
      "prod",
    );
    expect(r.deploys).toMatchObject({ kind: "value", value: { markers: [] } });
  });
});

// --- the chart (SATL-66 row 1) -------------------------------------------------------------------
describe("the chart", () => {
  const MIN = 60_000;
  const at = (hhmm: string, s = 0, day = "2026-06-01") =>
    new Date(`${day}T${hhmm}:${String(s).padStart(2, "0")}Z`);
  // A minute's samples exist in the store from this long after the minute begins, as a normally
  // running collector stores them: `COMPLETE_LAG_MS` + the longest wait for the next tick + the whole
  // collect timeout. Not a bound: see the guard test.
  const STORE_LAG_MS = COMPLETE_LAG_MS + 60_000 * (1 + JITTER_FRACTION) + 50_000;

  type Sample = { target: string; metric: string; ts: Date; value: number };

  /** What `readChartRows` does in SQL: settled minutes only, grouped by router, metric and bucket. */
  const rowsOf = (samples: Sample[], range: ServiceRange, now: Date): ChartRow[] => {
    const grid = chartGrid(range, now);
    const groups = new Map<string, ChartRow>();
    for (const x of samples) {
      if (x.ts.getTime() < Date.parse(grid.from) || x.ts.getTime() > settleLine(now).getTime())
        continue;
      const bucket = Math.floor(x.ts.getTime() / 1000 / grid.bucketSeconds);
      const key = `${x.target}|${x.metric}|${bucket}`;
      const g = groups.get(key);
      if (g) {
        g.n += 1;
        g.max = Math.max(g.max, x.value);
        g.sum += x.value;
        g.last = new Date(Math.max(g.last.getTime(), x.ts.getTime()));
      } else
        groups.set(key, {
          target: x.target,
          metric: x.metric,
          bucket,
          n: 1,
          max: x.value,
          sum: x.value,
          last: x.ts,
        });
    }
    return [...groups.values()];
  };

  /** One sample a minute from `from` up to (not including) `to`, for one router and metric. */
  const minutes = (
    target: string,
    metric: string,
    from: Date,
    to: Date,
    value: (m: Date) => number,
  ): Sample[] => {
    const out: Sample[] = [];
    for (let t = from.getTime(); t < to.getTime(); t += MIN)
      out.push({ target, metric, ts: new Date(t), value: value(new Date(t)) });
    return out;
  };

  const traffic = (
    samples: Sample[],
    range: ServiceRange,
    now: Date,
    over: Partial<ServiceSnapshot> = {},
  ) =>
    buildService(snap({ now, range, chartRows: rowsOf(samples, range, now), ...over }), "prod")
      .prod!.traffic;
  const points = (t: { chart: unknown }) => (t.chart as { value: ChartPoint[] }).value;

  /** Every minute a normal collector has stored by `now`, for the whole window. */
  const stored = (
    target: string,
    range: ServiceRange,
    now: Date,
    req = 10,
    skip: Date[] = [],
  ): Sample[] => {
    const from = new Date(Date.parse(chartGrid(range, now).from));
    const until = new Date(now.getTime() - STORE_LAG_MS + MIN);
    return [
      ...minutes(target, "requests", from, until, () => req),
      ...minutes(target, "errors_5xx", from, until, () => 1),
      ...minutes(target, "latency_p95_ms", from, until, () => 40),
    ].filter((x) => !skip.some((d) => d.getTime() === x.ts.getTime()));
  };

  test("the preset table gives exactly its buckets on the epoch grid, the last one filling", () => {
    const now = at("14:12", 30);
    const expected = {
      "1h": [60, 60],
      "3h": [90, 120],
      "24h": [96, 900],
      "3d": [72, 3600],
    } as const;
    for (const range of SERVICE_RANGES) {
      const r = buildService(snap({ now, range }), "prod");
      const [n, b] = expected[range];
      expect(r.chartWindow).toMatchObject({ range, bucketSeconds: b });
      const last = Math.floor(now.getTime() / 1000 / b) * b * 1000;
      expect(Date.parse(r.chartWindow.to)).toBe(last + b * 1000);
      expect(Date.parse(r.chartWindow.from)).toBe(last - (n - 1) * b * 1000);
      expect(Date.parse(r.chartWindow.to) - Date.parse(r.chartWindow.from)).toBe(n * b * 1000);
      // the points are exactly those buckets, one per grid step, the last the one still filling
      const pts = points(traffic(stored("alpha", range, now), range, now));
      expect(pts).toHaveLength(n);
      expect(pts.map((p) => Date.parse(p.at))).toEqual(
        Array.from({ length: n }, (_, i) => Date.parse(r.chartWindow.from) + i * b * 1000),
      );
      expect(Date.parse(pts.at(-1)!.at)).toBe(last);
    }
  });

  test("a minute is settled five minutes after it begins: the known answer at 14:12:30", () => {
    const now = at("14:12", 30);
    const f = traffic(stored("alpha", "24h", now), "24h", now);
    const pts = points(f);
    const b1400 = pts.find((p) => p.at === "2026-06-01T14:00:00.000Z")!;
    expect(b1400.requestRate).toMatchObject({ kind: "value", of: 8, minutes: 8, perMinute: 10 });
    // the bucket after it (14:15) has no settled minute yet
    expect(pts.at(-1)!.at).toBe("2026-06-01T14:00:00.000Z");
    const one = points(traffic(stored("alpha", "1h", now), "1h", now));
    expect(one.slice(-5).map((p) => p.at.slice(11, 16))).toEqual([
      "14:08",
      "14:09",
      "14:10",
      "14:11",
      "14:12",
    ]);
    for (const p of one.slice(-5)) {
      expect(p.requestRate).toEqual({ kind: "unavailable", reason: "pending" });
      expect(p.p95).toEqual({ kind: "unavailable", reason: "pending" });
      expect(p.errors5xx).toEqual({ kind: "unavailable", reason: "pending" });
    }
    expect(one.at(-6)!.requestRate).toMatchObject({ kind: "value", of: 1, minutes: 1 });
  });

  test("the settle time covers a normal run of the traefik collector, and says it is not a bound", () => {
    // A normal run, not a worst case: `WRITE_DEADLINE_MS` (the write is not aborted at it) and a
    // quiet log (`IDLE_CLOSE_MS`) are not covered, so a minute can still be stored after it settles.
    const c = traefikCollector({ path: undefined, store: {} as RollupStore });
    const normalRun = COMPLETE_LAG_MS + c.intervalMs * (1 + JITTER_FRACTION) + c.timeoutMs;
    expect(normalRun).toBe(3 * MIN + 56_000);
    expect(SERVICE_CHART_SETTLE_MS).toBeGreaterThanOrEqual(normalRun);
  });

  test("bucket states at every preset grain: gap, measured zero, not recorded, pending", () => {
    const now = at("14:12", 30);
    for (const range of SERVICE_RANGES) {
      const { bucketSeconds: b } = SERVICE_RANGE_SPECS[range];
      const grid = chartGrid(range, now);
      const idxBefore = grid.first + grid.buckets - 8; // a finished bucket, well before the settle line
      const start = new Date(idxBefore * b * 1000);
      const end = new Date((idxBefore + 1) * b * 1000);
      // requests 0 in every minute of the bucket, no other metric
      const zero = minutes("alpha", "requests", start, end, () => 0);
      const z = points(traffic(zero, range, now)).find((p) => p.at === start.toISOString())!;
      expect(z.requestRate).toMatchObject({ kind: "value", perMinute: 0 });
      expect(z.errors5xx).toEqual({ kind: "unavailable", reason: "no_samples" });
      // requests above 0 and no 5xx row: not recorded (requests > 0, 5xx a gap)
      const some = minutes("alpha", "requests", start, end, () => 3);
      const n = points(traffic(some, range, now)).find((p) => p.at === start.toISOString())!;
      expect(n.requestRate).toMatchObject({ kind: "value", perMinute: 3 });
      expect(n.errors5xx).toEqual({ kind: "unavailable", reason: "no_samples" });
      // settled minutes and no requests row at all: a gap, never 0
      const g = points(traffic(zero, range, now)).find(
        (p) => p.at === new Date((idxBefore - 1) * b * 1000).toISOString(),
      )!;
      expect(g.requestRate).toEqual({ kind: "unavailable", reason: "no_samples" });
      // the bucket still filling has no settled minute only when it began less than 5 min ago; the
      // coarse ones are partial ("so far"), never pending once a minute has settled
      const tail = points(traffic(zero, range, now)).at(-1)!;
      const lastOf = tail.requestRate.kind === "value" ? tail.requestRate.of : 0;
      expect(lastOf).toBeLessThanOrEqual(b / 60);
      for (const p of points(traffic(zero, range, now))) {
        if (p.requestRate.kind === "value")
          expect(p.requestRate.minutes).toBeLessThanOrEqual(p.requestRate.of);
      }
    }
  });

  test("p95 is the worst minute's and its minutes are the most samples of a router, as before", () => {
    const now = at("14:12", 30);
    const s = [
      ...minutes(
        "alpha",
        "latency_p95_ms",
        at("13:00"),
        at("13:10"),
        (m) => 100 + m.getUTCMinutes(),
      ),
      ...minutes("beta-router", "latency_p95_ms", at("13:00"), at("13:04"), () => 900),
    ];
    const p = points(
      traffic(s, "3d", now, { routerAliases: new Map([["beta-router", "alpha"]]) }),
    ).find((x) => x.at === "2026-06-01T13:00:00.000Z")!;
    expect(p.p95).toEqual({ kind: "value", ms: 900, minutes: 10 });
  });

  test("the rate is summed requests over observed minutes, not a sum of per-router means", () => {
    const now = at("14:12", 30);
    // 3 d grain: the 12:00 bucket. Router A 10/min for the hour, router B 60/min for its last 10 minutes.
    const s = [
      ...minutes("a", "requests", at("12:00"), at("13:00"), () => 10),
      ...minutes("b", "requests", at("12:50"), at("13:00"), () => 60),
    ];
    const t = buildService(
      snap({
        now,
        range: "3d",
        routerAliases: new Map([["b", "alpha"]]),
        chartRows: rowsOf(
          s.map((x) => ({ ...x, target: x.target === "a" ? "alpha" : x.target })),
          "3d",
          now,
        ),
      }),
      "prod",
    ).prod!.traffic;
    const p = points(t).find((x) => x.at === "2026-06-01T12:00:00.000Z")!;
    expect(p.requestRate).toMatchObject({ kind: "value", perMinute: 20, minutes: 60, of: 60 });
  });

  test("normal run and late storage, at each grain, mid-bucket and just after a boundary", () => {
    for (const now of [at("14:12", 30), at("14:15", 30)]) {
      for (const range of SERVICE_RANGES) {
        const pts = points(traffic(stored("alpha", range, now), range, now));
        for (const p of pts) {
          if (p.requestRate.kind === "value") {
            expect(p.requestRate.minutes).toBe(p.requestRate.of);
          } else {
            expect(p.requestRate).toEqual({ kind: "unavailable", reason: "pending" });
          }
        }
      }
    }
    // Removing one settled minute makes its bucket incomplete (filling or finished), putting it back
    // makes it whole, and removing an unsettled minute changes nothing.
    for (const now of [at("14:12", 30), at("14:15", 30)]) {
      for (const range of SERVICE_RANGES) {
        const { bucketSeconds: b } = SERVICE_RANGE_SPECS[range];
        const whole = stored("alpha", range, now);
        const wholePoints = points(traffic(whole, range, now));
        const filling = wholePoints.at(-1)!;
        for (const lost of [at("14:03"), at("13:41")]) {
          const bucketAt = new Date(Math.floor(lost.getTime() / 1000 / b) * b * 1000).toISOString();
          const finished = Date.parse(bucketAt) + b * 1000 <= now.getTime();
          const was = wholePoints.find((p) => p.at === bucketAt)!;
          expect(finished || bucketAt === filling.at).toBe(true);
          const without = whole.filter((x) => x.ts.getTime() !== lost.getTime());
          const holed = points(traffic(without, range, now)).find((p) => p.at === bucketAt)!;
          if (b === 60) {
            expect(holed.requestRate).toEqual({ kind: "unavailable", reason: "no_samples" });
          } else if (was.requestRate.kind === "value" && holed.requestRate.kind === "value") {
            expect(holed.requestRate.of).toBe(was.requestRate.of);
            expect(holed.requestRate.minutes).toBe(was.requestRate.of - 1);
          } else throw new Error("expected values");
          // a late write fills: the same samples back give the whole bucket again
          const lateWrite = whole.filter((x) => x.ts.getTime() === lost.getTime());
          expect(points(traffic([...without, ...lateWrite], range, now))).toEqual(wholePoints);
        }
        // an unsettled minute the collector has already stored: its removal changes nothing
        const unsettled = new Date(Math.floor(settleLine(now).getTime() / MIN) * MIN + MIN);
        expect(whole.some((x) => x.ts.getTime() === unsettled.getTime())).toBe(true);
        const noUnsettled = whole.filter((x) => x.ts.getTime() !== unsettled.getTime());
        expect(points(traffic(noUnsettled, range, now))).toEqual(wholePoints);
      }
    }
  });

  test("a quiet log: shaded gaps while it is silent, measured zeros once a line resumes", () => {
    // Last line 14:00:30: the clock closes minutes for IDLE_CLOSE_MS after it, less the lag.
    const lastStored =
      Math.floor((at("14:00", 30).getTime() + IDLE_CLOSE_MS - COMPLETE_LAG_MS) / MIN) * MIN;
    expect(new Date(lastStored).toISOString()).toBe("2026-06-01T14:08:00.000Z");
    // the resuming run's head-of-silence zeros start the minute after the last stored one (14:09) and
    // the silence was over IDLE_CLOSE_MS, so the gap's own cut is the same two minutes at the head
    const headZeros = [lastStored + MIN, lastStored + 2 * MIN];
    expect(headZeros.map((t) => new Date(t).toISOString().slice(11, 16))).toEqual([
      "14:09",
      "14:10",
    ]);
    const silent = [
      ...minutes("alpha", "requests", at("13:00"), new Date(lastStored + MIN), () => 5),
    ];
    const now = at("14:25", 30);
    const one = points(traffic(silent, "1h", now));
    const state = (hhmm: string, pts = one) =>
      pts.find((p) => p.at.slice(11, 16) === hhmm)!.requestRate;
    for (let m = 9; m <= 20; m++) {
      expect(state(`14:${String(m).padStart(2, "0")}`)).toEqual({
        kind: "unavailable",
        reason: "no_samples",
      });
    }
    for (let m = 21; m <= 25; m++) {
      expect(state(`14:${String(m).padStart(2, "0")}`)).toEqual({
        kind: "unavailable",
        reason: "pending",
      });
    }
    // A line at 14:26:10 (silence over 20 min): zeros for 14:09, 14:10 and 14:16 to 14:25.
    const later = at("14:35", 30);
    const resumed = [
      ...silent,
      ...[
        ...headZeros,
        ...Array.from({ length: 10 }, (_, i) => at("14:16").getTime() + i * MIN),
      ].map((t) => ({ target: "alpha", metric: "requests", ts: new Date(t), value: 0 })),
    ];
    const two = points(traffic(resumed, "1h", later));
    for (const m of [9, 10, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25]) {
      expect(state(`14:${String(m).padStart(2, "0")}`, two)).toMatchObject({
        kind: "value",
        perMinute: 0,
      });
    }
    for (let m = 11; m <= 15; m++) {
      expect(state(`14:${String(m).padStart(2, "0")}`, two)).toEqual({
        kind: "unavailable",
        reason: "no_samples",
      });
    }
    // A line at 14:15:10 (silence of 15 min): zeros for all of 14:09 to 14:14.
    const short = [
      ...silent,
      ...[9, 10, 11, 12, 13, 14].map((m) => ({
        target: "alpha",
        metric: "requests",
        ts: at(`14:${String(m).padStart(2, "0")}`),
        value: 0,
      })),
    ];
    const three = points(traffic(short, "1h", later));
    for (let m = 9; m <= 14; m++) {
      expect(state(`14:${String(m).padStart(2, "0")}`, three)).toMatchObject({
        kind: "value",
        perMinute: 0,
      });
    }
  });

  test("observed minutes at the 1 h and 15 min grains, one router and two, against a minute-by-minute model", () => {
    const now = at("12:12", 30);
    const alias = new Map([["beta-router", "alpha"]]);
    const run = (from: string, to: string, t = "alpha") =>
      minutes(t, "requests", at(from), at(to), () => 10);
    const scenarios: Record<string, { one: Sample[]; two: Sample[]; same: boolean }> = {
      leading: {
        one: run("10:37", "12:08"),
        two: [...run("10:37", "12:08"), ...run("11:10", "12:08", "beta-router")],
        same: true,
      },
      trailing: {
        one: run("09:00", "11:30"),
        two: [...run("09:00", "11:30"), ...run("10:00", "11:00", "beta-router")],
        same: true,
      },
      appears: {
        one: run("09:00", "12:08"),
        two: [...run("09:00", "12:08"), ...run("11:10", "12:08", "beta-router")],
        same: true,
      },
      disappears: {
        one: run("09:00", "12:08"),
        two: [...run("09:00", "12:08"), ...run("09:00", "10:30", "beta-router")],
        same: true,
      },
      // a minute missing for every router is missing in its bucket
      missing: {
        one: [...run("09:00", "11:20"), ...run("11:21", "12:08")],
        two: [
          ...run("09:00", "11:20"),
          ...run("11:21", "12:08"),
          ...run("11:00", "11:20", "beta-router"),
          ...run("11:21", "12:00", "beta-router"),
        ],
        same: true,
      },
    };
    type Seen =
      | { kind: "unavailable"; reason: "pending" | "no_samples" }
      | { kind: "value"; minutes: number; of: number };
    const model = (samples: Sample[], range: ServiceRange): Seen[] => {
      const byRouter = new Map<string, Set<number>>();
      for (const x of samples) {
        if (!byRouter.has(x.target)) byRouter.set(x.target, new Set());
        byRouter.get(x.target)!.add(x.ts.getTime());
      }
      const grid = chartGrid(range, now);
      const b = grid.bucketSeconds * 1000;
      return Array.from({ length: grid.buckets }, (_, i) => {
        const start = Date.parse(grid.from) + i * b;
        let of = 0;
        for (let t = start; t < start + b; t += MIN) if (t <= settleLine(now).getTime()) of += 1;
        let seen = 0;
        for (const set of byRouter.values()) {
          let n = 0;
          for (let t = start; t < start + b; t += MIN)
            if (set.has(t) && t <= settleLine(now).getTime()) n += 1;
          seen = Math.max(seen, n);
        }
        return of === 0
          ? { kind: "unavailable", reason: "pending" }
          : seen === 0
            ? { kind: "unavailable", reason: "no_samples" }
            : { kind: "value", minutes: seen, of };
      });
    };
    const shape = (pts: ChartPoint[]): Seen[] =>
      pts.map((p) =>
        p.requestRate.kind === "value"
          ? { kind: "value", minutes: p.requestRate.minutes, of: p.requestRate.of }
          : p.requestRate,
      );
    for (const range of ["3d", "24h"] as const) {
      for (const [name, sc] of Object.entries(scenarios)) {
        const oneP = points(traffic(sc.one, range, now, { routerAliases: alias }));
        const twoP = points(traffic(sc.two, range, now, { routerAliases: alias }));
        expect([name, range, shape(oneP)]).toEqual([name, range, model(sc.one, range)]);
        expect([name, range, shape(twoP)]).toEqual([name, range, model(sc.two, range)]);
        // a second router that appears or disappears changes no bucket's minutes or of
        if (sc.same) expect(shape(twoP)).toEqual(shape(oneP));
        // the same with the collector failed or stale: the points do not change
        for (const run of ["error", "unavailable"] as const) {
          const gated = traffic(sc.one, range, now, {
            routerAliases: alias,
            statuses: new Map([["traefik-rollup", collectorStatus("traefik-rollup", { run })]]),
          });
          expect(points(gated)).toEqual(oneP);
        }
        const stale = traffic(sc.one, range, now, {
          routerAliases: alias,
          statuses: new Map([
            ["traefik-rollup", collectorStatus("traefik-rollup", { stale: true })],
          ]),
        });
        expect(points(stale)).toEqual(oneP);
      }
    }
    // known answers: a service's only router first seen at 10:37 reads 23 of 60 for that hour, and
    // 8 of 15 for the quarter hour it began in; trailing gaps are pending where nothing has settled
    const at1h = points(traffic(scenarios.leading!.one, "3d", now, { routerAliases: alias }));
    expect(at1h.find((p) => p.at === "2026-06-01T10:00:00.000Z")!.requestRate).toMatchObject({
      minutes: 23,
      of: 60,
    });
    const at15 = points(traffic(scenarios.leading!.one, "24h", now, { routerAliases: alias }));
    expect(at15.find((p) => p.at === "2026-06-01T10:30:00.000Z")!.requestRate).toMatchObject({
      minutes: 8,
      of: 15,
    });
    expect(at15.at(-1)!.requestRate).toMatchObject({ kind: "value", of: 8 });
    const pending24 = points(traffic(scenarios.trailing!.one, "24h", at("12:02", 30), {}));
    expect(pending24.at(-1)!.requestRate).toEqual({ kind: "unavailable", reason: "pending" });
  });

  test("observed minutes: gaps, a router that appears or disappears, and a first seen at 10:37", () => {
    const now = at("12:12", 30);
    const a = (from: string, to: string, t = "alpha") =>
      minutes(t, "requests", at(from), at(to), () => 10);
    const bucket = (s: Sample[], hhmm: string) =>
      points(traffic(s, "3d", now, { routerAliases: new Map([["beta-router", "alpha"]]) })).find(
        (p) => p.at.slice(11, 16) === hhmm && p.at.startsWith("2026-06-01"),
      )!;
    // A leading gap: nothing before 10:37; the only router reads 23 of 60, and gaps before it.
    const lead = [...a("10:37", "12:00")];
    expect(bucket(lead, "10:00").requestRate).toMatchObject({ kind: "value", minutes: 23, of: 60 });
    expect(bucket(lead, "09:00").requestRate).toEqual({
      kind: "unavailable",
      reason: "no_samples",
    });
    expect(bucket(lead, "11:00").requestRate).toMatchObject({ kind: "value", minutes: 60, of: 60 });
    // a second router that covers the whole hour makes it 60 of 60, whenever the first appeared
    const two = [...a("10:37", "12:00"), ...a("10:00", "12:00", "beta-router")];
    expect(bucket(two, "10:00").requestRate).toMatchObject({ minutes: 60, of: 60 });
    // a minute missing for every router is missing in its bucket
    const hole = [...a("11:00", "11:20"), ...a("11:21", "12:00")];
    expect(bucket(hole, "11:00").requestRate).toMatchObject({ minutes: 59, of: 60 });
    // trailing gap: the settled part is a gap, the bucket with no settled minute is pending
    const tail = [...a("11:00", "11:30")];
    expect(bucket(tail, "11:00").requestRate).toMatchObject({ minutes: 30, of: 60 });
    expect(bucket(tail, "12:00").requestRate).toMatchObject({
      kind: "unavailable",
      reason: "no_samples",
    });
  });

  test("the chart's points do not depend on the collector's health; its reading carries the page's provenance", () => {
    const now = at("14:12", 30);
    const s = stored("alpha", "24h", now);
    const ok = buildService(
      snap({
        now,
        range: "24h",
        chartRows: rowsOf(s, "24h", now),
        trafficHours: [hourRow(now, 30_000)],
      }),
      "prod",
    ).prod!.traffic;
    const failed = buildService(
      snap({
        now,
        range: "24h",
        chartRows: rowsOf(s, "24h", now),
        trafficHours: [hourRow(now, 30_000)],
        statuses: new Map([
          ["traefik-rollup", collectorStatus("traefik-rollup", { run: "error" })],
        ]),
      }),
      "prod",
    ).prod!.traffic;
    const stale = buildService(
      snap({
        now,
        range: "24h",
        chartRows: rowsOf(s, "24h", now),
        trafficHours: [hourRow(now, 30_000)],
        statuses: new Map([["traefik-rollup", collectorStatus("traefik-rollup", { stale: true })]]),
      }),
      "prod",
    ).prod!.traffic;
    expect(points(failed)).toEqual(points(ok));
    expect(points(stale)).toEqual(points(ok));
    // `provenance` of the retained 24 h read's newest row, as `series24h` had it on main: the same
    // asOf, and stale when the collector's latest run failed or is itself stale
    const newest = hourRow(now, 30_000).last.toISOString();
    const marks = [ok, failed, stale].map((t) => ({
      asOf: (t.chart as { asOf: string }).asOf,
      stale: (t.chart as { stale: boolean }).stale,
    }));
    expect(marks).toEqual([
      { asOf: newest, stale: false },
      { asOf: newest, stale: true },
      { asOf: newest, stale: true },
    ]);
    // and stale by itself once the newest sample is older than two intervals, the collector ok
    const aged = buildService(
      snap({
        now,
        range: "24h",
        chartRows: rowsOf(s, "24h", now),
        trafficHours: [hourRow(now, 3 * MIN)],
      }),
      "prod",
    ).prod!.traffic;
    expect(aged.chart).toMatchObject({ kind: "value", stale: true });
    expect(points(aged)).toEqual(points(ok));
    for (const t of [ok, failed, stale]) {
      expect(t.chart).toMatchObject({
        kind: "value",
        // the mark every traffic figure of the page carries, from the retained 24 h read
        asOf: (t.wsUpgrades as { asOf: string }).asOf,
        stale: (t.wsUpgrades as { stale: boolean }).stale,
      });
    }
  });

  const hourRow = (now: Date, ageMs = 3 * MIN): TrafficHour => ({
    target: "alpha",
    metric: "requests",
    hourIdx: Math.floor(now.getTime() / 3_600_000),
    n: 60,
    max: 10,
    sum: 600,
    last: new Date(now.getTime() - ageMs),
  });

  test("the chart's reading, state by state", () => {
    const now = at("14:12", 30);
    const base = (over: Partial<ServiceSnapshot>) =>
      buildService(snap({ now, ...over }), "prod").prod!.traffic;
    expect(base({ statuses: statuses("probe", "docker", "ledger") }).chart).toMatchObject({
      kind: "not_wired",
    });
    // no rows, the gate closed: the gate's reading
    expect(
      base({
        statuses: new Map([
          ["traefik-rollup", collectorStatus("traefik-rollup", { run: "never" })],
        ]),
      }).chart,
    ).toMatchObject({ kind: "unavailable", reason: "collector_not_run" });
    for (const run of ["error", "unavailable"] as const) {
      expect(
        base({
          statuses: new Map([["traefik-rollup", collectorStatus("traefik-rollup", { run })]]),
        }).chart,
      ).toMatchObject({
        kind: "unavailable",
        reason: run === "error" ? "collector_error" : "collector_unavailable",
      });
    }
    // no rows, the gate open
    expect(base({}).chart).toMatchObject({ kind: "unavailable", reason: "not_in_source" });
    // rows in the 24 h read but none in a 1 h window: a value whose buckets are all gap or pending
    const only24 = base({ range: "1h", trafficHours: [hourRow(now)] });
    expect(only24.chart).toMatchObject({ kind: "value" });
    for (const p of points(only24)) {
      expect(p.requestRate.kind).toBe("unavailable");
    }
    expect(
      points(only24).some(
        (p) => p.requestRate.kind === "unavailable" && p.requestRate.reason === "no_samples",
      ),
    ).toBe(true);
    // rows in the 3 d window but none in the 24 h read: a value, while errorRate and wsUpgrades are main's
    const only3d = base({
      range: "3d",
      chartRows: rowsOf(
        minutes(
          "alpha",
          "requests",
          at("10:00", 0, "2026-05-30"),
          at("11:00", 0, "2026-05-30"),
          () => 2,
        ),
        "3d",
        now,
      ),
    });
    expect(only3d.chart).toMatchObject({ kind: "value" });
    expect(only3d.errorRate).toMatchObject({ kind: "unavailable", reason: "not_in_source" });
    expect(only3d.wsUpgrades).toMatchObject({ kind: "unavailable", reason: "not_in_source" });
  });

  test("nothing but the chart changes between presets", () => {
    const now = at("14:12", 30);
    const mk = (range: ServiceRange) =>
      buildService(
        snap({
          now,
          range,
          trafficHours: [hourRow(now)],
          chartRows: rowsOf(stored("alpha", range, now), range, now),
          ledger: {
            ts: new Date(now.getTime() - MIN),
            rows: [
              {
                subject: "alpha:prod",
                metric: "delivery_state",
                value: 1,
                labels: { service: "alpha", env: "prod" },
              },
            ],
          },
          reportedDeploys: [
            {
              reportedAtS: Math.floor(now.getTime() / 1000) - 5 * 3600,
              seen: new Date(now.getTime() - MIN),
            },
          ],
        }),
        "both",
      );
    const base = mk("24h");
    for (const range of SERVICE_RANGES) {
      const r = mk(range);
      const t = r.prod!.traffic;
      expect({
        p95: t.p95,
        rate: t.requestRate,
        err: t.errorRate,
        ws: t.wsUpgrades,
        cov: t.coverage,
      }).toEqual({
        p95: base.prod!.traffic.p95,
        rate: base.prod!.traffic.requestRate,
        err: base.prod!.traffic.errorRate,
        ws: base.prod!.traffic.wsUpgrades,
        cov: base.prod!.traffic.coverage,
      });
      expect(r.prod!.availability).toEqual(base.prod!.availability);
      expect(r.prod!.restarts).toEqual(base.prod!.restarts);
      expect(r.prod!.uptime).toEqual(base.prod!.uptime);
      expect(r.deploys).toEqual(base.deploys);
      expect(r.comparison).toEqual(base.comparison);
      expect(r.delivery).toEqual(base.delivery);
      expect(r.people).toEqual(base.people);
    }
  });

  describe("chartDeploys", () => {
    const now = at("14:12", 30);
    const ts = new Date(now.getTime() - MIN);
    const ledger = (service = "alpha"): ServiceSnapshot["ledger"] => ({
      ts,
      rows: [
        {
          subject: `${service}:prod`,
          metric: "delivery_state",
          value: 1,
          labels: { service, env: "prod" },
        },
      ],
    });
    const claim = (ageMs: number, seenMs = MIN) => ({
      reportedAtS: Math.floor((now.getTime() - ageMs) / 1000),
      seen: new Date(now.getTime() - seenMs),
    });
    const build = (range: ServiceRange, over: Partial<ServiceSnapshot>) =>
      buildService(snap({ now, range, ...over }), "prod");

    test("every state deploys has is a state chartDeploys has", () => {
      const statusesNoLedger = statuses("probe", "docker", "traefik-rollup");
      expect(build("3d", { statuses: statusesNoLedger }).chartDeploys).toMatchObject({
        kind: "not_wired",
      });
      const failed = new Map([
        ...statuses("probe", "docker", "traefik-rollup"),
        ["ledger", collectorStatus("ledger", { run: "error" })] as const,
      ]);
      expect(build("3d", { statuses: failed }).chartDeploys).toMatchObject({
        kind: "unavailable",
        reason: "collector_error",
      });
      for (const [run, reason] of [
        ["unavailable", "collector_unavailable"],
        ["never", "collector_not_run"],
      ] as const) {
        const gated = new Map([
          ...statuses("probe", "docker", "traefik-rollup"),
          ["ledger", collectorStatus("ledger", { run })] as const,
        ]);
        expect(build("3d", { statuses: gated }).chartDeploys).toMatchObject({
          kind: "unavailable",
          reason,
        });
      }
      expect(build("3d", {}).chartDeploys).toMatchObject({
        kind: "unavailable",
        reason: "no_samples",
      });
      expect(build("3d", { ledger: ledger() }).chartDeploys).toMatchObject({
        kind: "unavailable",
        reason: "no_samples",
      });
      expect(
        build("3d", { ledger: ledger("other"), reportedDeploys: [claim(3600_000)] }).chartDeploys,
      ).toMatchObject({
        kind: "unavailable",
        reason: "not_in_source",
      });
    });

    test("a claim 2 d old is a marker on 3 d and not on 24 h; the 24 h readings do not move", () => {
      const old = claim(2 * 86_400_000, 2 * 86_400_000);
      const three = build("3d", { ledger: ledger(), reportedDeploys: [old] });
      const day = build("24h", { ledger: ledger(), reportedDeploys: [old] });
      expect(three.chartDeploys).toMatchObject({
        kind: "value",
        value: { markers: [{ basis: "reported_claim" }] },
      });
      expect(day.chartDeploys).toMatchObject({ kind: "value", value: { markers: [] } });
      // last seen 2 d ago: the 24 h figures read as if the claim had not been read
      for (const r of [three, day]) {
        expect(r.deploys).toMatchObject({ kind: "unavailable", reason: "no_samples" });
        expect(r.comparison.kind === "value" ? r.comparison : null).toBeNull();
      }
    });

    test("deploys, lastReportedDeploy and the comparison are the same at every preset, a claim last seen 2 d ago included", () => {
      for (const seenMs of [MIN, 2 * 86_400_000]) {
        const over = { ledger: ledger(), reportedDeploys: [claim(2 * 86_400_000, seenMs)] };
        const base = build("24h", over);
        for (const range of SERVICE_RANGES) {
          const r = build(range, over);
          expect(r.deploys).toEqual(base.deploys);
          expect(r.comparison).toEqual(base.comparison);
          expect(r.delivery).toEqual(base.delivery);
        }
      }
    });

    test("a future claim is not a marker, and claims outside the window give a value with no marker", () => {
      const future = { reportedAtS: Math.floor(now.getTime() / 1000) + 3600, seen: ts };
      expect(
        build("3d", { ledger: ledger(), reportedDeploys: [future] }).chartDeploys,
      ).toMatchObject({ kind: "value", value: { markers: [] } });
      const outside = claim(10 * 86_400_000, MIN);
      expect(
        build("3d", { ledger: ledger(), reportedDeploys: [outside] }).chartDeploys,
      ).toMatchObject({ kind: "value", value: { markers: [] } });
    });

    test("a deploy 5 h old is a marker on 1 h only if inside: it is outside, and the window is named", () => {
      const r = build("1h", { ledger: ledger(), reportedDeploys: [claim(5 * 3600_000)] });
      expect(r.chartDeploys).toMatchObject({ value: { markers: [] } });
      expect(r.deploys).toMatchObject({ value: { markers: [{ basis: "reported_claim" }] } });
    });
  });
});
