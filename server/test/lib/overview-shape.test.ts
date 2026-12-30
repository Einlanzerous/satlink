import { describe, expect, test } from "bun:test";
import { PROBE_STATE_CODES } from "@satlink/shared";
import { buildOverview } from "../../src/overview/build";
import {
  dailyDiskSeries,
  hourOf,
  routerName,
  splitTarget,
  worstState,
} from "../../src/overview/shape";
import type { Snapshot } from "../../src/overview/types";
import { latestKey } from "../../src/overview/shape";
import { collectorStatus } from "../support";

describe("the join keys", () => {
  test("a -dev target is the dev face of the service before it", () => {
    expect(splitTarget("switchyard-dev")).toEqual({ service: "switchyard", env: "dev" });
    expect(splitTarget("switchyard-frontend-dev")).toEqual({
      service: "switchyard-frontend",
      env: "dev",
    });
    expect(splitTarget("switchyard")).toEqual({ service: "switchyard", env: "prod" });
    // a bare "-dev" has no service in front of it
    expect(splitTarget("-dev")).toEqual({ service: "-dev", env: "prod" });
  });

  test("a router is named before its provider", () => {
    expect(routerName("argosy@file")).toBe("argosy");
    expect(routerName("argosy@docker")).toBe("argosy");
    expect(routerName("argosy")).toBe("argosy");
  });

  test("the worst state of an hour wins; unprobed only when nothing else was seen", () => {
    expect(worstState("healthy", "unreachable")).toBe("unreachable");
    expect(worstState("unhealthy", "healthy")).toBe("unhealthy");
    expect(worstState("unprobed", "healthy")).toBe("healthy");
  });
});

describe("dailyDiskSeries", () => {
  const row = (iso: string, mean: number) => ({
    hourStart: new Date(iso),
    n: 60,
    min: mean,
    max: mean,
    mean,
    weightedMean: null,
  });
  test("one point per UTC day: the day's last rolled hour", () => {
    const out = dailyDiskSeries([
      row("2026-05-02T20:00:00Z", 12),
      row("2026-05-01T03:00:00Z", 10),
      row("2026-05-01T22:00:00Z", 11),
    ]);
    expect(out.map((p) => [p.ts.toISOString(), p.usedBytes])).toEqual([
      ["2026-05-01T22:00:00.000Z", 11],
      ["2026-05-02T20:00:00.000Z", 12],
    ]);
  });
  test("no rollups is no points, not a zero point", () => {
    expect(dailyDiskSeries([])).toEqual([]);
  });
});

const NOW = new Date("2026-06-01T12:30:00Z");
const snapshot = (over: Partial<Snapshot>): Snapshot => ({
  now: NOW,
  statuses: new Map(),
  targets: ["svc"],
  mounts: [],
  latest: new Map(),
  probeHistory: [],
  traffic: [],
  routerAliases: new Map(),
  intentionalRouters: new Map(),
  ledger: null,
  llmUsage: null,
  diskDaily: new Map(),
  practices: null,
  evals: null,
  alerts: null,
  ...over,
});
const probeSample = (code: number) =>
  new Map([
    [
      latestKey("svc", "probe_state"),
      {
        subject: "svc",
        metric: "probe_state",
        ts: new Date(NOW.getTime() - 10_000),
        value: code,
        labels: null,
      },
    ],
  ]);

describe("buildOverview on hand-built snapshots", () => {
  test("a collector that is not registered is not_wired and names its ticket", () => {
    const r = buildOverview(snapshot({}), "prod");
    expect(r.banner).toMatchObject({ kind: "not_wired", ticket: "SATL-19" });
    expect(r.box.memory).toMatchObject({ kind: "not_wired", ticket: "SATL-20" });
    expect(r.box.containerMemory).toMatchObject({ kind: "not_wired", ticket: "SATL-45" });
  });

  test("a stored code this build does not know is unrecognised, never healthy", () => {
    const statuses = new Map([["probe", collectorStatus("probe")]]);
    const r = buildOverview(snapshot({ statuses, latest: probeSample(99) }), "prod");
    expect(r.services[0]!.prod!.status).toMatchObject({
      kind: "unavailable",
      reason: "unrecognised_value",
    });
    expect(r.banner).toMatchObject({ kind: "unavailable" });
  });

  test("only the unprobed code reads as unprobed, and it is not in the probed count", () => {
    const statuses = new Map([["probe", collectorStatus("probe")]]);
    const r = buildOverview(
      snapshot({ statuses, latest: probeSample(PROBE_STATE_CODES.unprobed) }),
      "prod",
    );
    expect(r.services[0]!.prod!.status.kind).toBe("unprobed");
    expect(r.banner).toMatchObject({
      value: {
        counts: { healthy: 0, probed: 0, unprobed: 1 },
        text: "0 of 0 probed healthy, 1 unprobed",
      },
    });
  });

  test("hours are UTC epoch hours", () => {
    expect(hourOf(new Date("1970-01-01T01:59:59Z"))).toBe(1);
  });
});

describe("the Traefik contract", () => {
  test("the gate names the collector the registry registers, and reads its metric names", async () => {
    const { buildCollectors } = await import("../../src/collector/registry");
    const { parseEnv } = await import("../../src/env");
    const { ACCESS_ENV } = await import("../access-fixture");
    const { COLLECTOR } = await import("../../src/overview/gate");
    const env = parseEnv({ ...ACCESS_ENV, DATABASE_URL: "postgres://localhost/x" });
    const names = buildCollectors({ env, db: {} as never }).map((c) => c.name);
    expect(names).toContain(COLLECTOR.traefik);
    expect(names).toContain(COLLECTOR.probe);
    expect(names).toContain(COLLECTOR.ledger);
    expect(names).toContain(COLLECTOR.docker);
  });

  test("a router subject is the logged RouterName, provider suffix included", () => {
    expect(routerName("traefik-dashboard@internal")).toBe("traefik-dashboard");
    expect(routerName("my-svc@docker")).toBe("my-svc");
  });
});
