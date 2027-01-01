import {
  ACTIVE_USERS_METRIC,
  AVAILABILITY_MIN_COVERAGE,
  AVAILABILITY_WINDOWS,
  DELIVERY_STATE_CODES,
  DEPLOY_MARKER_BASIS,
  DOCKER_METRIC,
  PROBE_METRIC,
  TRAFFIC_COVERAGE,
  type Availability,
  type ChartDeploys,
  type AvailabilityReading,
  type AvailabilityWindow,
  type Comparison,
  type DeliveryPanel,
  type DeliveryState,
  type DeployMarkers,
  type ActiveCount,
  type PeopleMeasure,
  type OverviewEnv,
  type Provenance,
  type Reading,
  type ReportedDeploy,
  type ServiceEnvBlock,
  type ServiceResponse,
  type Traffic,
  type TrafficPoint,
} from "@satlink/shared";
import { METRICS as LEDGER_METRIC } from "../collector/collectors/ledger/matrix.js";
import { COLLECTOR, gateFor, noSamples, provenance, type Gate } from "../overview/gate.js";
import {
  activeCountReading,
  devChipReading,
  dockerReading,
  identityReading,
  indexLedger,
  statusReading,
  trafficReadings,
  unrecognised,
} from "../overview/readings.js";
import { attributedTo, hourOf, latestKey, stateOfCode } from "../overview/shape.js";
import type { LatestSample } from "../overview/types.js";
import { DAY_MS, HOUR_MS, METRIC } from "../store/types.js";
import { assembleChart, chartGrid } from "./chart.js";
import type { ProbeHistory, ServiceSnapshot, TrafficHour } from "./types.js";

const HOURS = 24;
type Open = Extract<Gate, { open: true }>;

/** The service whose own app reports a count of people, and the collector and series behind it (SATL-32). */
// A Map, not an object: the service name is a lookup key, and `constructor` must not find a source.
const PEOPLE_SOURCES = new Map<
  string,
  { collector: string; metric: string; measure: PeopleMeasure }
>([
  [
    "argosy",
    {
      collector: COLLECTOR.argosy,
      metric: ACTIVE_USERS_METRIC.watchingNow,
      measure: "watching_now",
    },
  ],
  [
    "lyceum",
    {
      collector: COLLECTOR.lyceum,
      metric: ACTIVE_USERS_METRIC.activeLast15m,
      measure: "active_last_15m",
    },
  ],
]);

const DELIVERY_STATE_BY_CODE = new Map<number, DeliveryState>(
  Object.entries(DELIVERY_STATE_CODES).map(([state, code]) => [code, state as DeliveryState]),
);
const isoOrNull = (ms: number): string | null => {
  const d = new Date(ms);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
};

/**
 * The whole response from one snapshot. Pure: the clock is `snapshot.now`, the store reads are
 * already done, so the known-answer tests drive it with hand-built snapshots.
 */
export function buildService(s: ServiceSnapshot, env: OverviewEnv): ServiceResponse {
  const sample = (target: string, metric: string): LatestSample | undefined =>
    s.latest.get(latestKey(target, metric));

  // A failing collector hides what it wrote earlier, but says how old the last good sample is.
  const lastGoodOf = (name: string): Date | null => {
    const newest = (dates: Date[]) =>
      dates.length === 0 ? null : new Date(Math.max(...dates.map((d) => d.getTime())));
    const latest = [...s.latest.values()];
    if (name === COLLECTOR.probe) {
      return newest(latest.filter((r) => r.metric === PROBE_METRIC.state).map((r) => r.ts));
    }
    if (name === COLLECTOR.docker) {
      const docker: string[] = Object.values(DOCKER_METRIC);
      return newest(latest.filter((r) => docker.includes(r.metric)).map((r) => r.ts));
    }
    if (name === COLLECTOR.ledger) return s.ledger?.ts ?? null;
    if (name === COLLECTOR.traefik) return newest(s.traffic.map((r) => r.last));
    const people = [...PEOPLE_SOURCES.values()].find((p) => p.collector === name);
    if (people) return newest(latest.filter((r) => r.metric === people.metric).map((r) => r.ts));
    return null;
  };
  const gate = (name: string) => gateFor(s.statuses, name, lastGoodOf(name));
  /**
   * A gate for HISTORY (availability, the series): a collector whose latest run failed does not
   * make the past unreadable, so the history is shown, but marked stale. Only a collector that is
   * not registered has no history to show.
   */
  const historyGate = (name: string): Gate => {
    const g = gate(name);
    if (g.open || g.reading.kind === "not_wired") return g;
    return {
      open: true,
      source: name,
      intervalMs: s.statuses.get(name)!.intervalMs,
      collectorStale: true,
      lastRunAt: s.statuses.get(name)!.lastRun?.finishedAt ?? null,
    };
  };

  const probe = gate(COLLECTOR.probe);
  const probeHistoryGate = historyGate(COLLECTOR.probe);
  const docker = gate(COLLECTOR.docker);
  const traefik = gate(COLLECTOR.traefik);
  const traefikHistory = historyGate(COLLECTOR.traefik);
  const ledger = gate(COLLECTOR.ledger);
  const nowHour = hourOf(s.now);
  const grid = chartGrid(s.range, s.now);

  // --- availability --------------------------------------------------------------------------
  const availabilityOf = (target: string, window: AvailabilityWindow): AvailabilityReading => {
    if (!probeHistoryGate.open) return probeHistoryGate.reading;
    const g = probeHistoryGate;
    const history: ProbeHistory | undefined = s.probeHistory.get(target);
    // Nothing stored from a collector that cannot read is its failure, not a service with no history.
    if (!history) return probe.open ? noSamples(g) : probe.reading;
    const windowDays = AVAILABILITY_WINDOWS[window].days;
    const prov = provenance(g, history.newest, s.now);
    const daysAvailable = (s.now.getTime() - history.oldest.getTime()) / DAY_MS;
    // Less history than the window asks for is said as a value, never as a number that looks full.
    if (daysAvailable < windowDays) {
      return {
        kind: "value",
        ...prov,
        value: {
          result: "insufficient_history",
          daysAvailable,
          windowDays,
        },
      };
    }
    let healthy = 0;
    let probed = 0;
    let unprobed = 0;
    for (const [code, n] of history[window]) {
      const state = stateOfCode(code);
      if (state === "unprobed") unprobed += n;
      else if (state === "healthy") {
        healthy += n;
        probed += n;
      } else if (state !== undefined) probed += n;
      // a code this build does not know is neither up nor down: it is left out, not guessed
    }
    if (probed === 0) {
      return unprobed > 0 ? { kind: "unprobed", ...prov } : noSamples(g);
    }
    // Unprobed samples are not up and not down: they stay out of `percent` and show as missing
    // coverage. Coverage below the minimum is no percentage at all: three healthy minutes in a
    // week would otherwise read as 100%.
    const expectedSamples = Math.round((windowDays * DAY_MS) / g.intervalMs);
    const coverage = Math.min(1, probed / expectedSamples);
    if (coverage < AVAILABILITY_MIN_COVERAGE) {
      return {
        kind: "value",
        ...prov,
        value: {
          result: "insufficient_coverage",
          coverage,
          probedSamples: probed,
          expectedSamples,
        },
      };
    }
    return {
      kind: "value",
      ...prov,
      value: {
        result: "percent",
        percent: (healthy / probed) * 100,
        coverage,
        probedSamples: probed,
        expectedSamples,
      },
    };
  };

  // --- traffic ---------------------------------------------------------------------------------
  const trafficOf = (target: string): Traffic => {
    const current = trafficReadings(traefik, s.traffic, target, s.now, s.routerAliases);
    const rows = s.trafficHours.filter((r) => attributedTo(r.target, s.routerAliases) === target);
    const of = (metric: string, hourIdx: number): TrafficHour[] =>
      rows.filter((r) => r.metric === metric && r.hourIdx === hourIdx);

    let series24h: Traffic["series24h"];
    let chart: Traffic["chart"];
    let errorRate: Traffic["errorRate"];
    let wsUpgrades: Traffic["wsUpgrades"];
    const observed = rows.filter(
      (r) => r.metric === METRIC.requests || r.metric === METRIC.latencyP95Ms,
    );
    // Rows of the chart's own window count as rows for the chart's reading only: the 24 h figures
    // stay what they are on a 24 h read, so a 3 d window with rows cannot change them.
    const chartRows = s.chartRows.filter((r) => attributedTo(r.target, s.routerAliases) === target);
    const chartObserved = chartRows.filter(
      (r) => r.metric === METRIC.requests || r.metric === METRIC.latencyP95Ms,
    );
    const newest = (rs: ReadonlyArray<{ last: Date }>) =>
      new Date(Math.max(...rs.map((r) => r.last.getTime())));
    if (!traefikHistory.open) {
      series24h = errorRate = wsUpgrades = chart = traefikHistory.reading;
    } else if (observed.length === 0) {
      const none = traefik.open ? noSamples(traefikHistory, "not_in_source") : traefik.reading;
      series24h = errorRate = wsUpgrades = none;
      // Rows only in the chart's window (3 d, a router silent for the last day) draw the chart.
      chart =
        chartObserved.length === 0
          ? none
          : {
              kind: "value",
              ...provenance(traefikHistory, newest(chartObserved), s.now),
              value: assembleChart(chartRows, grid, s.now),
            };
    } else {
      const prov = provenance(
        traefikHistory,
        new Date(Math.max(...observed.map((r) => r.last.getTime()))),
        s.now,
      );
      const points = Array.from({ length: HOURS }, (_, i): TrafficPoint => {
        const hourIdx = nowHour - (HOURS - 1) + i;
        const hour = new Date(hourIdx * HOUR_MS).toISOString();
        const p95 = of(METRIC.latencyP95Ms, hourIdx);
        const req = of(METRIC.requests, hourIdx);
        const errs = of(METRIC.errors5xx, hourIdx);
        return {
          hour,
          p95:
            p95.length === 0
              ? { kind: "unavailable", reason: "no_samples" }
              : {
                  kind: "value",
                  ms: Math.max(...p95.map((r) => r.max)),
                  minutes: Math.max(...p95.map((r) => r.n)),
                },
          requestRate:
            req.length === 0
              ? { kind: "unavailable", reason: "no_samples" }
              : {
                  kind: "value",
                  // Per router the mean over its minutes, then summed across the service's routers.
                  perMinute: req.reduce((a, r) => a + r.sum / r.n, 0),
                  minutes: Math.max(...req.map((r) => r.n)),
                },
          errors5xx:
            errs.length === 0
              ? { kind: "unavailable", reason: "no_samples" }
              : { kind: "value", count: errs.reduce((a, r) => a + r.sum, 0) },
        };
      });
      series24h = { kind: "value", ...prov, value: points };
      // The mark is the retained 24 h read's newest sample, as `series24h`'s is.
      chart = { kind: "value", ...prov, value: assembleChart(chartRows, grid, s.now) };
      const total = (metric: string) =>
        rows.filter((r) => r.metric === metric).reduce((acc, r) => acc + r.sum, 0);
      const requests = total(METRIC.requests);
      const errors = total(METRIC.errors5xx);
      // `errors_5xx` is written for every minute that had a request, so with no request there is
      // nothing to divide by and with requests but no error samples the rate was not observed:
      // neither is a 0%.
      errorRate =
        requests === 0 || !rows.some((r) => r.metric === METRIC.errors5xx)
          ? noSamples(traefikHistory)
          : {
              kind: "value",
              ...prov,
              value: { percent: (errors / requests) * 100, errors, requests, windowHours: HOURS },
            };
      // The collector writes `ws_upgrades` only for a minute that had one, so for a minute whose
      // `requests` were observed, no sample means none happened: a measured zero. Minutes it did
      // not observe are not counted, so the count says how many it covers.
      let coveredMinutes = 0;
      for (let i = 0; i < HOURS; i++) {
        const req = of(METRIC.requests, nowHour - (HOURS - 1) + i);
        if (req.length > 0) coveredMinutes += Math.max(...req.map((r) => r.n));
      }
      wsUpgrades = {
        kind: "value",
        ...prov,
        value: {
          count: total(METRIC.wsUpgrades),
          windowHours: HOURS,
          coveredMinutes,
          windowMinutes: Math.floor((s.now.getTime() - (nowHour - (HOURS - 1)) * HOUR_MS) / 60_000),
        },
      };
    }
    return { ...current, series24h, chart, errorRate, wsUpgrades, coverage: TRAFFIC_COVERAGE };
  };

  // --- one environment ---------------------------------------------------------------------------
  const blockOf = (target: string, blockEnv: "prod" | "dev"): ServiceEnvBlock => {
    const smp = sample(target, PROBE_METRIC.state);
    const started = sample(target, DOCKER_METRIC.startedAtS);
    const availability: Availability = {
      h24: availabilityOf(target, "h24"),
      d7: availabilityOf(target, "d7"),
      d30: availabilityOf(target, "d30"),
    };
    return {
      env: blockEnv,
      target,
      status: statusReading(probe, smp, s.now),
      identity: identityReading(probe, smp, s.now),
      availability,
      traffic: trafficOf(target),
      restarts: dockerReading(
        docker,
        sample(target, DOCKER_METRIC.restartCount),
        s.now,
        (count) => ({
          count,
          scope: "since_recreate",
        }),
      ),
      // A start after the sample that reports it is a skewed clock: an uptime of 0 would be a
      // measurement backed by an impossible date, so it is a value this reader cannot interpret.
      uptime:
        docker.open && started && started.value * 1000 > started.ts.getTime()
          ? noSamples(docker, "unrecognised_value")
          : dockerReading(docker, started, s.now, (startedAtS, ts) => ({
              seconds: Math.floor(ts.getTime() / 1000 - startedAtS),
              startedAt: new Date(startedAtS * 1000).toISOString(),
            })),
    };
  };

  // --- the ledger: deploy markers, last reported deploy, delivery -------------------------------
  const idx = indexLedger(s.ledger);
  /** A ledger-derived reading of this service, or the reading that says why there is none. */
  const fromLedger = <T>(
    read: (g: Open, run: NonNullable<ServiceSnapshot["ledger"]>) => Reading<T>,
  ): Reading<T> => {
    if (!ledger.open) return ledger.reading;
    if (!s.ledger) return noSamples(ledger);
    if (!idx.services.has(s.name)) return noSamples(ledger, "not_in_source");
    return read(ledger, s.ledger);
  };

  // The read reaches back as far as the chart's window; the 24 h figures use only the claims the
  // ledger saw in the last 24 h, which are exactly the rows they read before the chart had a range.
  const allClaims = s.reportedDeploys
    .map((d) => ({ at: isoOrNull(d.reportedAtS * 1000), atMs: d.reportedAtS * 1000, seen: d.seen }))
    .filter((d): d is { at: string; atMs: number; seen: Date } => d.at !== null);
  const claims = allClaims.filter((d) => d.seen.getTime() >= s.now.getTime() - HOURS * HOUR_MS);
  const newestClaim = claims.at(-1);

  const deploys = fromLedger<DeployMarkers>((g) =>
    !newestClaim
      ? noSamples(g)
      : {
          kind: "value",
          ...provenance(g, newestClaim.seen, s.now),
          value: {
            // Reported times are the reporter's claims: a time in the future is not a deploy yet.
            markers: claims
              .filter(
                (d) => d.atMs >= s.now.getTime() - HOURS * HOUR_MS && d.atMs <= s.now.getTime(),
              )
              .map((d) => ({ reportedAt: d.at, basis: DEPLOY_MARKER_BASIS })),
            windowHours: HOURS,
          },
        },
  );

  // The chart's markers: the same claims over the chart's window, with their own states.
  const chartDeploys = fromLedger<ChartDeploys>((g) => {
    const newestSeen = allClaims.at(-1);
    return !newestSeen
      ? noSamples(g)
      : {
          kind: "value",
          ...provenance(g, newestSeen.seen, s.now),
          value: {
            markers: allClaims
              .filter(
                (d) =>
                  d.atMs >= Date.parse(grid.from) &&
                  d.atMs <= Date.parse(grid.to) &&
                  d.atMs <= s.now.getTime(),
              )
              .map((d) => ({ reportedAt: d.at, basis: DEPLOY_MARKER_BASIS })),
          },
        };
  });

  // A reporter's future-dated claim is not a deploy yet, here as in the markers.
  const lastClaim = claims.filter((d) => d.atMs <= s.now.getTime()).at(-1);
  const lastReportedDeploy = fromLedger<ReportedDeploy>((g) =>
    !lastClaim
      ? noSamples(g)
      : {
          kind: "value",
          ...provenance(g, lastClaim.seen, s.now),
          value: { reportedAt: lastClaim.at, scope: "service", basis: DEPLOY_MARKER_BASIS },
        },
  );

  const delivery = fromLedger<DeliveryPanel>((g, run) => {
    const environments: DeliveryPanel["environments"] = [];
    for (const r of run.rows) {
      if (r.metric !== LEDGER_METRIC.state || r.labels?.service !== s.name) continue;
      const state = DELIVERY_STATE_BY_CODE.get(r.value);
      if (!state || typeof r.labels.env !== "string") return unrecognised(g);
      environments.push({
        env: r.labels.env,
        state,
        version: typeof r.labels.version === "string" ? r.labels.version : null,
        sha: typeof r.labels.sha === "string" ? r.labels.sha : null,
      });
    }
    environments.sort((x, y) => x.env.localeCompare(y.env));
    return {
      kind: "value",
      ...provenance(g, run.ts, s.now),
      value: { environments, drift: devChipReading(ledger, run, idx, s.name, s.now) },
    };
  });

  // --- prod beside dev -------------------------------------------------------------------------
  /** Two readings' provenance as one: as old as the older, stale if either is. */
  const together = (x: Provenance, y: Provenance): Provenance => ({
    ...(x.asOf <= y.asOf ? x : y),
    stale: x.stale || y.stale,
  });
  const comparison: Reading<Comparison> = (() => {
    if (!probe.open) return probe.reading;
    const { prod, dev } = s.targets;
    // Both sides must be observed: a side with no probe, no sample or no health endpoint
    // (`unprobed`) has nothing to compare, and the board must not draw a difference from it.
    const prodSmp = prod === undefined ? undefined : sample(prod, PROBE_METRIC.state);
    const devSmp = dev === undefined ? undefined : sample(dev, PROBE_METRIC.state);
    const prodStatus = statusReading(probe, prodSmp, s.now);
    const devStatus = statusReading(probe, devSmp, s.now);
    const prodId = identityReading(probe, prodSmp, s.now);
    const devId = identityReading(probe, devSmp, s.now);
    if (
      prod === undefined ||
      dev === undefined ||
      prodStatus.kind !== "value" ||
      devStatus.kind !== "value" ||
      prodId.kind !== "value" ||
      devId.kind !== "value"
    ) {
      return noSamples(probe, "not_comparable");
    }

    const revisionOf = (target: string) => {
      const smp =
        sample(target, DOCKER_METRIC.restartCount) ?? sample(target, DOCKER_METRIC.startedAtS);
      return (
        smp && {
          ts: smp.ts,
          revision:
            typeof smp.labels?.image_revision === "string" ? smp.labels.image_revision : null,
        }
      );
    };
    const [pr, dr] = [revisionOf(prod), revisionOf(dev)];
    const imageRevision: Comparison["imageRevision"] = !docker.open
      ? docker.reading
      : !pr || !dr
        ? noSamples(docker, "not_in_source")
        : {
            kind: "value",
            ...together(provenance(docker, pr.ts, s.now), provenance(docker, dr.ts, s.now)),
            value: { prod: pr.revision, dev: dr.revision },
          };

    return {
      kind: "value",
      ...together(prodStatus, devStatus),
      value: {
        health: { prod: prodStatus.value.state, dev: devStatus.value.state },
        version: { prod: prodId.value.version, dev: devId.value.version },
        sha: { prod: prodId.value.sha, dev: devId.value.sha },
        imageRevision,
        lastReportedDeploy,
      },
    };
  })();

  // Only the two apps that report people have a number; naming the app after the service keeps this
  // a lookup, not a guess. Any other service has no such source: `not_in_source`, never a 0.
  const peopleReading = (): Reading<ActiveCount> => {
    const src = PEOPLE_SOURCES.get(s.name);
    if (src === undefined) {
      return {
        kind: "unavailable",
        source: "active-users",
        reason: "not_in_source",
        asOf: null,
        stale: false,
      };
    }
    return activeCountReading(gate(src.collector), sample(s.name, src.metric), src.measure, s.now);
  };

  const wanted = env === "both" ? (["prod", "dev"] as const) : ([env] as const);
  const blocks: Pick<ServiceResponse, "prod" | "dev"> = {};
  for (const e of wanted) {
    const target = s.targets[e];
    if (target !== undefined) blocks[e] = blockOf(target, e);
  }

  return {
    generatedAt: s.now.toISOString(),
    name: s.name,
    env,
    ...blocks,
    deploys,
    chartDeploys,
    chartWindow: {
      range: grid.range,
      from: grid.from,
      to: grid.to,
      bucketSeconds: grid.bucketSeconds,
    },
    comparison,
    delivery,
    people: peopleReading(),
  };
}
