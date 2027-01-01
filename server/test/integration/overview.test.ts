import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { BACKUP_RESULT, TRAFFIC_COVERAGE, type OverviewResponse } from "@satlink/shared";
import postgres from "postgres";
import { createApp } from "../../src/app";
import type { CollectorStatus } from "../../src/collector/status";
import { createDatabase } from "../../src/db";
import { runMigrations } from "../../src/lib/migrate";
import { createEvals } from "../../src/evals";
import { createOverview, OVERVIEW_CACHE_TTL_MS } from "../../src/overview/index";
import { rollupHour } from "../../src/store/rollup";
import { insertSamples, type SampleInput } from "../../src/store/samples";
import { clock, DAY_MS, HOUR_MS } from "../../src/store/types";
import {
  collectorStatus,
  EMPTY_SUMMARY,
  noCollectors,
  noServices,
  noPractices,
  noEvals,
  noBox,
  noDelivery,
  noAlerts,
} from "../support";
import { passingAccess } from "../access-fixture";

const url = process.env.DATABASE_URL_TEST!;
const sql = postgres(url, { max: 1 });
const database = createDatabase(url, { pingTimeoutMs: 2000 });
const { db } = database;

beforeAll(() => runMigrations(url));
beforeEach(async () => {
  await sql`truncate samples, hourly_rollups, collector_runs restart identity`;
});
const realNow = clock.now;
const NOW = new Date("2026-06-01T12:30:00Z");
beforeEach(() => {
  clock.now = () => NOW;
});
afterEach(() => {
  clock.now = realNow;
});
afterAll(async () => {
  await sql.end();
  await database.shutdown();
});

const ago = (ms: number) => new Date(NOW.getTime() - ms);
const MIN = 60_000;
/** How old alpha's seeded traffic is: past the Traefik collector's stale limit, so the seed is a stale series. */
const QUIET_MIN = 8;
const { access: ACCESS, headers: ASSERTION } = await passingAccess();
const TARGETS = ["alpha", "alpha-dev", "beta", "gamma", "delta", "epsilon"];
const MOUNTS = ["/data", "/"];

const s = (
  subject: string,
  metric: string,
  ts: Date,
  value: number,
  labels?: Record<string, unknown>,
): SampleInput => ({ subject, metric, ts, value, ...(labels ? { labels } : {}) });

// probe_state codes, shared/PROBE_STATE_CODES: unprobed 1, unreachable 2, unhealthy 3, healthy 4.
const probe = (t: string, ts: Date, code: number, labels?: Record<string, unknown>) =>
  s(t, "probe_state", ts, code, labels);

async function seed(): Promise<void> {
  const fresh = ago(30_000);
  const batch: SampleInput[] = [
    // alpha: healthy now, one unreachable minute two hours ago, healthy the hours around it
    probe("alpha", fresh, 4, { version: "v1.2", sha: "a".repeat(40) }),
    probe("alpha", ago(1 * HOUR_MS + 10 * MIN), 4),
    probe("alpha", ago(2 * HOUR_MS + 5 * MIN), 4),
    probe("alpha", ago(2 * HOUR_MS + 20 * MIN), 2, { cause: "timeout" }),
    probe("alpha", ago(3 * HOUR_MS), 4),
    probe("alpha-dev", fresh, 4, { version: "1.3" }),
    probe("beta", fresh, 3, { version: "0.9", cause: "http-503" }),
    probe("gamma", fresh, 1),
    probe("gamma", ago(1 * HOUR_MS + 30 * MIN), 1),
    probe("delta", fresh, 2, { cause: "connect-error" }),
    // a container that is not a probe target must not become a row
    s("stray", "container_restart_count", fresh, 7),
    // docker: a measured zero for alpha, three restarts on its dev variant
    s("alpha", "container_restart_count", fresh, 0, { container_id: "c1" }),
    s("alpha", "container_started_at_s", fresh, 1_780_000_000, { container_id: "c1" }),
    s("alpha-dev", "container_restart_count", fresh, 3, { container_id: "c2" }),
    // ledger: one run, one timestamp
    ...(() => {
      const t = ago(MIN);
      const state = (svc: string, env: string, version?: string) =>
        s(`${svc}:${env}`, "delivery_state", t, 1, {
          service: svc,
          env,
          ...(version ? { version } : {}),
        });
      return [
        state("alpha", "prod", "v1.2"),
        state("alpha", "dev", "1.3"),
        state("beta", "prod", "0.9"),
        state("beta", "dev", "0.9"),
        state("gamma", "prod"),
        s("alpha", "delivery_releases_ahead", t, 2, { service: "alpha" }),
        s("alpha", "delivery_ahead_since_ts", t, Math.floor(t.getTime() / 1000) - 6 * 86_400),
        s("beta", "delivery_releases_ahead", t, 0, { service: "beta" }),
        s("ledger", "delivery_services", t, 3),
      ];
    })(),
    // traefik: alpha's last minute is 8 minutes old (past the collector's stale limit), beta's router is idle
    ...[10, 20, 10, 20, 10, 20].map((r, i) =>
      s("alpha@docker", "requests", ago((QUIET_MIN + 5 - i) * MIN), r),
    ),
    ...[100, 200, 150, 120, 250, 90].map((p, i) =>
      s("alpha@docker", "latency_p95_ms", ago((QUIET_MIN + 5 - i) * MIN), p),
    ),
    s("alpha@docker", "ws_upgrades", ago(QUIET_MIN * MIN), 40),
    s("beta@file", "requests", ago(2 * MIN), 0),
    // container memory: one run, one timestamp. "unlimited" has no limit sample; "gone" is a series
    // from a container that stopped (an older run), which must not stay on the card.
    ...(() => {
      const t = ago(20_000);
      return [
        s("big", "container_mem_usage_bytes", t, 600, { container_id: "c1" }),
        s("big", "container_mem_limit_bytes", t, 1000, { container_id: "c1" }),
        s("unlimited", "container_mem_usage_bytes", t, 900, { container_id: "c2" }),
        s("gone", "container_mem_usage_bytes", ago(10 * MIN), 5, { container_id: "c3" }),
      ];
    })(),
    // host
    s("host:memory", "mem_used_bytes", fresh, 41),
    s("host:memory", "mem_total_bytes", fresh, 64),
    s("host:gpu", "gpu_mem_used_bytes", fresh, 18),
    s("host:gpu", "gpu_mem_total_bytes", fresh, 32),
    s("backup:restic", "backup_result", ago(MIN), BACKUP_RESULT.ok),
    s(
      "backup:restic",
      "backup_last_success_epoch_s",
      ago(MIN),
      Math.floor(NOW.getTime() / 1000) - 6 * 3600,
    ),
    s("backup:offsite", "backup_result", ago(MIN), BACKUP_RESULT.neverRun),
    s("host:/", "disk_used_bytes", fresh, 5),
    s("host:/", "disk_total_bytes", fresh, 10),
    s("host:/data", "disk_total_bytes", fresh, 1000),
    s("host:/data", "disk_device_id", fresh, 2049),
  ];
  // /data grows 10 per day over the 30 UTC days the store keeps raw, rolled up hourly
  for (let d = 0; d < 30; d++) {
    batch.push(
      s("host:/data", "disk_used_bytes", new Date(fresh.getTime() - d * DAY_MS), 400 - 10 * d),
    );
  }
  await insertSamples(db, batch);
  for (let d = 0; d < 30; d++) {
    await rollupHour(db, new Date(Math.floor((fresh.getTime() - d * DAY_MS) / HOUR_MS) * HOUR_MS));
  }
}

const allOk: CollectorStatus[] = [
  collectorStatus("probe"),
  collectorStatus("docker"),
  collectorStatus("container-memory"),
  collectorStatus("ledger", { intervalMs: 300_000 }),
  collectorStatus("traefik-rollup"),
  collectorStatus("host-disk:/data"),
  collectorStatus("host-disk:/", { run: "unavailable", reason: "secret detail /private/path" }),
  collectorStatus("host-memory"),
  collectorStatus("host-gpu"),
  collectorStatus("host-backup", { intervalMs: 300_000 }),
];

function appFor(statuses: CollectorStatus[], targets: readonly string[] = TARGETS) {
  const collectors = { ...noCollectors, list: async () => statuses };
  const evals = createEvals({ db, collectors, cacheTtlMs: 0 });
  return createApp({
    identity: { version: "dev", sha: null },
    probeDatabase: async () => true,
    collectors,
    overview: createOverview({
      alerts: noAlerts,
      db,
      collectors,
      targets,
      mounts: MOUNTS,
      practices: noPractices,
      evals,
    }),
    services: noServices,
    practices: noPractices,
    evals,
    box: noBox,
    delivery: noDelivery,
    alerts: noAlerts,
    access: ACCESS,
  });
}
const get = async (
  statuses: CollectorStatus[],
  query = "",
  targets: readonly string[] = TARGETS,
) => {
  const res = await appFor(statuses, targets).request(`/api/overview${query}`, {
    headers: ASSERTION,
  });
  expect(res.status).toBe(200);
  return (await res.json()) as OverviewResponse;
};

/** Paths of every numeric 0 in a response. A zero is a claim, so each one must be a measurement. */
function zeroPaths(v: unknown, path = ""): string[] {
  if (v === 0) return [path];
  if (Array.isArray(v)) return v.flatMap((x, i) => zeroPaths(x, `${path}[${i}]`));
  if (v && typeof v === "object") {
    return Object.entries(v).flatMap(([k, x]) => zeroPaths(x, path ? `${path}.${k}` : k));
  }
  return [];
}

describe("known answers over seeded samples", () => {
  test("banner, counts and KPIs", async () => {
    await seed();
    const r = await get(allOk);
    expect(r.env).toBe("prod");
    expect(r.banner).toMatchObject({
      kind: "value",
      source: "probe",
      stale: false,
      value: {
        counts: { healthy: 1, unhealthy: 1, unreachable: 1, unprobed: 1, noData: 1, probed: 3 },
        text: "1 of 3 probed healthy, 1 unprobed, 1 with no data",
      },
    });
    const kpi = r.kpis.servicesHealthy;
    if (kpi.kind !== "value") throw new Error("expected a value");
    expect(kpi.value).toMatchObject({ healthy: 1, probed: 3 });
    // 10 hourly points, oldest first. Only the last four hours have probe history.
    expect(kpi.value.trend.map((p) => (p.kind === "value" ? [p.healthy, p.probed] : null))).toEqual(
      [
        null,
        null,
        null,
        null,
        null,
        null,
        [1, 1], // 3 h ago: alpha healthy
        [0, 1], // 2 h ago: alpha's unreachable minute outweighs its healthy one
        [1, 1], // 1 h ago
        [1, 3], // now: alpha healthy, beta unhealthy, delta unreachable; gamma is not probed
      ],
    );
    expect(r.kpis.devAhead).toMatchObject({
      kind: "value",
      source: "ledger",
      stale: false,
      value: { ahead: 1, comparable: 2, oldestAgeS: 6 * 86_400 + 60 },
    });
    // Neither active-users collector is in `allOk`, so both of its readings are not wired.
    for (const k of ["argosy", "lyceum"] as const) {
      expect(r.kpis.activeUsers[k]).toMatchObject({ kind: "not_wired", ticket: "SATL-32" });
    }
    // The alerts source here throws (not under test): the tile is unavailable, never a 0.
    // `mtta` has nothing to measure until there is an acknowledgement.
    expect(r.kpis.openAlerts).toMatchObject({ kind: "unavailable", reason: "source_unreadable" });
    expect(r.kpis.mtta).toMatchObject({ kind: "not_wired", ticket: "SATL-9" });
    // The design's KPI row has no Practices or Evals tile: they are panels.
    expect(Object.keys(r.kpis).sort()).toEqual([
      "activeUsers",
      "devAhead",
      "mtta",
      "openAlerts",
      "servicesHealthy",
    ]);
    expect(r.panels.evals).toMatchObject({ kind: "not_wired", ticket: "SATL-163" });
    // The practices source here throws (not under test): the panel is unavailable, never a number.
    expect(r.panels.practiceCoverage).toMatchObject({
      kind: "unavailable",
      source: "practices",
      reason: "collector_error",
    });
  });

  test("service rows: identity as reported, docker, traffic with coverage, cells, dev chip", async () => {
    await seed();
    const r = await get(allOk);
    // attention first: unreachable, unhealthy, no data, unprobed, healthy
    expect(r.services.map((x) => x.name)).toEqual(["delta", "beta", "epsilon", "gamma", "alpha"]);
    const alpha = r.services.find((x) => x.name === "alpha")!;
    expect(alpha.dev).toBeUndefined();
    const p = alpha.prod!;
    expect(p.status).toMatchObject({ kind: "value", value: { state: "healthy", cause: null } });
    // the v prefix is kept, a missing sha is null, nothing is repaired
    expect(p.identity).toMatchObject({
      kind: "value",
      value: { version: "v1.2", sha: "a".repeat(40) },
    });
    expect(p.restarts).toMatchObject({ kind: "value", source: "docker", value: 0, stale: false });
    expect(p.startedAt).toMatchObject({
      kind: "value",
      value: new Date(1_780_000_000_000).toISOString(),
    });
    // worst minute p95 and mean requests per minute; the 8-minute-old series is shown, stale
    expect(p.p95).toMatchObject({
      kind: "value",
      source: "traefik-rollup",
      stale: true,
      asOf: ago(QUIET_MIN * MIN).toISOString(),
      value: { ms: 250, windowMinutes: 6 },
    });
    expect(p.requestRate).toMatchObject({
      kind: "value",
      value: { perMinute: 15, windowMinutes: 6 },
    });
    expect(p.coverage).toBe(TRAFFIC_COVERAGE);
    expect(TRAFFIC_COVERAGE).toContain(
      "Traefik-routed traffic only; LAN and tailnet hits are not counted",
    );
    // 24 hourly cells ending in the current hour; hours with no probe are gaps, never green
    expect(p.series24h).toHaveLength(24);
    expect(p.series24h.slice(-4).map((c) => (c.kind === "value" ? c.state : c.kind))).toEqual([
      "healthy",
      "unreachable",
      "healthy",
      "healthy",
    ]);
    expect(p.series24h[0]).toMatchObject({ kind: "unavailable", reason: "no_samples" });
    expect(alpha.devChip).toMatchObject({
      kind: "value",
      value: {
        releasesAhead: 2,
        devVersion: "1.3",
        aheadSince: new Date(
          Math.floor(ago(MIN).getTime() / 1000) * 1000 - 6 * 86_400_000,
        ).toISOString(),
      },
    });

    const beta = r.services.find((x) => x.name === "beta")!.prod!;
    expect(beta.status).toMatchObject({ value: { state: "unhealthy", cause: "http-503" } });
    // an idle router: zero requests is measured, but there is no p95 to claim
    expect(beta.requestRate).toMatchObject({ kind: "value", value: { perMinute: 0 } });
    expect(beta.p95).toMatchObject({ kind: "unavailable", reason: "no_samples" });
    expect(r.services.find((x) => x.name === "beta")!.devChip).toMatchObject({
      value: { releasesAhead: 0, aheadSince: null },
    });
  });

  test("a service present in one source and not another keeps its row, with the gap named", async () => {
    await seed();
    const r = await get(allOk);
    const epsilon = r.services.find((x) => x.name === "epsilon")!;
    // no probe sample at all: not healthy, not anything else
    expect(epsilon.prod!.status).toMatchObject({ kind: "unavailable", reason: "no_samples" });
    expect(epsilon.prod!.restarts).toMatchObject({ kind: "unavailable", reason: "not_in_source" });
    expect(epsilon.prod!.p95).toMatchObject({ kind: "unavailable", reason: "not_in_source" });
    expect(epsilon.devChip).toMatchObject({ kind: "unavailable", reason: "not_in_source" });
    // in the ledger but with only prod observed
    expect(r.services.find((x) => x.name === "gamma")!.devChip).toMatchObject({
      kind: "unavailable",
      reason: "not_comparable",
    });
    // a container that is no probe target is not a row
    expect(r.services.map((x) => x.name)).not.toContain("stray");
  });

  test("an unprobed service is never counted healthy", async () => {
    await seed();
    const r = await get(allOk);
    const gamma = r.services.find((x) => x.name === "gamma")!.prod!;
    expect(gamma.status.kind).toBe("unprobed");
    expect(gamma.series24h.filter((c) => c.kind === "unprobed")).toHaveLength(2);
    if (r.banner.kind !== "value") throw new Error("expected a value");
    expect(r.banner.value.counts.healthy).toBe(1);
    expect(r.banner.value.counts.unprobed).toBe(1);
    expect(r.banner.value.counts.probed).toBe(3);
  });

  test("the box card: disk fill forecast from rollups, memory, GPU, backup, container memory", async () => {
    await seed();
    const { box } = await get(allOk);
    const data = box.disks[0]!.reading;
    if (data.kind !== "value") throw new Error("expected a value");
    expect(data.source).toBe("host-disk:/data");
    expect(data.value).toMatchObject({
      mount: "/data",
      usedBytes: 400,
      totalBytes: 1000,
      usedFraction: 0.4,
      deviceId: 2049,
    });
    // 30 days of +10/day ending at 400 of 1000: 60 days to full
    expect(data.value.forecast.kind).toBe("days_to_full");
    if (data.value.forecast.kind === "days_to_full") {
      expect(data.value.forecast.days).toBeCloseTo(60, 5);
    }
    // a collector whose run was unavailable reports the class, not its reason
    expect(box.disks[1]!.reading).toMatchObject({
      kind: "unavailable",
      source: "host-disk:/",
      reason: "collector_unavailable",
    });
    expect(box.memory).toMatchObject({ kind: "value", value: { usedBytes: 41, totalBytes: 64 } });
    expect(box.gpu).toMatchObject({
      kind: "value",
      value: { cards: [{ card: "card0", usedBytes: 18, totalBytes: 32 }] },
    });
    expect(box.backup).toMatchObject({
      kind: "value",
      value: {
        destinations: [
          { destination: "offsite", result: "neverRun", lastSuccessAt: null, ageS: null },
          { destination: "restic", result: "ok", ageS: 6 * 3600 },
        ],
      },
    });
    expect(box.containerMemory).toMatchObject({
      kind: "value",
      source: "container-memory",
      value: {
        containers: [
          { name: "unlimited", usedBytes: 900, limitBytes: null },
          { name: "big", usedBytes: 600, limitBytes: 1000 },
        ],
      },
    });
  });

  test("container memory: unavailable collector, no samples, and not registered are three different readings", async () => {
    await seed();
    const without = allOk.filter((c) => c.name !== "container-memory");
    expect((await get(without)).box.containerMemory).toMatchObject({
      kind: "not_wired",
      ticket: "SATL-45",
    });
    const down = [
      ...without,
      collectorStatus("container-memory", { run: "unavailable", reason: "secret /private/path" }),
    ];
    const r = (await get(down)).box.containerMemory;
    expect(r).toMatchObject({ kind: "unavailable", reason: "collector_unavailable" });
    expect(JSON.stringify(r)).not.toContain("private");
    await sql`delete from samples where metric like 'container_mem_%'`;
    expect((await get(allOk)).box.containerMemory).toMatchObject({
      kind: "unavailable",
      reason: "no_samples",
    });
  });

  test("a short disk history is a value, not an error", async () => {
    await seed();
    await sql`delete from hourly_rollups where subject = 'host:/data' and hour_start < ${ago(5 * DAY_MS).toISOString()}`;
    const data = (await get(allOk)).box.disks[0]!.reading;
    if (data.kind !== "value") throw new Error("expected a value");
    expect(data.value.forecast).toEqual({ kind: "not_enough_history", daysOfHistory: 5 });
  });

  test("every numeric zero is a measurement the test can name", async () => {
    await seed();
    const zeros = zeroPaths(await get(allOk));
    // Each is a measurement: an hour with an unreachable minute (0 healthy of 1 probed), beta in
    // sync with prod, beta's idle router, alpha's docker restart count and nothing stale.
    expect(zeros.sort()).toEqual([
      "banner.value.counts.stale",
      "kpis.servicesHealthy.value.trend[7].healthy",
      "services[1].devChip.value.releasesAhead",
      "services[1].prod.requestRate.value.perMinute",
      "services[4].prod.restarts.value",
      // both seeded routers are targets: zero unattributed and zero intentional are measurements
      "traffic.value.intentional",
      "traffic.value.unattributed",
    ]);
  });

  test("a router in neither the table nor the target list is counted, and an aliased one is not", async () => {
    await seed();
    await insertSamples(db, [
      s("alpha-public@file", "requests", ago(2 * MIN), 4),
      s("stray@file", "requests", ago(2 * MIN), 1),
    ]);
    const collectors = { ...noCollectors, list: async () => allOk };
    const overview = createOverview({
      alerts: noAlerts,
      db,
      collectors,
      targets: TARGETS,
      mounts: MOUNTS,
      practices: noPractices,
      evals: noEvals,
      routerAliases: new Map([["alpha-public", "alpha"]]),
    });
    // The seed's own routers are whatever it wrote; only the two added here are this test's claim.
    const [counted] = await sql<{ n: number }[]>`
      select count(distinct split_part(subject, '@', 1))::int as n from samples
      where metric in ('requests', 'latency_p95_ms') and subject not in ('alpha-public@file', 'stray@file')`;
    expect((await overview("prod")).traffic).toMatchObject({
      kind: "value",
      value: { routers: counted!.n + 2, unattributed: 1 },
    });
  });

  test("an intentional router is counted apart from an unmapped one, and no name leaves the server", async () => {
    await seed();
    await insertSamples(db, [
      s("lockout@file", "requests", ago(2 * MIN), 4),
      s("stray@file", "requests", ago(2 * MIN), 1),
    ]);
    const collectors = { ...noCollectors, list: async () => allOk };
    const overview = createOverview({
      alerts: noAlerts,
      db,
      collectors,
      targets: TARGETS,
      mounts: MOUNTS,
      practices: noPractices,
      evals: noEvals,
      routerAliases: new Map(),
      routerIntentional: new Map([["lockout", "blackhole-backend"]]),
    });
    const [counted] = await sql<{ n: number }[]>`
      select count(distinct split_part(subject, '@', 1))::int as n from samples
      where metric in ('requests', 'latency_p95_ms') and subject not in ('lockout@file', 'stray@file')`;
    const res = await overview("prod");
    expect(res.traffic).toMatchObject({
      kind: "value",
      value: { routers: counted!.n + 2, unattributed: 1, intentional: 1 },
    });
    const json = JSON.stringify(res);
    expect(json).not.toContain("lockout");
    expect(json).not.toContain("blackhole-backend");
  });
});

describe("staleness", () => {
  test("a collector that has not run within 2 intervals marks its values stale, still shown", async () => {
    await seed();
    const r = await get(allOk.map((c) => (c.name === "docker" ? { ...c, stale: true } : c)));
    const p = r.services.find((x) => x.name === "alpha")!.prod!;
    expect(p.restarts).toMatchObject({ kind: "value", value: 0, stale: true });
    expect(p.status).toMatchObject({ kind: "value", stale: false });
  });

  test("a sample older than 2 intervals is stale on its own", async () => {
    await seed();
    clock.now = () => new Date(NOW.getTime() + 3 * MIN);
    const r = await get(allOk);
    expect(r.banner).toMatchObject({ kind: "value", stale: true, asOf: ago(30_000).toISOString() });
  });
});

describe("collectors that cannot read", () => {
  test("failing, unavailable, never-run and unregistered collectors yield no value and no zero", async () => {
    await seed();
    const statuses = [
      collectorStatus("probe", { run: "error", reason: "ECONNREFUSED 10.0.0.9 token=abc" }),
      collectorStatus("docker", { run: "unavailable", reason: "socket /var/run/x" }),
      collectorStatus("ledger", { run: "never" }),
      collectorStatus("host-disk:/data", { run: "error" }),
      collectorStatus("host-disk:/", { run: "error" }),
      collectorStatus("host-memory", { run: "unavailable" }),
      collectorStatus("host-gpu", { run: "unavailable" }),
      collectorStatus("host-backup", { run: "error" }),
      // traefik-rollup is not registered at all
    ];
    const r = await get(statuses);
    expect(r.banner).toMatchObject({
      kind: "unavailable",
      reason: "collector_error",
      source: "probe",
    });
    expect(r.kpis.servicesHealthy.kind).toBe("unavailable");
    expect(r.kpis.devAhead).toMatchObject({ kind: "unavailable", reason: "collector_not_run" });
    const row = r.services.find((x) => x.name === "alpha")!;
    expect(row.prod!.status).toMatchObject({ kind: "unavailable", reason: "collector_error" });
    expect(row.prod!.restarts).toMatchObject({
      kind: "unavailable",
      reason: "collector_unavailable",
    });
    expect(row.prod!.p95).toMatchObject({ kind: "not_wired", ticket: "SATL-21" });
    expect(row.devChip.kind).toBe("unavailable");
    expect(r.box.memory.kind).toBe("unavailable");
    expect(r.box.gpu.kind).toBe("unavailable");
    expect(r.box.backup.kind).toBe("unavailable");
    expect(zeroPaths(r)).toEqual([]);
    // fixed strings: no run reason, host, path or token reaches the response
    const text = JSON.stringify(r);
    for (const leak of ["ECONNREFUSED", "10.0.0.9", "token=abc", "/var/run/x"]) {
      expect(text).not.toContain(leak);
    }
  });

  test("an empty store with every collector fine reads as no data, never as zero", async () => {
    const r = await get(allOk);
    expect(r.banner).toMatchObject({ kind: "unavailable", reason: "no_samples" });
    expect(r.box.memory).toMatchObject({ kind: "unavailable", reason: "no_samples" });
    expect(zeroPaths(r)).toEqual([]);
  });
});

describe("the env toggle", () => {
  test("prod, dev and both select the probe targets and the blocks of each row", async () => {
    await seed();
    const prod = await get(allOk);
    const dev = await get(allOk, "?env=dev");
    const both = await get(allOk, "?env=both");
    expect(prod.services.every((x) => x.prod && !x.dev)).toBe(true);
    expect(dev.services.map((x) => x.name)).toEqual(["alpha"]);
    expect(dev.services[0]!.dev).toMatchObject({ target: "alpha-dev", restarts: { value: 3 } });
    expect(dev.services[0]!.prod).toBeUndefined();
    expect(dev.banner).toMatchObject({ value: { counts: { healthy: 1, probed: 1, unprobed: 0 } } });
    expect(both.services.find((x) => x.name === "alpha")).toMatchObject({
      prod: { target: "alpha" },
      dev: { target: "alpha-dev" },
    });
    expect(both.banner).toMatchObject({ value: { counts: { healthy: 2, probed: 4 } } });
    // the dev chip is the ledger's, whatever the env
    expect(dev.services[0]!.devChip.kind).toBe("value");
  });

  test("anything else is a 400", async () => {
    const res = await appFor(allOk).request("/api/overview?env=staging", {
      headers: ASSERTION,
    });
    expect(res.status).toBe(400);
  });
});

describe("the route sits behind the fail-closed gate", () => {
  test("403 with no assertion, with only a bearer, and with a junk one; 200 with a valid assertion", async () => {
    await seed();
    const app = appFor(allOk);
    expect((await app.request("/api/overview")).status).toBe(403);
    expect(
      (await app.request("/api/overview", { headers: { authorization: "Bearer x" } })).status,
    ).toBe(403);
    expect(
      (await app.request("/api/overview", { headers: { "Cf-Access-Jwt-Assertion": "junk" } }))
        .status,
    ).toBe(403);
    // No Authorization header: the assertion alone admits.
    expect((await app.request("/api/overview", { headers: ASSERTION })).status).toBe(200);
  });

  test("a store failure is a 503 that says nothing about the cause", async () => {
    const app = createApp({
      identity: { version: "dev", sha: null },
      probeDatabase: async () => true,
      collectors: { ...noCollectors, summary: async () => EMPTY_SUMMARY },
      services: noServices,
      practices: noPractices,
      evals: noEvals,
      box: noBox,
      delivery: noDelivery,
      alerts: noAlerts,
      overview: async () => {
        throw new Error("password authentication failed for user");
      },
      access: ACCESS,
    });
    const res = await app.request("/api/overview", {
      headers: ASSERTION,
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "overview unavailable" });
  });
});

describe("a router that has gone quiet", () => {
  const router = (name: string, at: Date, requests: number[], p95: number[]) =>
    requests.flatMap((r, i) => [
      s(name, "requests", new Date(at.getTime() - i * MIN), r),
      s(name, "latency_p95_ms", new Date(at.getTime() - i * MIN), p95[i]!),
    ]);

  test("is left out of the sum while another router of the service is current", async () => {
    await seed();
    await insertSamples(db, [
      ...router("alpha@fresh", ago(30_000), [30, 30], [40, 60]),
      // gone 20 hours ago, busy then
      ...router("alpha@gone", ago(20 * HOUR_MS), [100, 100, 100], [900, 900, 900]),
    ]);
    const p = (await get(allOk)).services.find((x) => x.name === "alpha")!.prod!;
    // seed()'s own alpha router is 8 minutes old, past the stale limit, so it is out of the sum too
    expect(p.requestRate).toMatchObject({
      kind: "value",
      stale: false,
      asOf: ago(30_000).toISOString(),
      value: { perMinute: 30, windowMinutes: 2 },
    });
    expect(p.p95).toMatchObject({ kind: "value", stale: false, value: { ms: 60 } });
  });

  test("when no router is current the reading is stale, from the newest", async () => {
    await seed();
    await insertSamples(db, router("alpha@gone", ago(20 * HOUR_MS), [100, 100], [900, 900]));
    const p = (await get(allOk)).services.find((x) => x.name === "alpha")!.prod!;
    expect(p.requestRate).toMatchObject({
      kind: "value",
      stale: true,
      asOf: ago(QUIET_MIN * MIN).toISOString(),
      value: { perMinute: 15 + 100 },
    });
    expect(p.p95).toMatchObject({ stale: true, value: { ms: 900 } });
  });
});

describe("the banner's severity, stale count and headline", () => {
  const banner = async (targets: string[], statuses = allOk, query = "") => {
    const r = await get(statuses, query, targets);
    if (r.banner.kind !== "value") throw new Error("expected a value");
    return r.banner.value;
  };

  test("down when a service is unreachable, with the worst service named", async () => {
    await seed();
    const b = await banner(TARGETS);
    expect(b.severity).toBe("down");
    expect(b.worst).toEqual({ service: "delta", env: "prod", state: "unreachable" });
    expect(b.counts.stale).toBe(0);
  });

  test("degraded when one is unhealthy and none unreachable", async () => {
    await seed();
    const b = await banner(["alpha", "beta"]);
    expect(b.severity).toBe("degraded");
    expect(b.worst).toEqual({ service: "beta", env: "prod", state: "unhealthy" });
  });

  test("ok only when every service is probed, healthy and current; unprobed is only text", async () => {
    await seed();
    const b = await banner(["alpha", "gamma"]);
    expect(b.severity).toBe("ok");
    expect(b.worst).toBeUndefined();
    expect(b.text).toBe("1 of 1 probed healthy, 1 unprobed");
  });

  test("unknown when a service has no data, when nothing is probed, and when the data is stale", async () => {
    await seed();
    expect((await banner(["alpha", "epsilon"])).severity).toBe("unknown");
    expect((await banner(["gamma"])).severity).toBe("unknown");
    const stale = await banner(
      ["alpha"],
      allOk.map((c) => (c.name === "probe" ? { ...c, stale: true } : c)),
    );
    expect(stale).toMatchObject({ severity: "unknown", counts: { healthy: 1, stale: 1 } });
    expect(stale.text).toBe("1 of 1 probed healthy, 0 unprobed, 1 stale");
  });

  test("a stale sample still counts, is counted as stale, and a failure outranks it", async () => {
    await seed();
    clock.now = () => new Date(NOW.getTime() + 3 * MIN);
    const down = await banner(TARGETS);
    expect(down.counts).toMatchObject({ healthy: 1, unreachable: 1, stale: 4 });
    expect(down.text).toContain(", 4 stale");
    expect(down.severity).toBe("down");
    expect((await banner(["alpha"])).severity).toBe("unknown");
  });
});

describe("a failing collector says how old its last good sample is", () => {
  test("lastGoodAt on a failing run, absent when there is nothing; history is not gated", async () => {
    await seed();
    const statuses = allOk.map((c) =>
      c.name === "probe"
        ? collectorStatus("probe", { run: "error" })
        : c.name === "host-backup"
          ? collectorStatus("host-backup", { run: "unavailable", intervalMs: 300_000 })
          : c.name === "host-gpu"
            ? collectorStatus("host-gpu", { run: "never" })
            : c,
    );
    const r = await get(statuses);
    expect(r.banner).toMatchObject({
      kind: "unavailable",
      reason: "collector_error",
      lastGoodAt: ago(30_000).toISOString(),
    });
    expect(r.box.backup).toMatchObject({
      reason: "collector_unavailable",
      lastGoodAt: ago(MIN).toISOString(),
    });
    expect(r.box.gpu).not.toHaveProperty("lastGoodAt");
    // the bar and the trend are history: the latest run does not gate them
    const alpha = r.services.find((x) => x.name === "alpha")!.prod!;
    expect(alpha.status.kind).toBe("unavailable");
    expect(alpha.series24h.some((c) => c.kind === "value")).toBe(true);
    await sql`truncate samples, hourly_rollups, collector_runs restart identity`;
    const empty = await get([collectorStatus("probe", { run: "error" })]);
    expect(empty.banner).not.toHaveProperty("lastGoodAt");
  });
});

describe("one env, spelled once", () => {
  test("a repeated or bracketed env is a 400, a single one is not", async () => {
    const app = appFor(allOk);
    const call = (q: string) => app.request(`/api/overview${q}`, { headers: ASSERTION });
    expect((await call("?env=prod&env=dev")).status).toBe(400);
    expect((await call("?env=prod&env=prod")).status).toBe(400);
    expect((await call("?env[]=prod")).status).toBe(400);
    expect((await call("?env=dev")).status).toBe(200);
    expect((await call("")).status).toBe(200);
  });
});

describe("one build serves concurrent requests", () => {
  const counting = (fail?: () => boolean) => {
    let builds = 0;
    const collectors = {
      ...noCollectors,
      list: async () => {
        builds += 1;
        if (fail?.()) throw new Error("password authentication failed");
        await new Promise((r) => setTimeout(r, 30));
        return allOk;
      },
    };
    return {
      builds: () => builds,
      overview: createOverview({
        alerts: noAlerts,
        db,
        collectors,
        targets: TARGETS,
        mounts: MOUNTS,
        practices: noPractices,
        evals: noEvals,
      }),
    };
  };

  test("20 concurrent requests cause one build, then the TTL serves the same response", async () => {
    await seed();
    const c = counting();
    const all = await Promise.all(Array.from({ length: 20 }, () => c.overview("prod")));
    expect(c.builds()).toBe(1);
    expect(new Set(all.map((r) => r.generatedAt)).size).toBe(1);
    expect(await c.overview("prod")).toBe(all[0]!);
    expect(c.builds()).toBe(1);
    // another env is another build: the cache cannot answer across an env
    expect((await c.overview("dev")).env).toBe("dev");
    expect(c.builds()).toBe(2);
  });

  test("the TTL expires: the next request builds again, with an honest generatedAt", async () => {
    await seed();
    const c = counting();
    const first = await c.overview("prod");
    clock.now = () => new Date(NOW.getTime() + OVERVIEW_CACHE_TTL_MS - 1);
    expect(await c.overview("prod")).toBe(first);
    clock.now = () => new Date(NOW.getTime() + OVERVIEW_CACHE_TTL_MS);
    const second = await c.overview("prod");
    expect(c.builds()).toBe(2);
    expect(second.generatedAt).toBe(new Date(NOW.getTime() + OVERVIEW_CACHE_TTL_MS).toISOString());
    // a clock that moved backwards is not served a build from its future
    clock.now = () => NOW;
    await c.overview("prod");
    expect(c.builds()).toBe(3);
  });

  test("a failed build is not cached, and every waiter of it fails", async () => {
    await seed();
    let failing = true;
    const c = counting(() => failing);
    const settled = await Promise.allSettled(Array.from({ length: 5 }, () => c.overview("prod")));
    expect(settled.every((r) => r.status === "rejected")).toBe(true);
    expect(c.builds()).toBe(1);
    failing = false;
    expect((await c.overview("prod")).env).toBe("prod");
    expect(c.builds()).toBe(2);
  });
});
