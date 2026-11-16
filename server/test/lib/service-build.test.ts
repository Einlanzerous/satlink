import { describe, expect, test } from "bun:test";
import { PROBE_STATE_CODES } from "@satlink/shared";
import { latestKey } from "../../src/overview/shape";
import { buildService } from "../../src/services/build";
import type { ServiceSnapshot } from "../../src/services/types";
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
    expect(r.prod!.traffic.series24h).toMatchObject({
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
