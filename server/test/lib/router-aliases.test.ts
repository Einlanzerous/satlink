import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import targets from "../../src/collector/collectors/probe-docker/targets.json";
import { buildOverview } from "../../src/overview/build";
import {
  INTENTIONAL_ROUTERS,
  parseRouterAliases,
  parseRouterTable,
  ROUTER_ALIASES,
  routersFeeding,
} from "../../src/overview/router-aliases";
import aliasRows from "../../src/overview/router-aliases.json";
import { attributedTo, classifyRouter, latestKey } from "../../src/overview/shape";
import type { Snapshot, TrafficRow } from "../../src/overview/types";
import { buildService } from "../../src/services/build";
import type { ChartRow, ServiceSnapshot, TrafficHour } from "../../src/services/types";
import type { Traffic } from "@satlink/shared";
import { checkAliases, readConfigRouters } from "../../src/overview/router-config";
import { collectorStatus } from "../support";

// Synthetic names throughout: `alpha` is a service, `alpha-public` an alias of it, `stray` a router
// that is in neither the table nor the target list.
const NOW = new Date("2026-06-01T12:30:00Z");
const FRESH = new Date(NOW.getTime() - 30_000);
const ALIASES = new Map([["alpha-public", "alpha"]]);
const INTENTIONAL = new Map([
  ["lockout", "blackhole"],
  ["catchall", "blackhole"],
]);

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
  intentional: ReadonlyMap<string, string> = INTENTIONAL,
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
      intentionalRouters: intentional,
      ledger: null,
      llmUsage: null,
      diskDaily: new Map(),
      practices: null,
      evals: null,
      alerts: null,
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
      value: { routers: 5, unattributed: 2, intentional: 0 },
    });
  });

  test("known answer: 7 routers, 2 unattributed, 2 intentional, 3 attributed counted independently", () => {
    const names = ["alpha", "beta", "alpha-public", "lockout", "catchall", "stray", "stray2"];
    const r = overview(names.map((n) => row(`${n}@file`, "requests")));
    expect(r.traffic).toMatchObject({
      kind: "value",
      value: { routers: 7, unattributed: 2, intentional: 2 },
    });
    const known = new Set(["alpha", "beta"]);
    const attributed = names.filter(
      (n) => classifyRouter(`${n}@file`, ALIASES, INTENTIONAL, known) === "attributed",
    ).length;
    expect(attributed).toBe(3);
    expect(attributed + 2 + 2).toBe(7);
  });

  test("a second mixed fixture gives hard-coded known answers and the identity holds", () => {
    // Distinct names: alpha, alpha-public, beta (attributed 3); lockout declared, api by the
    // internal rule (intentional 2); ghost, ghost2 (unmapped 2). lockout spans two providers.
    const subjects = [
      "alpha@docker",
      "alpha-public@file",
      "lockout@file",
      "lockout@docker",
      "api@internal",
      "ghost@file",
      "ghost2@docker",
      "beta@file",
    ];
    const r = overview(subjects.map((sub) => row(sub, "requests")));
    expect(r.traffic).toMatchObject({
      value: { routers: 7, unattributed: 2, intentional: 2 },
    });
    expect(3 + 2 + 2).toBe(7);
  });

  test("zero is a measurement when every observed router is attributed or intentional", () => {
    const r = overview([row("lockout@file", "requests"), row("alpha@docker", "requests")]);
    expect(r.traffic).toMatchObject({
      kind: "value",
      value: { routers: 2, unattributed: 0, intentional: 1 },
    });
  });

  test("an intentional table with no observed routers is unavailable, not 0", () => {
    expect(overview([]).traffic).toMatchObject({ kind: "unavailable", reason: "no_samples" });
  });

  test("an unknown router is unmapped however many intentional rows exist; the provider is not part of a row key", () => {
    const r = overview([
      row("unknown@file", "requests"),
      row("lockout@file", "requests"),
      row("lockout@docker", "requests"),
    ]);
    expect(r.traffic).toMatchObject({ value: { routers: 2, unattributed: 1, intentional: 1 } });
  });

  test("provider internal is intentional by rule, extracted from the last @ segment", () => {
    const known = new Set(["alpha"]);
    const c = (sub: string) => classifyRouter(sub, ALIASES, INTENTIONAL, known);
    expect(c("api@internal")).toBe("intentional");
    expect(c("api@file")).toBe("unmapped");
    expect(c("api@internal@file")).toBe("unmapped");
    expect(c("alpha@internal")).toBe("attributed");
    expect(c("alpha-public@internal")).toBe("attributed");
  });

  test("one name on two providers counts once and the stricter result wins, in either order", () => {
    const a = row("ghost@internal", "requests");
    const b = row("ghost@file", "requests");
    for (const traffic of [
      [a, b],
      [b, a],
    ]) {
      expect(overview(traffic).traffic).toMatchObject({
        value: { routers: 1, unattributed: 1, intentional: 0 },
      });
    }
    const declared = overview([
      row("lockout@internal", "requests"),
      row("lockout@file", "requests"),
    ]);
    expect(declared.traffic).toMatchObject({
      value: { routers: 1, unattributed: 0, intentional: 1 },
    });
  });

  test("an intentional router feeds no service: the Overview rate and p95 are unchanged", () => {
    const base = [row("alpha@docker", "requests", { sum: 600 })];
    const withIntentional = [...base, row("lockout@file", "requests", { sum: 6000 })];
    expect(alphaBlock(overview(withIntentional)).requestRate).toEqual(
      alphaBlock(overview(base)).requestRate,
    );
    const beta = overview(withIntentional).services.find((s) => s.name === "beta")!.prod!;
    expect(beta.requestRate).toMatchObject({ kind: "unavailable", reason: "not_in_source" });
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
  // The chart's own rows at the 3 d preset, whose buckets are whole hours: one hour of 60 minutes.
  const bucket = (target: string, metric: string, sum: number): ChartRow => ({
    target,
    metric,
    bucket: nowHour - 1,
    n: 60,
    max: sum / 60,
    sum,
    last: FRESH,
  });
  const priorHour = (t: Traffic) =>
    (t.chart as { value: Array<{ requestRate: { perMinute: number } }> }).value.at(-2)!;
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
    range: "24h",
    chartRows: [],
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
        range: "3d",
        chartRows: [
          bucket("alpha", "requests", 600),
          bucket("alpha-public", "requests", 240),
          bucket("stray", "requests", 6000),
        ],
      }),
      "prod",
    );
    const t = r.prod!.traffic;
    expect(t.requestRate).toMatchObject({ kind: "value", value: { perMinute: 14 } });
    expect(priorHour(t).requestRate.perMinute).toBe(14);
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
        range: "3d",
        chartRows: [
          bucket("alpha", "requests", 600),
          bucket("alpha-public", "requests", 240),
          bucket("alpha-dev-public", "requests", 120),
        ],
      }),
      "both",
    );
    const last = (t: Traffic) => priorHour(t).requestRate.perMinute;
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

  test("an intentional router feeds no target's drill-down rate or chart", () => {
    const r = buildService(
      snap({
        traffic: [
          row("alpha@docker", "requests", { sum: 600 }),
          row("lockout@file", "requests", { sum: 6000 }),
        ],
        trafficHours: [
          hour("alpha", nowHour, "requests", 600),
          hour("lockout", nowHour, "requests", 6000),
        ],
        range: "3d",
        chartRows: [bucket("alpha", "requests", 600), bucket("lockout", "requests", 6000)],
      }),
      "prod",
    );
    const t = r.prod!.traffic;
    expect(t.requestRate).toMatchObject({ kind: "value", value: { perMinute: 10 } });
    expect(priorHour(t).requestRate.perMinute).toBe(10);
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
      if ("service" in r && r.service) expect(names.has(r.service)).toBe(true);
      expect(r.reason.length).toBeGreaterThan(0);
    }
  });

  test("the real table loads against the real targets: no intentional row names a target as router or backend", () => {
    const loaded = parseRouterTable(aliasRows, [...names]);
    expect(loaded.aliases.size + loaded.intentional.size).toBe(aliasRows.length);
    for (const [router, backend] of INTENTIONAL_ROUTERS) {
      expect(names.has(router)).toBe(false);
      expect(names.has(backend)).toBe(false);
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
    expect(ROUTER_ALIASES.size + INTENTIONAL_ROUTERS.size).toBe(aliasRows.length);
    const dup = { router: "a", service: "b", reason: "c" };
    expect(() => parseRouterAliases([dup, dup])).toThrow(/duplicate/);
    expect(() => parseRouterAliases([{ ...dup, router: "a@file" }])).toThrow();
    expect(() => parseRouterAliases([{ ...dup, reason: "" }])).toThrow();
  });
});

describe("intentional rows", () => {
  const ok = { router: "lockout", intentional: "blackhole", reason: "denied by design" };
  const targets = ["alpha", "beta"];

  test("a valid row loads into its own map, not the alias map", () => {
    const t = parseRouterTable(
      [ok, { router: "alpha-public", service: "alpha", reason: "x" }],
      targets,
    );
    expect(t.intentional.get("lockout")).toBe("blackhole");
    expect(t.aliases.has("lockout")).toBe(false);
    expect(t.aliases.get("alpha-public")).toBe("alpha");
    expect(t.intentional.has("alpha-public")).toBe(false);
  });

  test("a row with both service and intentional is refused with an explicit message", () => {
    expect(() => parseRouterTable([{ ...ok, service: "alpha" }], targets)).toThrow(
      /either mapped \(service\) or intentional, not both/,
    );
  });

  test("refusals: a target's own name, a target as backend, duplicates across kinds, no reason, @, unknown key", () => {
    expect(() => parseRouterTable([{ ...ok, router: "alpha" }], targets)).toThrow(/own name/);
    expect(() => parseRouterTable([{ ...ok, intentional: "beta" }], targets)).toThrow(
      /is a target/,
    );
    expect(() => parseRouterTable([ok, ok], targets)).toThrow(/duplicate/);
    expect(() =>
      parseRouterTable([ok, { router: "lockout", service: "alpha", reason: "x" }], targets),
    ).toThrow(/duplicate/);
    expect(() => parseRouterTable([{ ...ok, reason: "" }], targets)).toThrow();
    const { reason: _reason, ...noReason } = ok;
    expect(() => parseRouterTable([noReason], targets)).toThrow();
    expect(() => parseRouterTable([{ ...ok, router: "lockout@file" }], targets)).toThrow();
    expect(() => parseRouterTable([{ ...ok, extra: 1 }], targets)).toThrow();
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
    const ok = checkAliases(routers, new Map([["alpha-public", "alpha"]]), new Map(), ["alpha"]);
    expect(ok).toEqual({ stale: [], wrongService: [], unmapped: ["alpha-admin", "stray"] });
    const bad = checkAliases(
      routers,
      new Map([
        ["gone", "alpha"],
        ["alpha-admin", "alpha"],
      ]),
      new Map(),
      ["alpha"],
    );
    expect(bad.stale).toEqual(["gone"]);
    expect(bad.wrongService).toEqual(["alpha-admin"]);
  });

  const aliases = new Map([["alpha-public", "alpha"]]);
  const accounted = new Map([
    ["alpha-admin", "blackhole"],
    ["stray", "stray"],
  ]);

  test("a fully accounted config passes", () => {
    expect(checkAliases(readConfigRouters(yaml), aliases, accounted, ["alpha"])).toEqual({
      stale: [],
      wrongService: [],
      unmapped: [],
    });
  });

  test("a stale intentional row, a wrong declared backend and an unmapped router each fail", () => {
    const routers = readConfigRouters(yaml);
    expect(
      checkAliases(routers, aliases, new Map([...accounted, ["gone", "blackhole"]]), ["alpha"])
        .stale,
    ).toEqual(["gone"]);
    const wrong = checkAliases(
      routers,
      aliases,
      new Map([
        ["alpha-admin", "elsewhere"],
        ["stray", "stray"],
      ]),
      ["alpha"],
    );
    expect(wrong.wrongService).toEqual(["alpha-admin"]);
    const unmapped = checkAliases(routers, aliases, new Map([["alpha-admin", "blackhole"]]), [
      "alpha",
    ]);
    expect(unmapped.unmapped).toEqual(["stray"]);
  });

  test("a router with no service: line fails safe against a declared backend", () => {
    const y = "  routers:\n    noservice:\n      rule: x\n";
    const check = checkAliases(
      readConfigRouters(y),
      new Map(),
      new Map([["noservice", "blackhole"]]),
      [],
    );
    expect(check.wrongService).toEqual(["noservice"]);
  });

  describe("the verifier exit code over the real table", () => {
    const script = join(import.meta.dir, "../../src/overview/verify-router-aliases.ts");
    // A config in which every router is accounted for: each real target, mapped alias and
    // intentional row, forwarding where its row declares.
    const accounted = (): string => {
      const entries: Array<[string, string]> = [
        ...targets.map((t): [string, string] => [t.name, t.name]),
        ...[...ROUTER_ALIASES],
        ...[...INTENTIONAL_ROUTERS],
      ];
      return `http:\n  routers:\n${entries.map(([n, svc]) => `    ${n}:\n      service: ${svc}\n`).join("")}`;
    };
    const run = (yaml: string) => {
      const dir = mkdtempSync(join(tmpdir(), "routers-"));
      const file = join(dir, "routers.yml");
      writeFileSync(file, yaml);
      // The wiki drift check needs a compose block and the conf it mounts; synthetic, as above.
      const compose = join(dir, "docker-compose.yml");
      writeFileSync(
        compose,
        "services:\n  wiki:\n    image: nginx:1\n    volumes:\n      - ./nginx.conf:/etc/nginx/conf.d/default.conf:ro\n",
      );
      writeFileSync(join(dir, "nginx.conf"), "server {\n    listen 80;\n}\n");
      const out = Bun.spawnSync(["bun", script, file, compose], { stdout: "pipe", stderr: "pipe" });
      return { code: out.exitCode, err: out.stderr.toString() };
    };

    test("a fully accounted config exits 0", () => {
      expect(run(accounted())).toEqual({ code: 0, err: "" });
    });

    test("one extra unmapped router is the only reason for exit 1", () => {
      const out = run(`${accounted()}    zzz-nobody:\n      service: nowhere\n`);
      expect(out.code).toBe(1);
      expect(out.err).toBe("unmapped: zzz-nobody is no target, alias or intentional row\n");
    });
  });
});
