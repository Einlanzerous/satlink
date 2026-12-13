import {
  ACTIVE_USERS_METRIC,
  BACKUP_RESULT,
  CONTAINER_MEMORY_METRIC,
  DOCKER_METRIC,
  HOST_METRIC,
  PROBE_METRIC,
  TRAFFIC_COVERAGE,
  type Banner,
  type BannerSeverity,
  type BoxCard,
  type DevChip,
  type EnvBlock,
  type NotWired,
  type OverviewEnv,
  type OverviewKpis,
  type OverviewResponse,
  type Reading,
  type ServiceRow,
  type StatusCell,
  type StatusCounts,
  type StatusReading,
  type TrendPoint,
} from "@satlink/shared";
import { forecastDiskFull } from "../forecast.js";
import { summarizeAhead, type AheadInput } from "../ledger.js";
import { STALE_AFTER_INTERVALS } from "../collector/status.js";
import { COLLECTOR, gateFor, noSamples, provenance } from "./gate.js";
import { llmUsageReading } from "./llm-usage.js";
import { evalsReading } from "./evals.js";
import { practicesReading } from "./practices.js";
import {
  activeCountReading,
  devChipReading,
  dockerReading,
  identityReading,
  indexLedger,
  statusReading,
  trafficReadings,
  unattributedRouters,
  unrecognised,
} from "./readings.js";
import {
  attentionRank,
  hourIso,
  hourOf,
  latestKey,
  splitTarget,
  stateOfCode,
  worstState,
  type CodedState,
} from "./shape.js";
import type { LatestSample, Snapshot } from "./types.js";

const TREND_POINTS = 10;
const BAR_CELLS = 24;

const notWired = (ticket: string, note: string): NotWired => ({ kind: "not_wired", ticket, note });

/**
 * The whole response from one snapshot. Pure: the clock is `snapshot.now`, the store reads are
 * already done, so the known-answer tests drive it with hand-built snapshots.
 */
export function buildOverview(s: Snapshot, env: OverviewEnv): OverviewResponse {
  // A failing collector hides what it wrote earlier, but says how old the last good sample is.
  const lastGoodOf = (name: string): Date | null => {
    const newestOf = (match: (r: { subject: string; metric: string }) => boolean) => {
      let best: Date | null = null;
      for (const r of s.latest.values())
        if (match(r) && (best === null || r.ts > best)) best = r.ts;
      return best;
    };
    if (name === COLLECTOR.probe) return newestOf((r) => r.metric === PROBE_METRIC.state);
    if (name === COLLECTOR.docker) {
      return newestOf((r) => (Object.values(DOCKER_METRIC) as string[]).includes(r.metric));
    }
    if (name === COLLECTOR.containerMemory) {
      return newestOf((r) => r.metric === CONTAINER_MEMORY_METRIC.usageBytes);
    }
    if (name === COLLECTOR.ledger) return s.ledger?.ts ?? null;
    if (name === COLLECTOR.llmUsage) return s.llmUsage?.ts ?? null;
    if (name === COLLECTOR.traefik) {
      return s.traffic.reduce<Date | null>((b, r) => (b === null || r.last > b ? r.last : b), null);
    }
    if (name === COLLECTOR.argosy) {
      return newestOf((r) => r.metric === ACTIVE_USERS_METRIC.watchingNow);
    }
    if (name === COLLECTOR.lyceum) {
      return newestOf((r) => r.metric === ACTIVE_USERS_METRIC.activeLast15m);
    }
    if (name === COLLECTOR.memory) return newestOf((r) => r.subject === "host:memory");
    if (name === COLLECTOR.gpu) return newestOf((r) => r.subject.startsWith("host:gpu"));
    if (name === COLLECTOR.backup) return newestOf((r) => r.subject.startsWith("backup:"));
    const mount = s.mounts.find((m) => COLLECTOR.disk(m) === name);
    return mount === undefined ? null : newestOf((r) => r.subject === `host:${mount}`);
  };
  const gate = (name: string) => gateFor(s.statuses, name, lastGoodOf(name));

  const probe = gate(COLLECTOR.probe);
  const argosyGate = gate(COLLECTOR.argosy);
  const lyceumGate = gate(COLLECTOR.lyceum);
  const nowHour = hourOf(s.now);

  const sample = (subject: string, metric: string): LatestSample | undefined =>
    s.latest.get(latestKey(subject, metric));

  // --- probe history: cells per target, built once ------------------------------------------
  const byTarget = new Map<string, Map<number, CodedState>>();
  for (const h of s.probeHistory) {
    const state = stateOfCode(h.value);
    if (!state) continue; // a code this build does not know leaves its hour a gap, not a guess
    const hours = byTarget.get(h.subject) ?? new Map<number, CodedState>();
    const prev = hours.get(h.hourIdx);
    hours.set(h.hourIdx, prev ? worstState(prev, state) : state);
    byTarget.set(h.subject, hours);
  }
  const hourState = (target: string, hourIdx: number) => byTarget.get(target)?.get(hourIdx);
  const cellsOf = (target: string): StatusCell[] =>
    Array.from({ length: BAR_CELLS }, (_, i): StatusCell => {
      const hourIdx = nowHour - (BAR_CELLS - 1) + i;
      const hour = hourIso(hourIdx);
      const state = hourState(target, hourIdx);
      if (state === undefined) return { hour, kind: "unavailable", reason: "no_samples" };
      return state === "unprobed" ? { hour, kind: "unprobed" } : { hour, kind: "value", state };
    });

  const statusOf = (target: string): StatusReading =>
    statusReading(probe, sample(target, PROBE_METRIC.state), s.now);

  // --- selection by env ----------------------------------------------------------------------
  const wanted = env === "both" ? (["prod", "dev"] as const) : ([env] as const);
  const selected = s.targets.filter((t) =>
    (wanted as readonly string[]).includes(splitTarget(t).env),
  );

  // --- banner and the services-healthy KPI -----------------------------------------------------
  const counts: StatusCounts = {
    healthy: 0,
    unhealthy: 0,
    unreachable: 0,
    unprobed: 0,
    noData: 0,
    probed: 0,
    stale: 0,
  };
  let worst: { target: string; state: "unreachable" | "unhealthy" } | null = null;
  let newest: Date | null = null;
  let anyStale = false;
  for (const t of selected) {
    const st = statusOf(t);
    if (st.kind === "value") {
      counts[st.value.state] += 1;
      const bad = st.value.state;
      if (bad !== "healthy") {
        // Unreachable outranks unhealthy; names break ties so the headline is stable.
        const better =
          worst === null ||
          (bad === "unreachable" && worst.state === "unhealthy") ||
          (bad === worst.state && t.localeCompare(worst.target) < 0);
        if (better) worst = { target: t, state: bad };
      }
    } else if (st.kind === "unprobed") counts.unprobed += 1;
    else {
      counts.noData += 1;
      continue;
    }
    anyStale ||= st.stale;
    if (st.stale) counts.stale += 1;
    const at = new Date(st.asOf);
    if (newest === null || at > newest) newest = at;
  }
  counts.probed = counts.healthy + counts.unhealthy + counts.unreachable;

  const trend: TrendPoint[] = Array.from({ length: TREND_POINTS }, (_, i): TrendPoint => {
    const hourIdx = nowHour - (TREND_POINTS - 1) + i;
    const hour = hourIso(hourIdx);
    let healthy = 0;
    let probed = 0;
    for (const t of selected) {
      const st = hourState(t, hourIdx);
      if (st === undefined || st === "unprobed") continue;
      probed += 1;
      if (st === "healthy") healthy += 1;
    }
    return probed === 0
      ? { hour, kind: "unavailable", reason: "no_samples" }
      : { hour, kind: "value", healthy, probed };
  });

  let banner: Reading<Banner>;
  let servicesHealthy: OverviewKpis["servicesHealthy"];
  if (!probe.open) {
    banner = servicesHealthy = probe.reading;
  } else if (newest === null) {
    banner = servicesHealthy = noSamples(probe);
  } else {
    const prov = {
      source: probe.source,
      asOf: newest.toISOString(),
      stale: anyStale || probe.collectorStale,
    };
    const text =
      `${counts.healthy} of ${counts.probed} probed healthy, ${counts.unprobed} unprobed` +
      (counts.noData > 0 ? `, ${counts.noData} with no data` : "") +
      (counts.stale > 0 ? `, ${counts.stale} stale` : "");
    const severity: BannerSeverity =
      counts.unreachable > 0
        ? "down"
        : counts.unhealthy > 0
          ? "degraded"
          : counts.probed === 0 || counts.stale > 0 || counts.noData > 0 || prov.stale
            ? "unknown"
            : "ok";
    const headline = worst && {
      service: splitTarget(worst.target).service,
      env: splitTarget(worst.target).env,
      state: worst.state,
    };
    banner = {
      kind: "value",
      ...prov,
      value: { severity, ...(headline ? { worst: headline } : {}), counts, text },
    };
    servicesHealthy = {
      kind: "value",
      ...prov,
      value: { healthy: counts.healthy, probed: counts.probed, trend },
    };
  }

  // --- ledger: dev chip and the dev-ahead KPI ------------------------------------------------
  const ledger = gate(COLLECTOR.ledger);
  const idx = indexLedger(s.ledger);
  const ledgerServices = idx.services;
  const ahead = idx.ahead;
  const aheadSince = idx.aheadSince;

  let devAhead: OverviewKpis["devAhead"];
  if (!ledger.open) devAhead = ledger.reading;
  else if (!s.ledger) devAhead = noSamples(ledger);
  else {
    // A service with a releases-ahead sample is one the collector found comparable; the rest are
    // unknown and summarizeAhead never counts them.
    const inputs: AheadInput[] = [...ledgerServices].map((svc) => ({
      comparable: ahead.has(svc),
      releasesAhead: ahead.get(svc) ?? 0,
      aheadSinceTs: aheadSince.get(svc) ?? null,
    }));
    const sum = summarizeAhead(inputs, Math.floor(s.now.getTime() / 1000));
    devAhead = {
      kind: "value",
      ...provenance(ledger, s.ledger.ts, s.now),
      value: { ahead: sum.ahead, comparable: sum.comparable, oldestAgeS: sum.oldestAgeS },
    };
  }

  const devChipOf = (service: string): Reading<DevChip> =>
    devChipReading(ledger, s.ledger, idx, service, s.now);

  // --- per-service blocks --------------------------------------------------------------------
  const docker = gate(COLLECTOR.docker);
  const traefik = gate(COLLECTOR.traefik);

  const blockOf = (target: string, blockEnv: "prod" | "dev"): EnvBlock => {
    const smp = sample(target, PROBE_METRIC.state);
    const { p95, requestRate } = trafficReadings(
      traefik,
      s.traffic,
      target,
      s.now,
      s.routerAliases,
    );
    const dockerOf = <T>(metric: string, map: (v: number) => T) =>
      dockerReading(docker, sample(target, metric), s.now, map);
    return {
      env: blockEnv,
      target,
      status: statusOf(target),
      identity: identityReading(probe, smp, s.now),
      restarts: dockerOf(DOCKER_METRIC.restartCount, (v) => v),
      startedAt: dockerOf(DOCKER_METRIC.startedAtS, (v) => new Date(v * 1000).toISOString()),
      p95,
      requestRate,
      coverage: TRAFFIC_COVERAGE,
      series24h: cellsOf(target),
    };
  };

  const services = new Map<string, ServiceRow>();
  const rank = new Map<string, number>();
  for (const target of selected) {
    const { service, env: targetEnv } = splitTarget(target);
    const row = services.get(service) ?? { name: service, devChip: devChipOf(service) };
    row[targetEnv] = blockOf(target, targetEnv);
    services.set(service, row);
  }
  for (const [name, row] of services) {
    const st = (row.prod ?? row.dev)!.status;
    rank.set(
      name,
      attentionRank(
        st.kind === "value" ? st.value.state : st.kind === "unprobed" ? "unprobed" : null,
      ),
    );
  }
  const rows = [...services.values()].sort(
    (a, b) => rank.get(a.name)! - rank.get(b.name)! || a.name.localeCompare(b.name),
  );

  // --- the box ---------------------------------------------------------------------------------
  const pair = (subject: string, usedMetric: string, totalMetric: string) => {
    const used = sample(subject, usedMetric);
    const total = sample(subject, totalMetric);
    return used && total ? { used, total } : null;
  };

  // Absent, or not a positive integer, is "not known": the client then cannot dedupe the drive.
  const deviceIdOf = (mount: string): number | null => {
    const v = sample(`host:${mount}`, HOST_METRIC.diskDeviceId)?.value;
    return v !== undefined && Number.isSafeInteger(v) && v > 0 ? v : null;
  };

  const disks: BoxCard["disks"] = s.mounts.map((mount) => {
    const g = gate(COLLECTOR.disk(mount));
    if (!g.open) return { mount, reading: g.reading };
    const p = pair(`host:${mount}`, HOST_METRIC.diskUsedBytes, HOST_METRIC.diskTotalBytes);
    if (!p) return { mount, reading: noSamples(g) };
    if (!(p.total.value > 0)) return { mount, reading: unrecognised(g) };
    return {
      mount,
      reading: {
        kind: "value",
        ...provenance(g, p.used.ts, s.now),
        value: {
          mount,
          usedBytes: p.used.value,
          totalBytes: p.total.value,
          usedFraction: p.used.value / p.total.value,
          deviceId: deviceIdOf(mount),
          forecast: forecastDiskFull(s.diskDaily.get(mount) ?? [], p.total.value, s.now),
        },
      },
    };
  });

  const memG = gate(COLLECTOR.memory);
  const memP = memG.open
    ? pair("host:memory", HOST_METRIC.memUsedBytes, HOST_METRIC.memTotalBytes)
    : null;
  const memory: BoxCard["memory"] = !memG.open
    ? memG.reading
    : !memP
      ? noSamples(memG)
      : {
          kind: "value",
          ...provenance(memG, memP.used.ts, s.now),
          value: { usedBytes: memP.used.value, totalBytes: memP.total.value },
        };

  const gpuG = gate(COLLECTOR.gpu);
  let gpu: BoxCard["gpu"];
  if (!gpuG.open) gpu = gpuG.reading;
  else {
    const cards = [...s.latest.values()]
      .filter(
        (r) =>
          r.metric === HOST_METRIC.gpuMemUsedBytes && /^host:gpu(?::card\d+)?$/.test(r.subject),
      )
      .flatMap((used) => {
        const total = sample(used.subject, HOST_METRIC.gpuMemTotalBytes);
        return total
          ? [
              {
                card:
                  used.subject === "host:gpu" ? "card0" : used.subject.slice("host:gpu:".length),
                used,
                total,
              },
            ]
          : [];
      })
      .sort((a, b) => a.card.localeCompare(b.card));
    // The oldest card sets the age: a fresh card must not make a stale one look current.
    const oldest = cards.reduce<Date | null>(
      (o, c) => (o === null || c.used.ts < o ? c.used.ts : o),
      null,
    );
    gpu =
      oldest === null
        ? noSamples(gpuG)
        : {
            kind: "value",
            ...provenance(gpuG, oldest, s.now),
            value: {
              cards: cards.map((c) => ({
                card: c.card,
                usedBytes: c.used.value,
                totalBytes: c.total.value,
              })),
            },
          };
  }

  const backupG = gate(COLLECTOR.backup);
  const resultName = new Map(
    Object.entries(BACKUP_RESULT).map(([name, code]) => [code as number, name]),
  );
  let backup: BoxCard["backup"];
  if (!backupG.open) backup = backupG.reading;
  else {
    const dests = [...s.latest.values()].filter(
      (r) => r.metric === HOST_METRIC.backupResult && r.subject.startsWith("backup:"),
    );
    const named = dests.map((r) => ({
      r,
      name: resultName.get(r.value) as keyof typeof BACKUP_RESULT | undefined,
    }));
    if (dests.length === 0) backup = noSamples(backupG);
    else if (named.some((d) => d.name === undefined)) backup = unrecognised(backupG);
    else {
      const oldest = dests.reduce((o, r) => (r.ts < o ? r.ts : o), dests[0]!.ts);
      backup = {
        kind: "value",
        ...provenance(backupG, oldest, s.now),
        value: {
          destinations: named
            .map(({ r, name }) => {
              const last = sample(r.subject, HOST_METRIC.backupLastSuccessEpochS);
              return {
                destination: r.subject.slice("backup:".length),
                result: name!,
                lastSuccessAt: last ? new Date(last.value * 1000).toISOString() : null,
                ageS: last ? Math.max(0, Math.floor(s.now.getTime() / 1000 - last.value)) : null,
              };
            })
            .sort((a, b) => a.destination.localeCompare(b.destination)),
        },
      };
    }
  }

  // Per-container memory (SATL-45). The store keeps a series per container name for a day, so a
  // container that was stopped or removed would otherwise stay on the card: only series within
  // two intervals of the newest one are listed (the collector writes every container at once).
  const cmG = gate(COLLECTOR.containerMemory);
  let containerMemory: BoxCard["containerMemory"];
  if (!cmG.open) containerMemory = cmG.reading;
  else {
    const all = [...s.latest.values()].filter(
      (r) => r.metric === CONTAINER_MEMORY_METRIC.usageBytes,
    );
    const newestTs = all.reduce<Date | null>((n, r) => (n === null || r.ts > n ? r.ts : n), null);
    const current =
      newestTs === null
        ? []
        : all.filter(
            (r) => newestTs.getTime() - r.ts.getTime() <= STALE_AFTER_INTERVALS * cmG.intervalMs,
          );
    if (current.length === 0) containerMemory = noSamples(cmG);
    else {
      const oldest = current.reduce((o, r) => (r.ts < o ? r.ts : o), current[0]!.ts);
      containerMemory = {
        kind: "value",
        ...provenance(cmG, oldest, s.now),
        value: {
          containers: current
            .map((r) => {
              const limit = sample(r.subject, CONTAINER_MEMORY_METRIC.limitBytes);
              // A limit sample from another run (the container gained or lost its limit since) is
              // not this reading's limit: it must share the usage sample's instant.
              const sameRun = limit !== undefined && limit.ts.getTime() === r.ts.getTime();
              return {
                name: r.subject,
                usedBytes: r.value,
                limitBytes: sameRun && limit.value > 0 ? limit.value : null,
              };
            })
            .sort((a, b) => b.usedBytes - a.usedBytes || a.name.localeCompare(b.name)),
        },
      };
    }
  }

  return {
    generatedAt: s.now.toISOString(),
    env,
    banner,
    kpis: {
      servicesHealthy,
      devAhead,
      openAlerts: notWired(
        "SATL-9",
        "alert routing is not built; there is no alert state to count",
      ),
      mtta: notWired("SATL-9", "needs alerts, which are not wired"),
      // Two readings from two collectors, never summed: watching now and active in 15 minutes are
      // different measures of different apps.
      activeUsers: {
        argosy: activeCountReading(
          argosyGate,
          sample("argosy", ACTIVE_USERS_METRIC.watchingNow),
          "watching_now",
          s.now,
        ),
        lyceum: activeCountReading(
          lyceumGate,
          sample("lyceum", ACTIVE_USERS_METRIC.activeLast15m),
          "active_last_15m",
          s.now,
        ),
      },
    },
    panels: {
      practiceCoverage: practicesReading(s.practices),
      evals: evalsReading(s.evals),
      llmUsage: llmUsageReading(gate(COLLECTOR.llmUsage), s.llmUsage, s.now),
    },
    traffic: unattributedRouters(
      traefik,
      s.traffic,
      s.targets,
      s.routerAliases,
      s.intentionalRouters,
      s.now,
    ),
    services: rows,
    box: {
      disks,
      memory,
      gpu,
      backup,
      containerMemory,
    },
  };
}
