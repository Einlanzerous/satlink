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
                [H, 36],
                [X, 12],
                [U, 24],
              ],
              [
                [H, 36],
                [X, 12],
                [U, 24],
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
        probedSamples: 48,
        expectedSamples: 1440,
        coverage: 48 / 1440,
      },
    });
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
                [H, 1],
                [99, 9],
              ],
              [[H, 1]],
            ),
          ],
        ]),
      }),
      "prod",
    );
    expect(r.prod!.availability.h24).toMatchObject({ value: { percent: 100, probedSamples: 1 } });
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
