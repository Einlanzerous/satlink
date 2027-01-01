import { describe, expect, test } from "bun:test";
import { gateFor, sampleStaleLimitMs, COLLECTOR, type Gate } from "../../src/overview/gate";
import { trafficReadings, unattributedRouters } from "../../src/overview/readings";
import {
  TRAEFIK_COLLECTOR,
  TRAEFIK_INTERVAL_MS,
  TRAEFIK_TIMEOUT_MS,
} from "../../src/collector/collectors/traefik/index";
import { COMPLETE_LAG_MS, MINUTE_MS } from "../../src/collector/collectors/traefik/rollup";
import { JITTER_FRACTION } from "../../src/collector/scheduler";
import { METRIC } from "../../src/store/types";
import type { TrafficRow } from "../../src/overview/types";
import { collectorStatus } from "../support";

type Open = Extract<Gate, { open: true }>;

const T0 = Date.parse("2026-06-01T12:00:00Z");
const floorMinute = (ms: number) => Math.floor(ms / MINUTE_MS) * MINUTE_MS;

function traefikGate(over: Parameters<typeof collectorStatus>[1] = {}): Open {
  const g = gateFor(
    new Map([[TRAEFIK_COLLECTOR, collectorStatus(TRAEFIK_COLLECTOR, over)]]),
    TRAEFIK_COLLECTOR,
  );
  if (!g.open) throw new Error("gate closed");
  return g;
}

/** The newest sample the collector has stored after a run that started at `tick`: the last complete minute, stamped with its start. */
const newestAfterRun = (tick: number) => floorMinute(tick - COMPLETE_LAG_MS);

const row = (subject: string, metric: string, last: number): TrafficRow => ({
  subject,
  metric,
  n: 60,
  max: 10,
  sum: 60,
  last: new Date(last),
});

describe("traffic samples are stale by the collector's own completion lag", () => {
  test("a healthy collector is never stale, at any point between two ticks", () => {
    const worstNextWrite = TRAEFIK_INTERVAL_MS * (1 + JITTER_FRACTION) + TRAEFIK_TIMEOUT_MS;
    const g = traefikGate();
    let checked = 0;
    // Every phase of the tick within a minute; every second until the next run would replace the sample.
    for (let phase = 0; phase < 60; phase += 3) {
      const tick = T0 + phase * 1000;
      const newest = newestAfterRun(tick);
      for (let dt = 0; dt <= worstNextWrite; dt += 1000) {
        const now = new Date(tick + dt);
        const { requestRate, p95 } = trafficReadings(
          g,
          [
            row("web@docker", METRIC.requests, newest),
            row("web@docker", METRIC.latencyP95Ms, newest),
          ],
          "web",
          now,
          new Map(),
        );
        expect(requestRate.kind === "value" && requestRate.stale).toBe(false);
        expect(p95.kind === "value" && p95.stale).toBe(false);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  test("the unattributed-routers reading is not stale either", () => {
    const g = traefikGate();
    const tick = T0 + 30_000;
    const r = unattributedRouters(
      g,
      [row("web@docker", METRIC.requests, newestAfterRun(tick))],
      ["web"],
      new Map(),
      new Map(),
      new Date(tick + 100_000),
    );
    expect(r.kind === "value" && r.stale).toBe(false);
  });

  test("a stopped collector is stale once its newest sample passes the limit", () => {
    const g = traefikGate();
    const newest = newestAfterRun(T0);
    const limit = sampleStaleLimitMs(g);
    const at = (age: number) =>
      trafficReadings(
        g,
        [row("web@docker", METRIC.requests, newest)],
        "web",
        new Date(newest + age),
        new Map(),
      ).requestRate;
    const edge = at(limit);
    expect(edge.kind === "value" && edge.stale).toBe(false);
    const past = at(limit + 1);
    expect(past.kind === "value" && past.stale).toBe(true);
  });

  test("a collector that is overdue is stale whatever its newest sample's age", () => {
    const g = traefikGate({ stale: true });
    const newest = newestAfterRun(T0);
    const r = trafficReadings(
      g,
      [row("web@docker", METRIC.requests, newest)],
      "web",
      new Date(newest + COMPLETE_LAG_MS),
      new Map(),
    ).requestRate;
    expect(r.kind === "value" && r.stale).toBe(true);
  });

  test("a failing collector gives no reading at all", () => {
    const g = gateFor(
      new Map([[TRAEFIK_COLLECTOR, collectorStatus(TRAEFIK_COLLECTOR, { run: "error" })]]),
      TRAEFIK_COLLECTOR,
    );
    expect(g.open).toBe(false);
  });

  test("the limit is derived from the collector's constants and covers its worst healthy age", () => {
    const g = traefikGate();
    const worstHealthyAge =
      COMPLETE_LAG_MS +
      MINUTE_MS +
      TRAEFIK_INTERVAL_MS * (1 + JITTER_FRACTION) +
      TRAEFIK_TIMEOUT_MS;
    expect(sampleStaleLimitMs(g)).toBeGreaterThanOrEqual(worstHealthyAge);
  });

  test("other collectors keep two intervals", () => {
    for (const name of [COLLECTOR.probe, COLLECTOR.docker, COLLECTOR.ledger]) {
      const g = gateFor(new Map([[name, collectorStatus(name)]]), name);
      if (!g.open) throw new Error("gate closed");
      expect(sampleStaleLimitMs(g)).toBe(2 * g.intervalMs);
    }
  });
});

describe("a router that has gone silent is not added into a current reading", () => {
  test("a router silent past the limit is left out while another router of the service is current", () => {
    const g = traefikGate();
    const now = new Date(T0 + 100_000);
    const live = newestAfterRun(now.getTime());
    const gone = live - sampleStaleLimitMs(g) - MINUTE_MS;
    const rows: TrafficRow[] = [
      { ...row("web@docker", METRIC.requests, live), sum: 60 },
      { ...row("old-web@docker", METRIC.requests, gone), sum: 6000 },
      { ...row("web@docker", METRIC.latencyP95Ms, live), max: 40 },
      { ...row("old-web@docker", METRIC.latencyP95Ms, gone), max: 900 },
    ];
    const aliases = new Map([["old-web", "web"]]);
    const { requestRate, p95 } = trafficReadings(g, rows, "web", now, aliases);
    expect(requestRate.kind === "value" && requestRate.value.perMinute).toBe(1);
    expect(p95.kind === "value" && p95.value.ms).toBe(40);
    expect(requestRate.kind === "value" && requestRate.stale).toBe(false);
  });

  test("when every router is silent, all are kept and the reading is stale", () => {
    const g = traefikGate();
    const now = new Date(T0 + 3_600_000);
    const old = newestAfterRun(T0);
    const { requestRate } = trafficReadings(
      g,
      [row("web@docker", METRIC.requests, old)],
      "web",
      now,
      new Map(),
    );
    expect(requestRate.kind === "value" && requestRate.stale).toBe(true);
    expect(requestRate.kind === "value" && requestRate.value.perMinute).toBe(1);
  });
});
