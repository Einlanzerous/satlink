import { describe, expect, test } from "bun:test";
import { PROBE_METRIC, PROBE_STATE_CODES } from "@satlink/shared";

import { createProbeCollector } from "../../src/collector/collectors/probe-docker/probe";
import { buildOverview } from "../../src/overview/build";
import { latestKey } from "../../src/overview/shape";
import type { Snapshot } from "../../src/overview/types";
import { collectorStatus } from "../support";

// SATL-88 C3, C4 and C6 for the satlink self row, through the real buildOverview and the real
// probe collector. The self row is an ordinary probed target: these pin that it gets no
// special treatment on the way to the Overview (invariant 15).
const NOW = new Date("2026-06-01T12:30:00Z");
const INTERVAL = 60_000;
const sample = (code: number, ageMs: number) =>
  new Map([
    [
      latestKey("satlink", "probe_state"),
      {
        subject: "satlink",
        metric: "probe_state",
        ts: new Date(NOW.getTime() - ageMs),
        value: code,
        labels: null,
      },
    ],
  ]);
const snap = (over: Partial<Snapshot>): Snapshot => ({
  now: NOW,
  statuses: new Map([["probe", collectorStatus("probe", { intervalMs: INTERVAL })]]),
  targets: ["satlink"],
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

describe("the satlink self row in the Overview", () => {
  test("C3: a healthy sample older than 2 probe intervals is a stale value with its asOf", () => {
    const ageMs = 2 * INTERVAL + 5_000;
    const r = buildOverview(snap({ latest: sample(PROBE_STATE_CODES.healthy, ageMs) }), "prod");
    expect(r.services[0]!.prod!.status).toMatchObject({
      kind: "value",
      stale: true,
      asOf: new Date(NOW.getTime() - ageMs).toISOString(),
    });
  });

  test("C3: with the probe collector failing the row is unavailable, never the old healthy value", () => {
    for (const run of ["error", "unavailable"] as const) {
      const statuses = new Map([
        ["probe", collectorStatus("probe", { intervalMs: INTERVAL, run })],
      ]);
      const r = buildOverview(
        snap({ statuses, latest: sample(PROBE_STATE_CODES.healthy, 10_000) }),
        "prod",
      );
      const status = r.services[0]!.prod!.status;
      expect(status.kind).toBe("unavailable");
      expect(JSON.stringify(status)).not.toContain('"value"');
    }
  });

  test("C4: the real probe collector against a closed port stores unreachable, and that is what the Overview shows", async () => {
    const server = Bun.serve({ port: 0, fetch: () => new Response("x") });
    const port = server.port;
    await server.stop(true);
    const result = await createProbeCollector(
      {
        PROBE_TARGETS: JSON.stringify([
          { name: "satlink", url: `http://127.0.0.1:${port}/healthz` },
        ]),
      },
      { probeTimeoutMs: 2_000 },
    ).collect({ signal: new AbortController().signal });
    if (!("samples" in result)) throw new Error("expected samples");
    const state = result.samples.find((s) => s.metric === PROBE_METRIC.state)!;
    expect(state.value).toBe(PROBE_STATE_CODES.unreachable);

    // The earlier healthy sample is gone from `latest`: the newer unreachable one replaces it.
    const r = buildOverview(snap({ latest: sample(state.value, 1_000) }), "prod");
    expect(r.services[0]!.prod!.status).toMatchObject({ kind: "value", stale: false });
    expect(r.banner).toMatchObject({ kind: "value", value: { counts: { healthy: 0 } } });
  });

  test("C6: a self row with no sample yet is not unknown-as-healthy and is not counted healthy", () => {
    const r = buildOverview(snap({ latest: new Map() }), "prod");
    const status = r.services[0]!.prod!.status;
    expect(["unavailable", "unprobed"]).toContain(status.kind);
    const unprobed = buildOverview(
      snap({ latest: sample(PROBE_STATE_CODES.unprobed, 1_000) }),
      "prod",
    );
    expect(unprobed.services[0]!.prod!.status.kind).toBe("unprobed");
    expect(unprobed.banner).toMatchObject({
      value: { counts: { healthy: 0, probed: 0, unprobed: 1 } },
    });
  });
});
