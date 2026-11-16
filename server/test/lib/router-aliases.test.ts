import { describe, expect, test } from "bun:test";
import targets from "../../src/collector/collectors/probe-docker/targets.json";
import { buildOverview } from "../../src/overview/build";
import {
  parseRouterAliases,
  ROUTER_ALIASES,
  routersFeeding,
} from "../../src/overview/router-aliases";
import aliasRows from "../../src/overview/router-aliases.json";
import { attributedTo, latestKey } from "../../src/overview/shape";
import type { Snapshot, TrafficRow } from "../../src/overview/types";
import { buildService } from "../../src/services/build";
import type { ServiceSnapshot, TrafficHour } from "../../src/services/types";
import { checkAliases, readConfigRouters } from "../../src/overview/router-config";
import { collectorStatus } from "../support";

// Synthetic names throughout: `alpha` is a service, `alpha-public` an alias of it, `stray` a router
// that is in neither the table nor the target list.
const NOW = new Date("2026-06-01T12:30:00Z");
const FRESH = new Date(NOW.getTime() - 30_000);
const ALIASES = new Map([["alpha-public", "alpha"]]);

const statuses = (...names: string[]) =>
  new Map(names.map((n) => [n, collectorStatus(n, { intervalMs: 60_000 })]));

const row = (subject: string, metric: string, over: Partial<TrafficRow> = {}): TrafficRow => ({
  subject,
  metric,
  n: 60,
  max: 0,
  sum: 0,
  last: FRESH,
  ...over,
});

const overview = (
  traffic: TrafficRow[],
  aliases = ALIASES,
  st = statuses("probe", "traefik-rollup"),
) =>
  buildOverview(
    {
      now: NOW,
      statuses: st,
      targets: ["alpha", "beta"],
      mounts: [],
      latest: new Map(),
      probeHistory: [],
      traffic,
      routerAliases: aliases,
      ledger: null,
      diskDaily: new Map(),
    } satisfies Snapshot,
    "prod",
  );

const alphaBlock = (r: ReturnType<typeof overview>) =>
  r.services.find((s) => s.name === "alpha")!.prod!;

describe("the alias join", () => {
  test("an aliased router feeds its service's rate and p95 with the exact-name router", () => {
    const r = overview([
      row("alpha@docker", "requests", { sum: 60 * 10 }), // 10/min
      row("alpha-public@file", "requests", { sum: 60 * 4 }), // 4/min
      row("alpha@docker", "latency_p95_ms", { max: 120 }),
      row("alpha-public@file", "latency_p95_ms", { max: 300 }),
    ]);
    expect(alphaBlock(r).requestRate).toMatchObject({ kind: "value", value: { perMinute: 14 } });
    expect(alphaBlock(r).p95).toMatchObject({ kind: "value", value: { ms: 300 } });
  });

  test("the alias alone feeds the service, and without the table it does not", () => {
    const traffic = [row("alpha-public@file", "requests", { sum: 60 * 4 })];
    expect(alphaBlock(overview(traffic)).requestRate).toMatchObject({
      kind: "value",
      value: { perMinute: 4 },
    });
    expect(alphaBlock(overview(traffic, new Map())).requestRate).toMatchObject({
      kind: "unavailable",
      reason: "not_in_source",
    });
  });

  test("another service does not receive the alias's traffic", () => {
    const r = overview([row("alpha-public@file", "requests", { sum: 60 * 4 })]);
    const beta = r.services.find((s) => s.name === "beta")!.prod!;
    expect(beta.requestRate).toMatchObject({ kind: "unavailable", reason: "not_in_source" });
  });

  test("the provider suffix is not part of the key", () => {
    expect(attributedTo("alpha-public@docker", ALIASES)).toBe("alpha");
    expect(attributedTo("alpha-public@file", ALIASES)).toBe("alpha");
    expect(attributedTo("stray@file", ALIASES)).toBe("stray");
  });

  test("no prefix guessing: a router that merely starts with a service name is not attributed", () => {
    expect(attributedTo("alpha-admin@file", ALIASES)).toBe("alpha-admin");
    const r = overview([row("alpha-admin@file", "requests", { sum: 60 * 9 })]);
    expect(alphaBlock(r).requestRate).toMatchObject({ kind: "unavailable" });
  });
});

describe("the unattributed-router count", () => {
  test("counts routers in neither the table nor the target list, a known answer", () => {
    const r = overview([
      row("alpha@docker", "requests"),
      row("alpha-public@file", "requests"),
      row("alpha-public@file", "latency_p95_ms"),
      row("beta@file", "requests"),
      row("stray@file", "requests"),
      row("stray2@file", "requests"),
    ]);
    expect(r.traffic).toMatchObject({
      kind: "value",
      source: "traefik-rollup",
      value: { routers: 5, unattributed: 2 },
    });
  });

  test("zero unattributed is a measured value when routers were observed", () => {
    const r = overview([row("alpha-public@file", "requests")]);
    expect(r.traffic).toMatchObject({ kind: "value", value: { routers: 1, unattributed: 0 } });
  });

  test("an alias to something that is no target does not attribute", () => {
    const r = overview([row("ghost@file", "requests")], new Map([["ghost", "gone"]]));
    expect(r.traffic).toMatchObject({ value: { routers: 1, unattributed: 1 } });
  });

  test("no router samples is unavailable, never 0", () => {
    expect(overview([]).traffic).toMatchObject({ kind: "unavailable", reason: "no_samples" });
  });

  test("an unreadable or unregistered collector hides the count", () => {
    const failing = new Map([
      ["traefik-rollup", collectorStatus("traefik-rollup", { run: "unavailable" })],
    ]);
    expect(overview([row("stray@file", "requests")], ALIASES, failing).traffic).toMatchObject({
      kind: "unavailable",
      reason: "collector_unavailable",
    });
    expect(overview([row("stray@file", "requests")], ALIASES, new Map()).traffic).toMatchObject({
      kind: "not_wired",
    });
  });
});

describe("the Service drill-down", () => {
  const hour = (target: string, hourIdx: number, metric: string, sum: number): TrafficHour => ({
    target,
    metric,
    hourIdx,
    n: 60,
    max: sum / 60,
    sum,
    last: FRESH,
  });
  const nowHour = Math.floor(NOW.getTime() / 3_600_000);
  const snap = (over: Partial<ServiceSnapshot>): ServiceSnapshot => ({
    now: NOW,
    statuses: statuses("probe", "docker", "ledger", "traefik-rollup"),
    name: "alpha",
    targets: { prod: "alpha" },
    latest: new Map([
      [
        latestKey("alpha", "probe_state"),
        { subject: "alpha", metric: "probe_state", ts: FRESH, value: 0, labels: null },
      ],
    ]),
    probeHistory: new Map(),
    traffic: [],
    routerAliases: ALIASES,
    trafficHours: [],
    ledger: null,
    reportedDeploys: [],
    ...over,
  });

  test("the hourly series sums the aliased router into the service, a known answer", () => {
    const r = buildService(
      snap({
        traffic: [
          row("alpha@docker", "requests", { sum: 600 }),
          row("alpha-public@file", "requests", { sum: 240 }),
        ],
        trafficHours: [
          hour("alpha", nowHour, "requests", 600),
          hour("alpha-public", nowHour, "requests", 240),
          hour("stray", nowHour, "requests", 6000),
        ],
      }),
      "prod",
    );
    const t = r.prod!.traffic;
    expect(t.requestRate).toMatchObject({ kind: "value", value: { perMinute: 14 } });
    const points = (t.series24h as { value: Array<{ requestRate: { perMinute: number } }> }).value;
    expect(points[23]!.requestRate.perMinute).toBe(14);
  });

  test("an alias to a -dev target feeds the dev face, and both faces can carry aliases", () => {
    const aliases = new Map([
      ["alpha-public", "alpha"],
      ["alpha-dev-public", "alpha-dev"],
    ]);
    const r = buildService(
      snap({
        targets: { prod: "alpha", dev: "alpha-dev" },
        routerAliases: aliases,
        traffic: [
          row("alpha@docker", "requests", { sum: 600 }),
          row("alpha-public@file", "requests", { sum: 240 }),
          row("alpha-dev-public@file", "requests", { sum: 120 }),
        ],
        trafficHours: [
          hour("alpha", nowHour, "requests", 600),
          hour("alpha-public", nowHour, "requests", 240),
          hour("alpha-dev-public", nowHour, "requests", 120),
        ],
      }),
      "both",
    );
    const last = (t: { series24h: unknown }) =>
      (t.series24h as { value: Array<{ requestRate: { perMinute: number } }> }).value[23]!
        .requestRate.perMinute;
    expect(r.prod!.traffic.requestRate).toMatchObject({ value: { perMinute: 14 } });
    expect(last(r.prod!.traffic)).toBe(14);
    expect(r.dev!.traffic.requestRate).toMatchObject({ value: { perMinute: 2 } });
    expect(last(r.dev!.traffic)).toBe(2);
    expect(routersFeeding(["alpha", "alpha-dev"], aliases).sort()).toEqual([
      "alpha",
      "alpha-dev",
      "alpha-dev-public",
      "alpha-public",
    ]);
  });

  test("routersFeeding adds exactly the aliases of the asked names", () => {
    const aliases = new Map([
      ["alpha-public", "alpha"],
      ["beta-public", "beta"],
    ]);
    expect(routersFeeding(["alpha"], aliases)).toEqual(["alpha", "alpha-public"]);
    expect(routersFeeding(["alpha", "alpha-dev"], aliases)).toEqual([
      "alpha",
      "alpha-dev",
      "alpha-public",
    ]);
  });
});

describe("the checked-in table", () => {
  const names = new Set(targets.map((t) => t.name));

  test("every alias names a registered target and has a reason", () => {
    for (const r of aliasRows) {
      expect(names.has(r.service)).toBe(true);
      expect(r.reason.length).toBeGreaterThan(0);
    }
  });

  test("no alias router is itself a target name (the exact join already attributes it)", () => {
    for (const r of aliasRows) expect(names.has(r.router)).toBe(false);
  });

  test("an alias keyed by a target's own name is refused at parse time", () => {
    const row = { router: "alpha", service: "beta", reason: "x" };
    expect(() => parseRouterAliases([row], ["alpha", "beta"])).toThrow(/own name/);
    expect(parseRouterAliases([row], ["beta"]).get("alpha")).toBe("beta");
  });

  test("the loaded table is the file, and a router listed twice or with a suffix is refused", () => {
    expect(ROUTER_ALIASES.size).toBe(aliasRows.length);
    const dup = { router: "a", service: "b", reason: "c" };
    expect(() => parseRouterAliases([dup, dup])).toThrow(/duplicate/);
    expect(() => parseRouterAliases([{ ...dup, router: "a@file" }])).toThrow();
    expect(() => parseRouterAliases([{ ...dup, reason: "" }])).toThrow();
  });
});

describe("the router config check", () => {
  const yaml = `http:
  middlewares:
    keep:
      service: not-a-router
  routers:
    alpha:
      rule: x
      service: alpha
    alpha-public:
      rule: x
      service: "alpha"
    alpha-admin:
      service: blackhole
    stray:
      service: stray@file
  services:
    alpha:
      loadBalancer: {}
`;

  test("reads router names and their backend, and nothing outside routers:", () => {
    expect(readConfigRouters(yaml)).toEqual([
      { name: "alpha", service: "alpha" },
      { name: "alpha-public", service: "alpha" },
      { name: "alpha-admin", service: "blackhole" },
      { name: "stray", service: "stray" },
    ]);
  });

  test("a comment or blank line inside the routers block does not end it", () => {
    const y = `http:
  routers:
    one:
      service: one
  # a comment at section indent

    two:
      service: two
  services:
    one:
      service: not-a-router
`;
    expect(readConfigRouters(y).map((r) => r.name)).toEqual(["one", "two"]);
  });

  test("a router entry the scan cannot read fails loudly, never attaches to the previous router", () => {
    const y = `  routers:
    one:
      service: one
    "dotted.name":
      service: two
`;
    expect(() => readConfigRouters(y)).toThrow(/unreadable router entry/);
    expect(() => readConfigRouters("  routers:\n    a.b:\n      service: x\n")).toThrow(
      /unreadable/,
    );
  });

  test("a stale alias, a wrong service and the unattributed routers are reported", () => {
    const routers = readConfigRouters(yaml);
    const ok = checkAliases(routers, new Map([["alpha-public", "alpha"]]), ["alpha"]);
    expect(ok).toEqual({ stale: [], wrongService: [], unattributed: ["alpha-admin", "stray"] });
    const bad = checkAliases(
      routers,
      new Map([
        ["gone", "alpha"],
        ["alpha-admin", "alpha"],
      ]),
      ["alpha"],
    );
    expect(bad.stale).toEqual(["gone"]);
    expect(bad.wrongService).toEqual(["alpha-admin"]);
  });
});
