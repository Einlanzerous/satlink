import {
  BACKUP_RESULT,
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
  type Unavailable,
} from "@satlink/shared";
import { forecastDiskFull } from "../forecast.js";
import { summarizeAhead, type AheadInput } from "../ledger.js";
import { METRICS as LEDGER_METRIC } from "../collector/collectors/ledger/matrix.js";
import { STALE_AFTER_INTERVALS } from "../collector/status.js";
import { METRIC } from "../store/types.js";
import { COLLECTOR, gateFor, noSamples, provenance, type Gate } from "./gate.js";
import {
  attentionRank,
  hourIso,
  hourOf,
  latestKey,
  routerName,
  splitTarget,
  stateOfCode,
  worstState,
  type CodedState,
} from "./shape.js";
import type { LatestSample, Snapshot } from "./types.js";

type Open = Extract<Gate, { open: true }>;
const TREND_POINTS = 10;
const BAR_CELLS = 24;

const notWired = (ticket: string, note: string): NotWired => ({ kind: "not_wired", ticket, note });
const unrecognised = (g: Open): Unavailable => noSamples(g, "unrecognised_value");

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
    if (name === COLLECTOR.ledger) return s.ledger?.ts ?? null;
    if (name === COLLECTOR.traefik) {
      return s.traffic.reduce<Date | null>((b, r) => (b === null || r.last > b ? r.last : b), null);
    }
    if (name === COLLECTOR.memory) return newestOf((r) => r.subject === "host:memory");
    if (name === COLLECTOR.gpu) return newestOf((r) => r.subject.startsWith("host:gpu"));
    if (name === COLLECTOR.backup) return newestOf((r) => r.subject.startsWith("backup:"));
    const mount = s.mounts.find((m) => COLLECTOR.disk(m) === name);
    return mount === undefined ? null : newestOf((r) => r.subject === `host:${mount}`);
  };
  const gate = (name: string) => gateFor(s.statuses, name, lastGoodOf(name));

  const probe = gate(COLLECTOR.probe);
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

  // --- status of one target ------------------------------------------------------------------
  const statusOf = (target: string): StatusReading => {
    if (!probe.open) return probe.reading;
    const smp = sample(target, PROBE_METRIC.state);
    if (!smp) return noSamples(probe);
    const state = stateOfCode(smp.value);
    if (!state) return unrecognised(probe);
    const prov = provenance(probe, smp.ts, s.now);
    if (state === "unprobed") return { kind: "unprobed", ...prov };
    const cause = smp.labels?.cause;
    return {
      kind: "value",
      ...prov,
      value: { state, cause: typeof cause === "string" ? cause : null },
    };
  };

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
  const ledgerServices = new Set<string>();
  const ahead = new Map<string, number>();
  const aheadSince = new Map<string, number>();
  const devVersion = new Map<string, string | null>();
  for (const r of s.ledger?.rows ?? []) {
    const service =
      typeof r.labels?.service === "string" ? r.labels.service : r.subject.split(":")[0]!;
    if (r.metric === LEDGER_METRIC.state) {
      ledgerServices.add(service);
      if (r.labels?.env === "dev") {
        devVersion.set(service, typeof r.labels.version === "string" ? r.labels.version : null);
      }
    } else if (r.metric === LEDGER_METRIC.releasesAhead) ahead.set(r.subject, r.value);
    else if (r.metric === LEDGER_METRIC.aheadSinceTs) aheadSince.set(r.subject, r.value);
  }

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

  const devChipOf = (service: string): Reading<DevChip> => {
    if (!ledger.open) return ledger.reading;
    if (!s.ledger) return noSamples(ledger);
    if (!ledgerServices.has(service)) return noSamples(ledger, "not_in_source");
    const n = ahead.get(service);
    if (n === undefined) return noSamples(ledger, "not_comparable");
    const since = aheadSince.get(service);
    return {
      kind: "value",
      ...provenance(ledger, s.ledger.ts, s.now),
      value: {
        releasesAhead: n,
        devVersion: devVersion.get(service) ?? null,
        aheadSince: since === undefined ? null : new Date(since * 1000).toISOString(),
      },
    };
  };

  // --- per-service blocks --------------------------------------------------------------------
  const docker = gate(COLLECTOR.docker);
  const traefik = gate(COLLECTOR.traefik);

  const dockerReading = <T>(target: string, metric: string, map: (v: number) => T): Reading<T> => {
    if (!docker.open) return docker.reading;
    const smp = sample(target, metric);
    if (!smp) return noSamples(docker, "not_in_source");
    return { kind: "value", ...provenance(docker, smp.ts, s.now), value: map(smp.value) };
  };

  const trafficOf = (target: string) => {
    const rows = s.traffic.filter((r) => routerName(r.subject) === target);
    // A router that is gone or renamed keeps its last hour for up to a day. While any router of the
    // service is current, a silent one must not add its old rate or p95 into a reading that says
    // fresh; when none is current, all are kept and the reading is stale from the newest.
    const bound = traefik.open ? STALE_AFTER_INTERVALS * traefik.intervalMs : 0;
    const current = (metric: string) => {
      const all = rows.filter((r) => r.metric === metric);
      const live = all.filter((r) => s.now.getTime() - r.last.getTime() <= bound);
      return live.length > 0 ? live : all;
    };
    return {
      any: rows.length > 0,
      p95: current(METRIC.latencyP95Ms),
      requests: current(METRIC.requests),
    };
  };
  const latestOf = (rows: { last: Date }[]) =>
    new Date(Math.max(...rows.map((r) => r.last.getTime())));

  const blockOf = (target: string, blockEnv: "prod" | "dev"): EnvBlock => {
    const status = statusOf(target);
    const smp = sample(target, PROBE_METRIC.state);
    const identity: EnvBlock["identity"] = !probe.open
      ? probe.reading
      : !smp
        ? noSamples(probe)
        : {
            kind: "value",
            ...provenance(probe, smp.ts, s.now),
            value: {
              version: typeof smp.labels?.version === "string" ? smp.labels.version : null,
              sha: typeof smp.labels?.sha === "string" ? smp.labels.sha : null,
            },
          };

    const t = trafficOf(target);
    let p95: EnvBlock["p95"];
    let requestRate: EnvBlock["requestRate"];
    if (!traefik.open) p95 = requestRate = traefik.reading;
    else if (!t.any) p95 = requestRate = noSamples(traefik, "not_in_source");
    else {
      p95 =
        t.p95.length === 0
          ? noSamples(traefik)
          : {
              kind: "value",
              ...provenance(traefik, latestOf(t.p95), s.now),
              // The worst minute of the hour: percentiles do not compose, so no hourly p95 is claimed.
              value: {
                ms: Math.max(...t.p95.map((r) => r.max)),
                windowMinutes: Math.max(...t.p95.map((r) => r.n)),
              },
            };
      requestRate =
        t.requests.length === 0
          ? noSamples(traefik)
          : {
              kind: "value",
              ...provenance(traefik, latestOf(t.requests), s.now),
              value: {
                // `requests` is written for every minute of a known router, zeros included, so
                // the mean over the samples is per minute covered.
                perMinute: t.requests.reduce((a, r) => a + r.sum / r.n, 0),
                windowMinutes: Math.max(...t.requests.map((r) => r.n)),
              },
            };
    }

    return {
      env: blockEnv,
      target,
      status,
      identity,
      restarts: dockerReading(target, DOCKER_METRIC.restartCount, (v) => v),
      startedAt: dockerReading(target, DOCKER_METRIC.startedAtS, (v) =>
        new Date(v * 1000).toISOString(),
      ),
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
      activeUsers: notWired("SATL-32", "the active-users reader is not built"),
      practices: notWired("SATL-35", "the practices snapshot job is not built"),
      evals: notWired("SATL-37", "the evals board has no data source yet"),
    },
    services: rows,
    box: {
      disks,
      memory,
      gpu,
      backup,
      containerMemory: notWired("SATL-45", "per-container memory samples are not collected"),
    },
  };
}
