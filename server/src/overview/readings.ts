import {
  type ActiveCount,
  type DevChip,
  type EnvBlock,
  type PeopleMeasure,
  type Reading,
  type StatusReading,
  type TrafficAttribution,
  type Unavailable,
} from "@satlink/shared";
import { METRICS as LEDGER_METRIC } from "../collector/collectors/ledger/matrix.js";
import { STALE_AFTER_INTERVALS } from "../collector/status.js";
import { METRIC } from "../store/types.js";
import { noSamples, provenance, type Gate } from "./gate.js";
import {
  attributedTo,
  classifyRouter,
  routerName,
  stateOfCode,
  type RouterClass,
} from "./shape.js";
import type { IntentionalRouters, RouterAliases } from "./router-aliases.js";
import type { LatestSample, Snapshot, TrafficRow } from "./types.js";

// Readings of one service that both the Overview and the Service drill-down show. They live here
// so the two pages cannot disagree about what a probe sample, a router's last hour or a ledger row
// means. Pure: a gate, the stored rows and a clock in, a reading out.

type Open = Extract<Gate, { open: true }>;

export const unrecognised = (g: Open): Unavailable => noSamples(g, "unrecognised_value");

/** The probe's newest state of one target. `unprobed` is a state, never healthy. */
export function statusReading(
  probe: Gate,
  smp: LatestSample | undefined,
  now: Date,
): StatusReading {
  if (!probe.open) return probe.reading;
  if (!smp) return noSamples(probe);
  const state = stateOfCode(smp.value);
  if (!state) return unrecognised(probe);
  const prov = provenance(probe, smp.ts, now);
  if (state === "unprobed") return { kind: "unprobed", ...prov };
  const cause = smp.labels?.cause;
  return {
    kind: "value",
    ...prov,
    value: { state, cause: typeof cause === "string" ? cause : null },
  };
}

/** Version and sha exactly as the service sent them on its newest probe: nothing is repaired. */
export function identityReading(
  probe: Gate,
  smp: LatestSample | undefined,
  now: Date,
): EnvBlock["identity"] {
  if (!probe.open) return probe.reading;
  if (!smp) return noSamples(probe);
  return {
    kind: "value",
    ...provenance(probe, smp.ts, now),
    value: {
      version: typeof smp.labels?.version === "string" ? smp.labels.version : null,
      sha: typeof smp.labels?.sha === "string" ? smp.labels.sha : null,
    },
  };
}

/** One Docker sample of a container; a container with no such sample is `not_in_source`. */
export function dockerReading<T>(
  docker: Gate,
  smp: LatestSample | undefined,
  now: Date,
  map: (v: number, ts: Date) => T,
): Reading<T> {
  if (!docker.open) return docker.reading;
  if (!smp) return noSamples(docker, "not_in_source");
  return { kind: "value", ...provenance(docker, smp.ts, now), value: map(smp.value, smp.ts) };
}

/**
 * The current p95 and request rate of one target from its routers' last hour of data. A router
 * that is gone or renamed keeps its last hour for up to a day. While any router of the service is
 * current, a silent one must not add its old rate or p95 into a reading that says fresh; when none
 * is current, all are kept and the reading is stale from the newest.
 */
export function trafficReadings(
  traefik: Gate,
  traffic: readonly TrafficRow[],
  target: string,
  now: Date,
  aliases: RouterAliases,
): { p95: EnvBlock["p95"]; requestRate: EnvBlock["requestRate"] } {
  if (!traefik.open) return { p95: traefik.reading, requestRate: traefik.reading };
  const rows = traffic.filter((r) => attributedTo(r.subject, aliases) === target);
  if (rows.length === 0) {
    const none = noSamples(traefik, "not_in_source");
    return { p95: none, requestRate: none };
  }
  const bound = STALE_AFTER_INTERVALS * traefik.intervalMs;
  const current = (metric: string) => {
    const all = rows.filter((r) => r.metric === metric);
    const live = all.filter((r) => now.getTime() - r.last.getTime() <= bound);
    return live.length > 0 ? live : all;
  };
  const newest = (rs: TrafficRow[]) => new Date(Math.max(...rs.map((r) => r.last.getTime())));
  const p95 = current(METRIC.latencyP95Ms);
  const requests = current(METRIC.requests);
  return {
    p95:
      p95.length === 0
        ? noSamples(traefik)
        : {
            kind: "value",
            ...provenance(traefik, newest(p95), now),
            // The worst minute of the hour: percentiles do not compose, so no hourly p95 is claimed.
            value: {
              ms: Math.max(...p95.map((r) => r.max)),
              windowMinutes: Math.max(...p95.map((r) => r.n)),
            },
          },
    requestRate:
      requests.length === 0
        ? noSamples(traefik)
        : {
            kind: "value",
            ...provenance(traefik, newest(requests), now),
            value: {
              // `requests` is written for every minute of a known router, zeros included, so
              // the mean over the samples is per minute covered.
              perMinute: requests.reduce((a, r) => a + r.sum / r.n, 0),
              windowMinutes: Math.max(...requests.map((r) => r.n)),
            },
          },
  };
}

const STRICTNESS: Record<RouterClass, number> = { attributed: 0, intentional: 1, unmapped: 2 };

/**
 * The routers seen in the read window, counted by distinct name, in three ways: `unattributed`
 * feeds no target and nobody declared why (a new router shows up here), `intentional` is declared
 * (an intentional row, or Traefik's own `internal` provider). Classification is per subject; when
 * one name spans providers the stricter result wins (unmapped beats intentional beats attributed).
 * Their traffic is attributed to no row and is not counted as zero anywhere.
 */
export function unattributedRouters(
  traefik: Gate,
  traffic: readonly TrafficRow[],
  targets: readonly string[],
  aliases: RouterAliases,
  intentional: IntentionalRouters,
  now: Date,
): Reading<TrafficAttribution> {
  if (!traefik.open) return traefik.reading;
  const known = new Set(targets);
  const byName = new Map<string, RouterClass>();
  for (const r of traffic) {
    const name = routerName(r.subject);
    const c = classifyRouter(r.subject, aliases, intentional, known);
    const prev = byName.get(name);
    if (prev === undefined || STRICTNESS[c] > STRICTNESS[prev]) byName.set(name, c);
  }
  if (byName.size === 0) return noSamples(traefik);
  const count = (c: RouterClass) => [...byName.values()].filter((v) => v === c).length;
  const newest = new Date(Math.max(...traffic.map((r) => r.last.getTime())));
  return {
    kind: "value",
    ...provenance(traefik, newest, now),
    value: {
      routers: byName.size,
      unattributed: count("unmapped"),
      intentional: count("intentional"),
    },
  };
}

/** What the newest ledger run says, indexed for the joins. */
export interface LedgerIndex {
  services: Set<string>;
  ahead: Map<string, number>;
  aheadSince: Map<string, number>;
  devVersion: Map<string, string | null>;
}

export function indexLedger(ledger: Snapshot["ledger"]): LedgerIndex {
  const idx: LedgerIndex = {
    services: new Set(),
    ahead: new Map(),
    aheadSince: new Map(),
    devVersion: new Map(),
  };
  for (const r of ledger?.rows ?? []) {
    const service =
      typeof r.labels?.service === "string" ? r.labels.service : r.subject.split(":")[0]!;
    if (r.metric === LEDGER_METRIC.state) {
      idx.services.add(service);
      if (r.labels?.env === "dev") {
        idx.devVersion.set(service, typeof r.labels.version === "string" ? r.labels.version : null);
      }
    } else if (r.metric === LEDGER_METRIC.releasesAhead) idx.ahead.set(r.subject, r.value);
    else if (r.metric === LEDGER_METRIC.aheadSinceTs) idx.aheadSince.set(r.subject, r.value);
  }
  return idx;
}

/** Switchyard's drift of one service: how far dev is ahead, or why that cannot be said. */
export function devChipReading(
  ledger: Gate,
  run: Snapshot["ledger"],
  idx: LedgerIndex,
  service: string,
  now: Date,
): Reading<DevChip> {
  if (!ledger.open) return ledger.reading;
  if (!run) return noSamples(ledger);
  if (!idx.services.has(service)) return noSamples(ledger, "not_in_source");
  const n = idx.ahead.get(service);
  if (n === undefined) return noSamples(ledger, "not_comparable");
  const since = idx.aheadSince.get(service);
  return {
    kind: "value",
    ...provenance(ledger, run.ts, now),
    value: {
      releasesAhead: n,
      devVersion: idx.devVersion.get(service) ?? null,
      aheadSince: since === undefined ? null : new Date(since * 1000).toISOString(),
    },
  };
}

/**
 * One active-users count (SATL-32): Argosy's "watching now" or Lyceum's "active in the last 15
 * minutes". A closed gate or a missing sample is never a number. A stored 0 IS a number: the app
 * answered and nobody was on it, which the collector only writes after reading the source. A value
 * that is not a whole non-negative number is a stored code this build does not know.
 */
export function activeCountReading(
  gate: Gate,
  smp: LatestSample | undefined,
  measure: PeopleMeasure,
  now: Date,
): Reading<ActiveCount> {
  if (!gate.open) return gate.reading;
  if (!smp) return noSamples(gate);
  if (!Number.isSafeInteger(smp.value) || smp.value < 0) return unrecognised(gate);
  return {
    kind: "value",
    ...provenance(gate, smp.ts, now),
    value: { measure, count: smp.value },
  };
}
